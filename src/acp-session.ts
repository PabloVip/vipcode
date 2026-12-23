// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from "node:crypto";
import {
  type FileChange,
  type Folder,
  type Json,
  type PromptInput,
  describeTool,
  diffContent,
  fence,
  invalid,
  planEntries,
  readPrompt,
  textContent,
  toolContent,
} from "./acp-content.js";
import type { AgentEvents, ToolEndEvent, ToolEvent } from "./agent.js";
import { agentLabel, findAgent } from "./agents.js";
import { canonicalCommand } from "./app-commands.js";
import { App } from "./app.js";
import type { RunOptions, UiAdapter } from "./app-types.js";
import { BUILTIN_COMMANDS } from "./builtin-commands.js";
import { type McpServerConfig, configNotices } from "./config.js";
import { isText, t } from "./i18n.js";
import { languageNotice } from "./language.js";
import { wasRejected } from "./tools-base.js";
import { type JsonRpcPeer, RPC, RpcError } from "./jsonrpc.js";
import { type PermissionReply, type PermissionRequest, SessionGrants, suggestPattern, touchesGitInternals, touchesVipcode, touchesVipcodeConfig } from "./permissions.js";
import { refreshRetired } from "./remote-catalog.js";
import { showControl, showLine, stripControl } from "./sanitize.js";
import { inScope } from "./scope.js";
import { type Session, sessionTitle } from "./session.js";
import { trustProject } from "./trust.js";
import { describeTrust, joinList } from "./trustinfo.js";

// Una conversación abierta en el editor: su App, sus mensajes de uno en uno y lo que va pasando, contado al editor

export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "cancelled";

export interface SessionDefaults {
  // --model, --agent y --yolo de «vipcode acp»: valen para todas las conversaciones
  model: string;
  agent: string;
  yolo: boolean;
}

// Lo que admite el editor de lo que es opcional en el protocolo
export interface EditorFeatures {
  notices: boolean;
  plan: boolean;
}

// Si el editor no contesta a una pregunta en este tiempo, es que no
const ANSWER_MS = Number(process.env.VIPCODE_ACP_PERMISSION_MS) || 30 * 60 * 1000;
// Lo que va escribiendo un comando se manda como mucho cada tanto, y solo el final
const PROGRESS_MS = 400;
const PROGRESS_CHARS = 4000;
// Lo que se espera a que un mensaje cancelado termine de recoger al cerrar la conversación
const CLOSE_MS = 4000;

// Los comandos / que tienen sentido en un editor. Los demás son de la terminal (la pantalla, el portapapeles, las claves…) o
// los hace el propio editor (empezar, abrir y borrar conversaciones)
const EDITOR_COMMANDS = new Set([
  "models", "model", "favoritos", "providers", "agents", "agent", "planear", "programar", "profe", "limites", "procesos", "doctor", "undo", "redo", "diff",
  "todos", "skills", "review", "compact", "usage", "mcp", "lsp", "reset-limits", "config", "hooks", "idioma",
]);
const TERMINAL_COMMANDS = new Set([
  ...BUILTIN_COMMANDS.map((command) => command.name).filter((name) => !EDITOR_COMMANDS.has(name)),
  "quit", "clear", "copy",
]);

interface ToolView {
  id: string;
  change?: FileChange;
  tail: string;
  timer?: NodeJS.Timeout;
}

interface Choice {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once";
}

export class AcpSession {
  readonly id: string;
  // Identifica lo que es de esta conversación dentro del proceso (ver scope.ts)
  private readonly scope = {};
  private app: App;
  private readonly controllers = new Set<AbortController>();
  private queue: Promise<unknown> = Promise.resolve();
  private starting: Promise<void> | null = null;
  // La carpeta trae configuración y todavía no has dicho si se usa
  private askTrust: boolean;
  private pendingNotices: string[] = [];
  private signal: AbortSignal | null = null;
  private readonly tools = new Map<number, ToolView>();
  private message: { kind: string; id: string } | null = null;
  // El último aviso, por si explica por qué se ha quedado a medias, y si ya se ha enseñado
  private lastNotice = { text: "", shown: true };
  private answered = false;
  private sent = { mode: "", options: "", title: "", commands: "" };
  private closed = false;

  constructor(
    private readonly peer: JsonRpcPeer,
    private readonly folder: Folder,
    private readonly servers: Record<string, McpServerConfig>,
    private readonly features: () => EditorFeatures,
    private readonly defaults: SessionDefaults,
    saved?: Session,
  ) {
    this.app = this.build(saved);
    this.id = this.app.agent.session.id;
    this.askTrust = !this.app.trusted;
    this.sent.title = this.app.agent.session.title;
    this.remember();
    // Sin contestar aún lo de la configuración, no se arranca nada: después se vuelve a empezar con ella o sin ella
    if (!this.askTrust) {
      this.start();
    }
  }

  // Todo lo de esta conversación se ejecuta dentro de su «scope»
  private within<T>(run: () => T): T {
    return inScope(this.scope, run);
  }

  private build(session?: Session, agent?: string): App {
    return this.within(() => {
      // Los avisos de la configuración son de todo el proceso: aquí, solo los de esta carpeta
      configNotices.length = 0;
      const app = new App(this.folder.root, { session, agentName: agent, mcp: this.servers });
      this.pendingNotices = configNotices.splice(0).filter((notice) => !isText(notice, "No estoy usando la configuración que trae esta carpeta"));
      const spoken = languageNotice();
      if (spoken) {
        this.pendingNotices.push(spoken);
      }
      const wanted = agent || session?.agent ? "" : this.defaults.agent;
      if (wanted) {
        if (findAgent(app.primaryAgents(), wanted)) {
          app.agent.setAgent(wanted);
        } else {
          this.pendingNotices.push(t`No existe el agente «${showLine(wanted)}»: sigo con ${agentLabel(app.agent.agent)}.`);
        }
      }
      const { model } = this.defaults;
      if (model) {
        if (app.router.slotFor(model) && !app.router.slots.some((slot) => slot.key === model)) {
          this.pendingNotices.push(t`${showLine(model)} no está en tus favoritos: no se usa.`);
        } else {
          app.router.pinned = model;
        }
      }
      if (this.defaults.yolo) {
        app.setYolo(true);
      }
      app.promptPermission = (request) => this.askPermission(request);
      const ask = app.ask.bind(app);
      app.ask = (request, who) => {
        // También de los cambios que se permiten solos se guarda el antes y el después, para enseñar el diff
        const view = this.tools.get(request.call ?? 0);
        if (view && request.change) {
          view.change = request.change;
        }
        return ask(request, who);
      };
      app.agent.events = this.events();
      app.jobNotice = (text, failed) => this.notice(text, failed ? "warning" : "info");
      return app;
    });
  }

  private start(): Promise<void> {
    this.starting ??= this.within(async () => {
      await Promise.allSettled([this.app.detectLocalModels(), this.app.startMcp()]);
      for (const server of this.app.mcp?.status() ?? []) {
        if (server.state === "error") {
          this.pendingNotices.push(t`MCP ${showLine(server.name)}: ${showLine(server.error ?? t("no arranca"))}`);
        }
      }
      this.sync();
      this.skipRetired();
    });
    return this.starting;
  }

  // Como al abrir vipcode en la terminal: una vez al día, sin esperarla, la lista de modelos que ya no existen
  private skipRetired() {
    const { app } = this;
    if (app.config.remoteCatalog !== false) {
      void refreshRetired(app.config)
        .then((changed) => {
          if (changed && !this.closed) {
            app.reloadProviders();
            this.sync();
          }
        })
        .catch(() => {});
    }
  }

  // ---------------------------------------------------------------- lo que se le cuenta al editor

  private update(update: Json) {
    if (!this.closed) {
      this.peer.notify("session/update", { sessionId: this.id, update });
    }
  }

  // Un trozo de texto: los que van seguidos son del mismo mensaje
  private say(kind: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk", text: string) {
    if (text === "") {
      return;
    }
    if (this.message?.kind !== kind) {
      this.message = { kind, id: crypto.randomUUID() };
    }
    this.update({ sessionUpdate: kind, messageId: this.message.id, content: { type: "text", text } });
  }

  // Un mensaje entero de vipcode, aparte de lo que escribe el modelo
  private tell(text: string) {
    this.message = null;
    this.say("agent_message_chunk", stripControl(text));
    this.message = null;
  }

  private notice(text: string, severity: "info" | "warning" | "error" = "warning") {
    const clean = stripControl(text).trim();
    if (this.features().notices) {
      const [title, ...rest] = clean.split("\n");
      const description = rest.join("\n").trim();
      this.update({ sessionUpdate: "notice", severity, title, ...(description ? { description } : {}) });
    } else {
      this.tell(`${severity === "info" ? "" : "⚠ "}${clean}\n\n`);
    }
  }

  private events(): AgentEvents {
    return {
      onText: (chunk, depth) => {
        if (depth === 0 && this.signal) {
          this.say("agent_message_chunk", stripControl(chunk));
        }
      },
      onTextEnd: (depth) => {
        if (depth === 0) {
          this.message = null;
        }
      },
      onReasoning: (chunk, depth) => {
        if (depth === 0 && this.signal && this.app.config.showReasoning) {
          this.say("agent_thought_chunk", stripControl(chunk));
        }
      },
      // Otra petición (o el mismo mensaje, que lo intenta otro modelo): lo que escriba va en un mensaje nuevo
      onModel: (_slot, depth) => {
        if (depth === 0) {
          this.message = null;
        }
      },
      onToolStart: (event) => this.toolStart(event),
      onToolProgress: (event, text) => this.toolProgress(event, text),
      onToolEnd: (event) => this.toolEnd(event),
      onNotice: (text) => this.agentNotice(text),
      onInfo: (text) => this.thought(text),
      onTodos: (todos) => {
        const entries = planEntries(todos);
        this.update(this.features().plan ? { sessionUpdate: "plan_update", plan: { type: "items", planId: "tareas", entries } } : { sessionUpdate: "plan", entries });
      },
      onAnswer: () => {
        this.answered = true;
      },
    };
  }

  // Lo que va pasando por dentro (un cambio de modelo, un fichero adjunto): junto al razonamiento, que el editor pliega
  private thought(text: string) {
    if (this.signal) {
      this.message = null;
      this.say("agent_thought_chunk", `${stripControl(text).trim()}\n`);
      this.message = null;
    }
  }

  private agentNotice(text: string) {
    const clean = text.trim();
    // Los del reparto de modelos («groq/x: límite → pausa 60 s», «usando groq/x») salen a menudo y no hay que hacer nada
    const routing = this.app.router.allSlots.some((slot) => clean.startsWith(`${slot.key}:`) || clean === t`usando ${slot.key}`);
    this.lastNotice = { text: clean, shown: !routing };
    if (routing) {
      this.thought(clean);
    } else {
      this.notice(clean);
    }
  }

  private toolStart(event: ToolEvent) {
    // Las tareas tienen su propio sitio en el editor (el plan)
    if (!this.signal || event.uid === undefined || event.name === "todowrite" || event.name === "todoread") {
      return;
    }
    this.message = null;
    const view: ToolView = { id: crypto.randomUUID(), tail: "" };
    this.tools.set(event.uid, view);
    const who = event.depth > 0 ? event.agent : undefined;
    this.update({ sessionUpdate: "tool_call", toolCallId: view.id, status: "in_progress", ...describeTool({ name: event.name, summary: event.summary, args: event.args, who }, this.folder) });
  }

  private toolProgress(event: ToolEvent, text: string) {
    const view = this.tools.get(event.uid ?? 0);
    if (!view) {
      return;
    }
    view.tail = (view.tail + text).slice(-PROGRESS_CHARS);
    view.timer ??= setTimeout(() => {
      view.timer = undefined;
      const tail = stripControl(view.tail).trim();
      if (tail !== "") {
        this.update({ sessionUpdate: "tool_call_update", toolCallId: view.id, content: [textContent(fence(tail))] });
      }
    }, PROGRESS_MS);
  }

  private toolEnd(event: ToolEndEvent) {
    const view = this.tools.get(event.uid ?? 0);
    if (!view) {
      return;
    }
    clearTimeout(view.timer);
    this.tools.delete(event.uid ?? 0);
    // Un comando que se ha parado al cancelar tampoco ha terminado bien
    const failed = event.isError || wasRejected(event.output) || Boolean(this.signal?.aborted);
    this.update({
      sessionUpdate: "tool_call_update",
      toolCallId: view.id,
      status: failed ? "failed" : "completed",
      content: toolContent({ name: event.name, output: event.output, display: event.display, failed, change: view.change }, this.folder),
    });
  }

  // ---------------------------------------------------------------- modos, modelos y comandos

  private modes(): Json {
    return {
      currentModeId: this.app.agent.agent.name,
      availableModes: this.app.primaryAgents().map((agent) => ({ id: agent.name, name: showLine(agentLabel(agent)), description: showLine(t(agent.description)) })),
    };
  }

  private configOptions(): Json[] {
    const { router } = this.app;
    const models = router.slots.map((slot) => ({
      value: slot.key,
      name: showLine(slot.key),
      ...(slot.provider.label ? { description: showLine(t(slot.provider.label)) } : {}),
    }));
    const current = router.pinned || "auto";
    if (current !== "auto" && !models.some((model) => model.value === current)) {
      models.unshift({ value: current, name: showLine(current) });
    }
    return [
      {
        id: "mode",
        name: t("Agente"),
        category: "mode",
        type: "select",
        currentValue: this.app.agent.agent.name,
        options: this.app.primaryAgents().map((agent) => ({ value: agent.name, name: showLine(agentLabel(agent)), description: showLine(t(agent.description)) })),
      },
      {
        id: "model",
        name: t("Modelo"),
        category: "model",
        type: "select",
        currentValue: current,
        options: [{ value: "auto", name: t("Automático"), description: t("vipcode elige el mejor que esté libre y cambia solo si se agota") }, ...models],
      },
    ];
  }

  // Lo que se contesta al abrir una conversación
  state(): Json {
    this.remember();
    return { modes: this.modes(), configOptions: this.configOptions() };
  }

  private remember() {
    this.sent.mode = this.app.agent.agent.name;
    this.sent.options = JSON.stringify(this.configOptions());
  }

  // Si ha cambiado algo que el editor tiene a la vista (con un comando, por ejemplo), se le dice
  private sync() {
    const { mode, options } = this.sent;
    this.remember();
    if (this.sent.mode !== mode) {
      this.update({ sessionUpdate: "current_mode_update", currentModeId: this.sent.mode });
    }
    if (this.sent.options !== options) {
      this.update({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
    }
    const { title, updated } = this.app.agent.session;
    if (title !== this.sent.title) {
      this.sent.title = title;
      this.update({ sessionUpdate: "session_info_update", title: showLine(sessionTitle({ title })), updatedAt: new Date(updated).toISOString() });
    }
    this.sendCommands();
  }

  sendCommands() {
    const list = [
      ...BUILTIN_COMMANDS.filter((command) => EDITOR_COMMANDS.has(command.name)).map((command) => ({ name: this.app.shownCommand(command), description: t(command.description), hint: command.args && t(command.args) })),
      ...this.app.commands.map((command) => ({ name: command.name, description: t(command.description), hint: t("[texto]") })),
      ...this.app.skills.filter((skill) => skill.userInvocable).map((skill) => ({ name: skill.name, description: skill.description, hint: t("[tarea]") })),
    ];
    const seen = new Set<string>();
    const availableCommands = list
      .filter((command) => !TERMINAL_COMMANDS.has(command.name) && !seen.has(command.name) && seen.add(command.name))
      .map((command) => ({ name: command.name, description: showLine(command.description).slice(0, 300), ...(command.hint ? { input: { hint: command.hint } } : {}) }));
    const text = JSON.stringify(availableCommands);
    if (text !== this.sent.commands) {
      this.sent.commands = text;
      this.update({ sessionUpdate: "available_commands_update", availableCommands });
    }
  }

  setMode(id: unknown) {
    const found = this.app.primaryAgents().find((agent) => agent.name === id);
    if (!found) {
      throw invalid(t`No existe el agente «${showLine(String(id))}».`);
    }
    this.app.agent.setAgent(found.name);
    this.sync();
  }

  setOption(id: unknown, value: unknown): Json {
    if (id === "mode") {
      this.setMode(value);
    } else if (id === "model") {
      const { router } = this.app;
      if (value !== "auto" && value !== router.pinned && !router.slots.some((slot) => slot.key === value)) {
        throw invalid(t`No existe el modelo «${showLine(String(value))}».`);
      }
      router.pinned = value === "auto" ? null : (value as string);
      this.sync();
    } else {
      throw invalid(t`No hay ninguna opción «${showLine(String(id))}».`);
    }
    return { configOptions: this.configOptions() };
  }

  // La conversación guardada, contada otra vez desde el principio
  replay() {
    const { log, todos } = this.app.agent.session;
    for (const entry of log) {
      this.message = null;
      if (entry.role === "user") {
        this.say("user_message_chunk", `${stripControl(entry.text)}${entry.images ? `\n[${entry.images === 1 ? t("1 imagen") : t`${entry.images} imágenes`}]` : ""}`);
      } else if (entry.role === "assistant") {
        this.say("agent_message_chunk", stripControl(entry.text));
      } else if (entry.role === "tool" && entry.tool && entry.tool.name !== "todowrite" && entry.tool.name !== "todoread") {
        const { name, summary, isError, display } = entry.tool;
        const failed = isError || wasRejected(entry.text);
        this.update({
          sessionUpdate: "tool_call",
          toolCallId: crypto.randomUUID(),
          status: failed ? "failed" : "completed",
          ...describeTool({ name, summary }, this.folder),
          content: toolContent({ name, output: entry.text, display, failed }, this.folder),
        });
      }
    }
    this.message = null;
    if (todos.length > 0) {
      this.events().onTodos?.(todos);
    }
  }

  // ---------------------------------------------------------------- preguntas

  // Pregunta algo en el editor. null si no hay respuesta (no contesta, se cancela, se cierra) o si contesta algo que no se le
  // ha ofrecido: nunca vale como un sí
  private async choose(toolCall: Json, choices: Choice[]): Promise<string | null> {
    // Fuera de un mensaje no hay quien espere la pregunta (algo que llega tarde, ya cancelado)
    if (!this.signal) {
      return null;
    }
    let answer: unknown;
    try {
      answer = await this.peer.request(
        "session/request_permission",
        { sessionId: this.id, toolCall, options: choices.map((choice) => ({ optionId: choice.id, name: choice.name, kind: choice.kind })) },
        { signal: this.signal, timeoutMs: ANSWER_MS },
      );
    } catch (err) {
      console.error(t`permiso sin respuesta: ${(err as Error).message}`);
      return null;
    }
    const outcome = (answer as { outcome?: { outcome?: unknown; optionId?: unknown } } | null)?.outcome;
    const choice = outcome?.outcome === "selected" ? choices.find((item) => item.id === outcome.optionId) : undefined;
    return choice?.id ?? null;
  }

  // Lo que se puede aprobar para toda la conversación: lo mismo que en la terminal. null si para esto no vale (se pregunta
  // siempre, digas lo que digas), y entonces no se ofrece
  private always(request: PermissionRequest): { name: string; grant: () => void } | null {
    const { kind, subject, workdir } = request;
    if (request.force || kind === "secrets" || touchesGitInternals(kind, subject, this.folder.root, workdir) || touchesVipcodeConfig(kind, subject)) {
      return null;
    }
    const { grants } = this.app;
    if (kind === "bash") {
      const pattern = suggestPattern(subject);
      const probe = new SessionGrants();
      probe.allowPattern("bash", pattern, workdir);
      if (touchesVipcode(subject) || !probe.allows("bash", subject, workdir)) {
        return null;
      }
      return { name: t`Sí, siempre «${showLine(pattern)}»${workdir ? t` en ${showLine(workdir)}` : ""} (en esta conversación)`, grant: () => grants.allowPattern("bash", pattern, workdir) };
    }
    if (kind === "mcp") {
      return { name: t`Sí, siempre que use ${showLine(subject)} (en esta conversación)`, grant: () => grants.allowPattern("mcp", subject) };
    }
    if (kind === "write") {
      return { name: t("Sí a todos los cambios de ficheros (en esta conversación)"), grant: () => grants.allowKind("write") };
    }
    if (kind === "web") {
      return { name: t("Sí a todo lo de internet (en esta conversación)"), grant: () => grants.allowKind("web") };
    }
    return null;
  }

  private async askPermission(request: PermissionRequest): Promise<PermissionReply> {
    const diff = diffContent(request.change, this.folder);
    // Lo que apruebas se ve entero y con los caracteres raros a la vista
    const content = [textContent(showLine(request.title)), diff ?? textContent(fence(showControl(request.preview), request.kind === "write" ? "diff" : ""))];
    let view = this.tools.get(request.call ?? 0);
    if (!view) {
      view = { id: crypto.randomUUID(), tail: "" };
      this.update({ sessionUpdate: "tool_call", toolCallId: view.id, title: showLine(request.title), kind: "other", status: "pending", content });
    }
    const always = this.always(request);
    const picked = await this.choose({ toolCallId: view.id, status: "pending", content }, [
      { id: "allow_once", name: t("Sí, esta vez"), kind: "allow_once" },
      ...(always ? [{ id: "allow_always", name: always.name, kind: "allow_always" as const }] : []),
      { id: "reject_once", name: "No", kind: "reject_once" },
    ]);
    if (picked === "allow_always") {
      always?.grant();
    }
    if (picked === "allow_once" || picked === "allow_always") {
      this.update({ sessionUpdate: "tool_call_update", toolCallId: view.id, status: "in_progress" });
      return { allow: true };
    }
    return picked === "reject_once" ? { allow: false } : { allow: false, feedback: t("nadie lo ha aprobado en el editor") };
  }

  // La configuración que trae la carpeta no se usa hasta que lo digas. Se pregunta con el primer mensaje, que es cuando el
  // editor puede enseñar una pregunta, contando lo mismo que en la terminal
  private async trustFolder(signal: AbortSignal) {
    const { trust } = this.app;
    const { changes, settings } = describeTrust(trust);
    const lines = [t`Esta carpeta trae su propia configuración de vipcode (${showLine(joinList(trust.files, Infinity))}).`];
    if (changes.length > 0) {
      lines.push(t("Si la usas, vipcode:"), fence(changes.map((change) => `· ${change}`).join("\n")));
    }
    if (settings.length > 0) {
      lines.push(t`${changes.length > 0 ? t("Y cambiará") : t("Solo cambia")} ajustes sin riesgo: ${joinList(settings, 8)}.`);
    }
    if (changes.length > 0) {
      lines.push(t("Si la has descargado y no sabes qué trae, mejor di que no: vipcode funcionará igual, con tu configuración de siempre."));
    }
    const toolCallId = crypto.randomUUID();
    const content = [textContent(lines.join("\n\n"))];
    this.update({ sessionUpdate: "tool_call", toolCallId, title: t("¿Usar la configuración que trae esta carpeta?"), kind: "other", status: "pending", content });
    const picked = await this.choose({ toolCallId, status: "pending", content }, [
      { id: "trust", name: t("Sí, usarla (y recordarlo mientras no cambie)"), kind: "allow_always" },
      { id: "ignore", name: t("No usarla"), kind: "reject_once" },
    ]);
    const finish = (status: string, text: string) => this.update({ sessionUpdate: "tool_call_update", toolCallId, status, content: [textContent(text)] });
    if (picked === "trust") {
      // Vale lo que has visto: si la carpeta ha cambiado mientras contestabas, App ve otra huella y no la usa
      trustProject(this.folder.root, trust);
      const old = this.app;
      const { session } = old.agent;
      const agent = old.agent.agent.name;
      const { pinned } = old.router;
      await this.within(() => old.shutdown());
      this.app = this.build(session, agent);
      if (pinned) {
        this.app.router.pinned = pinned;
      }
      this.starting = null;
      this.askTrust = !this.app.trusted;
      finish(this.app.trusted ? "completed" : "failed", this.app.trusted ? t("Uso la configuración de esta carpeta.") : t("La configuración ha cambiado mientras contestabas: no la uso. Te lo vuelvo a preguntar con el próximo mensaje."));
      this.sync();
      return;
    }
    // Sin respuesta no se usa, y se vuelve a preguntar con el siguiente mensaje
    this.askTrust = picked !== "ignore";
    finish("failed", signal.aborted ? t("Cancelado: no la uso.") : t("No uso la configuración de esta carpeta."));
  }

  // ---------------------------------------------------------------- mensajes

  // Los mensajes van de uno en uno, en el orden en que llegan
  prompt(blocks: unknown): Promise<StopReason> {
    const input = readPrompt(blocks, this.folder);
    const controller = new AbortController();
    this.controllers.add(controller);
    const turn = this.queue.then(() => this.within(() => this.turn(input, controller.signal)));
    this.queue = turn.catch(() => {});
    return turn.finally(() => this.controllers.delete(controller));
  }

  // Para lo que está en marcha y lo que espera su turno
  cancel() {
    for (const controller of this.controllers) {
      controller.abort();
    }
  }

  private async turn(input: PromptInput, signal: AbortSignal): Promise<StopReason> {
    if (signal.aborted) {
      return "cancelled";
    }
    this.signal = signal;
    this.message = null;
    this.answered = false;
    this.lastNotice = { text: "", shown: true };
    try {
      if (this.askTrust) {
        await this.trustFolder(signal);
      }
      await unlessAborted(this.start(), signal);
      for (const notice of this.pendingNotices.splice(0)) {
        this.notice(notice);
      }
      return signal.aborted ? "cancelled" : await this.work(input, signal);
    } catch (err) {
      if (signal.aborted) {
        return "cancelled";
      }
      throw err instanceof RpcError ? err : new RpcError(RPC.internal, stripControl((err as Error).message || String(err)));
    } finally {
      // Nada se queda «en marcha» en el editor, y lo que llegue tarde ya no se cuenta
      for (const view of this.tools.values()) {
        clearTimeout(view.timer);
        this.update({ sessionUpdate: "tool_call_update", toolCallId: view.id, status: "failed" });
      }
      this.tools.clear();
      this.message = null;
      this.signal = null;
      this.sync();
    }
  }

  private async work(input: PromptInput, signal: AbortSignal): Promise<StopReason> {
    const { app } = this;
    const { images } = input;
    let text = input.text;
    let display: string | undefined;
    let options: RunOptions = {};
    if (this.isCommand(text)) {
      const run = await this.command(text.trim(), signal);
      if (!run) {
        return signal.aborted ? "cancelled" : "end_turn";
      }
      ({ text, display } = run.input);
      options = run.options;
    }
    if (app.router.allSlots.length === 0) {
      throw new RpcError(RPC.internal, t("No hay ninguna IA disponible. Abre una terminal y conecta una gratis con «vipcode auth login»; luego empieza otra conversación."));
    }
    if (app.needsPrivacyNotice()) {
      this.tell(`${app.privacyNotice(t("con «vipcode auth login» en una terminal"))}\n\n`);
      app.acceptPrivacyNotice();
    }
    if (input.attached) {
      if (options.subtask) {
        text += `\n\n${input.attached}`;
      } else {
        app.agent.addNote(input.attached);
      }
    }
    const { stats } = app.agent.session;
    const stopped = stats?.stopped ?? 0;
    await app.runPrompt({ text, display, images }, options, signal);
    if (signal.aborted) {
      return "cancelled";
    }
    if (this.answered || options.subtask) {
      return "end_turn";
    }
    // Se ha quedado a medias. Lo explica el último aviso: si solo ha salido entre lo que el editor pliega, se repite
    if (!this.lastNotice.shown) {
      this.tell(this.lastNotice.text);
    }
    if (app.agent.cutOff) {
      return "max_tokens";
    }
    return (app.agent.session.stats?.stopped ?? 0) > stopped ? "end_turn" : "max_turn_requests";
  }

  // «/usr/bin/env no va» no es un comando: solo los que existen
  private isCommand(text: string): boolean {
    const typed = /^\s*(\/[^\s/]+)(?=\s|$)/.exec(text)?.[1];
    const name = typed && canonicalCommand(this.app, typed).slice(1);
    return (
      name !== undefined &&
      (EDITOR_COMMANDS.has(name) ||
        TERMINAL_COMMANDS.has(name) ||
        this.app.commands.some((command) => command.name === name) ||
        this.app.skills.some((skill) => skill.name === name && skill.userInvocable) ||
        findAgent(this.app.primaryAgents(), name) !== undefined)
    );
  }

  private async command(text: string, signal: AbortSignal) {
    const { app } = this;
    const name = canonicalCommand(app, text.split(/\s/)[0]).slice(1);
    // Como en la terminal, los de vipcode van antes que uno tuyo (o del proyecto) que se llame igual
    if (TERMINAL_COMMANDS.has(name)) {
      this.tell(
        name === "yolo"
          ? t("/yolo no se puede activar desde el editor. Si quieres que no pregunte nada, añade --yolo a los argumentos de vipcode en la configuración del editor.")
          : t`/${name} es de la terminal: abre vipcode en esta carpeta para usarlo.`,
      );
      return undefined;
    }
    if (name === "compact") {
      // Directamente, para poder cancelarlo
      await app.agent.compact(signal);
      this.tell(t("Conversación resumida: el modelo sigue con un resumen de lo anterior."));
      return undefined;
    }
    const plain = (line: string) => this.tell(`${line}\n\n`);
    const adapter: UiAdapter = {
      info: plain,
      notice: (line) => plain(`⚠ ${line}`),
      error: (line) => plain(`✖ ${line}`),
      block: (block) => plain(fence(stripControl(block).replace(/\s+$/, ""), name === "diff" ? "diff" : "")),
    };
    const result = await unlessAborted(app.handleCommand(text, adapter), signal);
    return result.run;
  }

  // Cancela lo que haya en marcha y para todo lo de esta conversación (sus comandos, sus servidores); lo de las demás sigue
  async close() {
    if (this.closed) {
      return;
    }
    this.cancel();
    // También a que acabe de arrancar: un servidor MCP a medio conectar no se podría cerrar y se quedaría en marcha
    await Promise.race([Promise.allSettled([this.queue, this.starting]), new Promise((resolve) => setTimeout(resolve, CLOSE_MS).unref())]);
    this.closed = true;
    await this.within(() => this.app.shutdown());
  }

  // Para volver a abrirla tal como está, aunque no se haya guardado nada todavía
  get saved(): Session {
    return this.app.agent.session;
  }
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error(t("cancelado")));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error(t("cancelado")));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
