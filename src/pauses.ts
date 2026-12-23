// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { locale, t } from "./i18n.js";

// Cuánto se deja descansar a un modelo: qué límite es según lo que dice el proveedor que falta, hasta dónde se le cree y
// cuánto se aparta a uno que falla una y otra vez

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// Lo que dura un límite por minuto y uno por hora, con un poco de margen (los relojes no van iguales)
const MINUTE_LIMIT_MS = 2 * MINUTE_MS;
const HOUR_LIMIT_MS = 65 * MINUTE_MS;
const DAY_LIMIT_MS = 25 * HOUR_MS;

// Ninguna pausa dura más que esto, diga lo que diga el proveedor: como mucho se le pregunta una vez al día
export const MAX_PAUSE_MS = DAY_MS;
// La primera vez que un proveedor dice que tarda más de una hora sin decir que sea un límite diario, se le vuelve a probar
// en este rato; si dice otra vez lo mismo, en cuatro veces más (10 min, 40 min, 2 h 40 min, 10 h 40 min, 24 h)
const FIRST_CHECK_MS = 10 * MINUTE_MS;

// Un modelo que falla (errores raros, respuestas vacías) no se aparta a la primera: le puede pasar a cualquiera. A la segunda
// seguida, 5 min, y tres veces más cada vez (5, 15, 45 min) hasta una hora
const FAULTS_BEFORE_PAUSE = 2;
const FIRST_FAULT_PAUSE_MS = 5 * MINUTE_MS;
const MAX_FAULT_PAUSE_MS = HOUR_MS;

const UNITS: [RegExp, number][] = [
  [/^(ms|milliseconds?)$/, 1],
  [/^s/, 1000],
  [/^m/, MINUTE_MS],
  [/^h/, HOUR_MS],
  [/^d/, DAY_MS],
];
const AMOUNT = String.raw`\d+(?:\.\d+)?\s*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)(?![a-z])`;

// "1m25.5s", "7.66s", "2h3m", "450ms", "10 days", "1 minute and 5 seconds" → milisegundos (0 si no hay ninguna duración)
export function parseDuration(text: string): number {
  let ms = 0;
  for (const [amount] of text.toLowerCase().matchAll(new RegExp(AMOUNT, "g"))) {
    const unit = amount.replace(/^[\d.\s]+/, "");
    ms += Number.parseFloat(amount) * (UNITS.find(([pattern]) => pattern.test(unit))?.[1] ?? 0);
  }
  return Math.ceil(ms);
}

// Gemini manda "retryDelay": "41s", Groq "Please try again in 1m25.5s", otros "Please wait 52 seconds before retrying"
const RETRY_DELAY = /retry_?delay["'\s:=]+["']?(\d+(?:\.\d+)?s)/i;
const TRY_AGAIN = new RegExp(String.raw`(?:(?:try again|retry)\s+(?:in|after)|please wait)\s+(${AMOUNT}(?:(?:\s|,|and\b)*${AMOUNT})*)`, "i");

export function retryFromMessage(message: string): number {
  const found = RETRY_DELAY.exec(message) || TRY_AGAIN.exec(message);
  return found ? parseDuration(found[1]) : 0;
}

// Lo que dicen las cabeceras Retry-After (segundos o fecha; alguno manda la fecha en segundos o milisegundos) y
// retry-after-ms
export function retryFromHeaders(headers: unknown, now = Date.now()): number {
  const h = headers as Headers | undefined;
  if (!h || typeof h.get !== "function") {
    return 0;
  }
  const ms = Number(h.get("retry-after-ms") || 0);
  if (ms > 0 && Number.isFinite(ms)) {
    return ms;
  }
  const retryAfter = (h.get("retry-after") || "").trim();
  if (retryAfter === "") {
    return 0;
  }
  const n = Number(retryAfter);
  let wait = Date.parse(retryAfter) - now;
  if (!Number.isNaN(n)) {
    wait = n * 1000;
    if (n > 1e12) {
      wait = n - now;
    } else if (n > 1e9) {
      wait = n * 1000 - now;
    }
  }
  return Number.isFinite(wait) ? Math.max(0, wait) : 0;
}

// Justo el cambio de mes (UTC), con unos minutos de margen: así acaban los límites mensuales. Los «888070 s» que mandó OVHcloud
// el 21-12-2026 a las 17:19 eran hasta el 1 de enero a las 0:00
function endsMonth(time: number): boolean {
  const date = new Date(time + 5 * MINUTE_MS);
  return date.getUTCDate() === 1 && date.getUTCHours() === 0 && date.getUTCMinutes() < 10;
}

// Qué límite es, para decirlo: lo que falta para que vuelva nunca es más que lo que dura el límite. «said» es de qué límite
// habla el mensaje del proveedor, si lo dice (a uno diario le puede faltar un minuto)
export function limitName(ms: number, said?: "hour" | "day" | "month", now = Date.now()): string {
  if (said === "month" || (ms > DAY_LIMIT_MS && endsMonth(now + ms))) {
    return t("límite mensual agotado");
  }
  if (ms > DAY_LIMIT_MS) {
    return t("límite de varios días");
  }
  if (said === "day") {
    return t("límite diario agotado");
  }
  if (ms > HOUR_LIMIT_MS) {
    return t("límite diario");
  }
  if (ms > MINUTE_LIMIT_MS || said === "hour") {
    return t("límite por hora");
  }
  // Sin decir cuánto falta no se sabe de cuándo es
  return ms > 0 ? t("límite por minuto") : t("límite de peticiones");
}

// Cuánto se le deja en pausa si dice que vuelve dentro de «ms». Hasta una hora se le cree. Más, si no dice que sea un límite
// diario (daily), se le vuelve a probar antes, y cada vez más tarde si lo repite («times»: cuántas veces seguidas lo ha
// dicho). Puede no ser verdad, o ya no: muchos límites son por IP, y basta con cambiar de red
export function limitPause(ms: number, times: number, daily = false): number {
  if (ms <= HOUR_LIMIT_MS) {
    return ms;
  }
  const check = daily ? MAX_PAUSE_MS : FIRST_CHECK_MS * 4 ** Math.max(0, Math.min(times, 10) - 1);
  return Math.min(ms, check, MAX_PAUSE_MS);
}

// Cuánto se aparta a un modelo que ha fallado «count» veces seguidas (0: todavía no)
export function faultPause(count: number): number {
  if (count < FAULTS_BEFORE_PAUSE) {
    return 0;
  }
  return Math.min(MAX_FAULT_PAUSE_MS, FIRST_FAULT_PAUSE_MS * 3 ** Math.min(count - FAULTS_BEFORE_PAUSE, 10));
}

// «40 s», «35 min», «2 h 40 min», «10 días»
export function waitText(ms: number): string {
  if (ms <= MINUTE_LIMIT_MS) {
    return `${Math.ceil(ms / 1000)} s`;
  }
  const minutes = Math.round(ms / MINUTE_MS);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  if (ms < 2 * DAY_MS) {
    const rest = minutes % 60;
    return `${Math.floor(minutes / 60)} h${rest > 0 ? ` ${rest} min` : ""}`;
  }
  return t`${Math.round(ms / DAY_MS)} días`;
}

// Cuándo es: «a las 18:30», «mañana a las 9:05» o, más lejos, «el 2 de enero»
export function whenText(time: number, now = Date.now()): string {
  const date = new Date(time);
  const hour = date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) {
    return t`a las ${hour}`;
  }
  if (date.toDateString() === new Date(now + DAY_MS).toDateString()) {
    return t`mañana a las ${hour}`;
  }
  return t`el ${date.toLocaleDateString(locale(), { day: "numeric", month: "long" })}`;
}
