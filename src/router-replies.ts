// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { claudeProblem } from "./anthropic.js";
import type { ProviderConfig } from "./config.js";
import { isText, t } from "./i18n.js";
import { limitName, parseDuration, retryFromHeaders, retryFromMessage } from "./pauses.js";
import type { LimitSnapshot, LimitWindow } from "./router-types.js";

// Entender lo que contesta un proveedor cuando no es la respuesta sin más: por qué ha fallado, si la ha cortado y cuánto dice
// en las cabeceras que te queda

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

export const DAY_MS = 24 * 60 * 60 * 1000;

export function isAbort(err: unknown, signal?: AbortSignal): boolean {
  if (signal && signal.aborted) {
    return true;
  }
  const name = (err as Error)?.name || "";
  return name === "AbortError" || name === "APIUserAbortError";
}

// Decide qué hacer con un error del proveedor
export function classify(err: unknown): Classified {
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
  if (isText(message, "no ha empezado a contestar en {0}")) {
    return { kind: "server", retryAfterMs: 5 * 60000, detail: message, stall: true };
  }
  if (err instanceof OpenAI.APIConnectionError || err instanceof Anthropic.APIConnectionError) {
    return { kind: "server", retryAfterMs: 30000, detail: t("sin conexión"), stall: true };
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
    return { kind: "params", retryAfterMs: 0, detail: t("no acepta stream_options") };
  }
  if (
    status === 401 ||
    /api key not valid|invalid api key|incorrect api key|invalid_api_key|api_key_invalid|invalid authentication|authentication failed|missing or invalid api key/.test(lower)
  ) {
    return { kind: "auth", retryAfterMs: 0, detail: t("clave inválida o sin permiso") };
  }
  if (status === 403) {
    if (/model|region|not available|access to/.test(lower)) {
      return { kind: "unsupported", retryAfterMs: DAY_MS, detail: t("sin acceso a este modelo") };
    }
    return { kind: "auth", retryAfterMs: 0, detail: t("clave inválida o sin permiso") };
  }
  if (status === 402 || /insufficient (credits|balance|quota)|credit balance|payment required/.test(lower)) {
    return { kind: "daily", retryAfterMs, detail: t("sin créditos") };
  }
  if (status === 429 || /rate.?limit|too many requests|quota exceeded|resource_exhausted|resource exhausted/.test(lower)) {
    if (/limit:\s*0\b|"limit":\s*0\b|limit 0\b/.test(lower)) {
      return { kind: "unsupported", retryAfterMs: 7 * DAY_MS, detail: t("no incluido en el plan gratis") };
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
    return { kind: "context", retryAfterMs: 0, detail: t("conversación demasiado larga para este modelo") };
  }
  if (
    status === 404 ||
    /model.{0,40}(not found|does not exist|not exist|no longer|decommissioned|deprecated|unknown|invalid|not available|not supported)|no endpoints found|unknown model|invalid model|model_not_found|does not support (tools|tool|function)|tools? (use |calling )?(is |are )?not supported|function calling is not|tool_choice.{0,30}not supported/.test(lower)
  ) {
    return { kind: "unsupported", retryAfterMs: DAY_MS, detail: t("modelo no disponible o sin soporte de herramientas") };
  }
  if (status >= 500 || /overloaded|unavailable|timeout|timed out|econnreset|socket hang up|bad gateway/.test(lower) || isText(original, "el proveedor dejó de responder (timeout)")) {
    // 503 es que está saturado (le llegan demasiadas peticiones), no que se haya roto: se dice así, que no alarme. Un pico
    // de demanda dura minutos (Gemini 3.8 Flash tardaba 90 s en contestar «12:15» o devolvía 503): a los 30 s volvería
    // a fallar, así que se deja más rato y mientras se usan otros
    if (status === 503 || /overloaded|high demand/.test(lower)) {
      return { kind: "server", retryAfterMs: retryAfterMs || 120000, detail: t`saturado${status ? ` (${status})` : ""}` };
    }
    // 502 y 504 los da la pasarela del proveedor cuando lo de detrás no contesta
    return { kind: "server", retryAfterMs: 30000, detail: status ? t`error del servidor (${status})` : t("el servidor no responde"), stall: !status || status === 502 || status === 504 };
  }
  if (isText(original, "respuesta vacía del modelo")) {
    return { kind: "other", retryAfterMs: 0, detail: t("respuesta vacía") };
  }
  // Sin repetir el código si el mensaje ya empieza por él («400 400 …»)
  const shown = status && !original.startsWith(String(status)) ? `${status} ${original}` : original;
  return { kind: "other", retryAfterMs: 0, detail: shown.trim().slice(0, 160) };
}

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
