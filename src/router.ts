// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { CLAUDE_CONTENT, ClaudeRefusal, type ClaudeOptions, askClaude, claudeClient, claudeProblem } from "./anthropic.js";
import { readAuth, resolveCredentials } from "./auth.js";
import { addSpend, capValue, formatUSD, isPaid, priceFor, readSpend, totalCost } from "./cost.js";
import type { Config, ModelConfig, ProviderConfig } from "./config.js";
import { debugLog } from "./debug.js";
import { quotaFor } from "./limits.js";
import { wildcardMatch } from "./match.js";
import { STATE_PATH, writeFileAtomic } from "./paths.js";
import { faultPause, limitName, limitPause, MAX_PAUSE_MS, parseDuration, retryFromHeaders, retryFromMessage, waitText, whenText } from "./pauses.js";
import type { Ranking } from "./ranking.js";
import { PROBLEMS_MAX_AGE_MS, problemModels, retiredModels } from "./remote-catalog.js";
import { couldBeTextCall, parseTextCalls } from "./textcalls.js";

// Una combinación proveedor + modelo
export interface Slot {
  key: string; // "proveedor/modelo"
  provider: ProviderConfig;
  model: ModelConfig;
  client: OpenAI;
  // Proveedores con la API propia de Anthropic (api: "anthropic"): se les habla con su SDK en vez del de OpenAI
  claude?: Anthropic;
  // Nota de 0 a 100 según LLM Stats (null si no hay datos) y el modelo de LLM Stats con el que se ha emparejado
  score: number | null;
  ratedAs: string | null;
  // Proveedor de internet usado sin clave
  anonymous: boolean;
}

// Para qué es cada petición: el trabajo principal, el de un subagente (la herramienta task) o un resumen de la
// conversación. Los nombres son los de "models" en la configuración
export type WorkKind = "main" | "subagent" | "summary";

export interface ChatRequest {
  messages: ChatCompletionMessageParam[];
  tools?: ChatCompletionTool[];
  temperature?: number;
  // Modelo o patrón preferido para esta petición (por ejemplo el del agente)
  prefer?: string;
  // El modelo que contestó el paso anterior de esta misma tarea y una nota de relevo: si contesta otro, la nota se añade
  // al prompt de sistema para que siga lo que ya estaba decidido (nombres, enfoque, ficheros tocados)
  previousSlot?: string;
  handoff?: string;
  // Si el modelo del paso anterior se queda sin cupo un rato corto (como mucho esto), se le espera en vez de cambiar de
  // modelo a mitad de tarea (una vez por petición)
  stickyWaitMs?: number;
  // Para qué es (si no se dice, el trabajo principal): los resúmenes y los subagentes dejan los mejores modelos para el
  // trabajo principal
  work?: WorkKind;
  // Modelo o patrón fijado para este trabajo en "models" de tu configuración: va el primero, también antes que el de
  // /model, y se usa aunque no esté entre tus favoritos. Si está agotado o en pausa, se sigue con la rotación
  fixed?: string;
}

export interface ChatHandlers {
  onText?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onNotice?: (text: string) => void;
  // Justo antes de preguntar a cada modelo
  onAttempt?: (slot: string) => void;
}

export interface Usage {
  prompt: number;
  completion: number;
  // Solo la API de Anthropic: la entrada sin caché, la escrita en la caché (5 minutos y 1 hora) y la leída de ella, y el
  // modelo que contestó de verdad (con el relevo del servidor puede ser otro Claude). Sirve para calcular el coste
  input?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  cacheRead?: number;
  model?: string;
}

// Lo gastado en un modelo de pago en esta sesión. cost es null si no se sabe su precio
export interface SpendRow {
  key: string;
  requests: number;
  cost: number | null;
}

// Cómo va el gasto en los modelos de pago: el de esta sesión (desde que abriste vipcode, con subagentes y resúmenes), el de
// hoy (todas las ventanas) y los topes de tu configuración (0 = sin tope)
export interface SpendStatus {
  session: number;
  today: number;
  maxCost: number;
  maxCostPerDay: number;
  // Se ha llegado a un tope: qué tope es («en esta sesión», «hoy») o null
  reached: string | null;
  // Se está cerca (80 % o más) de alguno
  near: boolean;
  // Se ha usado algún modelo de pago en esta sesión
  used: boolean;
  rows: SpendRow[];
}

export interface ChatResult {
  // anthropic_content: lo que contestó Claude tal cual, para devolvérselo en el paso siguiente (los demás no lo ven)
  message: { role: "assistant"; content: string | null; tool_calls?: ChatCompletionMessageToolCall[]; anthropic_content?: unknown[] };
  slot: Slot;
  // Tokens que dice el proveedor (null si no lo dice)
  usage: Usage | null;
  // La respuesta se ha cortado por el límite de tokens de salida del modelo. Las llamadas a herramientas de una respuesta
  // cortada no vienen en «message» (sus argumentos pueden estar a medias aunque parezcan válidos): «calls» dice cuáles eran
  truncated?: Truncated;
}

export interface Truncated {
  calls: string[];
}

// finish_reason de la API compatible con OpenAI cuando el modelo se queda sin tokens de salida («max_tokens» lo usa algún
// proveedor en vez de «length»)
export function cutByLength(reason: unknown): boolean {
  return reason === "length" || reason === "max_tokens";
}

type ErrorKind = "rate" | "daily" | "context" | "unsupported" | "auth" | "server" | "params" | "other";

interface Classified {
  kind: ErrorKind;
  retryAfterMs: number;
  detail: string;
  // El proveedor no responde (no empieza a contestar, no hay conexión, su pasarela se rinde): no es algo de este modelo
  // en concreto, y si les pasa a dos modelos suyos se pausa entero
  stall?: boolean;
}

export interface SlotRow {
  // Está en tu lista de favoritos
  favorite: boolean;
  key: string;
  label: string;
  status: string;
  available: boolean;
  context: number;
  vision: boolean;
  score: number | null;
}

// Lo que dice un proveedor sobre un límite en las cabeceras x-ratelimit-* de su respuesta
export interface LimitWindow {
  limit: number | null;
  remaining: number;
  // Cuándo se recupera (null si no lo dice)
  resetAt: number | null;
  period: "day" | "hour" | "minute" | null;
}

export interface LimitSnapshot {
  at: number;
  requests?: LimitWindow;
  tokens?: LimitWindow;
}

// Peticiones y tokens de un día (UTC) por proveedor y por modelo
export interface UsageDay {
  day: string;
  providers: Record<string, { requests: number; tokens: number; models: Record<string, number> }>;
}

export class NoSlotError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000;
// Si dos modelos distintos de un proveedor no responden en este tiempo, se pausa el proveedor entero, y tanto como esto
const STALL_WINDOW_MS = 10 * 60 * 1000;
const PROVIDER_PAUSE_MS = 5 * 60 * 1000;
// Si el proveedor deja de mandar datos este tiempo cuando ya está contestando, cortamos y probamos otro
const IDLE_MS = 120000;
// Lo que tarda cada modelo en empezar a contestar se recuerda unas horas (luego se le da otra oportunidad)
const SPEED_TTL_MS = 6 * 60 * 60 * 1000;
// Un modelo que se ha atascado va detrás de los demás unas horas (luego se le da otra oportunidad)
const STUCK_TTL_MS = 3 * 60 * 60 * 1000;
// Lo que se recuerda que un modelo falla una y otra vez, y que un proveedor dice que tarda mucho en volver
const FAULT_TTL_MS = 6 * 60 * 60 * 1000;
const LONG_LIMIT_TTL_MS = 2 * DAY_MS;
// Lo que se deja para el trabajo principal: los resúmenes se saltan la mitad mejor de los modelos libres y los
// subagentes, la cuarta parte (si no queda otro, también los usan)
const RESERVED_SHARE: Record<WorkKind, number> = { main: 0, subagent: 0.25, summary: 0.5 };
// Poco cupo: le quedan menos peticiones que esto hoy o esta hora. No se gasta en resúmenes ni en subagentes
const SCARCE_QUOTA = 100;
// Rápido: suele empezar a contestar en menos de esto. Los resúmenes prefieren los rápidos
const FAST_START_MS = 8000;

// Lo que se espera a que empiece a contestar: lo del config y 1 s más por cada 2.000 tokens que tiene que leer más allá
// de los primeros 2.000 (el prompt de sistema, que va siempre), sin pasar del máximo de siempre
export function firstResponseMs(base: number, tokens: number): number {
  return Math.min(IDLE_MS, base + Math.round(Math.max(0, tokens - 2000) / 2000) * 1000);
}

function duration(ms: number): string {
  return ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`;
}

// Qué se dice de una pausa, si lo que dice el proveedor que tarda es más de lo que se le va a dejar
function pauseText(says: number, pause: number): string {
  return pause < says ? `dice que vuelve en ${waitText(says)}; lo vuelvo a probar en ${waitText(pause)}` : `pausa ${waitText(pause)}`;
}

// Estimación rápida de tokens (unos 3,6 caracteres por token; cada imagen cuenta como ~1.200)
export function estimateTokens(value: unknown): number {
  let chars = 0;
  let images = 0;
  const walk = (item: unknown) => {
    if (typeof item === "string") {
      if (item.startsWith("data:image/")) {
        images++;
      } else {
        chars += item.length;
      }
    } else if (Array.isArray(item)) {
      for (const child of item) {
        walk(child);
      }
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) {
        chars += key.length + 3;
        walk(child);
      }
    } else if (item !== undefined && item !== null) {
      chars += String(item).length;
    }
  };
  walk(value);
  return Math.ceil(chars / 3.6) + images * 1200;
}

// Si un modelo es el de un nombre o patrón como los de /model ("proveedor/modelo", "groq/*")
export function matchesModel(pattern: string, key: string): boolean {
  return key === pattern || wildcardMatch(pattern, key);
}

export function hasImages(messages: ChatCompletionMessageParam[]): boolean {
  return messages.some((message) => Array.isArray(message.content) && message.content.some((part: any) => part?.type === "image_url"));
}

// Cambia las imágenes por un aviso de texto para los modelos que no ven
export function stripImages(messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) {
      return message;
    }
    const parts = message.content.map((part: any) => {
      if (part?.type === "image_url") {
        return { type: "text", text: "[imagen omitida: este modelo no acepta imágenes]" };
      }
      return part;
    });
    return { ...message, content: parts } as ChatCompletionMessageParam;
  });
}

// Id corto y alfanumérico: Mistral exige 9 caracteres y el resto acepta cualquier cosa
function shortId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let id = "";
  for (let i = 0; i < 9; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

function nextUtcMidnight(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 1);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    }
  });
}

function isAbort(err: unknown, signal?: AbortSignal): boolean {
  if (signal && signal.aborted) {
    return true;
  }
  const name = (err as Error)?.name || "";
  return name === "AbortError" || name === "APIUserAbortError";
}

// Decide qué hacer con un error del proveedor
function classify(err: unknown): Classified {
  let message = String((err as Error)?.message || err);
  // Lo que se enseña: el mensaje tal cual (el de abajo lleva además el cuerpo del error, para reconocerlo)
  const original = message;
  let status = 0;
  let retryAfterMs = 0;

  const claude = claudeProblem(err);
  if (claude) {
    return claude;
  }
  // Tarda demasiado en empezar a contestar: un rato en pausa, para no volver a esperarle enseguida
  if (message.startsWith("no ha empezado a contestar")) {
    return { kind: "server", retryAfterMs: 5 * 60000, detail: message, stall: true };
  }
  if (err instanceof OpenAI.APIConnectionError || err instanceof Anthropic.APIConnectionError) {
    return { kind: "server", retryAfterMs: 30000, detail: "sin conexión", stall: true };
  }
  if (err instanceof OpenAI.APIError || err instanceof Anthropic.APIError) {
    status = err.status || 0;
    retryAfterMs = retryFromHeaders(err.headers);
    if (err.error) {
      message += ` ${JSON.stringify(err.error)}`;
    }
  }
  if (!retryAfterMs) {
    retryAfterMs = retryFromMessage(message);
  }

  const lower = message.toLowerCase();
  const compact = lower.replace(/\s+/g, "");

  if (status >= 400 && status < 500 && /stream_options|include_usage/.test(lower)) {
    return { kind: "params", retryAfterMs: 0, detail: "no acepta stream_options" };
  }
  if (
    status === 401 ||
    /api key not valid|invalid api key|incorrect api key|invalid_api_key|api_key_invalid|invalid authentication|authentication failed|missing or invalid api key/.test(lower)
  ) {
    return { kind: "auth", retryAfterMs: 0, detail: "clave inválida o sin permiso" };
  }
  if (status === 403) {
    if (/model|region|not available|access to/.test(lower)) {
      return { kind: "unsupported", retryAfterMs: DAY_MS, detail: "sin acceso a este modelo" };
    }
    return { kind: "auth", retryAfterMs: 0, detail: "clave inválida o sin permiso" };
  }
  if (status === 402 || /insufficient (credits|balance|quota)|credit balance|payment required/.test(lower)) {
    return { kind: "daily", retryAfterMs, detail: "sin créditos" };
  }
  if (status === 429 || /rate.?limit|too many requests|quota exceeded|resource_exhausted|resource exhausted/.test(lower)) {
    if (/limit:\s*0\b|"limit":\s*0\b|limit 0\b/.test(lower)) {
      return { kind: "unsupported", retryAfterMs: 7 * DAY_MS, detail: "no incluido en el plan gratis" };
    }
    if (/per.?day|daily|rpd|tpd|requestsperday|tokensperday|free-models-per-day/.test(compact)) {
      return { kind: "daily", retryAfterMs, detail: limitName(retryAfterMs, "day") };
    }
    if (/per.?month|monthly/.test(compact)) {
      return { kind: "daily", retryAfterMs: retryAfterMs || DAY_MS, detail: limitName(retryAfterMs, "month") };
    }
    return { kind: "rate", retryAfterMs, detail: limitName(retryAfterMs, /per.?hour|hourly/.test(compact) ? "hour" : undefined) };
  }
  if (
    status === 413 ||
    /context.?length|context window|maximum context|too long|too large|reduce the length|max_tokens|prompt is too long|request too large|input is too long|exceeds the (maximum|limit)/.test(lower)
  ) {
    return { kind: "context", retryAfterMs: 0, detail: "conversación demasiado larga para este modelo" };
  }
  if (
    status === 404 ||
    /model.{0,40}(not found|does not exist|not exist|no longer|decommissioned|deprecated|unknown|invalid|not available|not supported)|no endpoints found|unknown model|invalid model|model_not_found|does not support (tools|tool|function)|tools? (use |calling )?(is |are )?not supported|function calling is not|tool_choice.{0,30}not supported/.test(lower)
  ) {
    return { kind: "unsupported", retryAfterMs: DAY_MS, detail: "modelo no disponible o sin soporte de herramientas" };
  }
  if (status >= 500 || /overloaded|unavailable|timeout|timed out|econnreset|socket hang up|bad gateway|dejó de responder/.test(lower)) {
    // 503 es que está saturado (le llegan demasiadas peticiones), no que se haya roto: se dice así, que no alarme. Un pico
    // de demanda dura minutos (Gemini 3.8 Flash tardaba 90 s en contestar «12:15» o devolvía 503): a los 30 s volvería
    // a fallar, así que se deja más rato y mientras se usan otros
    if (status === 503 || /overloaded|high demand/.test(lower)) {
      return { kind: "server", retryAfterMs: retryAfterMs || 120000, detail: `saturado${status ? ` (${status})` : ""}` };
    }
    // 502 y 504 los da la pasarela del proveedor cuando lo de detrás no contesta
    return { kind: "server", retryAfterMs: 30000, detail: status ? `error del servidor (${status})` : "el servidor no responde", stall: !status || status === 502 || status === 504 };
  }
  if (/respuesta vacía/.test(lower)) {
    return { kind: "other", retryAfterMs: 0, detail: "respuesta vacía" };
  }
  // Sin repetir el código si el mensaje ya empieza por él («400 400 …»)
  const shown = status && !original.startsWith(String(status)) ? `${status} ${original}` : original;
  return { kind: "other", retryAfterMs: 0, detail: shown.trim().slice(0, 160) };
}

// Cada proveedor quiere el historial un poco distinto
// Los mensajes con la nota de relevo añadida al prompt de sistema (o como primer mensaje de sistema si no hay)
export function withHandoff(messages: ChatCompletionMessageParam[], handoff: string): ChatCompletionMessageParam[] {
  const note = `\n\n# Relevo\nOtro modelo llevaba esta tarea hasta ahora y tú la continúas desde aquí. Respeta lo que ya está decidido (nombres de paquetes, rutas, enfoque) salvo que veas un error claro, y no rehagas lo que ya está hecho.\n${handoff}`;
  if (messages.length > 0 && messages[0].role === "system" && typeof messages[0].content === "string") {
    return [{ ...messages[0], content: messages[0].content + note }, ...messages.slice(1)];
  }
  return [{ role: "system", content: note.trim() }, ...messages];
}

function prepareMessages(slot: Slot, messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  const gemini = slot.provider.baseURL.includes("generativelanguage.googleapis.com");
  return messages.map((original: any) => {
    // Lo guardado para Claude no se le manda a nadie más
    let message = original;
    if (message.role === "assistant" && CLAUDE_CONTENT in message) {
      const { [CLAUDE_CONTENT]: _claude, ...rest } = message;
      message = rest;
    }
    if (message.role !== "assistant" || !Array.isArray(message.tool_calls)) {
      return message;
    }
    const toolCalls = message.tool_calls.map((call: any) => {
      const { extra_content, ...rest } = call;
      if (!gemini) {
        return rest;
      }
      // Gemini 3 exige la "firma de pensamiento" en cada llamada; si vino de otro modelo, usamos la de comodín
      const signature = extra_content?.google?.thought_signature || "skip_thought_signature_validator";
      return { ...rest, extra_content: { google: { thought_signature: signature } } };
    });
    return { ...message, tool_calls: toolCalls };
  });
}

// Un modelo que falla (errores raros, respuestas vacías) con peticiones que otro sí contesta: cuántas veces seguidas, cuándo
// fue la última y hasta cuándo se le aparta (en el pasado si todavía no)
interface Fault {
  count: number;
  at: number;
  until: number;
}

// Un proveedor que dice que un modelo tarda más de una hora en volver: cuántas veces seguidas lo ha dicho, cuándo fue la
// última y cuándo vuelve según él (se le vuelve a probar antes, por si no es verdad)
interface LongLimit {
  count: number;
  at: number;
  until: number;
}

interface RouterState {
  cooldowns: Record<string, number>;
  // Modelos que no existen o no sirven: hasta cuándo no se vuelven a probar
  unsupported: Record<string, number>;
  // Proveedores que rechazan stream_options
  noStreamUsage: Record<string, boolean>;
  // Para /limites: uso de hoy, lo último que dijo cada modelo de sus límites y las peticiones de la última hora
  usage?: UsageDay;
  limits?: Record<string, LimitSnapshot>;
  recent?: Record<string, number[]>;
  // Lo que suele tardar cada modelo en empezar a contestar
  speed?: Record<string, { ms: number; at: number }>;
  // Modelos que se han atascado hace poco: cuántas veces y cuándo fue la última
  stuck?: Record<string, { count: number; at: number }>;
  // Modelos que fallan con peticiones que otros sí contestan, y límites que según el proveedor tardan mucho en volver
  faults?: Record<string, Fault>;
  longLimits?: Record<string, LongLimit>;
  // Tokens que cuentan los proveedores por cada uno de los que calcula estimateTokens
  tokenFactor?: number;
}

// Entre lo que cuentan los proveedores y lo que calculamos no hay más diferencia que esta (un dato raro no la dispara)
function clampFactor(value: number): number {
  return Math.min(2.5, Math.max(0.85, value));
}

function utcDay(time = Date.now()): string {
  return new Date(time).toISOString().slice(0, 10);
}

const HOUR_MS = 60 * 60 * 1000;

// Cuándo se recupera un límite: segundos que faltan ("33011.38"), duración ("2m59.56s") o fecha en segundos o milisegundos
function parseReset(value: string | null, now: number): number | null {
  if (!value) {
    return null;
  }
  const text = value.trim();
  if (/^\d+(\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (n > 1e12) {
      return n;
    }
    if (n > 1e9) {
      return n * 1000;
    }
    return now + n * 1000;
  }
  const ms = parseDuration(text);
  if (ms > 0) {
    return now + ms;
  }
  const date = Date.parse(text);
  return Number.isNaN(date) ? null : date;
}

// Las cabeceras x-ratelimit-* de una respuesta (o de un error): peticiones y tokens que quedan
export function readLimitHeaders(headers: unknown, provider: ProviderConfig, now = Date.now()): LimitSnapshot | null {
  if (!headers || typeof headers !== "object") {
    return null;
  }
  const get = (name: string): string | null => {
    const h = headers as { get?: (name: string) => string | null } & Record<string, unknown>;
    if (typeof h.get === "function") {
      return h.get(name);
    }
    const value = h[name] ?? h[name.toLowerCase()];
    return typeof value === "string" ? value : null;
  };
  const read = (sets: [string, LimitWindow["period"]][]): LimitWindow | undefined => {
    for (const [base, period] of sets) {
      const remaining = get(`x-ratelimit-remaining${base}`);
      if (remaining === null || remaining.trim() === "" || Number.isNaN(Number(remaining))) {
        continue;
      }
      const limit = get(`x-ratelimit-limit${base}`);
      return {
        limit: limit !== null && !Number.isNaN(Number(limit)) ? Number(limit) : null,
        remaining: Number(remaining),
        resetAt: parseReset(get(`x-ratelimit-reset${base}`), now),
        period,
      };
    }
    return undefined;
  };
  const requests = read([
    ["-requests-day", "day"],
    ["-requests", provider.rateHeaders?.requests ?? null],
    ["", null],
  ]);
  const tokens = read([
    ["-tokens-minute", "minute"],
    ["-tokens", provider.rateHeaders?.tokens ?? null],
  ]);
  if (!requests && !tokens) {
    return null;
  }
  return { at: now, requests, tokens };
}

export class Router {
  // Todos los modelos que se pueden usar, y los que se usan de verdad: esos mismos o, con favoritos, solo los de tu lista
  allSlots: Slot[] = [];
  slots: Slot[] = [];
  // /favoritos off: se usan todos, solo mientras dure esta sesión
  favoritesOff = false;
  // Hasta cuándo está en pausa cada slot (se guarda en disco para recordar límites diarios)
  cooldowns: Record<string, number> = {};
  unsupported: Record<string, number> = {};
  noStreamUsage: Record<string, boolean> = {};
  // Para /limites (se guardan en state.json con las pausas)
  usage: UsageDay = { day: utcDay(), providers: {} };
  limits: Record<string, LimitSnapshot> = {};
  recent: Record<string, number[]> = {};
  // Lo que suele tardar cada modelo en empezar a contestar (media en la que pesa más lo último)
  speed: Record<string, { ms: number; at: number }> = {};
  // Los que se han atascado hace poco: el router aprende quién tarda, y con esto también quién trabaja mal
  stuck: Record<string, { count: number; at: number }> = {};
  // Los que fallan una y otra vez con peticiones que otros contestan, y los límites que según el proveedor tardan mucho
  faults: Record<string, Fault> = {};
  longLimits: Record<string, LongLimit> = {};
  // Las pausas por fallar que ya se han dicho en esta sesión («modelo hasta cuándo»)
  private faultsTold = new Set<string>();
  // Modelos de cada proveedor que no han respondido hace poco (cuándo y cuál), para ver si lo que falla es el proveedor
  private stalls: Record<string, { key: string; at: number }[]> = {};
  // Cuántos tokens cuentan de verdad los proveedores por cada uno de los que calculamos: estimateTokens va por caracteres
  // y el código, por ejemplo, gasta más tokens por carácter que el texto. Media en la que pesa más lo último; null hasta
  // la primera respuesta que lo diga
  tokenFactor: number | null = null;
  // Slots descartados durante esta ejecución (clave mala…)
  skipped = new Set<string>();
  // Modelos del catálogo que ya no existen según la vigilancia diaria de vipcode («proveedor/modelo» → desde cuándo)
  retired = new Map<string, string>();
  // Los que existen pero fallan estos días según la misma vigilancia (igual): van detrás de los demás
  troubled = new Map<string, string>();
  private troubledAt = 0;
  // Si no es null, se usa ese slot primero
  pinned: string | null = null;
  lastSlot: Slot | null = null;
  // Lo gastado en los modelos de pago en esta sesión (con subagentes y resúmenes: todo pasa por aquí), por modelo, y lo de
  // hoy según ~/.vipcode/spend.json
  private spent: Record<string, { requests: number; cost: number; unknown: number }> = {};
  private spentToday = readSpend().total;
  // Avisos de gasto que ya se han dado en esta sesión (cada uno, una vez)
  private spendWarned = new Set<string>();

  constructor(
    private config: Config,
    providers: ProviderConfig[],
    // Puntuaciones de LLM Stats para ordenar de mejor a peor (null = orden del catálogo)
    private ranking: Ranking | null = null,
  ) {
    this.loadState();
    this.reload(providers);
  }

  setRanking(ranking: Ranking | null, providers: ProviderConfig[]) {
    this.ranking = ranking;
    this.reload(providers);
  }

  // Rehace la lista de slots (al arrancar, al descubrir modelos o al añadir una clave)
  reload(providers: ProviderConfig[]) {
    const auth = readAuth();
    const slots: Slot[] = [];
    for (const provider of providers) {
      if (provider.enabled === false || provider.models.length === 0) {
        continue;
      }
      const credentials = resolveCredentials(provider, auth);
      if (!credentials) {
        continue;
      }
      const headers: Record<string, string | null> = { ...(provider.headers || {}) };
      if (credentials.apiKey === "no-key") {
        // Sin clave no se manda la cabecera: Kilo y OVHcloud rechazan un token inventado
        headers.Authorization = null;
      }
      const client = new OpenAI({
        apiKey: credentials.apiKey,
        baseURL: credentials.baseURL,
        defaultHeaders: headers,
        maxRetries: 0, // reintentar lo hacemos nosotros cambiando de proveedor
        timeout: 180000,
      });
      const claude = provider.api === "anthropic" ? claudeClient(credentials.apiKey, credentials.baseURL, provider.headers || {}) : undefined;
      const anonymous = credentials.apiKey === "no-key" && !provider.local;
      for (const model of provider.models) {
        const rated = this.ranking ? this.ranking.score(model.id) : null;
        slots.push({
          key: `${provider.name}/${model.id}`,
          provider,
          model,
          client,
          claude,
          score: rated ? rated.score : null,
          ratedAs: rated ? rated.model.id : null,
          anonymous,
        });
      }
    }
    this.allSlots = this.sortSlots(slots);
    this.retired = this.loadRetired();
    this.troubled = this.withoutYours(problemModels(this.config));
    this.troubledAt = Date.now();
    this.applyFavorites();
  }

  // Los retirados que se saltan: no los que has puesto tú en tu config, y nunca todos (si no quedara ninguno, se ignora
  // la lista: es mejor probar un modelo que quizá ya no existe que quedarse sin ninguno)
  private loadRetired(): Map<string, string> {
    const retired = this.withoutYours(retiredModels(this.config));
    if (retired.size > 0 && this.allSlots.length > 0 && this.allSlots.every((slot) => retired.has(slot.key))) {
      debugLog("modelos retirados: ignoro la lista, quitaría todos tus modelos");
      return new Map();
    }
    return retired;
  }

  // Lo que dice una lista descargada, sin los modelos que has puesto tú en tu config
  private withoutYours(models: Map<string, string>): Map<string, string> {
    for (const provider of this.config.providers || []) {
      for (const model of Array.isArray(provider?.models) ? provider.models : []) {
        models.delete(`${provider.name}/${model?.id}`);
      }
    }
    return models;
  }

  // Va detrás de los demás porque la vigilancia lo ha visto fallar estos días. Solo cambia el orden automático: no el de tus
  // favoritos, el fijado con /model ni lo que pongas en «order», que lo has elegido tú. Caduca también con vipcode abierto
  private isTroubled(slot: Slot): boolean {
    if (!this.troubled.has(slot.key) || Date.now() - this.troubledAt > PROBLEMS_MAX_AGE_MS || this.favoritesActive() || this.pinned === slot.key) {
      return false;
    }
    return !(this.config.order || []).some((pattern) => pattern === slot.provider.name || wildcardMatch(pattern, slot.key));
  }

  // Descartado en esta ejecución o retirado
  private unusable(slot: Slot): boolean {
    return this.skipped.has(slot.key) || this.retired.has(slot.key);
  }

  favorites(): string[] {
    const list: unknown = this.config.favorites;
    return Array.isArray(list) ? list.map(String).filter((pattern) => pattern !== "") : [];
  }

  // Hay una lista y está en uso: solo se trabaja con esos modelos y, si se agotan, se para y se avisa
  favoritesActive(): boolean {
    return !this.favoritesOff && this.favorites().length > 0;
  }

  // Dónde está en tu lista (por su nombre, con comodines como kilo/* o por el nombre del proveedor), o -1
  private favoriteRank(slot: Slot): number {
    return this.favorites().findIndex((pattern) => pattern === slot.provider.name || wildcardMatch(pattern, slot.key));
  }

  isFavorite(key: string): boolean {
    const slot = this.allSlots.find((one) => one.key === key);
    return slot !== undefined && this.favoriteRank(slot) >= 0;
  }

  // Todo lo demás del router (qué se pregunta, cuánto contexto hay, cuánto falta para que vuelvan…) mira «slots», así que basta
  // con filtrar aquí para que valga también para los subagentes y los resúmenes. Van en el orden de tu lista
  private applyFavorites() {
    if (!this.favoritesActive()) {
      this.slots = this.allSlots;
      return;
    }
    this.slots = this.allSlots
      .map((slot) => ({ slot, rank: this.favoriteRank(slot) }))
      .filter((entry) => entry.rank >= 0)
      .sort((a, b) => a.rank - b.rank)
      .map((entry) => entry.slot);
    // Uno fijado que ya no se puede usar no se queda en la barra de abajo como si fuera a contestar
    if (this.pinned && !this.slots.some((slot) => slot.key === this.pinned)) {
      this.pinned = null;
    }
  }

  setFavorites(list: string[]) {
    this.config.favorites = list;
    this.applyFavorites();
  }

  setFavoritesOff(off: boolean) {
    this.favoritesOff = off;
    this.applyFavorites();
  }

  // Orden de la rotación: primero los patrones de "order" del config; después tus proveedores propios
  // y luego todos los demás, de mejor a peor según LLM Stats (con "anonymousLast", los anónimos al final)
  private sortSlots(slots: Slot[]): Slot[] {
    const patterns = this.config.order || [];
    const byScore = Boolean(this.ranking) && this.config.ranking?.enabled !== false;
    const anonymousLast = this.config.ranking?.anonymousLast === true;
    const patternRank = (slot: Slot) => {
      const index = patterns.findIndex((pattern) => wildcardMatch(pattern, slot.key) || pattern === slot.provider.name);
      if (index < 0) {
        return patterns.length;
      }
      return index;
    };
    const group = (slot: Slot) => {
      if (slot.provider.custom) {
        return 0;
      }
      if (anonymousLast && slot.anonymous) {
        return 2;
      }
      return 1;
    };
    // Los que no tienen nota van detrás de los que sí, en el orden del catálogo
    const quality = (slot: Slot) => {
      if (!byScore || slot.score === null) {
        return -1;
      }
      return slot.score;
    };
    return slots
      .map((slot, index) => ({ slot, index }))
      .sort(
        (a, b) =>
          patternRank(a.slot) - patternRank(b.slot) ||
          group(a.slot) - group(b.slot) ||
          quality(b.slot) - quality(a.slot) ||
          a.index - b.index,
      )
      .map((entry) => entry.slot);
  }

  private loadState() {
    try {
      const data = JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) as Partial<RouterState>;
      this.cooldowns = data.cooldowns || {};
      this.unsupported = data.unsupported || {};
      this.noStreamUsage = data.noStreamUsage || {};
      if (data.usage?.day === utcDay() && data.usage.providers) {
        this.usage = data.usage;
      }
      this.limits = data.limits || {};
      this.recent = data.recent || {};
      this.speed = data.speed || {};
      this.stuck = data.stuck || {};
      this.faults = data.faults || {};
      this.longLimits = data.longLimits || {};
      // Hasta la 0.6.0 se guardaba lo que dijera el proveedor, aunque fueran 10 días
      for (const [key, until] of Object.entries(this.cooldowns)) {
        this.cooldowns[key] = Math.min(until, Date.now() + MAX_PAUSE_MS);
      }
      this.tokenFactor = typeof data.tokenFactor === "number" && Number.isFinite(data.tokenFactor) ? clampFactor(data.tokenFactor) : null;
    } catch {
      this.cooldowns = {};
      this.unsupported = {};
      this.noStreamUsage = {};
    }
  }

  private saveState() {
    const now = Date.now();
    // Quitamos las pausas que ya han pasado para que el fichero no crezca
    for (const table of [this.cooldowns, this.unsupported]) {
      for (const [key, until] of Object.entries(table)) {
        if (until < now) {
          delete table[key];
        }
      }
    }
    // Lo que dijeron los proveedores hace más de dos días ya no sirve
    for (const [key, snapshot] of Object.entries(this.limits)) {
      if (now - snapshot.at > 2 * DAY_MS) {
        delete this.limits[key];
      }
    }
    for (const [name, times] of Object.entries(this.recent)) {
      this.recent[name] = times.filter((time) => now - time < HOUR_MS);
      if (this.recent[name].length === 0) {
        delete this.recent[name];
      }
    }
    for (const [key, entry] of Object.entries(this.speed)) {
      if (now - entry.at > SPEED_TTL_MS) {
        delete this.speed[key];
      }
    }
    for (const [key, entry] of Object.entries(this.stuck)) {
      if (now - entry.at > STUCK_TTL_MS) {
        delete this.stuck[key];
      }
    }
    for (const [key, entry] of Object.entries(this.faults)) {
      if (now - entry.at > FAULT_TTL_MS) {
        delete this.faults[key];
      }
    }
    for (const [key, entry] of Object.entries(this.longLimits)) {
      if (now - entry.at > LONG_LIMIT_TTL_MS) {
        delete this.longLimits[key];
      }
    }
    try {
      const state: RouterState = {
        cooldowns: this.cooldowns,
        unsupported: this.unsupported,
        noStreamUsage: this.noStreamUsage,
        usage: this.usage,
        limits: this.limits,
        recent: this.recent,
        speed: this.speed,
        stuck: this.stuck,
        faults: this.faults,
        longLimits: this.longLimits,
        tokenFactor: this.tokenFactor ?? undefined,
      };
      writeFileAtomic(STATE_PATH, JSON.stringify(state, null, 2));
    } catch {
      // no es grave si no se puede guardar
    }
  }

  private setCooldown(slots: Slot[], until: number) {
    for (const slot of slots) {
      this.cooldowns[slot.key] = until;
    }
    this.saveState();
  }

  // Cuánto se dejan en pausa estos modelos si el proveedor dice que vuelven dentro de «ms» (daily: dice que es un límite
  // diario). Si es mucho, se apunta para volver a probarlos antes, y cada vez más tarde si lo repite. startedAt: cuándo se
  // hizo la petición (varios subagentes a la vez cuentan como una vez, no como varias seguidas)
  private pauseFor(slots: Slot[], ms: number, startedAt: number, daily = false): number {
    const now = Date.now();
    let times = 0;
    for (const slot of slots) {
      const old = this.longLimits[slot.key];
      if (old && now - old.at <= LONG_LIMIT_TTL_MS) {
        times = Math.max(times, startedAt < old.at ? old.count - 1 : old.count);
      }
    }
    const pause = limitPause(ms, times + 1, daily);
    for (const slot of slots) {
      if (pause < ms) {
        this.longLimits[slot.key] = { count: times + 1, at: now, until: now + ms };
      } else {
        delete this.longLimits[slot.key];
      }
    }
    return pause;
  }

  // Hasta cuándo está apartado un modelo por fallar una y otra vez (null si no lo está)
  faultUntil(key: string, now = Date.now()): number | null {
    const until = this.faults[key]?.until || 0;
    return until > now ? until : null;
  }

  // Otro modelo ha contestado la misma petición con la que estos han dado un error raro: el problema es suyo, no de la
  // petición. A la segunda vez seguida se apartan un rato, y más cada vez hasta que contesten bien
  private noteFaults(failed: { slot: Slot; startedAt: number }[], handlers: ChatHandlers) {
    const now = Date.now();
    for (const { slot, startedAt } of failed) {
      const old = this.faults[slot.key];
      const fresh = old !== undefined && now - old.at <= FAULT_TTL_MS;
      // Iba a la vez que otra que ya se ha apuntado (varios subagentes): es el mismo fallo
      if (fresh && startedAt < old.at) {
        continue;
      }
      const count = (fresh ? old.count : 0) + 1;
      const pause = faultPause(count);
      this.faults[slot.key] = { count, at: now, until: now + pause };
      if (pause > 0) {
        this.faultsTold.add(`${slot.key} ${now + pause}`);
        handlers.onNotice?.(`${slot.key}: ha fallado ${count} veces seguidas con peticiones que otro modelo sí contesta → pausa ${waitText(pause)}${this.chosenNote(slot)}`);
      }
    }
  }

  // Si el modelo apartado lo has elegido tú (con /model o en tus favoritos), se dice qué pasa mientras
  private chosenNote(slot: Slot): string {
    if (this.pinned && matchesModel(this.pinned, slot.key)) {
      return " (lo has fijado con /model: mientras tanto uso otros; /reset-limits para probarlo ya)";
    }
    if (this.favoritesActive()) {
      return " (es uno de tus favoritos: mientras tanto uso los demás de tu lista; /reset-limits para probarlo ya)";
    }
    return "";
  }

  // Los que has elegido tú y siguen apartados por fallar desde otra sesión: se dice una vez, que no se note solo porque
  // contesta otro
  private tellFaults(handlers: ChatHandlers) {
    const now = Date.now();
    for (const slot of this.slots) {
      const until = this.faultUntil(slot.key, now);
      const note = until ? this.chosenNote(slot) : "";
      if (until && note && !this.faultsTold.has(`${slot.key} ${until}`)) {
        this.faultsTold.add(`${slot.key} ${until}`);
        handlers.onNotice?.(`${slot.key}: sigue en pausa ${waitText(until - now)} porque fallaba una y otra vez${note}`);
      }
    }
  }

  // Lo acabas de elegir con /model: se olvida que fallaba y se le vuelve a preguntar ya
  forgive(pattern: string) {
    const keys = Object.keys(this.faults).filter((key) => matchesModel(pattern, key));
    for (const key of keys) {
      delete this.faults[key];
    }
    if (keys.length > 0) {
      this.saveState();
    }
  }

  // Uso de hoy (si ha cambiado el día, empieza de cero)
  today(): UsageDay {
    if (this.usage.day !== utcDay()) {
      this.usage = { day: utcDay(), providers: {} };
    }
    return this.usage;
  }

  private countRequest(slot: Slot) {
    const day = this.today();
    const entry = (day.providers[slot.provider.name] ??= { requests: 0, tokens: 0, models: {} });
    entry.requests++;
    entry.models[slot.model.id] = (entry.models[slot.model.id] || 0) + 1;
    const now = Date.now();
    const times = (this.recent[slot.provider.name] || []).filter((time) => now - time < HOUR_MS);
    times.push(now);
    // Basta con saber cuántas van en la última hora; más de 1.000 no hace falta guardarlas
    this.recent[slot.provider.name] = times.slice(-1000);
  }

  private countTokens(slot: Slot, usage: Usage | null) {
    const entry = this.today().providers[slot.provider.name];
    if (entry && usage) {
      entry.tokens += usage.prompt + usage.completion;
    }
  }

  // Aprende cuánto se queda corto (o se pasa) estimateTokens con lo que cuenta el proveedor de una petición. Solo con las
  // que tienen un tamaño suficiente (en las pequeñas pesa mucho lo que añade cada proveedor por su cuenta) y sin
  // imágenes (cada proveedor las cuenta a su manera)
  private learnTokens(estimated: number, usage: Usage | null, messages: ChatCompletionMessageParam[]) {
    if (!usage || !(usage.prompt > 0) || estimated < 1500 || hasImages(messages)) {
      return;
    }
    const ratio = clampFactor(usage.prompt / estimated);
    this.tokenFactor = this.tokenFactor === null ? ratio : clampFactor(this.tokenFactor * 0.7 + ratio * 0.3);
  }

  // Apunta que este modelo no ha respondido y dice si ya le había pasado lo mismo hace poco a otro modelo de su proveedor
  // (un solo modelo atascado no basta para pausar a todo el proveedor)
  private providerStalled(slot: Slot, now: number): boolean {
    const name = slot.provider.name;
    const recent = (this.stalls[name] || []).filter((entry) => now - entry.at < STALL_WINDOW_MS);
    if (recent.some((entry) => entry.key !== slot.key)) {
      delete this.stalls[name];
      return true;
    }
    this.stalls[name] = [...recent, { key: slot.key, at: now }];
    return false;
  }

  // Por cuánto hay que multiplicar lo que calcula estimateTokens para tener lo que cuentan los proveedores
  tokenScale(): number {
    return this.tokenFactor ?? 1;
  }

  // El contexto de un modelo en las unidades de estimateTokens: así se compara con lo que se calcula de una petición
  private effectiveContext(slot: Slot): number {
    return Math.floor(slot.model.context / this.tokenScale());
  }

  // Cuánto ha tardado en empezar a contestar (o lo que se le esperó si no llegó a empezar)
  private noteSpeed(slot: Slot, ms: number) {
    const old = this.speed[slot.key];
    const fresh = old && Date.now() - old.at < SPEED_TTL_MS;
    this.speed[slot.key] = { ms: Math.round(fresh ? old.ms * 0.6 + ms * 0.4 : ms), at: Date.now() };
  }

  // Lo que se le espera a un modelo a que empiece a contestar: lo de tu config, o más si su proveedor suele tardar
  private firstWait(slot: Slot): number {
    return Math.max(this.config.firstResponseMs, slot.provider.firstResponseMs || 0);
  }

  // Lento: de media tarda en empezar más de la mitad de lo que se le espera
  private slowStart(slot: Slot, now: number): number | null {
    const entry = this.speed[slot.key];
    if (!entry || slot.provider.local || now - entry.at > SPEED_TTL_MS || entry.ms <= this.firstWait(slot) / 2) {
      return null;
    }
    return entry.ms;
  }

  private isStuck(slot: Slot, now: number): boolean {
    const entry = this.stuck[slot.key];
    return Boolean(entry) && now - entry.at <= STUCK_TTL_MS;
  }

  // Este modelo se ha atascado (falla una y otra vez en lo mismo, repite la misma llamada o solo anuncia lo que va a hacer):
  // pasa detrás de los demás unas horas, y el siguiente paso lo coge otro con la nota de relevo. Devuelve si cambia algo:
  // con un solo modelo, o si lo has fijado con /model, sigue siendo el primero
  noteStuck(key: string): boolean {
    const old = this.stuck[key];
    const fresh = old && Date.now() - old.at <= STUCK_TTL_MS;
    this.stuck[key] = { count: (fresh ? old.count : 0) + 1, at: Date.now() };
    this.saveState();
    return this.slots.length > 1 && this.pinned !== key;
  }

  private noteLimits(slot: Slot, headers: unknown) {
    const snapshot = readLimitHeaders(headers, slot.provider);
    if (snapshot) {
      this.limits[slot.key] = snapshot;
    }
  }

  slotFor(key: string): Slot | undefined {
    return this.allSlots.find((slot) => slot.key === key);
  }

  // Estado legible de cada slot para /models
  describe(all = false): SlotRow[] {
    const now = Date.now();
    return (all ? this.allSlots : this.slots).map((slot) => {
      let status = "disponible";
      let available = true;
      const until = this.cooldowns[slot.key] || 0;
      const unsupportedUntil = this.unsupported[slot.key] || 0;
      if (this.skipped.has(slot.key)) {
        status = "descartado (clave inválida)";
        available = false;
      } else if (this.retired.has(slot.key)) {
        const since = this.retired.get(slot.key);
        status = `retirado: ya no existe${since ? ` (desde el ${new Date(`${since}T12:00:00Z`).toLocaleDateString()})` : ""}`;
        available = false;
      } else if (unsupportedUntil > now) {
        status = `no disponible hasta ${new Date(unsupportedUntil).toLocaleDateString()}`;
        available = false;
      } else if (until > now) {
        status = `en pausa hasta ${new Date(until).toLocaleTimeString()}`;
        const says = this.longLimits[slot.key]?.until || 0;
        if (says > until) {
          status = `límite: dice que vuelve ${whenText(says, now)}; lo vuelvo a probar ${whenText(until, now)}`;
        }
        available = false;
      } else if (this.faultUntil(slot.key, now)) {
        const fault = this.faults[slot.key];
        status = `en pausa hasta ${new Date(fault.until).toLocaleTimeString()} (ha fallado ${fault.count} veces seguidas)`;
        available = false;
      }
      const slow = available ? this.slowStart(slot, now) : null;
      if (slow) {
        status += ` (lento: ~${duration(slow)} en empezar a contestar)`;
      }
      if (this.isStuck(slot, now)) {
        status += " (se atascó hace poco: va detrás de los demás)";
      }
      if (available && this.isTroubled(slot)) {
        status += " (falla estos días, según la vigilancia de vipcode: va detrás de los demás)";
      }
      const blocked = this.spendBlock(slot);
      if (blocked) {
        status = blocked;
        available = false;
      }
      if (this.pinned === slot.key) {
        status += " (fijado)";
      }
      // Con favoritos, los demás no se usan aunque estén libres
      if (!this.slots.includes(slot)) {
        status = "fuera de tus favoritos";
        available = false;
      }
      return {
        favorite: this.favoriteRank(slot) >= 0,
        key: slot.key,
        label: slot.provider.label || slot.provider.name,
        status,
        available,
        context: slot.model.context,
        vision: Boolean(slot.model.vision),
        score: slot.score,
      };
    });
  }

  availableCount(): number {
    return this.describe().filter((row) => row.available).length;
  }

  resetCooldowns() {
    this.cooldowns = {};
    this.unsupported = {};
    this.stuck = {};
    this.faults = {};
    this.longLimits = {};
    this.skipped.clear();
    this.saveState();
  }

  // El modelo (o patrón) fijado para un trabajo en "models" de tu configuración ("" si no hay ninguno)
  workModel(work: WorkKind): string {
    const models: unknown = (this.config as { models?: unknown }).models;
    const value = models && typeof models === "object" && !Array.isArray(models) ? (models as Record<string, unknown>)[work] : undefined;
    if (typeof value !== "string" || value.trim() === "") {
      return "";
    }
    // Lo que fija el proyecto no puede llevar el trabajo fuera de tus favoritos ni de tu /model (podría mandar los
    // resúmenes, con toda la conversación, a un proveedor que no usas): entonces se ignora
    const fromProject = Array.isArray(this.config.projectModels) && this.config.projectModels.includes(work);
    if (fromProject && (this.favoritesActive() || this.pinned)) {
      debugLog("models del proyecto ignorado", work, value);
      return "";
    }
    return value.trim();
  }

  // Los modelos con los que se trabaja y, si hay uno fijado para este trabajo, también ese aunque no esté entre tus
  // favoritos: lo has elegido tú para esa tarea
  private pool(fixed?: string): Slot[] {
    if (!fixed) {
      return this.slots;
    }
    const extra = this.allSlots.filter((slot) => !this.slots.includes(slot) && matchesModel(fixed, slot.key));
    return extra.length > 0 ? [...this.slots, ...extra] : this.slots;
  }

  // Le quedan pocas peticiones hoy o esta hora (lo que dice el proveedor o la cuenta de /limites)
  private scarce(slot: Slot, now: number): boolean {
    const quota = quotaFor(this, slot, now);
    return quota !== null && (quota.period === "day" || quota.period === "hour") && quota.remaining < SCARCE_QUOTA;
  }

  // Suele empezar a contestar enseguida (se sabe si se ha usado hace poco)
  private fastStart(slot: Slot, now: number): boolean {
    const entry = this.speed[slot.key];
    return Boolean(entry) && now - entry.at <= SPEED_TTL_MS && entry.ms <= FAST_START_MS;
  }

  // El orden para cada trabajo, a partir del de siempre (que ya lleva detrás los lentos y los atascados). El principal, tal
  // cual. Los resúmenes y los subagentes dejan los mejores para el principal: se saltan los primeros de la lista (la mitad
  // en los resúmenes, la cuarta parte en los subagentes) y dejan para el final los que tienen poco cupo; los resúmenes
  // prefieren además los que suelen contestar rápido. Con favoritos se respeta el orden de tu lista
  private orderFor(list: Slot[], work: WorkKind, now: number): Slot[] {
    const share = RESERVED_SHARE[work] || 0;
    if (share === 0 || list.length < 2 || this.favoritesActive()) {
      return list;
    }
    const behind = (slot: Slot) => this.isStuck(slot, now) || this.isTroubled(slot) || this.slowStart(slot, now) !== null;
    const scarce = new Set(list.filter((slot) => !behind(slot) && this.scarce(slot, now)));
    const plenty = list.filter((slot) => !behind(slot) && !scarce.has(slot));
    const reserved = new Set(plenty.slice(0, Math.floor(plenty.length * share)));
    // Uno de pago que cuesta lo mismo que otro reservado (o más) también se deja: usarlo no ahorraría nada (Opus 5.5 por 5.6)
    const price = (slot: Slot) => (isPaid(slot.provider, slot.model) ? priceFor(slot.provider, slot.model)?.output || 0 : 0);
    const reservedPrice = Math.min(...[...reserved].map(price).filter((value) => value > 0));
    for (const slot of plenty.filter((one) => price(one) >= reservedPrice)) {
      reserved.add(slot);
    }
    const rank = (slot: Slot) => {
      if (behind(slot)) {
        return 8;
      }
      return (scarce.has(slot) ? 4 : 0) + (reserved.has(slot) ? 2 : 0) + (work === "summary" && this.fastStart(slot, now) ? 0 : 1);
    };
    return list
      .map((slot, index) => ({ slot, index, rank: rank(slot) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((entry) => entry.slot);
  }

  // Slots utilizables ahora mismo para una petición de este tamaño, en el orden en que se prueban. Los apartados por fallar una
  // y otra vez, solo con «faulty» (cuando no queda otro)
  private candidates(
    estTokens: number,
    excluded: Set<string>,
    needsVision: boolean,
    needsTools: boolean,
    prefer?: string,
    work: WorkKind = "main",
    fixed?: string,
    faulty = false,
  ): Slot[] {
    const now = Date.now();
    let list = this.pool(fixed).filter((slot) => {
      if (this.unusable(slot) || excluded.has(slot.key) || this.spendBlock(slot)) {
        return false;
      }
      if ((this.unsupported[slot.key] || 0) > now || (this.cooldowns[slot.key] || 0) > now) {
        return false;
      }
      if (!faulty && this.faultUntil(slot.key, now)) {
        return false;
      }
      if (needsVision && !slot.model.vision) {
        return false;
      }
      if (needsTools && slot.model.tools === false) {
        return false;
      }
      return this.effectiveContext(slot) >= estTokens;
    });
    // Los que suelen tardar mucho en empezar a contestar, detrás (sin cambiar el orden de los demás)
    const slow = list.filter((slot) => this.slowStart(slot, now) !== null);
    list = [...list.filter((slot) => !slow.includes(slot)), ...slow];
    // Los que fallan estos días según la vigilancia, detrás de esos: uno lento contesta
    const troubled = list.filter((slot) => this.isTroubled(slot));
    list = [...list.filter((slot) => !troubled.includes(slot)), ...troubled];
    // Los que se han atascado hace poco, los últimos: uno lento acaba contestando; uno atascado, no
    const stuck = list.filter((slot) => this.isStuck(slot, now));
    list = [...list.filter((slot) => !stuck.includes(slot)), ...stuck];
    list = this.orderFor(list, work, now);
    // El fijado para este trabajo en tu configuración va el primero; detrás, el fijado con /model y el preferido del agente
    for (const pattern of [prefer, this.pinned, fixed]) {
      if (!pattern) {
        continue;
      }
      const matching = list.filter((slot) => slot.key === pattern || wildcardMatch(pattern, slot.key));
      if (matching.length > 0) {
        list = [...matching, ...list.filter((slot) => !matching.includes(slot))];
      }
    }
    return list;
  }

  // Cuánto falta para que vuelva el primer slot que cabe en la petición
  private soonestReturn(estTokens: number, excluded: Set<string>, needsVision: boolean, needsTools: boolean, fixed?: string, faulty = false): number {
    const now = Date.now();
    let soonest = Infinity;
    for (const slot of this.pool(fixed)) {
      if (this.unusable(slot) || excluded.has(slot.key) || this.effectiveContext(slot) < estTokens || this.spendBlock(slot)) {
        continue;
      }
      if ((needsVision && !slot.model.vision) || (needsTools && slot.model.tools === false)) {
        continue;
      }
      if ((this.unsupported[slot.key] || 0) > now || (!faulty && this.faultUntil(slot.key, now))) {
        continue;
      }
      const wait = (this.cooldowns[slot.key] || 0) - now;
      if (wait < soonest) {
        soonest = wait;
      }
    }
    return soonest;
  }

  // Los modelos que se pueden usar para una petición (sin los descartados, los que no tienen soporte ni, si hacen falta
  // herramientas, los que no las admiten): su contexto (en las unidades de estimateTokens, para compararlo con lo que se
  // calcula) y cuánto falta para que vuelvan si están en pausa (0 si ya están libres). Con un trabajo, en el orden en que
  // se usarían para él (con el fijado para ese trabajo, aunque no esté entre tus favoritos)
  contextOptions(needsTools = false, work: WorkKind = "main", fixed?: string): { key: string; context: number; waitMs: number }[] {
    const now = Date.now();
    let list = this.pool(fixed);
    if (work !== "main" || fixed) {
      list = this.candidates(0, new Set(), false, needsTools, undefined, work, fixed);
      // Los que están en pausa también cuentan (con lo que falta para que vuelvan), detrás de los libres
      list = [...list, ...this.pool(fixed).filter((slot) => !list.includes(slot))];
    }
    list = list.filter((slot) => !this.unusable(slot) && (this.unsupported[slot.key] || 0) <= now && !(needsTools && slot.model.tools === false) && !this.spendBlock(slot));
    // Los apartados por fallar cuentan como en pausa mientras quede otro; si no queda, se usan
    const others = list.some((slot) => !this.faultUntil(slot.key, now) && (this.cooldowns[slot.key] || 0) - now <= this.config.maxWaitMs);
    return list.map((slot) => {
      const until = Math.max(this.cooldowns[slot.key] || 0, (others && this.faultUntil(slot.key, now)) || 0);
      return { key: slot.key, context: this.effectiveContext(slot), waitMs: Math.max(0, until - now) };
    });
  }

  // El contexto más grande entre los modelos libres ahora mismo (en las unidades de estimateTokens): los que están en
  // pausa no cuentan
  maxContext(needsTools = false): number {
    let max = 0;
    for (const option of this.contextOptions(needsTools)) {
      if (option.waitMs === 0 && option.context > max) {
        max = option.context;
      }
    }
    return max;
  }

  // Si se ha llegado a un tope de gasto, cuál («en esta sesión (tope de 5,00 $, maxCost)»); null si no
  spendReached(): string | null {
    const maxCost = capValue(this.config.maxCost);
    const maxCostPerDay = capValue(this.config.maxCostPerDay);
    if (maxCost > 0 && this.sessionCost() >= maxCost) {
      return `en esta sesión (${formatUSD(this.sessionCost())} de ${formatUSD(maxCost)}, maxCost)`;
    }
    if (maxCostPerDay > 0 && this.spentToday >= maxCostPerDay) {
      return `de hoy (${formatUSD(this.spentToday)} de ${formatUSD(maxCostPerDay)}, maxCostPerDay)`;
    }
    return null;
  }

  // Por qué no se usa ahora un modelo de pago, o null: se ha llegado a un tope, o hay tope y no se sabe su precio (no habría
  // forma de respetarlo)
  private spendBlock(slot: Slot): string | null {
    if (!isPaid(slot.provider, slot.model)) {
      return null;
    }
    if (this.spendReached()) {
      return "de pago: tope de gasto alcanzado";
    }
    const capped = capValue(this.config.maxCost) > 0 || capValue(this.config.maxCostPerDay) > 0;
    if (capped && !priceFor(slot.provider, slot.model)) {
      return "de pago sin precio conocido: con tope de gasto no se usa";
    }
    return null;
  }

  private sessionCost(): number {
    return Object.values(this.spent).reduce((sum, row) => sum + row.cost, 0);
  }

  // Cómo va el gasto en los modelos de pago (para /usage, la barra de abajo y el resumen al salir)
  spendStatus(): SpendStatus {
    const maxCost = capValue(this.config.maxCost);
    const maxCostPerDay = capValue(this.config.maxCostPerDay);
    const session = this.sessionCost();
    const reached = this.spendReached();
    const near = !reached && ((maxCost > 0 && session >= maxCost * 0.8) || (maxCostPerDay > 0 && this.spentToday >= maxCostPerDay * 0.8));
    const rows = Object.entries(this.spent).map(([key, row]) => ({ key, requests: row.requests, cost: row.unknown > 0 && row.cost === 0 ? null : row.cost }));
    return { session, today: this.spentToday, maxCost, maxCostPerDay, reached, near, used: rows.length > 0, rows };
  }

  // Apunta lo que ha costado una llamada a un modelo de pago y avisa si hace falta
  private noteSpend(slot: Slot, usage: Usage | null, handlers: ChatHandlers) {
    if (!isPaid(slot.provider, slot.model)) {
      return;
    }
    const row = (this.spent[slot.key] ??= { requests: 0, cost: 0, unknown: 0 });
    row.requests++;
    const price = priceFor(slot.provider, slot.model, usage?.model);
    if (!price || !usage) {
      row.unknown++;
      if (!this.spendWarned.has(`unknown:${slot.key}`)) {
        this.spendWarned.add(`unknown:${slot.key}`);
        handlers.onNotice?.(
          price
            ? `${slot.key} es de pago y no ha dicho cuántos tokens ha gastado: su coste no se cuenta.`
            : `${slot.key} es de pago y no sé su precio: su coste no se cuenta. Ponlo en tu configuración («price» en el modelo, en dólares por millón de tokens).`,
        );
      }
      return;
    }
    const cost = totalCost(slot.provider, slot.model, price, usage);
    row.cost += cost;
    this.spentToday = addSpend(slot.key, cost).total;
    this.warnSpend(handlers);
  }

  // Avisa al pasar del 80 % de un tope y al llegar a él (cada aviso, una vez por sesión)
  private warnSpend(handlers: ChatHandlers) {
    if (!this.slots.some((slot) => isPaid(slot.provider, slot.model))) {
      return;
    }
    const free = this.slots.some((slot) => !isPaid(slot.provider, slot.model) && !this.skipped.has(slot.key));
    let after = "no tienes modelos gratis, así que vipcode se para";
    if (this.favoritesActive() && !free) {
      after = "tus favoritos son de pago, así que vipcode se para (/favoritos off para usar los gratis)";
    } else if (free) {
      after = "sigo con los modelos gratis";
    }
    const check = (id: string, spent: number, cap: number, when: string, setting: string) => {
      if (cap <= 0) {
        return;
      }
      if (spent >= cap && !this.spendWarned.has(`${id}:full`)) {
        this.spendWarned.add(`${id}:full`).add(`${id}:near`);
        handlers.onNotice?.(`Tope de gasto alcanzado: ${formatUSD(spent)} de ${formatUSD(cap)} ${when} (${setting}). Ya no uso los modelos de pago: ${after}.`);
      } else if (spent >= cap * 0.8 && spent < cap && !this.spendWarned.has(`${id}:near`)) {
        this.spendWarned.add(`${id}:near`);
        handlers.onNotice?.(
          `Aviso de gasto: llevas ${formatUSD(spent)} de ${formatUSD(cap)} ${when} (${Math.floor((spent / cap) * 100)} % de ${setting}). Al llegar, dejo de usar los modelos de pago.`,
        );
      }
    };
    check("session", this.sessionCost(), capValue(this.config.maxCost), "en esta sesión", "maxCost");
    check("day", this.spentToday, capValue(this.config.maxCostPerDay), "hoy", "maxCostPerDay");
  }

  async chat(request: ChatRequest, signal: AbortSignal | undefined, handlers: ChatHandlers = {}): Promise<ChatResult> {
    if (this.slots.length === 0 && this.favoritesActive()) {
      throw new NoSlotError(`Ninguno de tus favoritos se puede usar en este ordenador (${this.favorites().join(", ")}). Cámbialos con /favoritos, o escribe /favoritos off para usar los demás modelos en esta sesión.`);
    }
    if (this.slots.length === 0) {
      throw new NoSlotError("No hay ningún proveedor configurado. Añade una clave con «vipcode auth login» o exporta, por ejemplo, GEMINI_API_KEY.");
    }

    // Lo gastado hoy también en otras ventanas de vipcode; si ya se ha llegado a un tope, se dice antes de nada
    this.spentToday = readSpend().total;
    this.warnSpend(handlers);
    this.tellFaults(handlers);

    let messages = request.messages;
    const needsTools = Boolean(request.tools && request.tools.length > 0);
    let needsVision = hasImages(messages);
    if (needsVision && !this.slots.some((slot) => slot.model.vision && !this.unusable(slot))) {
      messages = stripImages(messages);
      needsVision = false;
      handlers.onNotice?.("Ningún modelo configurado acepta imágenes; las envío sin ellas.");
    }

    let estTokens = estimateTokens(messages) + estimateTokens(request.tools || []);
    // Slots que han fallado en esta petición por motivos no permanentes (contexto, error raro)
    const excluded = new Set<string>();
    // Los que han dado un error raro con esta petición: solo es culpa suya si otro la contesta
    let failed: { slot: Slot; startedAt: number }[] = [];
    // Ya no queda otro: también se prueban los apartados por fallar una y otra vez
    let faulty = false;
    // Si se espera al modelo del paso anterior, se le vuelve a preguntar a él primero
    let stickTo: string | undefined;
    let stickyUsed = false;

    while (true) {
      const list = this.candidates(estTokens, excluded, needsVision, needsTools, stickTo ?? request.prefer, request.work, request.fixed, faulty);

      if (list.length === 0) {
        const wait = this.soonestReturn(estTokens, excluded, needsVision, needsTools, request.fixed, faulty);
        if (wait > 0 && wait <= this.config.maxWaitMs) {
          handlers.onNotice?.(`Todos ${this.favoritesActive() ? "tus favoritos" : "los proveedores"} están en pausa; espero ${Math.ceil(wait / 1000)} s…`);
          await sleep(wait + 500, signal);
          continue;
        }
        if (!faulty) {
          faulty = true;
          continue;
        }
        if (needsVision) {
          // Los que ven imágenes están agotados: seguimos con el resto sin las imágenes
          messages = stripImages(messages);
          needsVision = false;
          // Sin las imágenes ya es otra petición: que la conteste otro no dice nada de los que han fallado
          failed = [];
          faulty = false;
          estTokens = estimateTokens(messages) + estimateTokens(request.tools || []);
          handlers.onNotice?.("Los modelos que aceptan imágenes no están disponibles; sigo sin las imágenes.");
          continue;
        }
        // Solo es que la conversación es demasiado larga si no cabe en ninguno; si cabe, es que todos han fallado (cada
        // uno ha dicho por qué en su aviso)
        const fits = this.slots.some((slot) => this.effectiveContext(slot) >= estTokens && !(needsTools && slot.model.tools === false));
        const favorites = this.favoritesActive();
        let reason = favorites ? "Tus favoritos están agotados o en pausa." : "Todos los proveedores están agotados o en pausa.";
        if (!fits) {
          reason = `Ningún ${favorites ? "favorito" : "modelo"} admite una conversación de ~${Math.round(estTokens * this.tokenScale())} tokens. Usa /compact o /new.`;
        } else if (wait === Infinity) {
          reason = `Ningún ${favorites ? "favorito" : "modelo"} ha podido contestar: arriba está lo que ha fallado en cada uno (/models dice cómo está cada uno).`;
        } else if (wait > 0) {
          reason += ` ${this.firstBack(wait, request.fixed)}`;
        }
        // Es lo que has pedido: que una tarea no pase a otro modelo. Se para y se dice, y tú decides
        if (favorites) {
          reason += " No sigo con otros modelos porque tienes una lista de favoritos: espera, o escribe /favoritos off para usar los demás en esta sesión.";
        }
        // Los de pago no se usan por el tope de gasto: si no queda ninguno gratis, es lo que hay que decir
        const blocked = this.slots.filter((slot) => this.spendBlock(slot));
        if (blocked.length > 0) {
          const free = this.slots.some((slot) => !isPaid(slot.provider, slot.model));
          const why = this.spendReached()
            ? `Has llegado a tu tope de gasto ${this.spendReached()}: ya no uso los modelos de pago. Si quieres seguir con ellos, sube el tope en tu configuración.`
            : `No sé el precio de ${blocked.map((slot) => slot.key).join(", ")} y tienes un tope de gasto: así no lo uso. Pon su precio en tu configuración («price» en el modelo, en dólares por millón de tokens).`;
          reason = free ? `${why} ${reason}` : `${why}${favorites ? " Tus favoritos son de pago: escribe /favoritos off para usar los gratis en esta sesión." : " No hay modelos gratis configurados con los que seguir."}`;
        }
        throw new NoSlotError(reason);
      }

      const slot = list[0];
      let streamedText = false;
      const startedAt = Date.now();
      // Lo que lleva gastado esta llamada a un modelo de pago, por si falla a medias (también se cobra)
      let spentSoFar: Usage | null = null;
      handlers.onAttempt?.(slot.key);
      this.countRequest(slot);

      // Cambio de modelo a mitad de tarea: el nuevo recibe la nota de relevo al final del prompt de sistema
      let sent = messages;
      if (request.handoff && request.previousSlot && request.previousSlot !== slot.key) {
        sent = withHandoff(messages, request.handoff);
      }

      try {
        const result = await this.streamOnce(slot, { ...request, messages: sent }, signal, {
          onText: (text) => {
            streamedText = true;
            handlers.onText?.(text);
          },
          onReasoning: handlers.onReasoning,
          spent: (usage) => (spentSoFar = usage),
        });
        // Contesta bien: se olvida lo que fallaba y lo que decía que iba a tardar, y los que no han podido con esto se apuntan
        delete this.faults[slot.key];
        delete this.longLimits[slot.key];
        this.noteFaults(failed, handlers);
        if (this.lastSlot && this.lastSlot.key !== slot.key) {
          handlers.onNotice?.(`usando ${slot.key}`);
        }
        this.lastSlot = slot;
        this.countTokens(slot, result.usage);
        this.learnTokens(estTokens, result.usage, messages);
        this.noteSpend(slot, result.usage, handlers);
        this.saveState();
        if (result.truncated) {
          debugLog("cortada", slot.key, `llamadas sin ejecutar: ${result.truncated.calls.join(", ") || "ninguna"}`);
        }
        return { ...result, slot };
      } catch (err) {
        if (spentSoFar) {
          this.noteSpend(slot, spentSoFar, handlers);
        }
        this.noteLimits(slot, (err as { headers?: unknown })?.headers);
        if (isAbort(err, signal)) {
          this.saveState();
          throw err;
        }
        const info = classify(err);
        debugLog("error", slot.key, info.kind, String((err as Error)?.message || err));
        const now = Date.now();
        // Si el límite es de toda la cuenta, se pausan todos los modelos del proveedor (también el fijado para un trabajo
        // aunque no esté entre tus favoritos)
        let scope = [slot];
        if (slot.provider.limitScope === "provider") {
          scope = this.allSlots.filter((other) => other.provider === slot.provider);
        }
        let action = "";

        if (info.kind === "params") {
          // Reintentamos el mismo modelo sin stream_options
          this.noStreamUsage[slot.provider.name] = true;
          this.saveState();
          continue;
        } else if (info.kind === "rate") {
          let ms = info.retryAfterMs;
          if (ms <= 0) {
            ms = 60000;
          }
          const says = ms;
          ms = this.pauseFor(scope, ms, startedAt);
          this.setCooldown(scope, now + ms);
          // Es el modelo con el que iba la tarea y vuelve pronto: mejor esperarle que pasarle la tarea a medias a otro
          if (request.stickyWaitMs && !stickyUsed && request.previousSlot === slot.key && ms <= request.stickyWaitMs) {
            stickyUsed = true;
            stickTo = slot.key;
            this.saveState();
            handlers.onNotice?.(`${slot.key}: ${info.detail} → espero ${Math.ceil(ms / 1000)} s para no cambiar de modelo a mitad de la tarea`);
            await sleep(ms + 500, signal);
            continue;
          }
          action = pauseText(says, ms);
        } else if (info.kind === "daily") {
          let until = nextUtcMidnight();
          if (info.retryAfterMs > 0) {
            until = now + this.pauseFor(scope, info.retryAfterMs, startedAt, true);
          }
          this.setCooldown(scope, until);
          action = `pausa hasta ${new Date(until).toLocaleString()}`;
          if (now + info.retryAfterMs > until) {
            action = pauseText(info.retryAfterMs, until - now);
          }
        } else if (info.kind === "server") {
          if (info.stall && this.providerStalled(slot, now)) {
            // Tampoco contestaba otro modelo suyo hace poco: lo que falla es el proveedor. Se pausa entero, y así no se
            // pierde el tiempo de espera con cada uno de sus modelos
            this.setCooldown(
              this.allSlots.filter((other) => other.provider === slot.provider),
              now + Math.max(info.retryAfterMs, PROVIDER_PAUSE_MS),
            );
            action = `pausa ${duration(Math.max(info.retryAfterMs, PROVIDER_PAUSE_MS))} a todo ${slot.provider.label || slot.provider.name} (no contesta ninguno de sus modelos)`;
          } else {
            const ms = this.pauseFor([slot], info.retryAfterMs, startedAt);
            this.setCooldown([slot], now + ms);
            action = ms < info.retryAfterMs ? pauseText(info.retryAfterMs, ms) : `pausa ${duration(ms)}`;
          }
        } else if (info.kind === "auth") {
          // Si la clave falla, fallan todos los modelos de ese proveedor
          for (const other of this.allSlots) {
            if (other.provider === slot.provider) {
              this.skipped.add(other.key);
            }
          }
          action = "proveedor descartado";
        } else if (info.kind === "unsupported") {
          this.unsupported[slot.key] = now + (info.retryAfterMs || DAY_MS);
          this.saveState();
          action = "modelo descartado";
        } else {
          excluded.add(slot.key);
          // Que Claude no quiera contestar a algo no es que falle: con lo siguiente contestará
          if (info.kind === "other" && !(err instanceof ClaudeRefusal)) {
            failed.push({ slot, startedAt });
          }
          action = "pruebo otro";
        }

        this.saveState();
        let prefix = "";
        if (streamedText) {
          prefix = "\n";
        }
        handlers.onNotice?.(`${prefix}${slot.key}: ${info.detail} → ${action}`);
      }
    }
  }

  // Cuándo vuelve el primero, o cuándo se le vuelve a probar si el proveedor dice que tarda más
  private firstBack(wait: number, fixed?: string): string {
    const back = Date.now() + wait;
    const long = this.pool(fixed).find((slot) => Math.abs((this.cooldowns[slot.key] || 0) - back) < 1000 && (this.longLimits[slot.key]?.until || 0) > back);
    if (long) {
      return `El primero dice que vuelve ${whenText(this.longLimits[long.key].until)}, pero lo vuelvo a probar ${whenText(back)} por si es antes.`;
    }
    return `El primero vuelve a las ${new Date(back).toLocaleTimeString()}.`;
  }

  // Una llamada a un proveedor con la API de Anthropic. Si no acepta algo de lo nuevo que se le pide (una beta, el relevo a
  // otro Claude), se repite sin ello y ya no se le vuelve a pedir en esta sesión
  private claudeMemory: Record<string, ClaudeOptions> = {};
  private async claudeOnce(
    slot: Slot,
    request: ChatRequest,
    signal: AbortSignal,
    handlers: { onText: (text: string) => void; onReasoning?: (text: string) => void; alive: (answer: boolean) => void; spent?: (usage: Usage) => void },
  ): Promise<{ message: ChatResult["message"]; usage: Usage | null; truncated?: Truncated }> {
    const reply = await askClaude(slot.claude!, slot.model, request, (this.claudeMemory[slot.provider.name] ??= {}), signal, handlers, shortId);
    if (reply.truncated) {
      // Cortada por max_tokens: las llamadas no se ejecutan, y lo que contestó tampoco vuelve tal cual (llevaría las llamadas)
      if (reply.toolCalls.length === 0 && reply.text.trim() === "") {
        throw new Error("se ha quedado sin tokens de salida antes de contestar");
      }
      return { message: { role: "assistant", content: reply.text }, usage: reply.usage, truncated: { calls: reply.toolCalls.map((call) => toolName(call)) } };
    }
    if (reply.toolCalls.length === 0 && reply.text.trim() === "") {
      throw new Error("respuesta vacía del modelo");
    }
    const message: ChatResult["message"] = { role: "assistant", content: reply.text, anthropic_content: reply.content };
    if (reply.toolCalls.length > 0) {
      message.content = reply.text.length > 0 ? reply.text : null;
      message.tool_calls = reply.toolCalls;
    }
    return { message, usage: reply.usage };
  }

  // Una sola llamada en streaming; junta el texto y las llamadas a herramientas
  private async streamOnce(
    slot: Slot,
    request: ChatRequest,
    signal: AbortSignal | undefined,
    handlers: { onText: (text: string) => void; onReasoning?: (text: string) => void; spent?: (usage: Usage) => void },
  ): Promise<{ message: ChatResult["message"]; usage: Usage | null; truncated?: Truncated }> {
    const params: Record<string, unknown> = {
      model: slot.model.id,
      messages: prepareMessages(slot, request.messages),
      stream: true,
    };
    if (request.tools && request.tools.length > 0) {
      params.tools = request.tools;
      params.tool_choice = "auto";
    }
    // Para reconocer las llamadas que algunos modelos escriben como texto en vez de mandarlas aparte (textcalls.ts)
    const toolNames = new Set<string>();
    for (const tool of request.tools || []) {
      const name = (tool as { function?: { name?: unknown } }).function?.name;
      if (typeof name === "string") {
        toolNames.add(name);
      }
    }
    if (request.temperature !== undefined) {
      params.temperature = request.temperature;
    }
    if (slot.model.reasoningEffort) {
      params.reasoning_effort = slot.model.reasoningEffort;
    }
    if (slot.provider.streamUsage !== false && !this.noStreamUsage[slot.provider.name]) {
      params.stream_options = { include_usage: true };
    }

    // Hasta que empieza a contestar se le da poco tiempo (más si tiene mucho que leer): si no, se prueba otro. Cuando
    // ya escribe, solo se corta si deja de mandar datos mucho rato. Los modelos de tu ordenador pueden tardar en
    // empezar: con ellos se espera como siempre
    const firstMs = slot.provider.local ? IDLE_MS : firstResponseMs(this.firstWait(slot), estimateTokens(params.messages));
    const startedAt = Date.now();
    let started = false;
    const idle = new AbortController();
    let combined: AbortSignal = idle.signal;
    if (signal) {
      combined = AbortSignal.any([signal, idle.signal]);
    }
    let idleTimer = setTimeout(() => idle.abort(), firstMs);
    // Cada trozo que llega cuenta como que sigue vivo; empezar a contestar es mandar texto, razonamiento o herramientas
    const bump = (answer: boolean) => {
      if (!started && !answer) {
        return;
      }
      if (!started) {
        started = true;
        this.noteSpeed(slot, Date.now() - startedAt);
      }
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(), IDLE_MS);
    };

    let content = "";
    // Lo que empieza como una llamada escrita como texto no se enseña hasta saber si lo es
    let holding = toolNames.size > 0;
    let usage: Usage | null = null;
    // Por qué ha terminado de escribir: «length» es que se ha quedado sin tokens de salida
    let finish: unknown = null;
    interface PartialCall {
      id: string;
      name: string;
      args: string;
      extra?: unknown;
    }
    const calls: PartialCall[] = [];
    const byIndex = new Map<number, PartialCall>();
    const byId = new Map<string, PartialCall>();

    try {
      if (slot.claude) {
        return await this.claudeOnce(slot, request, combined, { ...handlers, alive: bump });
      }
      // withResponse para leer las cabeceras: algunos proveedores dicen ahí cuántas peticiones te quedan
      const { data, response } = await slot.client.chat.completions.create(params as any, { signal: combined }).withResponse();
      this.noteLimits(slot, response.headers);
      const stream = data as unknown as AsyncIterable<any>;

      for await (const chunk of stream) {
        bump(false);
        // Algunos proveedores mandan el error dentro del stream
        if (chunk && chunk.error) {
          const apiError = new Error(chunk.error.message || JSON.stringify(chunk.error) || "error en el stream");
          throw apiError;
        }
        const reported = chunk?.usage || chunk?.x_groq?.usage;
        if (reported && typeof reported.prompt_tokens === "number") {
          usage = { prompt: reported.prompt_tokens || 0, completion: reported.completion_tokens || 0 };
        }
        const choice = chunk?.choices?.[0];
        if (choice?.finish_reason) {
          finish = choice.finish_reason;
        }
        if (!choice || !choice.delta) {
          continue;
        }
        const delta = choice.delta;

        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === "string" && reasoning.length > 0) {
          bump(true);
          handlers.onReasoning?.(reasoning);
        }

        if (typeof delta.content === "string" && delta.content.length > 0) {
          bump(true);
          content += delta.content;
          if (!holding) {
            handlers.onText(delta.content);
          } else if (!couldBeTextCall(content)) {
            // No era una llamada: sale de golpe lo guardado y lo demás según llega
            holding = false;
            handlers.onText(content);
          }
        }

        if (Array.isArray(delta.tool_calls)) {
          bump(true);
          for (const tc of delta.tool_calls) {
            let entry: PartialCall | undefined;
            if (typeof tc.index === "number") {
              entry = byIndex.get(tc.index);
            } else if (tc.id) {
              entry = byId.get(tc.id);
            } else {
              entry = calls[calls.length - 1];
            }
            if (!entry) {
              entry = { id: "", name: "", args: "" };
              calls.push(entry);
              if (typeof tc.index === "number") {
                byIndex.set(tc.index, entry);
              }
            }
            if (tc.id && !entry.id) {
              entry.id = tc.id;
              byId.set(tc.id, entry);
            }
            if (tc.function?.name && !entry.name) {
              entry.name = tc.function.name;
            }
            if (tc.function?.arguments) {
              entry.args += tc.function.arguments;
            }
            if (tc.extra_content) {
              entry.extra = tc.extra_content;
            }
          }
        }
      }
    } catch (err) {
      if (idle.signal.aborted && !signal?.aborted) {
        if (!started) {
          this.noteSpeed(slot, firstMs);
          throw new Error(`no ha empezado a contestar en ${duration(firstMs)}`);
        }
        throw new Error("el proveedor dejó de responder (timeout)");
      }
      throw err;
    } finally {
      clearTimeout(idleTimer);
    }

    const toolCalls: ChatCompletionMessageToolCall[] = [];
    for (const call of calls) {
      if (!call.name) {
        continue;
      }
      let args = call.args;
      if (args.trim() === "") {
        args = "{}";
      }
      // Usamos ids propios para que el historial funcione al cambiar de proveedor
      const toolCall: any = { id: shortId(), type: "function", function: { name: call.name, arguments: args } };
      if (call.extra) {
        toolCall.extra_content = call.extra;
      }
      toolCalls.push(toolCall);
    }

    if (cutByLength(finish)) {
      return this.cutReply(content, holding, toolCalls, toolNames, usage);
    }

    if (holding && content.trim() !== "") {
      const written = toolCalls.length === 0 ? parseTextCalls(content, toolNames) : null;
      if (written) {
        debugLog("llamadas escritas como texto", slot.key, written.map((call) => call.name).join(", "));
        for (const call of written) {
          const toolCall: any = { id: shortId(), type: "function", function: { name: call.name, arguments: call.arguments } };
          toolCalls.push(toolCall);
        }
        content = "";
      } else {
        handlers.onText(content);
      }
    }

    if (toolCalls.length === 0 && content.trim() === "") {
      throw new Error("respuesta vacía del modelo");
    }

    if (toolCalls.length > 0) {
      let finalContent: string | null = null;
      if (content.length > 0) {
        finalContent = content;
      }
      return { message: { role: "assistant", content: finalContent, tool_calls: toolCalls }, usage };
    }
    return { message: { role: "assistant", content }, usage };
  }

  // Una respuesta cortada por el límite de tokens de salida: lo escrito se queda, y las llamadas a herramientas se quitan
  // (también las escritas como texto) para que nada las ejecute con los argumentos a medias
  private cutReply(
    content: string,
    holding: boolean,
    toolCalls: ChatCompletionMessageToolCall[],
    toolNames: ReadonlySet<string>,
    usage: Usage | null,
  ): { message: ChatResult["message"]; usage: Usage | null; truncated: Truncated } {
    const calls = toolCalls.map((call) => toolName(call));
    if (holding && content.trim() !== "") {
      // Lo guardado sin enseñar empieza como una llamada escrita como texto: es una llamada a medias, no texto para ti
      const named = /"name"\s*:\s*"([^"]+)"/.exec(content)?.[1];
      calls.push(named && toolNames.has(named) ? named : "?");
      content = "";
    }
    if (calls.length === 0 && content.trim() === "") {
      throw new Error("se ha quedado sin tokens de salida antes de contestar");
    }
    return { message: { role: "assistant", content }, usage, truncated: { calls } };
  }
}

function toolName(call: ChatCompletionMessageToolCall): string {
  return call.type === "function" ? call.function.name : "?";
}
