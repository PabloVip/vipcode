// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ContextSummary } from "./context.js";
import { locale, msg, t } from "./i18n.js";
import { toolLabel } from "./labels.js";
import { EXPORTS_DIR, HISTORY_PATH, SESSIONS_DIR, ensureHomeDir, writeFileAtomic } from "./paths.js";
import { describeCall } from "./tools.js";
import type { Todo } from "./tools-base.js";

// Un mensaje tuyo y todo lo que hizo el agente después (para /undo y /redo)
export interface Turn {
  // Mensajes que había antes de este turno
  messageIndex: number;
  // Instantáneas de los ficheros antes y después (null si no hay git)
  before: string | null;
  after: string | null;
  // Cambia cada vez que se resume la conversación
  epoch: number;
  userText: string;
}

// Lo que fue pasando en la conversación tal como lo viste. A diferencia de los mensajes que recibe el modelo,
// no se resume nunca: con esto se enseña la conversación al volver a ella y se escribe el .md
export interface LogEntry {
  role: "user" | "assistant" | "tool" | "info";
  text: string;
  time: number;
  // assistant: modelo que contestó
  model?: string;
  // tool: herramienta, resumen de la llamada, si falló y el diff que enseñó
  tool?: { name: string; summary: string; isError: boolean; display?: string; stats?: { added: number; removed: number } };
  // user: imágenes que adjuntaste
  images?: number;
}

// Lo que ha ido pasando en una conversación, para /usage y /bug. Solo cuentas: nunca lo que se ha dicho, ni ficheros ni
// comandos. Los modelos de tus proveedores propios y las herramientas de MCP van sin nombre (pueden decir algo de ti)
export interface SessionStats {
  // Peticiones al modelo, cuántas ha contestado cada uno y cuántas veces ha cambiado a mitad de una tarea
  steps: number;
  models: Record<string, number>;
  switches: number;
  // Qué modelo ha hecho cada tipo de trabajo (main, subagent, summary) y cuántas veces; los resúmenes no cuentan en «steps»
  work?: Record<string, Record<string, number>>;
  // Llamadas y errores de cada herramienta
  tools: Record<string, number>;
  toolErrors: Record<string, number>;
  // Avisos de atasco, veces que vipcode ha parado por eso, respuestas que se quedaban en «Voy a…» y código sin comprobar
  stuck: number;
  stopped: number;
  announced: number;
  unchecked: number;
}

export function newStats(): SessionStats {
  return { steps: 0, models: {}, switches: 0, work: {}, tools: {}, toolErrors: {}, stuck: 0, stopped: 0, announced: 0, unchecked: 0 };
}

const WORK_NAMES: Record<string, string> = { main: msg("principal"), subagent: msg("subagentes"), summary: msg("resúmenes") };

// Las cuentas en texto (vacío si todavía no ha pasado nada)
export function statsReport(stats: SessionStats | undefined): string[] {
  if (!stats || stats.steps === 0) {
    return [];
  }
  const byCount = (table: Record<string, number>) => Object.entries(table).sort((a, b) => b[1] - a[1]);
  const models = byCount(stats.models);
  const tools = byCount(stats.tools);
  const lines = [t`Esta conversación: ${stats.steps} peticiones al modelo y ${stats.switches} cambios de modelo a mitad de una tarea`];
  lines.push(t`Modelos: ${models.slice(0, 8).map(([name, count]) => `${name} (${count})`).join(", ")}${models.length > 8 ? t` y ${models.length - 8} más` : ""}`);
  // Por trabajo: así se ve si los resúmenes y los subagentes han ido a otros modelos que el trabajo principal
  const work = stats.work && typeof stats.work === "object" ? stats.work : {};
  const kinds = Object.entries(WORK_NAMES)
    .map(([kind, name]) => {
      const table = work[kind];
      const done = table && typeof table === "object" ? byCount(table).filter(([, count]) => typeof count === "number") : [];
      return done.length > 0 ? `${t(name)}: ${done.slice(0, 3).map(([model, count]) => `${model} (${count})`).join(", ")}${done.length > 3 ? t` y ${done.length - 3} más` : ""}` : "";
    })
    .filter(Boolean);
  if (kinds.length > 0) {
    lines.push(t`Por trabajo: ${kinds.join(" · ")}`);
  }
  if (tools.length > 0) {
    const errors = (name: string) => (stats.toolErrors[name] ? t`, ${stats.toolErrors[name]} con error` : "");
    lines.push(t`Herramientas: ${tools.map(([name, count]) => `${name} ${count}${errors(name)}`).join(" · ")}`);
  }
  lines.push(t`Atascos: ${stats.stuck} · paradas por atasco: ${stats.stopped} · anuncios sin hacerlo: ${stats.announced} · código sin comprobar: ${stats.unchecked}`);
  return lines;
}

export interface Session {
  id: string;
  title: string;
  cwd: string;
  created: number;
  updated: number;
  messages: ChatCompletionMessageParam[];
  todos: Todo[];
  turns: Turn[];
  redo: { turn: Turn; messages: ChatCompletionMessageParam[] }[];
  epoch: number;
  usage: { prompt: number; completion: number };
  agent?: string;
  log: LogEntry[];
  // Resumen de los primeros mensajes para los modelos en los que la conversación no cabe entera (src/context.ts). Los
  // mensajes siguen enteros en «messages»
  summary?: ContextSummary;
  stats?: SessionStats;
}

// Se guarda en español y se traduce al enseñarla
const UNTITLED = msg("(sin título)");

export function sessionTitle(session: Pick<Session, "title">): string {
  return session.title === UNTITLED ? t(UNTITLED) : session.title;
}

export function newSession(cwd: string): Session {
  const now = new Date();
  // id legible y ordenable: 20261029-174512-k3x
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14).replace(/(\d{8})(\d{6})/, "$1-$2");
  const suffix = Math.random().toString(36).slice(2, 5);
  return {
    id: `${stamp}-${suffix}`,
    title: UNTITLED,
    cwd,
    created: Date.now(),
    updated: Date.now(),
    messages: [],
    todos: [],
    turns: [],
    redo: [],
    epoch: 0,
    usage: { prompt: 0, completion: 0 },
    log: [],
  };
}

function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part: any) => {
        if (part.type === "text") {
          return part.text;
        }
        if (part.type === "image_url") {
          return t("[imagen]");
        }
        return "";
      })
      .join("\n");
  }
  return "";
}

// Lo que escribiste, sin los ficheros adjuntos con @ ni las notas que añade vipcode
function userText(text: string): string {
  let clean = text;
  const attached = clean.indexOf("\n\nFicheros adjuntos con @");
  if (attached >= 0) {
    const names = [...clean.slice(attached).matchAll(/<(?:fichero|carpeta) ruta="([^"]+)">/g)].map((match) => match[1]);
    clean = t`${clean.slice(0, attached)}\n\n_Adjuntos: ${names.join(", ")}_`;
  }
  return clean.replace(/^\((?:Nota|El usuario ha ejecutado)[\s\S]*?\)\n\n/, "").replace(/^\[Mensaje nuevo del usuario mientras trabajabas\] /, "");
}

// Las sesiones de antes no tenían historial: se saca de los mensajes que quedan. Son todas de cuando vipcode solo hablaba
// español, así que lo que puso él se reconoce con el texto a mano
function logFromMessages(messages: ChatCompletionMessageParam[], time: number): LogEntry[] {
  const log: LogEntry[] = [];
  const results = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "tool") {
      results.set(String((message as any).tool_call_id), contentText(message.content));
    }
  }
  for (const message of messages) {
    if (message.role === "user") {
      const text = contentText(message.content);
      if (/^(Continúa con la tarea pendiente\.|Has hecho la misma llamada|Has repetido la misma llamada|Imágenes devueltas por las herramientas:)/.test(text)) {
        continue;
      }
      if (text.startsWith("Resumen de la conversación anterior:")) {
        log.push({ role: "info", text: t("Conversación resumida para ahorrar contexto (lo anterior al resumen ya no se guardaba entonces)."), time });
        continue;
      }
      log.push({ role: "user", text: userText(text), time });
    } else if (message.role === "assistant") {
      const text = contentText(message.content);
      if (text.trim() !== "" && text !== "Entendido, sigo desde aquí.") {
        log.push({ role: "assistant", text, time });
      }
      for (const call of ((message as any).tool_calls || []) as any[]) {
        const name = String(call.function?.name || "");
        const output = results.get(String(call.id)) || "";
        log.push({ role: "tool", text: output.slice(0, 4000), time, tool: { name, summary: describeCall(name, call.function?.arguments || ""), isError: output.startsWith("Error") } });
      }
    }
  }
  return log;
}

// Las sesiones de la versión anterior no tenían todos los campos
function normalize(data: Partial<Session>): Session {
  const messages = Array.isArray(data.messages) ? data.messages : [];
  return {
    id: String(data.id),
    title: data.title || UNTITLED,
    cwd: data.cwd || "",
    created: data.created || data.updated || Date.now(),
    updated: data.updated || Date.now(),
    messages,
    todos: Array.isArray(data.todos) ? data.todos : [],
    turns: Array.isArray(data.turns) ? data.turns : [],
    redo: Array.isArray(data.redo) ? data.redo : [],
    epoch: data.epoch || 0,
    usage: data.usage || { prompt: 0, completion: 0 },
    agent: data.agent,
    log: Array.isArray(data.log) ? data.log : logFromMessages(messages, data.updated || Date.now()),
    summary: data.summary && typeof data.summary.text === "string" && typeof data.summary.hash === "string" ? data.summary : undefined,
    stats: data.stats && typeof data.stats.steps === "number" ? { ...newStats(), ...data.stats } : undefined,
  };
}

function firstUserText(session: Session): string {
  // Lo que escribiste (por ejemplo «/review»), mejor que el mensaje ya expandido
  const logged = session.log.find((entry) => entry.role === "user");
  if (logged) {
    return logged.text;
  }
  const first = session.messages.find((m) => m.role === "user");
  if (!first) {
    return "";
  }
  if (typeof first.content === "string") {
    return first.content;
  }
  if (Array.isArray(first.content)) {
    const part = first.content.find((p: any) => p.type === "text") as any;
    return part?.text || "";
  }
  return "";
}

export function saveSession(session: Session) {
  if (session.messages.length === 0) {
    return;
  }
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  session.updated = Date.now();
  if (session.title === UNTITLED) {
    // Sin los ficheros adjuntos con @
    const text = firstUserText(session).split("\n\nFicheros adjuntos con @")[0];
    if (text) {
      session.title = text.replace(/\s+/g, " ").trim().slice(0, 60);
    }
  }
  // De golpe: si vipcode se cierra a mitad de guardar, la conversación de antes sigue entera
  writeFileAtomic(path.join(SESSIONS_DIR, `${session.id}.json`), JSON.stringify(session));
  // Y la conversación entera en Markdown, para leerla cuando quieras
  try {
    writeFileAtomic(sessionMarkdownPath(session), exportMarkdown(session));
  } catch {
    // no es grave: lo importante es el .json
  }
}

export function sessionMarkdownPath(session: Session): string {
  return path.join(SESSIONS_DIR, `${session.id}.md`);
}

export function listSessions(cwd?: string): Session[] {
  if (!fs.existsSync(SESSIONS_DIR)) {
    return [];
  }
  const sessions: Session[] = [];
  for (const file of fs.readdirSync(SESSIONS_DIR)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    try {
      const data = normalize(JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, file), "utf8")));
      if (!cwd || data.cwd === cwd) {
        sessions.push(data);
      }
      // Las conversaciones de antes de que existiera el .md también lo tienen
      if (data.log.length > 0 && !fs.existsSync(sessionMarkdownPath(data))) {
        fs.writeFileSync(sessionMarkdownPath(data), exportMarkdown(data));
      }
    } catch {
      // sesión corrupta: la ignoramos
    }
  }
  sessions.sort((a, b) => b.updated - a.updated);
  return sessions;
}

// Los ids son como 20261029-174512-k3x: sin barras ni nada que pueda salir de la carpeta de las sesiones
function validId(id: string): boolean {
  return /^[\w.-]+$/.test(id) && !/^\.+$/.test(id);
}

export function loadSession(id: string): Session | null {
  if (!validId(id)) {
    return null;
  }
  try {
    return normalize(JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, `${id}.json`), "utf8")));
  } catch {
    return null;
  }
}

// La sesión de «vipcode --resume»: por su id o por su número en la lista de /sessions y «vipcode sessions» (1 = la más
// reciente). Solo las de esta carpeta: una conversación de otra trae lo que se hizo allí (rutas, órdenes a medias, las
// instantáneas de /undo de otro repositorio y lo que leyó de ese proyecto), y seguirla aquí haría esas cosas en el sitio
// equivocado. Para retomarla hay que ir a su carpeta
export function resolveSession(ref: string, cwd: string): { session: Session } | { error: string } {
  const wanted = ref.trim();
  if (/^\d+$/.test(wanted)) {
    const session = listSessions(cwd)[Number(wanted) - 1];
    return session ? { session } : { error: t`No hay ninguna sesión con el número ${wanted} en esta carpeta. Mira «vipcode sessions».` };
  }
  const session = wanted ? loadSession(wanted) : null;
  if (!session) {
    return { error: t`No existe la sesión «${wanted}». Mira «vipcode sessions».` };
  }
  if (session.cwd !== cwd) {
    return { error: t`La sesión ${session.id} es de otra carpeta (${session.cwd || "desconocida"}): solo se retoman las de la carpeta en la que estás. Para seguirla, ve a su carpeta y abre vipcode allí.` };
  }
  return { session };
}

export function deleteSession(id: string): boolean {
  const file = path.join(SESSIONS_DIR, `${id}.json`);
  if (!fs.existsSync(file)) {
    return false;
  }
  fs.rmSync(file);
  fs.rmSync(path.join(SESSIONS_DIR, `${id}.md`), { force: true });
  return true;
}

// Un bloque de código que no se rompe aunque el texto lleve ```
function fence(text: string, lang = ""): string[] {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const ticks = "`".repeat(longest + 1);
  return [`${ticks}${lang}`, text, ticks];
}

// En el idioma de vipcode aunque el sistema no diga el idioma: 29/10/2026, 20:06:06
function when(time: number): string {
  return new Date(time).toLocaleString(locale());
}

// La conversación entera en Markdown (sale del historial, que no se resume nunca)
export function exportMarkdown(session: Session): string {
  const lines: string[] = [
    `# ${sessionTitle(session)}`,
    "",
    t`- Carpeta: \`${session.cwd}\``,
    t`- Empezada: ${when(session.created)} · Última actividad: ${when(session.updated)}`,
    t`- Tokens: ${session.usage.prompt} de entrada, ${session.usage.completion} de salida`,
    "",
    "---",
    "",
  ];
  for (const entry of session.log) {
    if (entry.role === "user") {
      const images = entry.images ? (entry.images > 1 ? t` · ${entry.images} imágenes` : t` · ${entry.images} imagen`) : "";
      lines.push(t`### Tú · ${when(entry.time)}${images}`, "", entry.text, "");
    } else if (entry.role === "assistant") {
      lines.push(`### vipcode${entry.model ? ` · ${entry.model}` : ""}`, "", entry.text, "");
    } else if (entry.role === "tool" && entry.tool) {
      const summary = entry.tool.summary ? ` \`${entry.tool.summary.replace(/`/g, "'")}\`` : "";
      lines.push(`- **${toolLabel(entry.tool.name)}**${summary}${entry.tool.isError ? t(" — ✗ falló") : ""}`);
      if (entry.tool.display) {
        lines.push("", ...fence(entry.tool.display, "diff"), "");
      } else if (entry.tool.isError || entry.tool.name === "bash") {
        const output = entry.text.split("\n").slice(0, 15).join("\n");
        if (output.trim() !== "") {
          lines.push("", ...fence(output), "");
        }
      }
    } else if (entry.role === "info") {
      lines.push("", `_${entry.text}_`, "");
    }
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

export function saveExport(session: Session): string {
  fs.mkdirSync(EXPORTS_DIR, { recursive: true });
  const file = path.join(EXPORTS_DIR, `${session.id}.md`);
  fs.writeFileSync(file, exportMarkdown(session));
  return file;
}

// Historial de lo que escribes (flechas arriba/abajo), compartido entre sesiones
export function loadHistory(): string[] {
  try {
    return fs
      .readFileSync(HISTORY_PATH, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        try {
          return String(JSON.parse(line));
        } catch {
          return line;
        }
      })
      .slice(-500);
  } catch {
    return [];
  }
}

export function appendHistory(text: string) {
  if (text.trim() === "") {
    return;
  }
  try {
    ensureHomeDir();
    fs.appendFileSync(HISTORY_PATH, `${JSON.stringify(text)}\n`);
    // De vez en cuando lo recortamos para que no crezca sin fin
    const stat = fs.statSync(HISTORY_PATH);
    if (stat.size > 512 * 1024) {
      const lines = fs.readFileSync(HISTORY_PATH, "utf8").split("\n").filter(Boolean).slice(-1000);
      fs.writeFileSync(HISTORY_PATH, `${lines.join("\n")}\n`);
    }
  } catch {
    // no es grave
  }
}
