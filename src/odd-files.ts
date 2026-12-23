// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// git (para las instantáneas) y rg (para las búsquedas) leen solos los .gitignore y parecidos de cada carpeta del proyecto, sin
// mirar qué son: una tubería los deja esperando para siempre, un enlace a /dev/zero les agota la memoria, y rg gasta más de mil
// veces lo que ocupa uno lleno de comodines. Antes de lanzarlos se comprueba aquí, sin leerlos, que todos son normales
import fs from "node:fs";
import path from "node:path";
import { MAX_GIT_FILE, gitFolder } from "./git-folder.js";
import { msg, t } from "./i18n.js";
import { wildcardMatch } from "./match.js";
import { readRegular, regularSize } from "./readfile.js";
import { showLine } from "./sanitize.js";

// Lo que pueden ocupar entre todos los que lee rg. Los de un proyecto normal no llegan a 50 KB
const MAX_SEARCH_IGNORES = 512 * 1024;
const MAX_MS = 30000;
// Reglas que se miran de un fichero de ignorar
const MAX_RULES = 1000;
const MAX_LINE = 1000;
export const TOO_LONG = msg("el proyecto es demasiado grande para comprobarlo");

// Las carpetas en las que esos programas no entran: de serie («skip») o porque lo dice el proyecto, y solo si no hay un «!nombre»
// que diga lo contrario. De las reglas del proyecto valen las que son un nombre tal cual («target/», «/dist»): es para no recorrer
// de más, y ante la duda se recorre
class Folders {
  private wanted = new Set<string>();

  constructor(private skip: (name: string) => boolean) {}

  // Las reglas de un fichero de ignorar (null: no se ha podido leer, y puede decir cualquier cosa). Devuelve los nombres que
  // descarta: en cualquier carpeta de las de abajo o, con la barra delante, solo en la suya
  learn(text: string | null): string[] {
    const names: string[] = [];
    // De un fichero con miles de reglas valen las primeras: con las demás solo se recorrería menos
    for (const line of text === null ? ["!*"] : text.replace(/^\ufeff/, "").split(/\r?\n/)) {
      if (line.length > MAX_LINE) {
        // No es una regla de verdad, y analizarla podría no acabar nunca
        if (line.startsWith("!")) {
          this.want("*");
        }
      } else if (line.startsWith("!")) {
        this.want(line.slice(1).trim().replace(/\/+$/, "").split("/").pop() || "*");
      } else if (names.length < MAX_RULES && /^\/?[\w.@+-]+\/?$/.test(line)) {
        names.push(line.replace(/\/$/, ""));
      }
    }
    return names;
  }

  want(name: string) {
    // Con lo que no se entiende, o con demasiadas, se entra en todas
    if (/[[\]\\?{]/.test(name) || this.wanted.size >= MAX_RULES) {
      this.wanted = new Set(["*"]);
    } else if (!this.wanted.has("*")) {
      this.wanted.add(name.toLowerCase());
    }
  }

  enters(name: string, ignored: Set<string>): boolean {
    return !(this.skip(name) || ignored.has(name) || ignored.has(`/${name}`)) || [...this.wanted].some((pattern) => wildcardMatch(pattern, name.toLowerCase()));
  }
}

// En Windows, una carpeta de OneDrive sale en la lista como si fuera un enlace
function isFolder(dir: string, entry: fs.Dirent): boolean {
  return entry.isDirectory() || (process.platform === "win32" && entry.isSymbolicLink() && fs.lstatSync(path.join(dir, entry.name), { throwIfNoEntry: false })?.isDirectory() === true);
}

// Lo que vale para una carpeta y las de debajo: los nombres que se descartan y si están en un repositorio
interface Scope {
  ignored: Set<string>;
  repo: boolean;
}

// Las de arriba y las de esta carpeta. De tantas que no se escriben a mano, las primeras
function join(above: Set<string>, rules: string[]): Set<string> {
  return new Set([...above, ...rules].slice(0, MAX_RULES));
}

type Visit = { odd: string } | Scope;

// Recorre las carpetas hasta la primera con algo raro. «visit» recibe los nombres en minúsculas: en macOS y Windows .GITIGNORE es
// .gitignore. Cede el turno a menudo para no parar la interfaz
async function walk(root: string, folders: Folders, start: Scope, visit: (dir: string, names: Set<string>, above: Scope) => Visit, signal?: AbortSignal): Promise<string | null> {
  const started = Date.now();
  let turn = started;
  // false: ha pasado demasiado tiempo, o lo has cancelado
  const breathe = async (): Promise<boolean> => {
    if (Date.now() - turn > 15) {
      await new Promise((resolve) => setImmediate(resolve));
      turn = Date.now();
    }
    return !signal?.aborted && turn - started <= MAX_MS;
  };
  const pending = [{ dir: root, above: start }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { dir, above } = next;
    if (!(await breathe())) {
      return TOO_LONG;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      // sin permiso: a ellos tampoco les deja
      continue;
    }
    const seen = visit(dir, new Set(entries.filter((entry) => entry.name.startsWith(".")).map((entry) => entry.name.toLowerCase())), above);
    if ("odd" in seen) {
      return seen.odd;
    }
    // Las que empiezan por / solo valen aquí
    const below = seen === above ? above : { repo: seen.repo, ignored: new Set([...seen.ignored].filter((name) => !name.startsWith("/"))) };
    for (const [i, entry] of entries.entries()) {
      if (i % 200 === 199 && !(await breathe())) {
        return TOO_LONG;
      }
      if (isFolder(dir, entry) && entry.name !== ".git" && folders.enters(entry.name, seen.ignored)) {
        pending.push({ dir: path.join(dir, entry.name), above: below });
      }
    }
  }
  return null;
}

const shown = (root: string, file: string) => showLine(path.relative(root, file)).slice(0, 120);

// Por qué «git add» no se puede lanzar en esta carpeta, o null. «heavy»: las carpetas que ya se le dice que no mire
export function oddForGit(root: string, heavy: string[]): Promise<string | null> {
  const folders = new Folders((name) => heavy.includes(name));
  let total = 0;
  return walk(root, folders, { ignored: new Set(), repo: true }, (dir, names, above) => {
    if (names.size === 0) {
      return above;
    }
    let ignored = above.ignored;
    for (const name of [".gitignore", ".gitattributes"]) {
      const file = path.join(dir, name);
      const size = names.has(name) ? regularSize(file) : 0;
      total += size ?? 0;
      if (size === null || total > MAX_GIT_FILE) {
        return { odd: t`${shown(root, file)} no es un fichero normal o es enorme` };
      }
      if (size > 0 && name === ".gitignore") {
        // git no hace caso a uno que es un enlace: sus reglas no descartan nada
        const rules = folders.learn(readRegular(file));
        ignored = fs.lstatSync(file).isSymbolicLink() ? ignored : join(ignored, rules);
      }
    }
    // Un repositorio dentro del proyecto: git lee en qué commit está
    const odd = dir !== root && names.has(".git") ? gitFolder(dir)?.odd : null;
    return odd ? { odd: `${shown(root, dir)}: ${odd}` } : { ignored, repo: true };
  });
}

// Por qué rg no puede usar los ficheros de ignorar para buscar en esta carpeta (o, con «single», en un fichero de ella), o null.
// Con «include», el patrón de los ficheros en los que se busca
export async function oddForSearch(root: string, options: { single?: boolean; include?: string; signal?: AbortSignal } = {}): Promise<string | null> {
  // rg no entra en las carpetas ocultas; en node_modules y .git, porque se le dice (tools.ts)
  const folders = new Folders((name) => name.startsWith(".") || name === "node_modules");
  for (const part of options.include ? options.include.split("/") : []) {
    folders.want(part || "*");
  }
  // Tu configuración de rg puede decirle que entre en todas
  if (process.env.RIPGREP_CONFIG_PATH) {
    folders.want("*");
  }
  let total = 0;
  // rg solo hace caso a los .gitignore dentro de un repositorio, y los de uno no valen en otro que tenga dentro
  const visit = (dir: string, names: Set<string>, above: Scope): Visit => {
    if (names.size === 0) {
      return above;
    }
    const own = names.has(".git");
    const repo = own || above.repo;
    let ignored = own ? new Set<string>() : above.ignored;
    const files = [".gitignore", ".ignore", ".rgignore"].filter((name) => names.has(name)).map((name) => path.join(dir, name));
    for (const file of [...files, ...(own ? excludeFiles(dir, root) : [])]) {
      const size = regularSize(file);
      total += size ?? 0;
      if (size === null || total > MAX_SEARCH_IGNORES) {
        return { odd: t`${shown(root, file)} no es un fichero normal o es enorme` };
      }
      if (size > 0) {
        const rules = folders.learn(readRegular(file));
        ignored = repo && files.includes(file) ? join(ignored, rules) : ignored;
      }
    }
    return { ignored, repo };
  };
  // También lee los de las carpetas de arriba
  const all = new Set([".gitignore", ".ignore", ".rgignore", ".git"]);
  const start: Scope = { ignored: new Set(), repo: false };
  for (let dir = path.dirname(root), below = root; dir !== below; below = dir, dir = path.dirname(dir)) {
    const seen = visit(dir, new Set([...all].filter((name) => fs.existsSync(path.join(dir, name)))), start);
    if ("odd" in seen) {
      return seen.odd;
    }
    start.repo ||= seen.repo;
  }
  if (options.single) {
    const seen = visit(root, all, start);
    return "odd" in seen ? seen.odd : null;
  }
  return walk(root, folders, start, visit, options.signal);
}

// Los de un repositorio (info/exclude). En un worktree, .git y commondir dicen dónde está; rg entiende una ruta relativa desde
// la carpeta en la que se lanza
function excludeFiles(dir: string, cwd: string): string[] {
  const entry = path.join(dir, ".git");
  const pointer = /^gitdir: (.*)/.exec(readRegular(entry) || "")?.[1];
  if (!pointer) {
    return [path.join(entry, "info", "exclude")];
  }
  return [dir, cwd].flatMap((base) => {
    const file = path.join(path.resolve(base, pointer), "commondir");
    const common = readRegular(file)?.split(/\r?\n/)[0];
    return [file, ...(common ? [path.join(path.resolve(base, pointer, common), "info", "exclude")] : [])];
  });
}
