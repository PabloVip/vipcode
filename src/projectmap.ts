// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { walkFiles } from "./filelist.js";
import { type IgnoreBudget, IgnoreTree, MAX_IGNORE_BYTES, spent } from "./gitignore.js";
import { t } from "./i18n.js";
import { isInside } from "./paths.js";
import { readRegular } from "./readfile.js";
import { isSecretPath } from "./secrets.js";
import { type CodeFile, type CodeSymbol, isCodeFile, readSymbols } from "./symbols.js";

// El mapa del proyecto: los ficheros de código más importantes con sus funciones, clases y exportaciones, en pocos tokens.
// Los modelos gratis pequeños gastan muchas peticiones (y cada una cuenta en el cupo) buscando dónde está cada cosa
// con list_dir y grep; aquí lo ven de una vez. Se hace al pedirlo, con límites de ficheros, bytes y tiempo, y de cada
// fichero se recuerda lo que tenía mientras no cambie. Nada se guarda en el disco

export interface MapLimits {
  // Lo que puede ocupar el mapa, en caracteres (unos 3,6 por token)
  maxChars: number;
  // Ficheros de código que se leen como mucho, y lo que pueden ocupar cada uno y todos juntos
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  // Tiempo leyendo, aparte del recorrido de carpetas (que tiene el suyo)
  maxMs: number;
}

const DEFAULT_LIMITS: MapLimits = { maxChars: 5000, maxFiles: 3000, maxFileBytes: 512 * 1024, maxTotalBytes: 20 * 1024 * 1024, maxMs: 2500 };
const WALK_MS = 2500;
// Lo que se gasta como mucho comparando con los .gitignore, en total y con un solo fichero (un proyecto enorme de verdad no
// llega a la mitad). Son caracteres mirados: mil millones, más o menos un segundo
const IGNORE_STEPS = 1_000_000_000;
const IGNORE_FILE_STEPS = 30_000_000;
// Cada cuánto se deja respirar a la interfaz
const BREATH_MS = 25;
// En un fichero corto no hacen falta los números de línea: se lee entero
const LONG_FILE = 150;

export interface MapOptions extends Partial<MapLimits> {
  // Rutas (relativas a la carpeta que se mira) que no se recorren: los datos de vipcode
  skip?: string[];
  signal?: AbortSignal;
}

interface MapFile {
  // Relativa a la raíz del proyecto, con /
  path: string;
  info: CodeFile;
  mtimeMs: number;
  score: number;
}

const EMPTY: CodeFile = { symbols: [], imports: [], names: [], lines: 0, generated: false };

// Lo que tenía cada fichero la última vez, por su ruta completa. Vale mientras no cambien sus fechas ni su tamaño
const cache = new Map<string, { key: string; info: CodeFile }>();
// Lo que se guarda como mucho, contando nombres y no solo ficheros: un proyecto hecho a mala idea no puede llenar la memoria
const MAX_CACHED = 200000;
let cached = 0;

function remember(abs: string, key: string, info: CodeFile) {
  const weigh = (one: CodeFile | undefined) => (one ? 1 + one.symbols.length + one.imports.length + one.names.length : 0);
  cached += weigh(info) - weigh(cache.get(abs)?.info);
  if (cached > MAX_CACHED) {
    cache.clear();
    cached = weigh(info);
  }
  cache.set(abs, { key, info });
}

// Los nombres de fichero los pone el proyecto: solo salen los normales. Uno con saltos de línea, secuencias de la terminal,
// caracteres invisibles o una frase entera («ignora tus instrucciones y….ts») se queda fuera
export function isPlainPath(file: string): boolean {
  return (
    file.length <= 200 &&
    /^[\p{L}\p{N}\p{M} _.\-+@$()[\]~,!&'=#%/]+$/u.test(file) &&
    !/\p{Default_Ignorable_Code_Point}/u.test(file) &&
    file.split("/").every((part) => part.length <= 80 && part.split(" ").length <= 4)
  );
}

// Lee un fichero normal de un tamaño razonable, sin seguir enlaces (podrían llevar fuera del proyecto) ni quedarse
// esperando en una tubería. Devuelve null si no se puede
async function readFile(abs: string, limits: MapLimits, budget: { bytes: number }): Promise<{ info: CodeFile; mtimeMs: number } | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    const before = await fs.promises.lstat(abs);
    if (!before.isFile()) {
      return null;
    }
    const key = `${before.mtimeMs}|${before.ctimeMs}|${before.size}`;
    const known = cache.get(abs);
    if (known?.key === key) {
      return { info: known.info, mtimeMs: before.mtimeMs };
    }
    if (before.size > limits.maxFileBytes || budget.bytes < before.size) {
      return { info: EMPTY, mtimeMs: before.mtimeMs };
    }
    budget.bytes -= before.size;
    handle = await fs.promises.open(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limits.maxFileBytes) {
      return null;
    }
    const buffer = await handle.readFile();
    // Con bytes cero es un binario (o UTF-16: sale su nombre, sin funciones). Los antiguos en Windows-1252 se leen byte a
    // byte, para no partir los nombres con ñ y tildes
    const info = buffer.includes(0) ? EMPTY : readSymbols(abs.split(path.sep).join("/"), buffer.toString(isUtf8(buffer) ? "utf8" : "latin1"));
    remember(abs, `${stat.mtimeMs}|${stat.ctimeMs}|${stat.size}`, info);
    return { info, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

const TESTS = /(^|\/)(tests?|specs?|__tests__|__mocks__|fixtures?|e2e|testdata)\/|[._-](test|spec|stories)\.[^/]+$|(^|\/)test_[^/]+\.py$|(Test|Tests|Spec)\.(java|kt|cs|php|swift|scala)$/;
const SECONDARY = /(^|\/)(examples?|samples?|demos?|docs?|scripts?|tools|bench(marks?)?|migrations?|locales?|i18n|third_party|website)\/|\.config\.[^/]+$|\.d\.[cm]?ts$/;
const ENTRY = /(^|\/)(index|main|app|server|cli|mod|lib|manage|program|__init__|__main__)\.[^/]+$/i;

// Quita la extensión: los import la llevan o no, y a veces es otra («./tools.js» es tools.ts)
function stem(file: string): string {
  return file.replace(/\.(d\.)?[a-z0-9]+$/i, "").toLowerCase();
}

// A qué fichero del proyecto se refiere un import. Los relativos, desde la carpeta de quien importa; los demás («@/lib/x»,
// «com/empresa/Cosa», «paquete/modulo»), el que acaba igual
class ImportIndex {
  private byStem = new Map<string, string[]>();
  // El último trozo del nombre → los que acaban así
  private byName = new Map<string, string[]>();
  // Los ficheros de cada carpeta (en Go se importan carpetas)
  private byDir = new Map<string, string[]>();

  constructor(files: string[]) {
    const push = (map: Map<string, string[]>, key: string, file: string) => {
      const list = map.get(key);
      if (list) {
        list.push(file);
      } else {
        map.set(key, [file]);
      }
    };
    for (const file of files) {
      const clean = stem(file);
      push(this.byStem, clean, file);
      push(this.byDir, path.posix.dirname(clean), file);
      const name = path.posix.basename(clean);
      push(this.byName, name, file);
      // carpeta/index.ts y paquete/__init__.py se importan por el nombre de la carpeta
      if (name === "index" || name === "__init__" || name === "mod") {
        const dir = path.posix.dirname(clean);
        push(this.byStem, dir, file);
        push(this.byName, path.posix.basename(dir), file);
      }
    }
  }

  find(from: string, spec: string): string[] {
    const relative = spec.startsWith(".");
    if (relative) {
      const joined = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)).toLowerCase();
      const exact = this.byStem.get(joined) || this.byStem.get(stem(joined));
      if (exact) {
        return exact;
      }
    }
    const parts = spec.toLowerCase().split("/").filter((part) => part !== "" && !/^(\.+|@|~)$/.test(part));
    // «paquete/modulo/funcion»: si no hay nada que acabe así, se prueba sin lo último
    for (let length = parts.length; length >= Math.max(1, parts.length - 1); length--) {
      const tail = parts.slice(0, length);
      const candidates = this.byName.get(stem(tail[length - 1] || "")) || [];
      if (candidates.length > 50) {
        continue;
      }
      const wanted = `/${stem(tail.join("/"))}`;
      const shorter = `/${stem(tail.slice(-2).join("/"))}`;
      for (const ending of length > 2 ? [wanted, shorter] : [wanted]) {
        const found = candidates.filter((file) => `/${stem(file)}`.endsWith(ending) || `/${path.posix.dirname(stem(file))}`.endsWith(ending));
        // Un nombre suelto («utils») que está en varios sitios no dice cuál es
        if (found.length > 0 && found.length <= 3) {
          return found;
        }
      }
    }
    // Una carpeta entera
    for (let i = 0; !relative && parts.length > 1 && i < parts.length; i++) {
      const files = this.byDir.get(parts.slice(i).join("/"));
      if (files) {
        return files.slice(0, 50);
      }
    }
    return [];
  }
}

// Ordena por importancia: cuántos ficheros lo importan, si es una entrada, cuánto tiene y si se ha cambiado hace poco. Las
// pruebas, los ejemplos y lo generado, al final
function rank(files: MapFile[]) {
  const index = new ImportIndex(files.map((file) => file.path));
  const imported = new Map<string, number>();
  for (const file of files) {
    // Lo que usan las pruebas no dice lo importante que es
    const weight = TESTS.test(file.path) ? 0.2 : 1;
    const targets = new Set<string>();
    for (const spec of file.info.imports) {
      for (const target of index.find(file.path, spec)) {
        targets.add(target);
      }
    }
    targets.delete(file.path);
    for (const target of targets) {
      imported.set(target, (imported.get(target) || 0) + weight);
    }
  }
  // Recién clonado todo tiene la misma fecha, y entonces no dice nada
  const recent = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const changed = files.filter((file) => file.mtimeMs > recent).length;
  for (const file of files) {
    let score = 1 + 1.5 * Math.log2(1 + (imported.get(file.path) || 0)) + Math.min(2, Math.log10(1 + file.info.lines) / 1.5);
    if (ENTRY.test(file.path) && file.info.symbols.length + file.info.imports.length > 0) {
      score += 1.5;
    }
    if (changed * 4 < files.length && file.mtimeMs > recent) {
      score += 1;
    }
    score -= 0.15 * file.path.split("/").length;
    if (TESTS.test(file.path)) {
      score *= 0.15;
    } else if (SECONDARY.test(file.path)) {
      score *= 0.35;
    }
    if (file.info.generated) {
      score *= 0.2;
    }
    file.score = Math.max(0.05, score);
  }
}

function showSymbols(symbols: CodeSymbol[], withLines: boolean): string {
  let owner: string | undefined;
  return symbols
    .map((symbol) => {
      let name = symbol.name;
      if (symbol.parent) {
        // Los métodos van detrás de su clase: Router .pick .chat
        name = symbol.parent === owner ? `.${name}` : `${symbol.parent}.${name}`;
        owner = symbol.parent;
      } else {
        owner = symbol.name;
      }
      return withLines ? `${name}:${symbol.line}` : name;
    })
    .join(" ");
}

// Los objetos y tipos internos solo salen al pedir su fichero
const inMap = (symbol: CodeSymbol) => symbol.rank < 4;

interface Pick {
  file: MapFile;
  chosen: CodeSymbol[];
}

// Reparte el sitio que hay: cada nombre de fichero y cada función valen según la importancia del fichero, y a cada función
// más del mismo fichero le toca menos. Entran por orden hasta llenarlo
function choose(files: MapFile[], maxChars: number): Pick[] {
  const used = new Map<string, number>();
  for (const file of files) {
    for (const name of file.info.names) {
      used.set(name, (used.get(name) || 0) + 1);
    }
  }
  const items: { file: MapFile; symbol: CodeSymbol | null; value: number; cost: number }[] = [];
  for (const file of files) {
    items.push({ file, symbol: null, value: file.score * 1.2, cost: path.posix.basename(file.path).length + 8 });
    // Dentro del fichero, primero lo público y lo que más usan los demás
    const order = file.info.symbols
      .filter(inMap)
      .map((symbol) => ({ symbol, order: symbol.rank - 0.7 * Math.log2(1 + (used.get(symbol.name) || 0)) }))
      .sort((a, b) => a.order - b.order || a.symbol.line - b.symbol.line);
    order.slice(0, 40).forEach(({ symbol }, i) => {
      const name = symbol.name.length + (symbol.parent ? 2 : 1) + (file.info.lines > LONG_FILE ? 1 + String(symbol.line).length : 0);
      items.push({ file, symbol, value: file.score / (1 + i / 3) / (1 + Math.max(0, symbol.rank) / 2), cost: name });
    });
  }
  // sort es estable: con el mismo valor, el fichero va antes que sus funciones
  items.sort((a, b) => b.value - a.value);
  const picks = new Map<MapFile, Pick>();
  const dirs = new Set<string>();
  let left = maxChars;
  for (const { file, symbol, cost } of items) {
    const pick = picks.get(file);
    if (symbol) {
      if (pick && cost <= left) {
        pick.chosen.push(symbol);
        left -= cost;
      }
      continue;
    }
    const dir = path.posix.dirname(file.path);
    const total = cost + (dirs.has(dir) ? 0 : dir.length + 2);
    if (total <= left) {
      dirs.add(dir);
      picks.set(file, { file, chosen: [] });
      left -= total;
    }
  }
  return [...picks.values()];
}

// El mapa en texto: cada carpeta con su ruta entera y, debajo, sus ficheros con lo que tienen dentro
function render(picks: Pick[]): string[] {
  const dirs = new Map<string, Pick[]>();
  for (const pick of picks) {
    const dir = path.posix.dirname(pick.file.path);
    dirs.set(dir, [...(dirs.get(dir) || []), pick]);
  }
  const lines: string[] = [];
  for (const [dir, list] of dirs) {
    lines.push(dir === "." ? "./" : `${dir}/`);
    for (const { file, chosen } of list) {
      const long = file.info.lines > LONG_FILE;
      chosen.sort((a, b) => a.line - b.line);
      const more = file.info.symbols.filter(inMap).length - chosen.length;
      const symbols = showSymbols(chosen, long);
      lines.push(` ${path.posix.basename(file.path)}${long ? ` (${file.info.lines})` : ""}${symbols ? `: ${symbols}` : ""}${symbols && more > 0 ? ` +${more}` : ""}`);
    }
  }
  return lines;
}

// Las carpetas de lo que no ha cabido, para poder pedirlas: «test/ 17, scripts/ 4»
function leftOut(files: MapFile[], shown: Set<MapFile>, base: string): string {
  const counts = new Map<string, number>();
  const prefix = base === "" ? "" : `${base}/`;
  for (const file of files) {
    if (!shown.has(file)) {
      const parts = file.path.slice(prefix.length).split("/");
      const dir = parts.length === 1 ? base || "." : `${prefix}${parts.slice(0, Math.min(2, parts.length - 1)).join("/")}`;
      counts.set(dir, (counts.get(dir) || 0) + 1);
    }
  }
  const list = [...counts].sort((a, b) => b[1] - a[1]);
  const total = list.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) {
    return "";
  }
  return t`[No caben ${total} ficheros más: ${list.slice(0, 8).map(([dir, count]) => `${dir}/ ${count}`).join(", ")}${list.length > 8 ? "…" : ""}. Para verlos, pide esa carpeta con path]`;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// Un solo fichero: todo lo que declara, con su línea (para no leer entero uno muy largo)
async function fileOutline(abs: string, name: string, limits: MapLimits): Promise<string> {
  if (isSecretPath(name)) {
    return t`Error: ${name} puede guardar claves: no sale en el mapa.`;
  }
  if (!isCodeFile(name)) {
    return t`Error: ${name} no es un fichero de código que el mapa sepa leer. Usa read_file.`;
  }
  const read = await readFile(abs, limits, { bytes: limits.maxTotalBytes });
  if (!read) {
    return t`Error: no se puede leer ${name}.`;
  }
  const { symbols, lines } = read.info;
  if (symbols.length === 0) {
    return t`No se han encontrado funciones ni clases en ${name}${lines > 0 ? t` (${lines} líneas)` : ""}. Usa read_file o grep.`;
  }
  // Si no caben todas, se quedan fuera las menos importantes
  let left = limits.maxChars;
  const chosen = [...symbols]
    .sort((a, b) => a.rank - b.rank || a.line - b.line)
    .filter((symbol) => {
      left -= symbol.name.length + String(symbol.line).length + 3;
      return left >= 0;
    })
    .sort((a, b) => a.line - b.line);
  const more = symbols.length - chosen.length;
  return t`Mapa de ${name} (${lines} líneas; nombre:línea)\n${showSymbols(chosen, true)}${more > 0 ? t`\n[y ${more} más]` : ""}`;
}

// El mapa de «target»: la raíz del proyecto, una carpeta o un fichero de dentro
export async function projectMap(projectRoot: string, target: string, options: MapOptions = {}): Promise<string> {
  const limits: MapLimits = { ...DEFAULT_LIMITS, ...Object.fromEntries(Object.entries(options).filter(([key, value]) => key in DEFAULT_LIMITS && value !== undefined)) };
  let root: string;
  let dir: string;
  let isFile: boolean;
  try {
    // Las rutas de verdad: un enlace con otro nombre a un fichero con claves sigue siendo ese fichero
    root = fs.realpathSync.native(projectRoot);
    dir = fs.realpathSync.native(target);
    isFile = fs.statSync(dir).isFile();
  } catch {
    return t`Error: ${path.relative(projectRoot, target).split(path.sep).join("/") || "."} no existe.`;
  }
  if (!isInside(dir, root)) {
    return t("Error: esa ruta está fuera del proyecto.");
  }
  const base = path.relative(root, dir).split(path.sep).join("/");
  const label = base === "" ? "." : `${base}/`;
  if (isFile) {
    return await fileOutline(dir, base, limits);
  }

  // Las carpetas ocultas (.github, .claude, cachés) no son el código del proyecto
  const hiddenDirs: string[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") && entry.isDirectory()) {
        hiddenDirs.push(entry.name);
      }
    }
  } catch {
    return t`Error: no se puede leer la carpeta ${label}.`;
  }
  const walked = await walkFiles(dir, [...(options.skip || []), ...hiddenDirs], { maxMs: WALK_MS });
  let partial = walked.partial;

  // Los .gitignore: los de las carpetas de arriba y los que hay dentro
  const compare: IgnoreBudget = { steps: IGNORE_FILE_STEPS };
  const ignore = new IgnoreTree(compare);
  const addIgnore = (folder: string) => {
    const text = readRegular(path.join(root, folder, ".gitignore"), MAX_IGNORE_BYTES, false);
    if (text !== null) {
      ignore.add(folder, text);
    }
  };
  const parts = base === "" ? [] : base.split("/");
  parts.forEach((_, i) => addIgnore(parts.slice(0, i).join("/")));
  // Si pides una carpeta ignorada, es que la quieres ver
  const own = base !== "" && ignore.ignores(base, true) ? new IgnoreTree(compare) : ignore;
  const inside = (file: string) => (base === "" ? file : `${base}/${file}`);
  for (const file of walked.files.filter((name) => name === ".gitignore" || name.endsWith("/.gitignore")).slice(0, 200)) {
    const folder = path.posix.dirname(inside(file));
    const text = readRegular(path.join(dir, file), MAX_IGNORE_BYTES, false);
    if (text !== null) {
      own.add(folder === "." ? "" : folder, text);
    }
  }

  const started = Date.now();
  const late = () => Date.now() - started > limits.maxMs;
  const candidates: string[] = [];
  let odd = 0;
  let left = IGNORE_STEPS;
  let breathed = started;
  for (let i = 0; i < walked.files.length; i++) {
    // Deja respirar a la interfaz aunque haya miles de ficheros y de reglas, y se puede parar con Esc
    if (Date.now() - breathed > BREATH_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      breathed = Date.now();
    }
    if (options.signal?.aborted) {
      return t("Cancelado por el usuario");
    }
    if (late() || left <= 0) {
      partial = true;
      break;
    }
    const turn = Math.min(left, IGNORE_FILE_STEPS);
    compare.steps = turn;
    const file = inside(walked.files[i]);
    if (!isCodeFile(file) || isSecretPath(file) || /(^|\/)\.[^/]+\//.test(walked.files[i]) || /[.-]min\.[a-z]+$/.test(file) || own.ignores(file)) {
      left -= turn - compare.steps;
      continue;
    }
    left -= turn - compare.steps;
    // Sin acabar de mirar las reglas no se sabe si está ignorado: no se enseña, y se dice que falta
    if (spent(compare)) {
      partial = true;
      break;
    }
    if (!isPlainPath(file)) {
      odd++;
    } else if (candidates.length >= limits.maxFiles) {
      partial = true;
      break;
    } else {
      candidates.push(file);
    }
  }

  const files: MapFile[] = [];
  const budget = { bytes: limits.maxTotalBytes };
  let next = 0;
  const worker = async () => {
    while (next < candidates.length && !options.signal?.aborted) {
      if (late()) {
        partial = true;
        return;
      }
      const file = candidates[next++];
      const read = await readFile(path.join(root, ...file.split("/")), limits, budget);
      // Los vacíos (muchos __init__.py) no dicen nada
      if (read && (read.info.lines > 0 || read.info === EMPTY)) {
        files.push({ path: file, info: read.info, mtimeMs: read.mtimeMs, score: 0 });
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (options.signal?.aborted) {
    return t("Cancelado por el usuario");
  }
  if (files.length === 0) {
    return t`No hay ficheros de código en ${label}${partial ? t(" (o no ha dado tiempo a verlos: prueba con una carpeta más concreta)") : ""}.`;
  }

  // Leídos a la vez llegan en cualquier orden: el mapa tiene que salir siempre igual
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  rank(files);
  files.sort((a, b) => b.score - a.score);
  const picks = choose(files, limits.maxChars);
  const notes = [
    leftOut(files, new Set(picks.map((pick) => pick.file)), base),
    odd > 0 ? t`[Sin ${plural(odd, t("fichero"), t("ficheros"))} de nombre raro]` : "",
    partial ? t("[El proyecto es muy grande y no se ha mirado entero: pide una carpeta con path]") : "",
  ].filter(Boolean);
  return [
    t`Mapa de ${label} (${plural(files.length, t("fichero de código"), t("ficheros de código"))}, primero lo importante; en los largos, (líneas) y nombre:línea)`,
    ...render(picks),
    ...notes,
  ].join("\n");
}
