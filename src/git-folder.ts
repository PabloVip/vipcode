// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// ¿Tiene la carpeta .git de un repositorio la forma de siempre? La de un proyecto descargado la ha preparado otro, y git lee casi
// todo lo que hay en ella entero y sin mirar qué es: un enlace a /dev/zero le agota la memoria, una tubería lo deja esperando y un
// .git que lleva a otro repositorio enseña lo que hay en él. Aquí no se lee nada de eso: solo qué es cada cosa y cuánto ocupa
import fs from "node:fs";
import path from "node:path";
import { msg, t } from "./i18n.js";
import { isInside } from "./paths.js";
import { readRegular } from "./readfile.js";
import { showLine } from "./sanitize.js";

// Lo que puede ocupar un fichero que git lee entero, y uno que solo dice dónde está otra cosa
export const MAX_GIT_FILE = 16 * 1024 * 1024;
const MAX_POINTER = 1024 * 1024;
// La configuración se mira opción por opción. Una con miles de ramas no llega a 1 MB
const MAX_CONFIG = 4 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
// Objetos sueltos: solo se mira qué son, y en un repositorio sin compactar puede haber muchos
const MAX_LOOSE = 200_000;
// Otras carpetas con objetos: git clone --shared pone una. Con miles, también git tardaría mucho en leerlas
const MAX_ALTERNATES = 100;
const TOO_MANY_FILES = msg("tiene demasiados ficheros para mirarlos");
// Lo que se tarda como mucho en mirar un repositorio, porque mientras tanto no se atiende a nada más. Lo normal son unos milisegundos
const MAX_MS = 3000;

// Lo que queda por gastar en mirar un repositorio: ficheros, objetos sueltos y tiempo
interface Budget {
  left: number;
  loose: number;
  until: number;
}

function spent(budget: Budget, kind: "left" | "loose" = "left"): boolean {
  return --budget[kind] < 0 || Date.now() > budget.until;
}
// Los que no lee enteros, o no lee (.git/tags es de ctags)
const BIG = /^(index|tags|sharedindex\..*)$/;
const TREES = ["refs", "logs", "info", "reftable", "rebase-merge", "rebase-apply", "sequencer"];

export interface GitFolder {
  // La carpeta en la que está .git, y la que tiene el repositorio
  top: string;
  dir: string;
  // .git es un fichero que dice dónde está, como en los submódulos y en los worktrees
  linked: boolean;
  // Qué tiene de raro, o null
  odd: string | null;
}

export function realPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

export function samePath(a: string, b: string): boolean {
  return isInside(a, b) && isInside(b, a);
}

function kind(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function names(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

// El repositorio que hay justo en esta carpeta, o null
export function gitFolder(top: string): GitFolder | null {
  const entry = path.join(top, ".git");
  const stat = kind(entry);
  if (stat?.isFile()) {
    const text = readRegular(entry, MAX_POINTER, false) || "";
    let end = text.length;
    while (end > 0 && /[\r\n]/.test(text[end - 1])) {
      end--;
    }
    const target = text.startsWith("gitdir: ") ? text.slice("gitdir: ".length, end) : "";
    const dir = target ? realPath(path.resolve(top, target)) : "";
    return dir && kind(path.join(dir, "HEAD")) ? { top, dir, linked: true, odd: oddGitDir(dir) } : null;
  }
  if (stat && !stat.isDirectory()) {
    return { top, dir: entry, linked: false, odd: stat.isSymbolicLink() ? t(".git es un enlace") : t(".git no es una carpeta") };
  }
  // Sin .git también puede serlo la propia carpeta (git clone --bare)
  const dir = [entry, top].find((folder) => ["HEAD", "objects", "refs"].every((name) => kind(path.join(folder, name))) || ["HEAD", "commondir"].every((name) => kind(path.join(folder, name))));
  return dir ? { top, dir, linked: false, odd: oddGitDir(dir) } : null;
}

// El que usaría git en esta carpeta: el suyo o el de la más cercana hacia arriba
export function findGitFolder(from: string): GitFolder | null {
  for (let current = realPath(from); ; current = path.dirname(current)) {
    const found = gitFolder(current);
    if (found || path.dirname(current) === current) {
      return found;
    }
  }
}

export function oddGitDir(dir: string): string | null {
  const budget: Budget = { left: MAX_ENTRIES, loose: MAX_LOOSE, until: Date.now() + MAX_MS };
  if (!kind(path.join(dir, "commondir"))) {
    return oddRepo(dir, budget);
  }
  // Un worktree: está en repositorio/.git/worktrees/nombre, y lo demás, en repositorio/.git
  const text = readRegular(path.join(dir, "commondir"), MAX_POINTER, false);
  const common = path.dirname(path.dirname(dir));
  if (text === null || path.basename(path.dirname(dir)) !== "worktrees" || !samePath(realPath(path.resolve(dir, text.trim())), common)) {
    return t("commondir lleva a otro repositorio");
  }
  return oddRepo(common, budget);
}

function oddRepo(dir: string, budget: Budget): string | null {
  const worktrees = names(path.join(dir, "worktrees")).map((name) => path.join(dir, "worktrees", name));
  for (const folder of [dir, ...worktrees]) {
    let odd = oddEntries(folder, budget, { big: BIG, links: /^(hooks$|\.#)/ });
    for (const tree of TREES) {
      odd ??= oddEntries(path.join(folder, tree), budget, { deep: true });
    }
    if (odd) {
      return odd;
    }
  }
  return oddObjects(path.join(dir, "objects"), budget, 0, new Set());
}

// De los objetos no se mira lo que ocupan, solo que sean ficheros; y la lista que dice en qué otras carpetas hay más (git clone
// --shared o --reference)
function oddObjects(dir: string, budget: Budget, depth: number, seen: Set<string>): string | null {
  if (spent(budget)) {
    return t(TOO_MANY_FILES);
  }
  // Una lista puede repetir carpetas, escribirlas de otra manera o nombrarse a sí misma, para no acabar nunca
  const real = realPath(dir);
  if (seen.has(real)) {
    return null;
  }
  seen.add(real);
  const odd = oddEntries(dir, budget, {}) ?? oddEntries(path.join(dir, "pack"), budget, { big: /./ }) ?? oddEntries(path.join(dir, "info"), budget, { big: /^commit-graph/, deep: true }) ?? oddLoose(dir, budget);
  // git tampoco sigue más allá de cinco
  if (odd || depth > 5) {
    return odd;
  }
  const others = (readRegular(path.join(dir, "info", "alternates"), MAX_GIT_FILE, false) || "").split("\n").filter((line) => line && !line.startsWith("#"));
  if (others.length > MAX_ALTERNATES) {
    return t(TOO_MANY_FILES);
  }
  for (const line of others) {
    if (line.startsWith('"')) {
      return t("objects/info/alternates no se entiende");
    }
    const other = oddObjects(path.resolve(dir, line), budget, depth + 1, seen);
    if (other) {
      return other;
    }
  }
  return null;
}

function oddLoose(dir: string, budget: Budget): string | null {
  for (const name of names(dir).filter((folder) => /^[0-9a-f]{2}$/i.test(folder))) {
    const odd = oddEntries(path.join(dir, name), budget, { big: /./, count: "loose" });
    if (odd) {
      return odd;
    }
  }
  return null;
}

// Lo primero de esta carpeta que no sea una carpeta o un fichero normal, o que ocupe demasiado. «links»: los nombres que pueden
// ser un enlace (hay quien enlaza la carpeta de hooks, y Emacs deja uno mientras escribes el mensaje de un commit)
function oddEntries(dir: string, budget: Budget, options: { big?: RegExp; links?: RegExp; deep?: boolean; count?: "loose" }): string | null {
  const said = (file: string, why: string) => `${showLine(path.join(path.basename(path.dirname(file)), path.basename(file))).slice(0, 80)} ${why}`;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return ["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code || "") ? null : said(dir, t("no se puede leer"));
  }
  for (const listed of entries) {
    const file = path.join(dir, listed.name);
    // En Windows, lo que está en OneDrive sale en la lista como si fuera un enlace: se mira de verdad
    const entry = listed.isDirectory() || listed.isFile() ? listed : (kind(file) ?? listed);
    if (spent(budget, options.count)) {
      return t(TOO_MANY_FILES);
    }
    if (entry.isDirectory()) {
      const odd = options.deep ? oddEntries(file, budget, options) : null;
      if (odd) {
        return odd;
      }
    } else if (!entry.isFile()) {
      // Un socket no se puede leer como un fichero: el vigilante de git deja ahí el suyo
      if (!entry.isSocket() && !options.links?.test(listed.name)) {
        return said(file, entry.isSymbolicLink() ? t("es un enlace") : t("no es un fichero normal"));
      }
    } else if (!options.big?.test(listed.name) && (kind(file)?.size ?? 0) > (/^config(\.worktree)?$/i.test(listed.name) ? MAX_CONFIG : MAX_GIT_FILE)) {
      return said(file, t("ocupa demasiado"));
    }
  }
  return null;
}
