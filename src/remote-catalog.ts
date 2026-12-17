// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import { CATALOG } from "./catalog.js";
import type { Config } from "./config.js";
import { debugLog } from "./debug.js";
import { REPO_URL, VERSION } from "./meta.js";
import { RETIRED_PATH, ensureHomeDir, writeFileAtomic } from "./paths.js";

// Modelos retirados: los modelos gratis desaparecen sin aviso. La vigilancia diaria del repositorio
// (scripts/vigilar.mjs) publica cuáles del catálogo ya no están en la lista de su proveedor (dos días distintos), y vipcode se los salta sin
// esperar a una versión nueva.
//
// Lo que se descarga solo puede QUITAR modelos del catálogo que trae vipcode: nunca añade proveedores, modelos, URLs ni
// cabeceras, así que no puede cambiar a dónde van tus datos ni tus claves. Si algo del fichero no cuadra, se ignora
// entero. La petición no lleva nada tuyo (solo «vipcode/<versión>» como programa).

// Como mucho una descarga al día
export const RETIRED_CHECK_MS = 24 * 60 * 60 * 1000;
// Lo más que se descarga y lo más que puede traer
export const RETIRED_MAX_BYTES = 64 * 1024;
export const RETIRED_MAX_ENTRIES = 200;
// Si retira más que esta parte de todo el catálogo, algo va mal: se ignora
export const RETIRED_MAX_SHARE = 0.25;
// Una lista más vieja que esto ya no vale (si la vigilancia dejara de publicar, los modelos no se quedarían quitados
// para siempre)
export const RETIRED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10000;

// Dónde la publica la vigilancia: un recurso de la release fija «vigilancia» del repositorio
const DEFAULT_URL = `${REPO_URL}/releases/download/vigilancia/modelos-retirados.json`;

export interface RetiredList {
  formato: 1;
  generado: string;
  retirados: { proveedor: string; modelo: string; desde?: string }[];
}

type Check = { ok: true; list: RetiredList } | { ok: false; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function onlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

// Comprueba la forma de la lista entera: el formato, la fecha, el número de modelos y los tipos. Si algo no cuadra, no
// vale nada de ella. Devuelve una copia limpia (sin nada más de lo que traiga)
export function validateRetired(data: unknown, now = Date.now()): Check {
  if (!isObject(data) || !onlyKeys(data, ["formato", "generado", "retirados"])) {
    return { ok: false, reason: "no tiene el formato esperado" };
  }
  if (data.formato !== 1) {
    return { ok: false, reason: `formato desconocido (${String(data.formato).slice(0, 20)})` };
  }
  const generated = typeof data.generado === "string" && STAMP.test(data.generado) ? Date.parse(data.generado) : NaN;
  if (!Number.isFinite(generated)) {
    return { ok: false, reason: "la fecha no vale" };
  }
  if (generated > now + 24 * 60 * 60 * 1000) {
    return { ok: false, reason: "la fecha es del futuro" };
  }
  if (generated < now - RETIRED_MAX_AGE_MS) {
    return { ok: false, reason: "es demasiado vieja" };
  }
  if (!Array.isArray(data.retirados) || data.retirados.length > RETIRED_MAX_ENTRIES) {
    return { ok: false, reason: "la lista de modelos no vale" };
  }
  const seen = new Set<string>();
  const clean: RetiredList["retirados"] = [];
  for (const entry of data.retirados) {
    if (!isObject(entry) || !onlyKeys(entry, ["proveedor", "modelo", "desde"])) {
      return { ok: false, reason: "un modelo no tiene el formato esperado" };
    }
    const { proveedor, modelo, desde } = entry;
    if (typeof proveedor !== "string" || !/^[\w.-]{1,64}$/.test(proveedor) || typeof modelo !== "string" || modelo.length === 0 || modelo.length > 200) {
      return { ok: false, reason: "un modelo no tiene el formato esperado" };
    }
    if (desde !== undefined && (typeof desde !== "string" || !DAY.test(desde) || !Number.isFinite(Date.parse(desde)))) {
      return { ok: false, reason: "una fecha no vale" };
    }
    const key = `${proveedor}/${modelo}`;
    if (seen.has(key)) {
      return { ok: false, reason: "hay un modelo repetido" };
    }
    seen.add(key);
    clean.push(desde === undefined ? { proveedor, modelo } : { proveedor, modelo, desde });
  }
  return { ok: true, list: { formato: 1, generado: data.generado as string, retirados: clean } };
}

// Lo que se retira de verdad con el catálogo de esta versión: solo pares proveedor/modelo que ya están en el catálogo
// integrado (los que no, se saltan: serán de otra versión de vipcode, y no pueden añadir nada). Y nunca deja a nadie sin
// modelos: si quitaría un proveedor entero o demasiados de golpe, no vale nada de la lista
export function applicableRetired(list: RetiredList): { ok: true; retired: Map<string, string> } | { ok: false; reason: string } {
  const providers = CATALOG.filter((provider) => !provider.local && provider.models.length > 0);
  const total = providers.reduce((sum, provider) => sum + provider.models.length, 0);
  const retired = new Map<string, string>();
  const perProvider = new Map<string, number>();
  for (const entry of list.retirados) {
    const provider = providers.find((one) => one.name === entry.proveedor);
    if (!provider || !provider.models.some((model) => model.id === entry.modelo)) {
      continue;
    }
    retired.set(`${entry.proveedor}/${entry.modelo}`, entry.desde || "");
    perProvider.set(provider.name, (perProvider.get(provider.name) || 0) + 1);
  }
  for (const provider of providers) {
    if ((perProvider.get(provider.name) || 0) >= provider.models.length) {
      return { ok: false, reason: `quitaría todos los modelos de ${provider.name}` };
    }
  }
  if (retired.size > total * RETIRED_MAX_SHARE) {
    return { ok: false, reason: `quitaría ${retired.size} de los ${total} modelos del catálogo` };
  }
  return { ok: true, retired };
}

interface Cache {
  // Última vez que se intentó descargar (aunque fallara: como mucho una vez al día)
  checked?: number;
  list?: RetiredList | null;
}

function readCache(): Cache {
  try {
    const data = JSON.parse(fs.readFileSync(RETIRED_PATH, "utf8"));
    return isObject(data) ? (data as Cache) : {};
  } catch {
    return {};
  }
}

function writeCache(cache: Cache) {
  try {
    ensureHomeDir();
    writeFileAtomic(RETIRED_PATH, JSON.stringify(cache, null, 2));
  } catch (err) {
    debugLog("modelos retirados: no he podido guardarlos", err);
  }
}

// De dónde se descarga, o null si no se descarga. VIPCODE_REMOTE_CATALOG_URL es para las pruebas (que nunca salen a
// internet): otra URL, u «off»
function sourceUrl(config: Partial<Config>): string | null {
  if (config.remoteCatalog === false) {
    return null;
  }
  const custom = process.env.VIPCODE_REMOTE_CATALOG_URL;
  if (custom === undefined) {
    return DEFAULT_URL;
  }
  return /^https?:\/\//i.test(custom) ? custom : null;
}

// Los modelos retirados que hay que saltarse ahora («proveedor/modelo» → desde cuándo, o ""). Vacío si está desactivado
// o si la lista guardada ya no vale (por ejemplo, porque es vieja o porque esta versión trae otro catálogo)
export function retiredModels(config: Partial<Config>): Map<string, string> {
  if (config.remoteCatalog === false) {
    return new Map();
  }
  const cache = readCache();
  if (!cache.list) {
    return new Map();
  }
  const check = validateRetired(cache.list);
  const applied = check.ok ? applicableRetired(check.list) : check;
  if (!applied.ok) {
    debugLog("modelos retirados: ignoro la lista guardada:", applied.reason);
    return new Map();
  }
  return applied.retired;
}

// Lee la respuesta sin pasar del máximo (un servidor podría mandar algo enorme)
async function readLimited(response: Response, max: number): Promise<string> {
  const length = Number(response.headers.get("content-length") || 0);
  if (length > max) {
    throw new Error(`demasiado grande (${length} bytes)`);
  }
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`demasiado grande (más de ${max} bytes)`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const keysOf = (list: RetiredList | null | undefined) => (list?.retirados || []).map((entry) => `${entry.proveedor}/${entry.modelo}`).sort().join("\n");

// Como mucho una vez al día, en segundo plano: descarga la lista y la guarda. true si ha cambiado lo que se retira.
// Nunca falla: si algo va mal, se queda la de antes y se apunta en el registro de depuración
export async function refreshRetired(config: Partial<Config>, now = Date.now()): Promise<boolean> {
  const url = sourceUrl(config);
  if (!url) {
    return false;
  }
  const cache = readCache();
  if (typeof cache.checked === "number" && cache.checked <= now && now - cache.checked < RETIRED_CHECK_MS) {
    return false;
  }
  // Se apunta antes de preguntar: si no hay conexión, tampoco se vuelve a intentar hasta mañana
  const before = cache.list || null;
  writeCache({ checked: now, list: before });
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": `vipcode/${VERSION}` },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) {
      // Todavía no hay lista publicada: no hay nada retirado
      await response.body?.cancel().catch(() => {});
      writeCache({ checked: now, list: null });
      return keysOf(before) !== "";
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`ha respondido ${response.status}`);
    }
    const text = await readLimited(response, RETIRED_MAX_BYTES);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("no es JSON");
    }
    const check = validateRetired(data, now);
    const applied = check.ok ? applicableRetired(check.list) : check;
    if (!check.ok || !applied.ok) {
      throw new Error(`la ignoro: ${applied.ok ? "" : applied.reason}`);
    }
    // Una lista más vieja que la que ya tienes (una copia antigua guardada por el camino) no la sustituye
    if (before && Date.parse(check.list.generado) < Date.parse(before.generado)) {
      throw new Error("es más vieja que la guardada");
    }
    writeCache({ checked: now, list: check.list });
    return keysOf(before) !== keysOf(check.list);
  } catch (err) {
    debugLog("modelos retirados:", (err as Error).message);
    return false;
  }
}
