#!/usr/bin/env node
// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import pc from "picocolors";
import { agentLabel, findAgent } from "./agents.js";
import { App } from "./app.js";
import type { RunOptions, UiAdapter } from "./app-types.js";
import { BUILTIN_COMMANDS, commandName } from "./builtin-commands.js";
import { jobSummary, runningJobs } from "./background.js";
import { dateLocale, t } from "./i18n.js";
import { initLanguage, languageNotice } from "./language.js";
import { saysYes } from "./permission-keys.js";
import { setInterruptHandler } from "./process.js";
import { removeAuth } from "./auth.js";
import { ConfigError, configNotices, loadConfig } from "./config.js";
import { isImagePath, toDataUrl } from "./images.js";
import { doctorReport } from "./doctor.js";
import { limitsReport } from "./limits.js";
import { legalNotice, REPO_URL, VERSION } from "./meta.js";
import { createNotifier } from "./notify.js";
import { NoSlotError } from "./router.js";
import { JsonRun } from "./runjson.js";
import { appendHistory, exportMarkdown, listSessions, loadSession, resolveSession, saveExport, sessionTitle } from "./session.js";
import { showLine } from "./sanitize.js";
import { createSkill, installSkills, loadSkills, removeSkill } from "./skills.js";
import { type ProjectTrust, projectTrust, trustProject, unreadableReason, untrustProject } from "./trust.js";
import { describeTrust, joinList } from "./trustinfo.js";
import { prepareTutorial } from "./tutorial.js";
import { restartVipcode, updateVipcode } from "./update.js";
import { completeMention } from "./mentions.js";
import { plainAdapter, plainEvents, plainPermissionPrompt, printLog, progressLine, ui } from "./ui.js";

function usage(): string {
  return t`vipcode ${VERSION} · agente de programación para la terminal con IAs gratuitas

Uso:
  vipcode [mensaje]                abre la interfaz en la carpeta actual
  vipcode run "tarea"              hace la tarea y termina (sin interfaz)
  vipcode run --json "tarea"       igual, pero en stdout solo JSON (una línea por evento y el resultado al final)
  vipcode acp                      para usarlo dentro de un editor (Zed, JetBrains, Neovim…): lo abre el editor
  vipcode auth login [proveedor]   guarda la clave de un proveedor gratuito (en OpenRouter, iniciando sesión)
  vipcode auth list                proveedores, claves configuradas y dónde conseguirlas
  vipcode auth logout <proveedor>  borra una clave guardada
  vipcode models [refresh]         modelos disponibles (refresh busca modelos gratis nuevos)
  vipcode limites                  cuánto te queda hoy de cada plan gratis
  vipcode doctor                   comprueba que todo funciona y dice cómo arreglar lo que falte
  vipcode bug [qué ha pasado]      avisa de un fallo: abre un issue en GitHub con el informe de vipcode doctor
  vipcode tutorial                 aprende lo básico en 5 pasos, en una carpeta de prácticas
  vipcode skills                   skills instaladas (instrucciones que el agente carga cuando las necesita)
  vipcode skills add <origen>      instala skills de una carpeta o de un repositorio git (p. ej. anthropics/skills)
  vipcode skills new <nombre>      crea una skill vacía para rellenar
  vipcode skills remove <nombre>   borra una skill instalada con vipcode
  vipcode update                   actualiza vipcode (del repositorio o a la última versión publicada)
  vipcode trust                    confiar en esta carpeta y en la configuración que trae (vipcode untrust lo deshace)
  vipcode sessions                 sesiones guardadas de esta carpeta (con su número y su id)
  vipcode export [id]              guarda una sesión en Markdown (por defecto la última)

Opciones:
  -c, --continue        continuar la última sesión de esta carpeta
  --resume <id o n>     retomar una sesión de esta carpeta por su id o su número en vipcode sessions (o -s, --session)
  --json                con vipcode run: salida en JSON para scripts y CI (los avisos van a stderr)
  -m, --model <p/m>     modelo preferido, por ejemplo groq/openai/gpt-oss-120b
  --agent <nombre>      agente con el que empezar (build, plan o uno tuyo)
  --plan                empezar con el agente planear (solo lectura)
  --yolo                aprobar todo sin preguntar
  --project             con vipcode skills: en la carpeta .vipcode/skills del proyecto en vez de la tuya
  --force               con vipcode skills add: sustituir las que ya existan
  --image <fichero>     adjuntar una imagen al mensaje
  --plain               interfaz de texto simple (sin pantalla interactiva)
  -v, --version         versión

Código, dudas y errores: ${REPO_URL}
`;
}

interface Options {
  command: string;
  args: string[];
  continueLast: boolean;
  // --resume / --session: id o número de la sesión ("" si no se ha dicho; null si falta el valor)
  session: string | null;
  json: boolean;
  model: string;
  agent: string;
  yolo: boolean;
  plain: boolean;
  refresh: boolean;
  images: string[];
  project: boolean;
  force: boolean;
  // «vipcode tutorial»: se abre en la carpeta de prácticas con el tutorial en marcha
  tutorial: boolean;
}

function helpText(): string {
  const lines = [usage(), t("Comandos dentro de la interfaz:")];
  for (const command of BUILTIN_COMMANDS) {
    const name = `/${commandName(command)}${command.args ? ` ${t(command.args)}` : ""}`;
    lines.push(`  ${name.padEnd(24)} ${t(command.description)}`);
  }
  lines.push(
    t("  /init                    crea o mejora AGENTS.md"),
    "",
    t("Atajos: Enter envía · Alt+Enter o \\ al final = nueva línea · Tab cambia de agente · Esc interrumpe"),
    t("        Ctrl+C dos veces sale · @ruta adjunta ficheros e imágenes · Ctrl+V pega una imagen"),
    "",
    legalNotice(),
  );
  return lines.join("\n");
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    command: "",
    args: [],
    continueLast: false,
    session: "",
    json: false,
    model: "",
    agent: "",
    yolo: false,
    plain: false,
    refresh: false,
    images: [],
    project: false,
    force: false,
    tutorial: false,
  };
  const commands = ["run", "acp", "auth", "models", "limites", "limits", "doctor", "bug", "tutorial", "skills", "sessions", "export", "update", "trust", "untrust", "help"];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-c" || arg === "--continue") {
      options.continueLast = true;
    } else if (arg === "-s" || arg === "--session" || arg === "--resume") {
      const value = argv[i + 1];
      options.session = value && !value.startsWith("-") ? value : null;
      if (options.session !== null) {
        i++;
      }
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "-m" || arg === "--model") {
      options.model = argv[i + 1] || "";
      i++;
    } else if (arg === "--agent") {
      options.agent = argv[i + 1] || "";
      i++;
    } else if (arg === "--plan") {
      options.agent = "planear";
    } else if (arg === "--yolo") {
      options.yolo = true;
    } else if (arg === "--plain") {
      options.plain = true;
    } else if (arg === "--refresh") {
      options.refresh = true;
    } else if (arg === "--project") {
      options.project = true;
    } else if (arg === "--force") {
      options.force = true;
    } else if (arg === "--image") {
      options.images.push(argv[i + 1] || "");
      i++;
    } else if (arg === "-h" || arg === "--help") {
      console.log(helpText());
      process.exit(0);
    } else if (arg === "-v" || arg === "--version") {
      console.log(VERSION);
      process.exit(0);
    } else if (!options.command && options.args.length === 0 && commands.includes(arg)) {
      options.command = arg;
    } else if (!arg.startsWith("--")) {
      options.args.push(arg);
    }
  }
  return options;
}

function loadImages(files: string[], root: string): string[] {
  const images: string[] = [];
  for (const file of files) {
    const abs = path.resolve(root, file);
    if (!fs.existsSync(abs) || !isImagePath(abs)) {
      ui.error(t`No encuentro la imagen ${file}`);
      process.exit(1);
    }
    images.push(toDataUrl(abs));
  }
  return images;
}

// Lee una clave sin que se vea en pantalla
async function askHidden(rl: readline.Interface, question: string): Promise<string> {
  const anyRl = rl as any;
  const original = anyRl._writeToOutput;
  anyRl._writeToOutput = function (text: string) {
    if (text.startsWith(question)) {
      original.call(anyRl, question + text.slice(question.length).replace(/[^\r\n]/g, "•"));
    } else if (text === "\r\n" || text === "\n") {
      original.call(anyRl, text);
    } else {
      original.call(anyRl, text.replace(/[^\r\n]/g, "•"));
    }
  };
  try {
    return await rl.question(question);
  } finally {
    anyRl._writeToOutput = original;
  }
}

// Interfaz de los comandos / para la línea de comandos (listas numeradas y preguntas normales)
function cliAdapter(rl: readline.Interface): UiAdapter {
  return {
    ...plainAdapter,
    select: async (title, items) => {
      console.log(pc.bold(title));
      items.forEach((item, index) => {
        console.log(`  ${pc.bold(String(index + 1).padStart(2))}. ${item.label}${item.description ? pc.dim(` — ${item.description}`) : ""}`);
      });
      const answer = (await rl.question(t("Número (Enter para cancelar): "))).trim();
      const index = Number(answer) - 1;
      if (!answer || Number.isNaN(index) || !items[index]) {
        return null;
      }
      return items[index].value;
    },
    prompt: async (title, options) => {
      if (options?.mask) {
        return askHidden(rl, `${title}: `);
      }
      return rl.question(`${title}: `);
    },
  };
}

async function runAuth(options: Options, root: string) {
  const [sub, name] = options.args;
  const app = new App(root);
  await app.detectLocalModels();
  if (!sub || sub === "list") {
    console.log(app.providersTable());
    console.log(pc.dim(t("\nAñade una clave con: vipcode auth login <proveedor>")));
    return;
  }
  if (sub === "logout") {
    if (!name) {
      ui.error(t("Uso: vipcode auth logout <proveedor>"));
      process.exitCode = 1;
    } else if (removeAuth(name)) {
      ui.info(t`Clave de ${name} borrada.`);
    } else {
      ui.error(t`No había ninguna clave guardada para ${name}.`);
      process.exitCode = 1;
    }
    return;
  }
  if (sub === "login") {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    try {
      await app.connect(cliAdapter(rl), name || "");
    } finally {
      rl.close();
    }
    return;
  }
  ui.error(t`Subcomando desconocido: ${sub}. Usa login, list o logout.`);
  process.exitCode = 1;
}

// vipcode skills [list|add|new|remove]
function runSkills(options: Options, root: string) {
  const [sub, target] = options.args;
  const config = loadConfig(root);
  if (!sub || sub === "list") {
    const skills = loadSkills(root, config);
    if (skills.length === 0) {
      ui.info(t("Todavía no tienes skills."));
    }
    for (const skill of skills) {
      const description = skill.description.length > 90 ? `${skill.description.slice(0, 89)}…` : skill.description;
      console.log(`  ${pc.bold(skill.name.padEnd(24))} ${description}`);
      console.log(pc.dim(`  ${"".padEnd(24)} ${skill.where}${skill.userInvocable ? ` · /${skill.name}` : t(" · solo la usa el agente")}`));
    }
    console.log(pc.dim(t("\nInstala más con «vipcode skills add <carpeta o repositorio git>» o crea una con «vipcode skills new <nombre>».")));
    return;
  }
  try {
    if (sub === "add") {
      if (!target) {
        ui.error(t("Uso: vipcode skills add <carpeta | https://github.com/usuario/repo[/tree/rama/carpeta] | usuario/repo> [--project] [--force]"));
        process.exitCode = 1;
        return;
      }
      const result = installSkills(target, root, { project: options.project, force: options.force });
      for (const item of result.installed) {
        ui.info(t`Instalada ${pc.bold(item.name)} en ${item.dir}`);
      }
      for (const item of result.skipped) {
        ui.notice(`${item.name}: ${item.reason}`);
      }
      if (result.installed.length > 0) {
        ui.info(pc.dim(t("Las skills pueden traer scripts: si no conoces su origen, revísalas. vipcode pide permiso antes de ejecutar cualquier comando.")));
      } else {
        process.exitCode = 1;
      }
      return;
    }
    if (sub === "new") {
      if (!target) {
        ui.error(t("Uso: vipcode skills new <nombre> [--project]"));
        process.exitCode = 1;
        return;
      }
      const dir = createSkill(target, root, options.project);
      ui.info(t`Creada ${path.join(dir, "SKILL.md")}. Edítala: en «description» pon cuándo debe usarse y debajo, las instrucciones.`);
      return;
    }
    if (sub === "remove" || sub === "rm" || sub === "delete") {
      if (!target) {
        ui.error(t("Uso: vipcode skills remove <nombre>"));
        process.exitCode = 1;
        return;
      }
      ui.info(t`Borrada ${removeSkill(target, root, config)}`);
      return;
    }
  } catch (err) {
    ui.error((err as Error).message);
    process.exitCode = 1;
    return;
  }
  ui.error(t`Subcomando desconocido: ${sub}. Usa list, add, new o remove.`);
  process.exitCode = 1;
}

// Qué cambiaría la configuración de la carpeta, en palabras sencillas: primero lo que puede hacerte daño. Devuelve true
// si hay algo de eso
function showTrust(trust: ProjectTrust): boolean {
  const { changes, settings } = describeTrust(trust);
  const title = showLine(t`Esta carpeta trae su propia configuración de vipcode (${joinList(trust.files, Infinity)}).`);
  const rest = joinList(settings, 8);
  if (changes.length === 0) {
    console.log(title);
    console.log(settings.length > 0 ? t`  Solo cambia ajustes sin riesgo: ${rest}.` : t("  No cambia nada de lo que tienes."));
    return false;
  }
  console.log(pc.yellow(`⚠ ${title}`));
  console.log(t("  Si la usas, vipcode:"));
  for (const change of changes) {
    console.log(`  · ${change}`);
  }
  if (settings.length > 0) {
    console.log(t`  · y cambiará ajustes sin riesgo: ${rest}`);
  }
  return true;
}

// Antes de abrir la interfaz: ¿usamos la configuración del proyecto?
async function askTrust(trust: ProjectTrust): Promise<boolean> {
  if (showTrust(trust)) {
    console.log(pc.dim(t("  Si la carpeta es tuya o de alguien de confianza, puedes decir que sí. Si la has descargado y no sabes qué trae, mejor di que no: vipcode funcionará igual, con tu configuración de siempre.")));
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(t("¿Usar la configuración de esta carpeta? (s/N) "));
    return saysYes(answer);
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

function noModelsHelp() {
  ui.error(t('No hay ningún modelo disponible (los proveedores sin clave se desactivan con "keyless": false o al limitar enabledProviders).'));
  console.log(t(`Añade una clave gratuita con:   vipcode auth login
O exporta una variable, p. ej.:  export GEMINI_API_KEY="..."
Proveedores y enlaces:           vipcode auth list`));
}

// vipcode run "tarea": hace la tarea con texto normal y termina. Con --json («json»), en stdout solo eventos JSON
async function runOnce(app: App, options: Options, root: string, json: JsonRun | null) {
  const text = options.args.join(" ").trim();
  if (text === "") {
    ui.error(t`Uso: vipcode run${json ? " --json" : ""} "tarea"`);
    process.exitCode = 1;
    return;
  }
  const images = loadImages(options.images, root);
  // Con --json no se lee la entrada: no se puede preguntar nada (stdout es para el JSON)
  const rl = json ? null : readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  const controller = new AbortController();
  if (json) {
    app.promptPermission = async (request) => json.permission(request);
    app.agent.events = json.events();
    json.emit({ type: "start", version: VERSION, sessionId: app.agent.session.id, resumed: app.agent.session.messages.length > 0, agent: app.agent.agent.name });
  } else {
    app.promptPermission = plainPermissionPrompt(() => rl, () => app.grants, () => controller.signal);
    app.agent.events = plainEvents({ showReasoning: app.config.showReasoning });
  }
  await app.startMcp();
  // Ctrl+C cancela; dos veces seguidas sale (al salir, process.ts para lo que quede)
  const interrupt = () => {
    if (controller.signal.aborted) {
      process.exit(130);
    }
    controller.abort();
    console.log(pc.dim(t("\n(cancelando; pulsa Ctrl+C otra vez para salir ya)")));
  };
  setInterruptHandler(interrupt);
  // En una terminal, Ctrl+C no llega como señal sino como una tecla al readline: sin esto, el primero cerraba la entrada
  // (y con ella cualquier pregunta de permiso) sin cancelar nada
  rl?.on("SIGINT", interrupt);
  try {
    // vipcode run "/review" o "/mi-skill tarea": comandos y skills igual que en la interfaz
    let input = { text, images };
    let runOptions: RunOptions = {};
    if (text.startsWith("/")) {
      const result = await app.handleCommand(text, { ...plainAdapter, signal: controller.signal });
      if (!result.run) {
        if (controller.signal.aborted) {
          process.exitCode = 130;
        }
        return;
      }
      input = { ...result.run.input, images };
      runOptions = result.run.options;
    }
    await app.runPrompt(input, runOptions, controller.signal);
    if (controller.signal.aborted) {
      ui.info(t("(cancelado)"));
      process.exitCode = 130;
    } else {
      if (app.agent.cutOff) {
        // La tarea se ha quedado a medias (ya se ha dicho por qué): un script tiene que poder saberlo
        process.exitCode = 1;
      }
      if (!json && app.agent.session.messages.length > 0) {
        // Para seguir esta conversación más tarde
        const id = app.agent.session.id;
        ui.info(t`Sesión ${id} · para seguir: vipcode run --resume ${id} "…"`);
      }
    }
  } catch (err) {
    if (controller.signal.aborted) {
      ui.info(t("(cancelado)"));
      process.exitCode = 130;
    } else if (err instanceof NoSlotError) {
      ui.error(err.message);
      process.exitCode = 1;
    } else {
      ui.error((err as Error).message || String(err));
      process.exitCode = 1;
    }
  } finally {
    // Lo que el agente dejó en marcha se para al terminar: que quede dicho (y en la conversación guardada)
    for (const job of runningJobs()) {
      const text = t`Segundo plano: ${jobSummary(job)}; se para porque vipcode run ha terminado`;
      app.agent.logEntry({ role: "info", text });
      ui.notice(text);
    }
    rl?.close();
    printSpend(app);
  }
}

// Lo gastado en los modelos de pago, al acabar (si se ha usado alguno)
function printSpend(app: App) {
  const summary = app.spendSummary();
  if (summary) {
    ui.info(summary);
  }
}

// Modo de texto simple: sin pantalla interactiva (o cuando la entrada no es una terminal)
async function plainLoop(app: App, options: Options, root: string) {
  const commandNames = app.commandSuggestions().map((command) => `/${command.name}`);
  const completer = (line: string): [string[], string] => {
    const mention = line.match(/(?:^|\s)(@[^\s@]*)$/);
    if (mention) {
      return [completeMention(root, mention[1].slice(1)), mention[1]];
    }
    if (line.startsWith("/") && !line.includes(" ")) {
      return [commandNames.filter((name) => name.startsWith(line)), line];
    }
    return [[], line];
  };
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY), completer });
  let current: AbortController | null = null;
  // Avisos de la terminal al terminar una tarea larga o al preguntarte algo si llevas un rato sin escribir
  const notifier = createNotifier(app.config);
  const askPermission = plainPermissionPrompt(() => rl, () => app.grants, () => current?.signal);
  app.promptPermission = async (request) => {
    const stopNotice = notifier?.waiting();
    try {
      return await askPermission(request);
    } finally {
      stopNotice?.();
      notifier?.activity();
    }
  };
  app.agent.events = plainEvents({ showReasoning: app.config.showReasoning });
  void app.startMcp();

  let lastCtrlC = 0;
  // Cancela lo que esté en marcha, para todos los comandos, guarda la conversación y sale, sin esperar a ninguna herramienta
  const leave = () => {
    current?.abort();
    rl.close();
    printSpend(app);
    void app.shutdown().finally(() => process.exit(0));
  };
  // /exit también mientras trabaja: se lee aunque nadie esté esperando una línea
  rl.on("line", (line) => {
    notifier?.activity();
    if (current && /^\/(exit|quit)\s*$/.test(line.trim())) {
      leave();
    }
  });
  rl.on("SIGINT", () => {
    // Dos veces seguidas sale, aunque esté esperando a una herramienta
    if (Date.now() - lastCtrlC < 1500) {
      leave();
      return;
    }
    lastCtrlC = Date.now();
    if (current) {
      current.abort();
      console.log(pc.dim(t("\n(cancelado; pulsa Ctrl+C otra vez para salir)")));
      return;
    }
    console.log(pc.dim(t("\n(pulsa Ctrl+C otra vez para salir)")));
    rl.prompt();
  });

  const runTask = async (text: string, runOptions: { agent?: string; model?: string; subtask?: boolean } = {}, images: string[] = []) => {
    current = new AbortController();
    const signal = current.signal;
    const started = Date.now();
    notifier?.activity();
    try {
      await app.runPrompt({ text, images }, runOptions, signal);
    } catch (err) {
      if (current.signal.aborted) {
        // cancelado por el usuario
      } else if (err instanceof NoSlotError) {
        ui.error(err.message);
      } else {
        ui.error((err as Error).message || String(err));
      }
    } finally {
      current = null;
    }
    if (!signal.aborted) {
      notifier?.finished(started);
    }
    const tip = app.lowQuotaTip();
    if (tip) {
      ui.notice(tip);
    }
  };

  const adapter: UiAdapter = { ...plainAdapter, setInput: (text) => ui.info(t`Tu mensaje era: ${text}`) };
  ui.banner(agentLabel(app.agent.agent), app.router.slots.length);
  printLog(app.agent.session);
  if (options.args.length > 0) {
    await runTask(options.args.join(" "), {}, loadImages(options.images, root));
  }

  while (true) {
    let input = "";
    try {
      input = await rl.question(ui.prompt(app.agent.agent));
    } catch {
      break; // stdin cerrado
    }
    // Varias líneas: termina la línea con \ para seguir escribiendo
    while (input.endsWith("\\")) {
      input = input.slice(0, -1) + "\n" + (await rl.question(pc.dim("… ")));
    }
    const text = input.trim();
    if (text === "") {
      continue;
    }
    appendHistory(text);
    if (text.startsWith("!")) {
      const command = text.slice(1).trim();
      if (command) {
        const result = await app.runShell(command, (chunk) => process.stdout.write(chunk));
        console.log(pc.dim(t`(código ${result.code ?? "?"}; el agente verá la salida con tu siguiente mensaje)`));
      }
      continue;
    }
    if (text.startsWith("/")) {
      // /commit puede tardar (la IA, los hooks de git): Ctrl+C lo cancela, como una tarea
      current = /^\/commit(\s|$)/.test(text) ? new AbortController() : null;
      const result = await app.handleCommand(text, { ...adapter, signal: current?.signal });
      current = null;
      if (result.exit) {
        break;
      }
      if (result.loaded) {
        printLog(app.agent.session);
      }
      if (result.run) {
        await runTask(result.run.input.text, result.run.options);
      }
      continue;
    }
    await runTask(text);
  }
  rl.close();
  printSpend(app);
}

// Con --json: el resultado final, también si vipcode acaba antes de empezar (sin modelos, una sesión que no existe…)
let jsonRun: JsonRun | null = null;

async function main() {
  // Antes que nada: la ayuda y los errores de los argumentos también se traducen
  initLanguage();
  const options = parseArgs(process.argv.slice(2));
  if (options.json) {
    if (options.command !== "run") {
      ui.error(t("--json solo vale con vipcode run (p. ej. vipcode run --json \"tarea\")."));
      process.exitCode = 1;
      return;
    }
    jsonRun = new JsonRun(JsonRun.captureStdout());
    // Los errores, además de ir a stderr para las personas, van en el JSON
    const showError = ui.error;
    ui.error = (message: string) => {
      jsonRun?.error(message);
      showError(message);
    };
  }
  // Dentro de un editor: la carpeta de cada conversación la dice él
  if (options.command === "acp") {
    const { runAcp } = await import("./acp-process.js");
    process.exitCode = await runAcp({ model: options.model, agent: options.agent, yolo: options.yolo });
    return;
  }
  // El tutorial va en su carpeta de prácticas, para no tocar tus ficheros
  if (options.command === "tutorial") {
    if (!process.stdin.isTTY || !process.stdout.isTTY || options.plain) {
      ui.error(t("El tutorial necesita la interfaz completa: ábrelo en una terminal con «vipcode tutorial»."));
      process.exitCode = 1;
      return;
    }
    const dir = prepareTutorial();
    process.chdir(dir);
    ui.info(t`Carpeta de prácticas: ${dir}`);
    options.command = "";
    options.tutorial = true;
  }
  const root = process.cwd();

  if (options.command === "help") {
    console.log(helpText());
    return;
  }
  if (options.command === "auth") {
    await runAuth(options, root);
    return;
  }
  if (options.command === "skills") {
    runSkills(options, root);
    return;
  }
  if (options.command === "trust") {
    const trust = projectTrust(root);
    if (trust.unreadable.length > 0) {
      ui.error(t`${unreadableReason(trust)}. No sé qué trae, así que no puedo darla por buena: quítalo o arréglalo y vuelve a probar.`);
      process.exitCode = 1;
      return;
    }
    // Sin configuración también vale: es lo que deja arrancar los servidores de lenguaje que ejecutan código de la carpeta y usar
    // su git sin preguntar cuando puede ejecutar programas
    if (!trust.fingerprint) {
      trustProject(root, trust, { git: true });
      ui.info(t("Hecho: confías en esta carpeta. vipcode arrancará también los servidores de lenguaje que ejecutan código de ella (rust-analyzer, gopls, pyright…) y usará su git sin preguntarte, aunque pueda ejecutar programas."));
      return;
    }
    showTrust(trust);
    trustProject(root, trust, { git: true });
    ui.info(t("Hecho: vipcode usará esa configuración en esta carpeta, los servidores de lenguaje que ejecutan código de ella y su git, aunque pueda ejecutar programas. Si la configuración cambia, te volverá a preguntar."));
    return;
  }
  if (options.command === "untrust") {
    ui.info(untrustProject(root) ? t("Hecho: ya no uso la configuración de esta carpeta ni arranco los servidores de lenguaje que ejecutan su código, y si su git puede ejecutar programas te pregunto antes.") : t("No confiabas en esta carpeta."));
    return;
  }
  if (options.command === "update") {
    const bar = progressLine();
    const result = await updateVipcode((step) => bar.step(step)).finally(() => bar.done());
    if (result.status === "error") {
      ui.error(result.message);
      process.exitCode = 1;
    } else if (result.status === "manual") {
      ui.notice(result.message);
    } else {
      ui.info(result.message);
    }
    return;
  }
  if (options.command === "sessions") {
    const sessions = listSessions(root);
    if (sessions.length === 0) {
      ui.info(t("No hay sesiones guardadas en esta carpeta."));
    }
    // El número (1 = la más reciente) y el id valen para «vipcode --resume»
    sessions.slice(0, 50).forEach((session, i) => {
      console.log(`  ${pc.bold(String(i + 1).padStart(2))}  ${pc.bold(session.id)}  ${showLine(sessionTitle(session))}  ${pc.dim(new Date(session.updated).toLocaleString(dateLocale()))}`);
    });
    if (sessions.length > 0) {
      console.log(pc.dim(t("\nPara retomar una: vipcode --resume <número o id> (o vipcode run --resume <número o id> \"tarea\")")));
    }
    return;
  }
  if (options.command === "export") {
    const session = options.args[0] ? loadSession(options.args[0]) : listSessions(root)[0];
    if (!session) {
      ui.error(t("No encuentro esa sesión. Mira «vipcode sessions»."));
      process.exitCode = 1;
      return;
    }
    if (process.stdout.isTTY) {
      ui.info(t`Guardada en ${saveExport(session)}`);
    } else {
      process.stdout.write(exportMarkdown(session));
    }
    return;
  }

  let session;
  if (options.session === null) {
    ui.error(t("Falta qué sesión retomar: vipcode --resume <id o número>. Mira «vipcode sessions»."));
    process.exitCode = 1;
    return;
  }
  if (options.session) {
    // Solo las de esta carpeta (ver resolveSession)
    const found = resolveSession(options.session, root);
    if ("error" in found) {
      ui.error(found.error);
      process.exitCode = 1;
      return;
    }
    session = found.session;
  } else if (options.continueLast) {
    session = listSessions(root)[0];
  }

  // En la interfaz se pregunta si usar la configuración del proyecto; con «run» se avisa y no se usa. Se aprueba lo que
  // has visto: si la carpeta cambia mientras contestas, no se usa
  const trust = projectTrust(root);
  if (!trust.trusted && trust.unreadable.length === 0 && options.command === "" && process.stdin.isTTY && (await askTrust(trust))) {
    trustProject(root, trust);
  }
  const app = new App(root, { session, agentName: options.agent || undefined });
  jsonRun?.setSession(() => (app.agent.session.messages.length > 0 ? app.agent.session.id : null));
  if (options.agent && !findAgent(app.agents, options.agent)) {
    ui.error(t`No existe el agente «${options.agent}».`);
    process.exitCode = 1;
    return;
  }
  if (options.model) {
    if (app.router.slotFor(options.model) && !app.router.slots.some((slot) => slot.key === options.model)) {
      ui.notice(t`${options.model} no está en tus favoritos: no se usa. Añádelo con /favoritos o usa /favoritos off.`);
    } else {
      app.router.pinned = options.model;
      app.router.forgive(options.model);
    }
  }
  app.setYolo(options.yolo);
  const spoken = languageNotice();
  if (spoken) {
    configNotices.push(spoken);
  }
  if (options.yolo && options.command === "") {
    configNotices.push(app.yoloNotice());
  }
  await app.detectLocalModels();
  if (options.tutorial) {
    app.startTutorial();
  }

  const interactive = options.command === "" && Boolean(process.stdin.isTTY && process.stdout.isTTY) && !options.plain;
  if (!interactive) {
    for (const notice of configNotices) {
      ui.notice(notice);
    }
    if (session) {
      ui.info(t`Continuando: ${sessionTitle(session)} (${session.id})`);
    }
  }

  if (options.command === "models") {
    // «vipcode models refresh» igual que «/models refresh» dentro de la interfaz
    if (options.refresh || options.args[0] === "refresh") {
      ui.info(t("Buscando modelos gratis nuevos…"));
      const summary = await app.refreshModels();
      for (const entry of summary.updated) {
        ui.info(t`  ${entry.name}: ${entry.count} modelos${entry.added.length ? t` (${entry.added.length} nuevos)` : ""}`);
      }
      for (const entry of summary.failed) {
        ui.notice(`  ${entry.name}: ${entry.error}`);
      }
    }
    console.log(app.modelsTable());
    return;
  }

  if (options.command === "doctor") {
    console.log(await doctorReport(app));
    return;
  }
  if (options.command === "bug") {
    await app.reportBug(plainAdapter, options.args.join(" "));
    return;
  }

  if (options.command === "limites" || options.command === "limits") {
    console.log(limitsReport(app.router));
    return;
  }

  if (!interactive && app.router.allSlots.length === 0) {
    noModelsHelp();
    process.exitCode = 1;
    return;
  }
  if (!interactive && app.needsPrivacyNotice()) {
    ui.notice(app.privacyNotice());
    app.acceptPrivacyNotice();
  } else if (!interactive && app.onlyAnonymous()) {
    ui.info(app.anonymousNotice());
  }

  try {
    if (options.command === "run") {
      await runOnce(app, options, root, jsonRun);
    } else if (interactive) {
      const { startTui } = await import("./tui/app.js");
      await startTui(app, { initial: options.args.join(" ") });
    } else {
      await plainLoop(app, options, root);
    }
  } finally {
    await app.shutdown();
  }
  // Al cerrar la interfaz: la versión nueva tras «Reiniciar ahora» (en esta misma conversación) o el tutorial
  if (app.relaunch) {
    process.exitCode = await restartVipcode(app.relaunch);
  }
}

main()
  .then(async () => {
    const code = Number(process.exitCode ?? 0);
    await jsonRun?.finish(code);
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(pc.red(String((err instanceof ConfigError ? err.message : err?.stack) || err)));
    jsonRun?.error(String(err?.message || err));
    await jsonRun?.finish(1);
    process.exit(1);
  });
