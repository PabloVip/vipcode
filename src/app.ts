// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { Agent, type UserInput } from "./agent.js";
import { type AgentDefinition, MAIN_AGENT, findAgent, loadAgents, primaryAgents, subagents } from "./agents.js";
import { commandSuggestions, handleCommand, helpText, reportBug, shownName } from "./app-commands.js";
import { connect, providersTable } from "./app-connect.js";
import { buildRanking, modelsTable } from "./app-models.js";
import { acceptPrivacyNotice, anonymousNotice, gitNotice, needsPrivacyNotice, onlyAnonymous, privacyNotice, takeNews } from "./app-notices.js";
import type { CommandResult, RunOptions, UiAdapter } from "./app-types.js";
import { lowQuotaTip, spendSummary } from "./app-usage.js";
import type { BuiltinCommand } from "./builtin-commands.js";
import { type CommandDefinition, loadCommands } from "./commands.js";
import { type Config, type McpServerConfig, type ModelConfig, type ProviderConfig, configNotices, loadConfig, setGlobalConfigValue } from "./config.js";
import { commandGitRisk } from "./git-risk.js";
import { type RefreshSummary, buildProviders, detectLocal, refreshModels } from "./discovery.js";
import { t } from "./i18n.js";
import { LspManager } from "./lsp.js";
import { McpManager } from "./mcp.js";
import { NOBODY, NOBODY_RUN, type PermissionReply, type PermissionRequest, SessionGrants, createAsker, permissionsFor } from "./permissions.js";
import { type Ranking, rankingKey, refreshRanking } from "./ranking.js";
import { Router } from "./router.js";
import { type SkillDefinition, loadSkills } from "./skills.js";
import { type Session, newSession, saveSession } from "./session.js";
import { Snapshots } from "./snapshot.js";
import { type BackgroundJob, jobFailed, jobSummary, onJobFinished, stopAllJobs } from "./background.js";
import { spawnGroup, stopAllProcesses, watchChild } from "./process.js";
import { commandShell, decodeClixml, findProgram } from "./shell.js";
import { type TutorialCard, type TutorialEvent, tutorialCard, tutorialDone } from "./tutorial.js";
import { resolvePath, truncate } from "./tools-base.js";
import { sandboxStatus } from "./sandbox.js";
import { approvedChild, checkIsolated } from "./sandbox-guard.js";
import { showLine } from "./sanitize.js";
import { type ProjectTrust, projectTrust, unreadableReason } from "./trust.js";
import { joinList } from "./trustinfo.js";

export class App {
  config: Config;
  providers: ProviderConfig[];
  router: Router;
  // Puntuaciones de LLM Stats con las que se ordenan los modelos (null si está desactivado)
  ranking: Ranking | null;
  agents: AgentDefinition[];
  commands: CommandDefinition[];
  skills: SkillDefinition[];
  // Configuración que trae el proyecto y si la estamos usando (solo si confías en la carpeta)
  trust: ProjectTrust;
  trusted: boolean;
  lsp: LspManager | null;
  mcp: McpManager | null;
  snapshots: Snapshots;
  agent: Agent;
  grants = new SessionGrants();
  yolo = false;
  local: Record<string, ModelConfig[]> = {};
  lastSessions: Session[] = [];
  // Versión nueva de vipcode publicada: la interfaz la recuerda abajo hasta que la instalas con /update
  newVersion: string | null = null;
  // Alguna de las versiones nuevas trae arreglos de seguridad (el aviso lo destaca)
  newVersionSecurity = false;
  // /update ya la ha instalado: se usa al cerrar y volver a abrir vipcode
  updateInstalled = false;
  // La versión que se ha instalado con /update (al salir se recuerda abrir vipcode otra vez para usarla)
  installedVersion: string | null = null;
  // Con qué abrir vipcode otra vez al cerrar la interfaz: la versión nueva tras /update o el tutorial
  relaunch: string[] | null = null;
  // El paso del tutorial en el que vas (null si no lo estás haciendo)
  tutorialStep: number | null = null;
  // Proveedores a los que ya se les ha sugerido otra cuenta porque se les acaban las peticiones (una vez cada uno)
  private quotaTips = new Set<string>();
  // Cómo enseña la interfaz que ha terminado algo que el agente dejó en segundo plano («failed»: ha ido mal). La de serie usa
  // los avisos del agente; la interfaz completa lo pone en el historial sin cortar lo que se está escribiendo
  jobNotice: (text: string, failed: boolean) => void = (text, failed) => (failed ? this.agent.events.onNotice?.(text) : this.agent.events.onInfo?.(text));
  private unwatchJobs = onJobFinished((job) => this.jobFinished(job));
  // La interfaz pone aquí cómo preguntar los permisos
  promptPermission: (request: PermissionRequest, agent: AgentDefinition) => Promise<PermissionReply> = async () => ({
    allow: false,
    feedback: t(NOBODY),
  });

  constructor(
    readonly root: string,
    // «mcp»: los servidores que manda el editor (vipcode acp). Si hay uno con el mismo nombre en tu configuración, vale el tuyo
    options: { session?: Session; agentName?: string; trusted?: boolean; mcp?: Record<string, McpServerConfig> } = {},
  ) {
    this.trust = projectTrust(root);
    this.trusted = options.trusted ?? this.trust.trusted;
    if (!this.trusted) {
      const notice = showLine(
        this.trust.unreadable.length > 0
          ? `${unreadableReason(this.trust)}.`
          : t`No estoy usando la configuración que trae esta carpeta (${joinList(this.trust.files, Infinity)}). Si es tuya o te fías de ella, escribe «vipcode trust» en la terminal para usarla.`,
      );
      if (!configNotices.includes(notice)) {
        configNotices.push(notice);
      }
    }
    this.config = loadConfig(root, { trusted: this.trusted });
    // Has pedido aislar los comandos y no se puede: que lo sepas antes de que te pregunte por cada uno
    const sandbox = sandboxStatus(this.config.sandbox, root);
    if (sandbox.state === "missing" && !configNotices.includes(sandbox.text)) {
      configNotices.push(sandbox.text);
    }
    this.providers = buildProviders(this.config);
    this.ranking = buildRanking(this.config);
    this.router = new Router(this.config, this.providers, this.ranking);
    if (this.config.model) {
      this.router.pinned = this.config.model;
    }
    this.agents = loadAgents(root, this.config, this.trusted);
    this.commands = loadCommands(root, this.config, this.trusted);
    this.skills = loadSkills(root, this.config);
    // Los servidores de lenguaje que ejecutan código del proyecto, solo si confías en la carpeta
    this.lsp = new LspManager(root, this.config, {
      trusted: options.trusted ?? this.trust.folderTrusted,
      onBlocked: (id, reason) =>
        this.agent.events.onNotice?.(t`No arranco el servidor de lenguaje ${id} porque puede ejecutar código de esta carpeta (${reason}) y no has dicho que confíes en ella: el modelo no verá sus errores. Si te fías, cierra vipcode y escribe «vipcode trust».`),
    });
    if (!this.lsp.enabled()) {
      this.lsp = null;
    }
    this.mcp = null;
    const mine = this.config.mcp || {};
    const servers = { ...options.mcp, ...mine };
    if (Object.keys(servers).length > 0) {
      this.mcp = new McpManager(servers, root, new Set(Object.keys(servers).filter((name) => !Object.hasOwn(mine, name))));
    }
    this.snapshots = new Snapshots(root, this.config.snapshot !== false);
    this.snapshots.onDisabled = (reason) => this.agent.events.onNotice?.(t`Sin instantáneas en esta carpeta: ${reason}. Mientras tanto, /undo solo deshace lo que el agente cambie con sus herramientas, no lo que hagan los comandos.`);
    this.agent = new Agent(
      {
        router: this.router,
        config: this.config,
        root,
        agents: this.agents,
        lsp: this.lsp,
        mcp: this.mcp,
        snapshots: this.snapshots,
        skills: this.skills,
        ask: (request, agent) => this.ask(request, agent),
      },
      options.session || newSession(root),
      options.agentName || options.session?.agent || MAIN_AGENT,
    );
  }

  async ask(request: PermissionRequest, agent: AgentDefinition): Promise<PermissionReply> {
    const permission = permissionsFor(this.config.permission, agent.permission);
    // En un repositorio que puede hacer que git ejecute programas, ningún comando con git se aprueba solo, salvo si has dicho que
    // confías en la carpeta. Se mira cada vez: «vipcode trust» en otra terminal vale sin cerrar vipcode
    const risk = request.kind === "bash" ? await commandGitRisk(request.subject, path.resolve(this.root, request.workdir || "."), this.root) : null;
    const forced = risk !== null;
    if (forced) {
      request = { ...request, force: true, title: t`${request.title} (el git de esta carpeta puede ejecutar programas: ${risk}; si te fías de ella, «vipcode trust» en la terminal)` };
    }
    const reply = await createAsker(
      () => permission,
      this.grants,
      (req) => this.promptPermission(req, agent),
      this.root,
    )(request);
    if (forced && (reply.feedback === t(NOBODY) || reply.feedback === t(NOBODY_RUN))) {
      // Con «vipcode run»: aquí --yolo no sirve, así que se dice lo que sí
      return { ...reply, feedback: t`no hay nadie para aprobarlo y esto se pregunta también con --yolo: el git de esta carpeta puede ejecutar programas (${risk}). Si el usuario se fía de ella, que escriba «vipcode trust»` };
    }
    return reply;
  }

  setYolo(value: boolean) {
    this.yolo = value;
    if (value) {
      for (const kind of ["write", "bash", "web", "mcp"] as const) {
        this.grants.allowKind(kind);
      }
    } else {
      this.grants = new SessionGrants();
    }
  }

  yoloNotice(): string {
    return t`Modo yolo: apruebo todo sin preguntar en esta sesión (las reglas «deny» se respetan). ${sandboxStatus(this.config.sandbox, this.root).text}.`;
  }

  reloadProviders() {
    this.providers = buildProviders(this.config, this.local);
    this.router.reload(this.providers);
  }

  // «No usar nunca los que no piden clave»: se guarda en tu config global
  disableKeyless() {
    setGlobalConfigValue("keyless", false);
    this.config.keyless = false;
    this.reloadProviders();
  }

  // Vuelve a buscar las skills (por si has instalado alguna con la interfaz abierta)
  reloadSkills() {
    this.skills = loadSkills(this.root, this.config);
    this.agent.updateDeps({ skills: this.skills });
  }

  // Ollama, LM Studio o llama.cpp encendidos en este ordenador
  async detectLocalModels(): Promise<Record<string, ModelConfig[]>> {
    const found = await detectLocal(this.providers);
    this.local = found;
    if (Object.keys(found).length > 0) {
      this.reloadProviders();
    }
    return found;
  }

  // Busca modelos nuevos y, si tienes clave de LLM Stats, actualiza también sus puntuaciones
  async refreshModels(only?: string[]): Promise<RefreshSummary> {
    const summary = await refreshModels(this.providers, { only });
    const key = rankingKey();
    if (key && this.config.ranking?.enabled !== false && (!only || only.includes("llm-stats"))) {
      try {
        const result = await refreshRanking(key);
        this.ranking = buildRanking(this.config);
        this.router.setRanking(this.ranking, this.providers);
        summary.updated.push({ name: "llm-stats", count: result.count, added: [] });
      } catch (err) {
        summary.failed.push({ name: "llm-stats", error: (err as Error).message });
      }
    }
    this.reloadProviders();
    return summary;
  }

  async startMcp(onChange?: () => void) {
    if (this.mcp) {
      await this.mcp.start(onChange);
    }
  }

  // Para abrir la versión nueva en esta misma conversación (si todavía no hay nada, una nueva)
  restartArgs(): string[] {
    return this.agent.session.messages.length > 0 ? ["--session", this.agent.session.id] : [];
  }

  startTutorial(): TutorialCard {
    this.tutorialStep = 0;
    return tutorialCard(0);
  }

  // Si lo que acaba de pasar completa el paso del tutorial, el siguiente (o el final)
  tutorialEvent(event: TutorialEvent): TutorialCard | null {
    if (this.tutorialStep === null || !tutorialDone(this.tutorialStep, event)) {
      return null;
    }
    const card = tutorialCard(++this.tutorialStep);
    if (card.step > card.total) {
      this.tutorialStep = null;
    }
    return card;
  }

  // Ha terminado algo que dejó el agente en segundo plano sin que nadie lo estuviera esperando: te lo dice (y queda en el
  // historial de la conversación). Si lo has parado tú, o el agente, ya lo sabéis
  private jobFinished(job: BackgroundJob) {
    if (job.stopped && !job.timedOut) {
      return;
    }
    const failed = jobFailed(job);
    const text = t`Segundo plano: ${jobSummary(job)}`;
    this.agent.logEntry({ role: "info", text });
    this.jobNotice(this.agent.running ? text : t`${text} (el agente lo sabrá con tu próximo mensaje)`, failed);
  }

  async shutdown() {
    this.unwatchJobs();
    saveSession(this.agent.session);
    // Con límite: un servidor MCP o de lenguaje que no contesta no puede impedir que vipcode se cierre. Lo que quede lo para
    // process.ts al salir
    const closing = Promise.allSettled([this.lsp?.shutdown(), this.mcp?.close(), stopAllJobs(), stopAllProcesses()]);
    await Promise.race([closing, new Promise((resolve) => setTimeout(resolve, 3000))]);
  }

  // Si es un fichero o una carpeta del proyecto, su ruta desde la raíz (nada de fuera, ni tus datos de vipcode)
  projectPath(file: string): string | null {
    try {
      const abs = resolvePath(this.root, file);
      return fs.existsSync(abs) && abs !== path.resolve(this.root) ? path.relative(this.root, abs).replace(/\\/g, "/") : null;
    } catch {
      return null;
    }
  }

  primaryAgents(): AgentDefinition[] {
    return primaryAgents(this.agents);
  }

  // Siguiente agente principal (Tab)
  cycleAgent(direction = 1): AgentDefinition {
    const list = this.primaryAgents();
    const index = list.findIndex((agent) => agent.name === this.agent.agent.name);
    const next = list[(index + direction + list.length) % list.length];
    this.agent.setAgent(next.name);
    return next;
  }

  newSession() {
    saveSession(this.agent.session);
    this.agent.setSession(newSession(this.root));
  }

  loadSession(session: Session) {
    saveSession(this.agent.session);
    this.agent.setSession(session);
    if (session.agent) {
      this.agent.setAgent(session.agent);
    }
  }

  // Ejecuta un mensaje con el agente (y opciones de un comando personalizado)
  async runPrompt(input: UserInput, options: RunOptions, signal?: AbortSignal): Promise<void> {
    if (options.task) {
      const next = await options.task(signal);
      return next && !signal?.aborted ? this.runPrompt(next.input, { agent: next.agent }, signal) : undefined;
    }
    const previousAgent = this.agent.agent.name;
    const previousPin = this.router.pinned;
    try {
      if (options.model) {
        this.router.pinned = options.model;
      }
      if (options.subtask) {
        const report = await this.agent.runSubagent(options.agent || "ayudante", input.text, t("comando"), this.agent.agent, signal);
        this.agent.events.onText?.(report, 0);
        this.agent.events.onTextEnd?.(0);
        return;
      }
      if (options.agent && findAgent(this.agents, options.agent)) {
        this.agent.setAgent(options.agent);
      }
      await this.agent.run(input, signal);
    } finally {
      if (options.agent) {
        this.agent.setAgent(previousAgent);
      }
      if (options.model) {
        this.router.pinned = previousPin;
      }
    }
  }

  // !comando: lo ejecuta en la carpeta del proyecto (lo escribes tú, así que no pide permiso)
  // y guarda la salida para que el agente la vea con tu siguiente mensaje
  async runShell(command: string, onOutput?: (text: string) => void, signal?: AbortSignal): Promise<{ output: string; code: number | null }> {
    // Tu shell de siempre; en Windows, la misma que usa el agente (el bash de Git o PowerShell)
    let shell = { file: process.env.SHELL || findProgram("bash") || "/bin/sh", args: ["-lc", command], env: {} as Record<string, string> };
    if (process.platform === "win32" || process.env.VIPCODE_SHELL) {
      const found = commandShell();
      shell = { file: found.file, args: found.args(command), env: found.env(command) };
    }
    checkIsolated();
    // En su propio grupo de procesos: al pararlo (Esc o si se pasa de tiempo) se para también todo lo que haya lanzado,
    // por ejemplo el servidor de un «!npm run dev»
    const child = spawnGroup(shell.file, shell.args, {
      cwd: this.root,
      env: { ...process.env, ...shell.env, GIT_PAGER: "cat", PAGER: "cat" },
      windowsHide: true,
    });
    approvedChild(child);
    const result = await watchChild(child, { timeoutMs: this.config.bashTimeoutMs, signal, onOutput });
    const code = result.code;
    let clean = `${decodeClixml(result.output)}${result.error ? t`No se pudo ejecutar: ${result.error}` : ""}`.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").trimEnd();
    const stopped = result.reason === "abort" ? t("interrumpido") : result.reason === "timeout" ? t`cancelado por tiempo (${Math.round(this.config.bashTimeoutMs / 1000)} s)` : "";
    if (stopped) {
      clean = `${clean}${clean ? "\n" : ""}(${stopped})`;
    }
    this.agent.addNote(t`(El usuario ha ejecutado en la terminal \`${command}\`, código de salida ${code ?? t("desconocido")}:\n\`\`\`\n${truncate(clean, 8000)}\n\`\`\`)\n\n`);
    this.agent.logEntry({ role: "tool", text: truncate(clean, 4000), tool: { name: "bash", summary: t`(tú) ${command}`, isError: code !== 0 } });
    saveSession(this.agent.session);
    return { output: clean, code };
  }

  subagentNames(): string[] {
    return subagents(this.agents).map((agent) => agent.name);
  }

  // Lo que la interfaz le pide a App y se hace en los ficheros app-*.ts
  needsPrivacyNotice(): boolean {
    return needsPrivacyNotice(this);
  }

  privacyNotice(how?: string): string {
    return privacyNotice(this, how);
  }

  acceptPrivacyNotice() {
    acceptPrivacyNotice();
  }

  onlyAnonymous(): boolean {
    return onlyAnonymous(this);
  }

  anonymousNotice(): string {
    return anonymousNotice(this);
  }

  takeNews(): { version: string; markdown: string; security: boolean } | null {
    return takeNews();
  }

  gitNotice(): string | null {
    return gitNotice();
  }

  lowQuotaTip(): string | null {
    return lowQuotaTip(this, this.quotaTips);
  }

  spendSummary(): string | null {
    return spendSummary(this);
  }

  modelsTable(): string {
    return modelsTable(this);
  }

  providersTable(): string {
    return providersTable(this);
  }

  async connect(ui: UiAdapter, name: string, key?: string): Promise<void> {
    await connect(this, ui, name, key);
  }

  async reportBug(ui: UiAdapter, description: string) {
    await reportBug(this, ui, description);
  }

  helpText(mouse: boolean): string {
    return helpText(this, mouse);
  }

  async handleCommand(text: string, ui: UiAdapter): Promise<CommandResult> {
    return handleCommand(this, text, ui);
  }

  // El nombre que se enseña de un comando de vipcode en el idioma de ahora
  shownCommand(command: BuiltinCommand): string {
    return shownName(this, command);
  }

  commandSuggestions(): { name: string; description: string; needsArgs: boolean }[] {
    return commandSuggestions(this);
  }
}
