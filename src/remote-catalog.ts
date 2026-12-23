// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import { CATALOG } from "./catalog.js";
import type { Config } from "./config.js";
import { debugLog } from "./debug.js";
import { REPO_URL, VERSION } from "./meta.js";
import { PROBLEMS_PATH, RETIRED_PATH, ensureHomeDir, writeFileAtomic } from "./paths.js";

// Modelos retirados: los modelos gratis desaparecen sin aviso. La vigilancia diaria del repositorio
// (scripts/vigilar.mjs) publica cuáles del catálogo ya no están en la lista de su proveedor (dos días distintos), y vipcode se los salta sin
// esperar a una versión nueva.
//
// Lo que se descarga solo puede QUITAR modelos del catálogo que trae vipcode: nunca añade proveedores, modelos, URLs ni
// cabeceras, así que no puede cambiar a dónde van tus datos ni tus claves. Si algo del fichero no cuadra, se ignora
// entero. La petición no lleva nada tuyo (solo «vipcode/<versión>» como programa).
//
// Al lado publica otra con los que siguen existiendo pero fallan («con problemas»): esos no se quitan, el router los deja
// detrás de los demás mientras sigan en ella. Va en otro fichero porque las versiones ya publicadas ignoran la de
// retirados entera si trae algo que no conocen. Tiene los mismos límites, y vale solo unos días: un fallo así suele
// arreglarse pronto, y muchas veces es el mejor modelo.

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
// La de los que fallan caduca mucho antes: se rehace cada día, y si dejara de publicarse no puede dejar atrás a un modelo
// que ya funciona
export const PROBLEMS_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10000;

// Dónde las publica la vigilancia: recursos de la release fija «vigilancia» del repositorio
const RELEASE_URL = `${REPO_URL}/releases/download/vigilancia/`;

interface RemoteEntry {
  proveedor: string;
  modelo: string;
  desde?: string;
}

type RemoteList<Field extends string> = { formato: 1; generado: string } & Record<Field, RemoteEntry[]>;
export type RetiredList = RemoteList<"retirados">;
export type ProblemsList = RemoteList<"conProblemas">;

// Lo que cambia de una lista a otra
interface ListKind<Field extends string> {
  field: Field;
  file: string;
  cache: string;
  maxAgeMs: number;
  // Para el registro de depuración
  label: string;
}

const RETIRED: ListKind<"retirados"> = {
  field: "retirados",
  file: "modelos-retirados.json",
  cache: RETIRED_PATH,
  maxAgeMs: RETIRED_MAX_AGE_MS,
  label: "modelos retirados",
};
const PROBLEMS: ListKind<"conProblemas"> = {
  field: "conProblemas",
  file: "modelos-con-problemas.json",
  cache: PROBLEMS_PATH,
  maxAgeMs: PROBLEMS_MAX_AGE_MS,
  label: "modelos con problemas",
};

type Check<Field extends string> = { ok: true; list: RemoteList<Field> } | { ok: false; reason: string };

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
function validateList<Field extends string>(kind: ListKind<Field>, data: unknown, now: number): Check<Field> {
  if (!isObject(data) || !onlyKeys(data, ["formato", "generado", kind.field])) {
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
  if (generated < now - kind.maxAgeMs) {
    return { ok: false, reason: "es demasiado vieja" };
  }
  const entries = data[kind.field];
  if (!Array.isArray(entries) || entries.length > RETIRED_MAX_ENTRIES) {
    return { ok: false, reason: "la lista de modelos no vale" };
  }
  const seen = new Set<string>();
  const clean: RemoteEntry[] = [];
  for (const entry of entries) {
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
  return { ok: true, list: { formato: 1, generado: data.generado as string, [kind.field]: clean } as RemoteList<Field> };
}

export function validateRetired(data: unknown, now = Date.now()): Check<"retirados"> {
  return validateList(RETIRED, data, now);
}

export function validateProblems(data: unknown, now = Date.now()): Check<"conProblemas"> {
  return validateList(PROBLEMS, data, now);
}

type Applied = { ok: true; models: Map<string, string> } | { ok: false; reason: string };

// Lo que se retira de verdad (o se deja detrás) con el catálogo de esta versión: solo pares proveedor/modelo que ya están
// en el catálogo integrado (los que no, se saltan: serán de otra versión de vipcode, y no pueden añadir nada). Y nunca deja a
// nadie sin modelos: si quitaría un proveedor entero o demasiados de golpe, no vale nada de la lista. Con los que fallan, lo
// mismo: así nadie puede usarla para apartar a un proveedor entero y mandar las conversaciones a otro
function applicable(entries: RemoteEntry[], verb: string): Applied {
  const providers = CATALOG.filter((provider) => !provider.local && provider.models.length > 0);
  const total = providers.reduce((sum, provider) => sum + provider.models.length, 0);
  const models = new Map<string, string>();
  const perProvider = new Map<string, number>();
  for (const entry of entries) {
    const provider = providers.find((one) => one.name === entry.proveedor);
    if (!provider || !provider.models.some((model) => model.id === entry.modelo)) {
      continue;
    }
    models.set(`${entry.proveedor}/${entry.modelo}`, entry.desde || "");
    perProvider.set(provider.name, (perProvider.get(provider.name) || 0) + 1);
  }
  for (const provider of providers) {
    if ((perProvider.get(provider.name) || 0) >= provider.models.length) {
      return { ok: false, reason: `${verb} todos los modelos de ${provider.name}` };
    }
  }
  if (models.size > total * RETIRED_MAX_SHARE) {
    return { ok: false, reason: `${verb} ${models.size} de los ${total} modelos del catálogo` };
  }
  return { ok: true, models };
}

export function applicableRetired(list: RetiredList): { ok: true; retired: Map<string, string> } | { ok: false; reason: string } {
  const applied = applyRetired(list);
  return applied.ok ? { ok: true, retired: applied.models } : applied;
}

export function applicableProblems(list: ProblemsList): Applied {
  return applicable(list.conProblemas, "dejaría atrás");
}

interface Cache<Field extends string> {
  // Última vez que se intentó descargar (aunque fallara: como mucho una vez al día)
  checked?: number;
  list?: RemoteList<Field> | null;
}

function readCache<Field extends string>(kind: ListKind<Field>): Cache<Field> {
  try {
    const data = JSON.parse(fs.readFileSync(kind.cache, "utf8"));
    return isObject(data) ? (data as Cache<Field>) : {};
  } catch {
    return {};
  }
}

function writeCache<Field extends string>(kind: ListKind<Field>, cache: Cache<Field>) {
  try {
    ensureHomeDir();
    writeFileAtomic(kind.cache, JSON.stringify(cache, null, 2));
  } catch (err) {
    debugLog(`${kind.label}: no he podido guardarlos`, err);
  }
}

// De dónde se descarga, o null si no se descarga. VIPCODE_REMOTE_CATALOG_URL es para las pruebas (que nunca salen a
// internet): otra URL, u «off» (la de los que fallan se busca al lado, con su nombre)
function sourceUrl(kind: ListKind<string>, config: Partial<Config>): string | null {
  if (config.remoteCatalog === false) {
    return null;
  }
  const custom = process.env.VIPCODE_REMOTE_CATALOG_URL;
  if (custom === undefined) {
    return RELEASE_URL + kind.file;
  }
  if (!/^https?:\/\//i.test(custom)) {
    return null;
  }
  return kind.field === "retirados" ? custom : new URL(kind.file, custom).href;
}

// Los modelos de una lista que valen ahora («proveedor/modelo» → desde cuándo, o ""). Vacío si está desactivado o si la
// lista guardada ya no vale (por ejemplo, porque es vieja o porque esta versión trae otro catálogo)
function savedModels<Field extends string>(kind: ListKind<Field>, config: Partial<Config>, apply: (list: RemoteList<Field>) => Applied): Map<string, string> {
  if (config.remoteCatalog === false) {
    return new Map();
  }
  const cache = readCache(kind);
  if (!cache.list) {
    return new Map();
  }
  const check = validateList(kind, cache.list, Date.now());
  const applied = check.ok ? apply(check.list) : check;
  if (!applied.ok) {
    debugLog(`${kind.label}: ignoro la lista guardada:`, applied.reason);
    return new Map();
  }
  return applied.models;
}

const applyRetired = (list: RetiredList) => applicable(list.retirados, "quitaría");

// Los modelos retirados que hay que saltarse ahora
export function retiredModels(config: Partial<Config>): Map<string, string> {
  return savedModels(RETIRED, config, applyRetired);
}

// Los que existen pero fallan estos días: van detrás de los demás
export function problemModels(config: Partial<Config>): Map<string, string> {
  return savedModels(PROBLEMS, config, applicableProblems);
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

// Como mucho una vez al día, en segundo plano: descarga una lista y la guarda. true si han cambiado sus modelos.
// Nunca falla: si algo va mal, se queda la de antes y se apunta en el registro de depuración
async function refreshList<Field extends string>(kind: ListKind<Field>, config: Partial<Config>, apply: (list: RemoteList<Field>) => Applied, now: number): Promise<boolean> {
  // Lo que vale ahora, no lo guardado: si la de antes había caducado, volver a tener los mismos modelos también es un cambio
  const inUse = () => [...savedModels(kind, config, apply).keys()].sort().join("\n");
  const url = sourceUrl(kind, config);
  if (!url) {
    return false;
  }
  const cache = readCache(kind);
  if (typeof cache.checked === "number" && cache.checked <= now && now - cache.checked < RETIRED_CHECK_MS) {
    return false;
  }
  const used = inUse();
  // Se apunta antes de preguntar: si no hay conexión, tampoco se vuelve a intentar hasta mañana
  const before = cache.list || null;
  writeCache(kind, { checked: now, list: before });
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": `vipcode/${VERSION}` },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) {
      // Todavía no hay lista publicada: no hay ningún modelo en ella
      await response.body?.cancel().catch(() => {});
      writeCache(kind, { checked: now, list: null });
      return inUse() !== used;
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
    const check = validateList(kind, data, now);
    const applied = check.ok ? apply(check.list) : check;
    if (!check.ok || !applied.ok) {
      throw new Error(`la ignoro: ${applied.ok ? "" : applied.reason}`);
    }
    // Una lista más vieja que la que ya tienes (una copia antigua guardada por el camino) no la sustituye
    if (before && Date.parse(check.list.generado) < Date.parse(before.generado)) {
      throw new Error("es más vieja que la guardada");
    }
    writeCache(kind, { checked: now, list: check.list });
    return inUse() !== used;
  } catch (err) {
    debugLog(`${kind.label}:`, (err as Error).message);
    return false;
  }
}

export function refreshRetired(config: Partial<Config>, now = Date.now()): Promise<boolean> {
  return refreshList(RETIRED, config, applyRetired, now);
}

export function refreshProblems(config: Partial<Config>, now = Date.now()): Promise<boolean> {
  return refreshList(PROBLEMS, config, applicableProblems, now);
}

// Las dos listas a la vez: true si ha cambiado alguna
export async function refreshRemoteCatalog(config: Partial<Config>): Promise<boolean> {
  const changed = await Promise.all([refreshRetired(config), refreshProblems(config)]);
  return changed.includes(true);
}
