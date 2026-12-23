// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Lo que cuestan los modelos de pago (Claude con tu clave de Anthropic, o los que tú marques): el precio de cada uno, el
// coste en dólares (USD, la moneda en que cobra Anthropic) de cada llamada y lo gastado hoy, que se guarda en
// ~/.vipcode/spend.json para que lo vean todas las ventanas de vipcode abiertas a la vez
import fs from "node:fs";
import type { ModelConfig, ModelPrice, ProviderConfig } from "./config.js";
import { language, t } from "./i18n.js";
import { SPEND_PATH, writeFileAtomic } from "./paths.js";

// Un precio con tramos: algunos modelos cobran más si la petición es larga (Haiku 5.5, por encima de 100.000 tokens)
export interface PriceTable extends ModelPrice {
  longPrompt?: ModelPrice & { above: number };
}

// Precios oficiales de Anthropic en dólares (USD) por millón de tokens: entrada, escritura en la caché de 5 minutos y de
// 1 hora, lectura de la caché y salida. Sacados de https://platform.claude.com/docs/en/about-claude/pricing (diciembre
// de 2026). Si Anthropic los cambia, se cambian aquí (o cada uno en su configuración, con «price» en el modelo)
export const CLAUDE_PRICES: Record<string, PriceTable> = {
  "claude-opus-5-6": { input: 4, cacheWrite: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  "claude-sonnet-5-6": { input: 2, cacheWrite: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  "claude-haiku-5-5": {
    input: 0.1,
    cacheWrite: 0.125,
    cacheWrite1h: 0.2,
    cacheRead: 0.01,
    output: 0.5,
    // Una petición de más de 100.000 tokens de entrada (contando los de la caché) se cobra entera a este precio
    longPrompt: { above: 100000, input: 0.5, cacheWrite: 0.625, cacheWrite1h: 1, cacheRead: 0.05, output: 2.5 },
  },
  // Otros Claude que puedes añadir a mano en tu configuración
  "claude-fable-5-2": { input: 8, cacheWrite: 10, cacheWrite1h: 16, cacheRead: 0.2, output: 40 },
  "claude-fable-5-1": { input: 10, cacheWrite: 12.5, cacheWrite1h: 20, cacheRead: 0.25, output: 50 },
  "claude-fable-5": { input: 10, cacheWrite: 12.5, cacheWrite1h: 20, cacheRead: 1, output: 50 },
  "claude-mythos-5-2": { input: 8, cacheWrite: 10, cacheWrite1h: 16, cacheRead: 0.2, output: 40 },
  "claude-mythos-5-1": { input: 10, cacheWrite: 12.5, cacheWrite1h: 20, cacheRead: 0.25, output: 50 },
  "claude-opus-5": { input: 5, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  "claude-opus-4-8": { input: 5, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  "claude-opus-4-7": { input: 5, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  "claude-opus-4-6": { input: 5, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  "claude-sonnet-5": { input: 2, cacheWrite: 2.5, cacheWrite1h: 4, cacheRead: 0.2, output: 10 },
  "claude-sonnet-4-6": { input: 3, cacheWrite: 3.75, cacheWrite1h: 6, cacheRead: 0.3, output: 15 },
  "claude-haiku-4-5": { input: 1, cacheWrite: 1.25, cacheWrite1h: 2, cacheRead: 0.1, output: 5 },
};

// Los tokens de una llamada. prompt es toda la entrada (con la caché); el desglose solo lo da la API de Anthropic
export interface CostUsage {
  prompt: number;
  completion: number;
  // Entrada sin caché, escrita en la caché (5 minutos y 1 hora) y leída de la caché
  input?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  cacheRead?: number;
  // El modelo que contestó de verdad (con el relevo del servidor de Anthropic puede ser otro Claude)
  model?: string;
  // Con ese relevo, lo que gastaron antes los que rechazaron la petición (lo que se cobra de ello)
  declined?: CostUsage[];
}

function validNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// Un precio de la configuración: entrada y salida obligatorias; la caché, si no se dice, como cobra Anthropic (escribir
// 1,25 veces la entrada y leer una décima parte). Si algo no es un número, no hay precio (coste desconocido, no 0)
export function validPrice(value: unknown): ModelPrice | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const price = value as Record<string, unknown>;
  if (!validNumber(price.input) || !validNumber(price.output)) {
    return null;
  }
  for (const key of ["cacheWrite", "cacheWrite1h", "cacheRead"]) {
    if (price[key] !== undefined && !validNumber(price[key])) {
      return null;
    }
  }
  return {
    input: price.input,
    output: price.output,
    cacheWrite: (price.cacheWrite as number | undefined) ?? price.input * 1.25,
    cacheWrite1h: (price.cacheWrite1h as number | undefined) ?? price.input * 2,
    cacheRead: (price.cacheRead as number | undefined) ?? price.input * 0.1,
  };
}

// La API oficial de Anthropic: el proveedor «anthropic» del catálogo o cualquiera que vaya a api.anthropic.com. A otros
// servidores que hablan como Anthropic (una pasarela de tu empresa…) no se les supone el precio: lo pones tú
function officialAnthropic(provider: ProviderConfig): boolean {
  if (provider.name === "anthropic" && !provider.custom) {
    return true;
  }
  try {
    return new URL(provider.baseURL).hostname.toLowerCase() === "api.anthropic.com";
  } catch {
    return false;
  }
}

// De pago: la API oficial de Anthropic siempre; si no, lo dice el proveedor («paid»), o habla como Anthropic, o el modelo
// tiene precio. Con «"paid": false» en tu configuración se trata como gratis (por ejemplo un servidor tuyo que habla como
// Anthropic), pero no la API oficial: así un proyecto no puede saltarse tu tope de gasto
export function isPaid(provider: ProviderConfig, model: ModelConfig): boolean {
  if (officialAnthropic(provider)) {
    return true;
  }
  if (typeof provider.paid === "boolean") {
    return provider.paid;
  }
  if (provider.api === "anthropic") {
    return true;
  }
  const price = validPrice(model.price);
  return price !== null && (price.input > 0 || price.output > 0);
}

// El precio de un modelo: el de tu configuración y, si no hay, el oficial (solo con la API oficial de Anthropic). null si
// no se sabe
export function priceFor(provider: ProviderConfig, model: ModelConfig, served?: string): PriceTable | null {
  const own = validPrice(model.price);
  if (own) {
    return own;
  }
  if (!officialAnthropic(provider)) {
    return null;
  }
  // Algunos llevan la fecha detrás (claude-haiku-4-5-20251001): cuestan lo mismo
  const official = (id: string) => CLAUDE_PRICES[id.replace(/-\d{8}$/, "")];
  return (served && official(served)) || official(model.id) || null;
}

// Lo que cuesta una llamada en dólares. Sin desglose (proveedores compatibles con OpenAI), toda la entrada al precio normal
export function costOf(price: PriceTable, usage: CostUsage): number {
  const hasDetail = [usage.input, usage.cacheWrite, usage.cacheWrite1h, usage.cacheRead].some((value) => validNumber(value));
  const input = hasDetail ? usage.input || 0 : usage.prompt;
  const cacheWrite = hasDetail ? usage.cacheWrite || 0 : 0;
  const cacheWrite1h = hasDetail ? usage.cacheWrite1h || 0 : 0;
  const cacheRead = hasDetail ? usage.cacheRead || 0 : 0;
  let rate: ModelPrice = price;
  const total = input + cacheWrite + cacheWrite1h + cacheRead;
  if (price.longPrompt && total > price.longPrompt.above) {
    rate = price.longPrompt;
  }
  const perToken = (value: number | undefined, fallback: number) => (validNumber(value) ? value : fallback) / 1_000_000;
  return (
    input * perToken(rate.input, 0) +
    cacheWrite * perToken(rate.cacheWrite, rate.input * 1.25) +
    cacheWrite1h * perToken(rate.cacheWrite1h, rate.input * 2) +
    cacheRead * perToken(rate.cacheRead, rate.input * 0.1) +
    usage.completion * perToken(rate.output, 0)
  );
}

// Lo que cuesta una llamada con lo que gastaron antes los Claude que la rechazaron, cada uno a su precio
export function totalCost(provider: ProviderConfig, model: ModelConfig, price: PriceTable, usage: CostUsage): number {
  return (usage.declined || []).reduce((sum, one) => sum + costOf(priceFor(provider, model, one.model) || price, one), costOf(price, usage));
}

// Un tope de la configuración en dólares: un número mayor que 0, o nada (0 = sin tope)
export function capValue(value: unknown): number {
  const n = typeof value === "string" ? Number(value.replace(",", ".")) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

// El tope que vale cuando hay uno tuyo y otro del proyecto: el proyecto puede ponerlo más bajo, pero no subirlo ni quitarlo
export function stricterCap(own: unknown, project: unknown): number {
  const mine = capValue(own);
  const theirs = capValue(project);
  if (mine > 0 && theirs > 0) {
    return Math.min(mine, theirs);
  }
  return mine || theirs;
}

// «0,12 $»; las cantidades pequeñas, con más decimales para que no salgan como 0
export function formatUSD(value: number): string {
  if (value > 0 && value < 0.0001) {
    return t("menos de 0,0001 $");
  }
  const decimals = value > 0 && value < 0.01 ? 4 : 2;
  const amount = value.toFixed(decimals);
  return language() === "en" ? `$${amount}` : `${amount.replace(".", ",")} $`;
}

// El día de hoy en tu hora (el tope diario empieza a medianoche, la tuya)
export function localDay(time = Date.now()): string {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface SpendDay {
  day: string;
  // Dólares gastados hoy en los modelos de pago (los de precio conocido)
  total: number;
  models: Record<string, number>;
}

function emptyDay(): SpendDay {
  return { day: localDay(), total: 0, models: {} };
}

// Lo gastado hoy, según el fichero (lo que hayan gastado también otras ventanas de vipcode)
export function readSpend(): SpendDay {
  try {
    const data = JSON.parse(fs.readFileSync(SPEND_PATH, "utf8")) as Partial<SpendDay>;
    if (data.day === localDay() && validNumber(data.total)) {
      const models: Record<string, number> = {};
      for (const [key, value] of Object.entries(data.models || {})) {
        if (validNumber(value)) {
          models[key] = value;
        }
      }
      return { day: data.day, total: data.total, models };
    }
  } catch {
    // no hay fichero o no se puede leer: hoy no se ha gastado nada
  }
  return emptyDay();
}

// Suma lo de una llamada a lo de hoy. Se vuelve a leer el fichero justo antes para no pisar lo que haya apuntado otra
// ventana de vipcode
export function addSpend(key: string, cost: number): SpendDay {
  const day = readSpend();
  day.total += cost;
  day.models[key] = (day.models[key] || 0) + cost;
  try {
    writeFileAtomic(SPEND_PATH, JSON.stringify(day, null, 2));
  } catch {
    // si no se puede guardar, al menos vale para esta ventana
  }
  return day;
}
