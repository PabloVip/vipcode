// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitLinks } from "./git-index.js";
import { t } from "./i18n.js";
import { isInside } from "./paths.js";
import { realPath } from "./permissions.js";
import { showLine } from "./sanitize.js";
import { LOCKED_GIT_NAMES, type SandboxPolicy, parentsOf } from "./sandbox-policy.js";
import { joinList } from "./trustinfo.js";

// Lo que git o vipcode ejecutarían después, ya sin aislar: la configuración y los hooks de los repositorios del proyecto (los
// de dentro, los submódulos, los que se llaman de otra forma), lo que esa configuración incluye y la de vipcode.
//
// El aislamiento no deja tocarlo, pero no puede con todo: en Linux solo se protege lo que ya existe, y en los dos se puede
// cambiar una carpeta entera por otra ya preparada. Por eso se apunta lo que hay antes de cada comando, se compara al terminar
// (y antes de que vipcode lance git, si queda alguno en segundo plano) y lo que haya aparecido o cambiado se aparta

// Hasta dónde se busca dentro del proyecto. Los submódulos y lo que ya se conocía se miran siempre, estén donde estén
const SCAN_DEPTH = 5;
const SCAN_DIRS = 3000;
const SCAN_SKIP = new Set(["node_modules", ".venv", "venv", "target", "dist", "build", "__pycache__", ".next"]);
const MAX_TREE = 300;
const MAX_FILE = 1024 * 1024;
const MAX_INCLUDES = 20;
export const ASIDE = ".vipcode-apartado";

interface Saved {
  data?: Buffer;
  link?: string;
  mode: number;
}

// Una cosa de esas, tal como está
interface Thing {
  file: string;
  // Lo que se protege: el propio fichero, o la carpeta de hooks en la que está
  guard: string;
  // Qué es y qué tiene: si cambia, ha cambiado
  print: string;
  id: string;
  // En un .git: la carpeta interna a la que lleva («» si a ninguna)
  git?: string;
  // La carpeta interna de git de la que es: sin ella no la usa nadie
  owner?: string;
  // En la lista de un rebase a medias: las órdenes que ejecutará
  exec?: string[];
  // Para volver a dejarla como estaba
  saved?: Saved;
  // Un nombre que no es UTF-8, tal cual
  raw?: Buffer;
}

export interface Scene {
  things: Map<string, Thing>;
  // Lo que ya existía, con la carpeta en la que está: el aislamiento lo protege mientras esa carpeta sea la misma. «loose», si
  // no lo protege (un enlace, que puede llevar a otro sitio, o la lista de un rebase, que git tiene que poder cambiar)
  guards: Map<string, { parent: string; loose: boolean }>;
  gitDirs: Set<string>;
  // Las carpetas donde se ha encontrado algo
  places: Set<string>;
  // Para bubblewrap: las carpetas internas de git, las suyas que no se pueden mover y los ficheros .git
  repos: string[];
  pins: string[];
  pointers: string[];
  // Lo que hay que proteger además de lo que dice la política (exista o no)
  locked: string[];
}

const lstat = (file: string | Buffer) => fs.lstatSync(file, { throwIfNoEntry: false });
const idOf = (stat: fs.Stats) => `${stat.dev}:${stat.ino}`;
const exists = (file: string) => fs.existsSync(file);

function dirId(dir: string): string {
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  return stat?.isDirectory() ? idOf(stat) : "";
}

// Los bytes de un fichero normal, o null: una tubería o un dispositivo con ese nombre dejarían vipcode esperando
export function readBytes(file: string, max: number): Buffer | null {
  let fd: number | null = null;
  try {
    if (!fs.statSync(file).isFile()) {
      return null;
    }
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    return stat.isFile() && stat.size <= max ? fs.readFileSync(fd) : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}

const hash = (data: Buffer | string) => crypto.createHash("sha1").update(data).digest("hex");
// Con los enlaces de las carpetas por las que se pasa ya seguidos: es lo que se protege y lo que se aparta
const place = (file: string) => path.join(realPath(path.dirname(file)), path.basename(file));
const readLine = (file: string) => (readBytes(file, 65536)?.toString("utf8") ?? "").trim();

function walk(start: string, visit: (dir: string, names: string[]) => boolean) {
  let level = [start];
  let count = 0;
  for (let depth = 0; depth <= SCAN_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (++count > SCAN_DIRS) {
        return;
      }
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        // sin permiso, o ya no está
      }
      if (visit(dir, entries.map((entry) => entry.name))) {
        next.push(...entries.filter((entry) => entry.isDirectory() && entry.name !== ".git" && !SCAN_SKIP.has(entry.name)).map((entry) => path.join(dir, entry.name)));
      }
    }
    level = next;
  }
}

// El nombre como lo entiende el sistema: macOS no distingue mayúsculas ni letras equivalentes («.huſky» es .husky)
const sameName = (name: string) => (process.platform === "darwin" ? name.normalize("NFKC").toLowerCase() : name);
const FILES = new Set([".gitmodules", "vipcode.json"]);
const TREES = new Set([".husky", ".githooks"]);

function guardedName(name: string): string | null {
  // Casi ninguno empieza así: no hace falta mirar más
  const first = name.charCodeAt(0);
  if (first !== 46 && first !== 118 && first !== 86 && first < 128) {
    return null;
  }
  const clean = sameName(name);
  return clean === ".git" || clean === ".vipcode" || FILES.has(clean) || TREES.has(clean) ? clean : null;
}

// Lo que importa de un fichero de configuración de git: qué otros incluye, dónde están los hooks y la carpeta de trabajo
export function readGitConfig(file: string): { includes: string[]; hooks: string[]; worktree: string } {
  const found = { includes: [] as string[], hooks: [] as string[], worktree: "" };
  let section = "";
  const text = (readBytes(file, MAX_FILE)?.toString("utf8") ?? "").replace(/\\\r?\n/g, "");
  for (const line of text.split(/\r?\n/)) {
    let rest = line.trim();
    const header = /^\[\s*([\w.-]+)\s*(?:"(?:[^"\\]|\\.)*")?\s*\]/.exec(rest);
    if (header) {
      section = header[1].toLowerCase();
      rest = rest.slice(header[0].length).trim();
    }
    const pair = /^([\w-]+)\s*=\s*(.*)$/.exec(rest);
    if (!pair) {
      continue;
    }
    const key = `${section}.${pair[1].toLowerCase()}`;
    const value = plainValue(pair[2]).replace(/^~(?=\/|$)/, os.homedir());
    if (value === "") {
      continue;
    }
    if (key === "include.path" || key === "includeif.path") {
      found.includes.push(path.resolve(path.dirname(file), value));
    } else if (key === "core.hookspath") {
      found.hooks.push(value);
    } else if (key === "core.worktree") {
      found.worktree = value;
    }
  }
  return found;
}

// Sin comillas, escapes ni comentarios
function plainValue(text: string): string {
  let out = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\" && i + 1 < text.length) {
      out += text[++i];
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === "#" || char === ";")) {
      break;
    } else {
      out += char;
    }
  }
  return out.trim();
}

// Las carpetas de un repositorio con su propia configuración: la suya, las de sus submódulos y las de sus worktrees
function gitHolders(gitDir: string): { holders: string[]; linked: string[] } {
  const holders = [gitDir];
  const modules = path.join(gitDir, "modules");
  if (exists(modules)) {
    walk(modules, (dir, names) => {
      const found = names.includes("HEAD") && names.includes("config");
      if (found) {
        holders.push(dir);
      }
      return !found || exists(path.join(dir, "modules"));
    });
  }
  const worktrees = path.join(gitDir, "worktrees");
  let names: string[] = [];
  try {
    names = fs.readdirSync(worktrees);
  } catch {
    // no tiene
  }
  return { holders, linked: names.map((name) => path.join(worktrees, name)) };
}

export function emptyScene(): Scene {
  return { things: new Map(), guards: new Map(), gitDirs: new Set(), places: new Set(), repos: [], pins: [], pointers: [], locked: [] };
}

// Lo que hay ahora. Con «before» se vuelve a mirar también, primero, todo lo que ya se conocía
export function scanScene(policy: SandboxPolicy, before?: Scene): Scene {
  const scene = emptyScene();
  const seen = new Set<string>();
  const writable = (file: string) => policy.writable.some((dir) => isInside(file, dir));
  // El sitio de los hooks según tu configuración de siempre: si es relativo, cambia con cada repositorio
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const always = [path.join(os.homedir(), ".gitconfig"), path.join(config, "git", "config")].flatMap((file) => readGitConfig(file).hooks);

  const add = (thing: Thing, loose: boolean) => {
    scene.things.set(thing.file, thing);
    if (!scene.guards.has(thing.guard)) {
      scene.guards.set(thing.guard, { parent: dirId(path.dirname(thing.guard)), loose });
    }
  };

  // Lo que hay al otro lado de un enlace también se protege, si está donde se puede escribir
  const follow = (link: string) => {
    const target = realPath(link);
    if (target !== link && writable(target) && !policy.open.includes(target)) {
      scene.locked.push(target);
      return target;
    }
    return "";
  };

  const addFile = (file: string, guard = file, owner?: string) => {
    const stat = lstat(file);
    if (!stat || scene.things.has(file)) {
      return;
    }
    const mode = stat.mode & 0o777;
    const base = { file, guard, id: idOf(stat), owner };
    // Los enlaces, con lo que haya al otro lado: git los sigue
    const data = readBytes(file, MAX_FILE);
    const content = data ? hash(data) : `${stat.size} ${stat.ctimeMs}`;
    if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(file);
      add({ ...base, print: `enlace ${link} ${data ? content : ""}`, saved: { link, mode } }, true);
      const target = follow(file);
      if (target) {
        addFile(target, undefined, owner);
      }
    } else {
      add({ ...base, print: `${stat.isDirectory() ? "d" : mode & 0o111 ? "x" : "f"} ${content}`, saved: data ? { data, mode } : undefined }, false);
    }
  };

  // Una carpeta de hooks, con lo que tenga dentro
  const addTree = (dir: string, owner?: string) => {
    const stat = lstat(dir);
    if (!stat || scene.guards.has(dir)) {
      return;
    }
    const files: string[] = [];
    let more = false;
    const list = (folder: string, depth: number) => {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        // no es una carpeta, o no se puede leer
      }
      for (const entry of entries) {
        if (files.length >= MAX_TREE) {
          more = true;
          return;
        }
        const file = path.join(folder, entry.name);
        if (entry.isDirectory() && depth < 3) {
          list(file, depth + 1);
        } else if (!entry.name.endsWith(".sample")) {
          files.push(file);
        }
      }
    };
    list(dir, 0);
    if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(dir);
      const inside = files.map((file) => `${file} ${lstat(file)?.mode} ${hash(readBytes(file, MAX_FILE) ?? "")}`).join("\n");
      add({ file: dir, guard: dir, id: idOf(stat), owner, print: `enlace ${link} ${hash(inside)}`, saved: { link, mode: 0 } }, true);
      const target = follow(dir);
      if (target) {
        addTree(target, owner);
      }
      return;
    }
    scene.guards.set(dir, { parent: dirId(path.dirname(dir)), loose: false });
    if (!stat.isDirectory()) {
      addFile(dir, dir, owner);
    } else if (more) {
      // Demasiados para mirarlos uno a uno: se da por cambiada si lo hace la carpeta
      add({ file: dir, guard: dir, id: idOf(stat), owner, print: `muchos ${idOf(stat)} ${stat.ctimeMs}` }, false);
    }
    for (const file of files) {
      addFile(file, dir, owner);
    }
  };

  // Una carpeta interna de git, con lo que hace que git ejecute algo
  const addGitDir = (gitDir: string, top: string) => {
    const id = dirId(gitDir);
    if (!id || scene.gitDirs.has(id) || !writable(gitDir)) {
      return;
    }
    // La de un worktree usa la configuración de la del repositorio
    const common = readLine(path.join(gitDir, "commondir"));
    if (common) {
      const main = realPath(path.resolve(gitDir, common));
      if (main !== gitDir) {
        addGitDir(main, path.dirname(main));
      }
      if (scene.gitDirs.has(id)) {
        return;
      }
    }
    const { holders, linked } = gitHolders(gitDir);
    let shared: string[] = [];
    scene.repos.push(gitDir);
    scene.pins.push(...parentsOf([...holders, ...linked].map((dir) => path.join(dir, "x"))).filter((dir) => isInside(dir, gitDir)));
    for (const dir of [...holders, ...linked]) {
      const owner = dirId(dir);
      const main = !linked.includes(dir);
      scene.gitDirs.add(owner);
      for (const name of main ? ["config", "config.worktree", "commondir"] : ["commondir", "gitdir", "config.worktree"]) {
        addFile(path.join(dir, name), undefined, owner);
      }
      // El perfil de macOS ya protege las que se llaman .git
      if (!/\/\.git(\/|$)/i.test(dir)) {
        scene.locked.push(...[...LOCKED_GIT_NAMES, ...(main ? [] : ["gitdir"])].map((name) => path.join(dir, name)));
      }
      // Un «git rebase» a medias ejecuta los «exec» de su lista cuando sigues con él
      const todo = path.join(dir, "rebase-merge", "git-rebase-todo");
      const steps = readBytes(todo, MAX_FILE);
      const exec = steps?.toString("latin1").match(/^\s*(x|exec)\s.*$/gm) ?? [];
      if (exec.length > 0) {
        add({ file: todo, guard: todo, id: idOf(fs.statSync(todo)), owner, exec, print: `rebase ${hash(steps!)}` }, true);
      }
      if (main) {
        addTree(path.join(dir, "hooks"), owner);
      }

      let work = main ? top : path.dirname(readLine(path.join(dir, "gitdir")));
      const queue = main ? [path.join(dir, "config"), path.join(dir, "config.worktree")] : [path.join(dir, "config.worktree")];
      const hooks = [...always, ...(main ? [] : shared)];
      for (let i = 0; i < queue.length && i < MAX_INCLUDES; i++) {
        const found = readGitConfig(queue[i]);
        work = found.worktree && dir !== gitDir ? path.resolve(dir, found.worktree) : work;
        hooks.push(...found.hooks);
        for (const file of found.includes.map(place).filter((one) => !queue.includes(one))) {
          queue.push(file);
          if (writable(file)) {
            scene.locked.push(file);
            addFile(file, undefined, owner);
          }
        }
      }
      shared = dir === gitDir ? hooks : shared;
      for (const folder of hooks.map((one) => place(path.resolve(work, one))).filter((one) => writable(one) && !policy.open.includes(one))) {
        scene.locked.push(folder);
        addTree(folder, owner);
      }
      // «git status» entra en los submódulos, y el comando puede apuntar uno nuevo en el índice, en cualquier carpeta
      if (!before || before.gitDirs.has(owner)) {
        for (const link of gitLinks(path.join(dir, "index"))) {
          const folder = path.join(work, link.name);
          if (link.raw) {
            addRaw(Buffer.concat([Buffer.from(`${work}/`), link.raw, Buffer.from("/.git")]), path.join(folder, ".git"));
          } else if (lstat(path.join(folder, ".git")) && writable(folder) && realPath(folder) === folder) {
            look(folder);
          }
        }
      }
    }
  };

  // Un submódulo con un nombre que no es UTF-8 (en Linux se puede): solo se mira si su .git es el de antes
  const addRaw = (raw: Buffer, file: string) => {
    const stat = lstat(raw);
    if (stat && writable(file)) {
      add({ file, guard: file, raw, id: idOf(stat), print: `raro ${idOf(stat)}` }, true);
    }
  };

  const addGit = (entry: string, dir: string) => {
    const stat = lstat(entry);
    if (!stat) {
      return;
    }
    const base = { file: entry, guard: entry, id: idOf(stat) };
    if (stat.isDirectory()) {
      // Sin HEAD no es un repositorio: git no la usa (y así son las que se ponen en Linux para que no se cree otra)
      if (exists(path.join(entry, "HEAD"))) {
        add({ ...base, git: base.id, print: `repositorio ${base.id}` }, false);
        addGitDir(entry, dir);
      }
      return;
    }
    let target = "";
    if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(entry);
      target = realPath(path.resolve(dir, link));
      add({ ...base, git: dirId(target), print: `enlace ${link} ${dirId(target)}`, saved: { link, mode: 0 } }, true);
    } else {
      const data = readBytes(entry, 65536);
      const pointer = /^gitdir:\s*(.+)$/m.exec(data?.toString("utf8") ?? "");
      target = pointer ? realPath(path.resolve(dir, pointer[1].trim())) : "";
      add({ ...base, git: target && dirId(target), print: `puntero ${data ? hash(data) : ""} ${target && dirId(target)}`, saved: data ? { data, mode: stat.mode & 0o777 } : undefined }, false);
    }
    scene.pointers.push(entry);
    if (target) {
      addGitDir(target, dir);
    }
  };

  const look = (dir: string, names?: string[]) => {
    if (seen.has(dir)) {
      return;
    }
    seen.add(dir);
    if (!names) {
      try {
        names = fs.readdirSync(dir);
      } catch {
        return;
      }
    }
    for (const name of names) {
      const kind = guardedName(name);
      if (!kind) {
        continue;
      }
      const file = path.join(dir, name);
      scene.places.add(dir);
      if (kind === ".git") {
        addGit(file, dir);
      } else if (kind === ".vipcode") {
        // Si es un enlace, él mismo: es lo que se aparta
        if (lstat(file)?.isSymbolicLink()) {
          addTree(file);
        } else {
          addFile(path.join(file, "config.json"));
        }
      } else if (TREES.has(kind)) {
        addTree(file);
      } else {
        addFile(file);
      }
    }
  };

  for (const dir of policy.gitDirs) {
    addGitDir(dir, path.basename(dir) === ".git" ? path.dirname(dir) : policy.repo);
  }
  // El del proyecto puede estar en una carpeta de más arriba, y lo que se movió fuera del alcance del recorrido se sigue mirando
  for (const dir of [...(policy.repo ? [policy.repo] : []), ...(before?.places ?? [])]) {
    if (realPath(dir) === dir) {
      look(dir);
    }
  }
  for (const start of policy.open) {
    walk(start, (dir, names) => {
      look(dir, names);
      return true;
    });
  }
  return scene;
}

export interface SetAside {
  file: string;
  // Se ha vuelto a dejar lo de antes
  restored: boolean;
  // No se ha podido: sigue ahí
  failed: boolean;
}

// Aparta lo que ha aparecido o cambiado. Lo que ya estaba y sigue en su misma carpeta no lo ha podido cambiar el comando (el
// aislamiento no le deja): lo has cambiado tú mientras tanto, y no se toca. Mover la carpeta en la que está tampoco es
// cambiarlo. «open»: tus carpetas, que no se apartan nunca enteras
export function settle(before: Scene, now: Scene, open: string[]): SetAside[] {
  const key = (scene: Scene, thing: Thing) => `${thing.id} ${thing.print} ${scene.guards.get(thing.guard)?.parent} ${path.basename(thing.guard)}`;
  const known = new Set([...before.things.values()].map((thing) => key(before, thing)));
  // Donde un repositorio busca los hooks o parte de su configuración: moviendo ahí una carpeta se ponen en marcha
  const used = new Set(now.locked);
  const steps = new Set([...before.things.values()].flatMap((thing) => thing.exec ?? []));
  const result: SetAside[] = [];
  const gone: string[] = [];
  for (const thing of [...now.things.values()].sort((a, b) => a.file.length - b.file.length)) {
    const old = before.things.get(thing.file);
    if (old?.print === thing.print || (known.has(key(now, thing)) && !used.has(thing.guard)) || gone.some((dir) => isInside(thing.file, dir))) {
      continue;
    }
    // Un .git que no lleva a ningún repositorio: si lo acaba siendo, cambia
    if (thing.git === "") {
      continue;
    }
    // Un rebase que ya estaba a medias va gastando su lista
    if (thing.exec?.every((step) => steps.has(step))) {
      continue;
    }
    // Es de un repositorio nuevo: lo que se aparta es su .git
    if (thing.owner !== undefined && !before.gitDirs.has(thing.owner)) {
      continue;
    }
    // Un .git que ahora lleva a otro repositorio se aparta siempre: aunque él no se haya tocado, puede haber aparecido el otro
    const guard = before.guards.get(thing.guard);
    if (thing.git === undefined && guard && !guard.loose && guard.parent !== "" && guard.parent === dirId(path.dirname(thing.guard))) {
      continue;
    }
    // Una carpeta de hooks nueva, entera
    const folder = !guard && thing.guard !== thing.file && !open.some((dir) => isInside(dir, thing.guard)) ? lstat(thing.guard) : undefined;
    const target = folder ? { file: thing.guard, guard: thing.guard, id: idOf(folder), print: "" } : thing;
    const done = setAside(target, old);
    if (done) {
      result.push(done);
      gone.push(target.file);
    }
  }
  return result;
}

function setAside(thing: Thing, old: Thing | undefined): SetAside | null {
  const { file } = thing;
  const dir = path.dirname(file);
  // Por un enlace se llegaría a otra carpeta tuya, y ahí no se toca nada (git tampoco pasa por él)
  if (!thing.raw && realPath(dir) !== dir) {
    return null;
  }
  const from = thing.raw ?? file;
  const name = (n: number) => `${ASIDE}${n > 1 ? `-${n}` : ""}`;
  const to = (n: number) => (thing.raw ? Buffer.concat([thing.raw, Buffer.from(name(n))]) : `${file}${name(n)}`);
  let n = 1;
  while (n < 100 && lstat(to(n))) {
    n++;
  }
  const move = () => {
    fs.renameSync(from, to(n));
    // Lo han cambiado por otra cosa justo ahora: se deja como estaba, y se verá la próxima vez
    const moved = lstat(to(n));
    if (moved && idOf(moved) !== thing.id) {
      fs.renameSync(to(n), from);
      return false;
    }
    return true;
  };
  try {
    let moved = false;
    try {
      moved = move();
    } catch {
      // Una carpeta a la que el comando le ha quitado el permiso de escritura
      fs.chmodSync(dir, 0o700 | (fs.statSync(dir).mode & 0o777));
      moved = move();
    }
    if (!moved) {
      return { file, restored: false, failed: true };
    }
  } catch {
    return { file, restored: false, failed: true };
  }
  let restored = false;
  try {
    if (old?.saved?.link !== undefined && old.saved.link !== thing.saved?.link) {
      fs.symlinkSync(old.saved.link, file);
      restored = true;
    } else if (old?.saved?.data) {
      fs.writeFileSync(file, old.saved.data, { flag: "wx", mode: old.saved.mode });
      restored = true;
    }
  } catch {
    // Se queda sin él: peor sería dejar el del comando
  }
  return { file, restored, failed: false };
}

// Para el usuario y para el modelo
export function asideText(found: SetAside[], root: string): string {
  const names = (list: SetAside[]) => joinList(list.slice(0, 5).map((one) => showLine(path.relative(root, one.file) || one.file))) + (list.length > 5 ? "…" : "");
  const done = found.filter((one) => !one.failed);
  const failed = found.filter((one) => one.failed);
  return [
    done.length > 0
      ? t`[Aislamiento] Un comando aislado ha creado o cambiado ${names(done)}, con lo que git o vipcode ejecutarían programas sin aislar. Lo he apartado: está al lado, con «${ASIDE}» al final del nombre.${done.some((one) => one.restored) ? t(" He vuelto a poner lo que había.") : ""} Si hace falta de verdad, repite ese comando con sandbox: false.`
      : "",
    failed.length > 0 ? t`[Aislamiento] OJO: un comando aislado ha creado o cambiado ${names(failed)}, con lo que git o vipcode ejecutarían programas sin aislar, y no he podido apartarlo. Míralo antes de usar git en esa carpeta.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

interface Watch {
  policy: SandboxPolicy;
  scene: Scene;
  running: number;
  found: SetAside[];
  notice?: (text: string) => void;
}
const watches = new Map<string, Watch>();

function check(watch: Watch) {
  let now = scanScene(watch.policy, watch.scene);
  const found = settle(watch.scene, now, watch.policy.open);
  if (found.length > 0) {
    now = scanScene(watch.policy, watch.scene);
    watch.found.push(...found);
    watch.notice?.(asideText(found, watch.policy.root));
  }
  watch.scene = now;
}

// Antes de lanzar un comando aislado: apunta lo que hay. «end», al terminar, devuelve lo que se ha apartado
export function startWatch(policy: SandboxPolicy, notice?: (text: string) => void): { scene: Scene; end: () => SetAside[] } {
  const key = JSON.stringify([policy.root, policy.open]);
  let watch = watches.get(key);
  if (watch) {
    check(watch);
  } else {
    watch = { policy, scene: scanScene(policy), running: 0, found: [] };
    watches.set(key, watch);
  }
  const current = watch;
  current.running++;
  current.notice = notice ?? current.notice;
  let ended = false;
  return {
    scene: current.scene,
    end: () => {
      if (ended) {
        return [];
      }
      ended = true;
      try {
        check(current);
      } finally {
        if (--current.running === 0) {
          watches.delete(key);
        }
      }
      return current.found.splice(0);
    },
  };
}

// Antes de cualquier git que lance vipcode, y de cualquier comando sin aislar: con uno aislado en segundo plano, puede haber
// algo preparado. Si no hay ninguno en marcha no hace nada
export function checkIsolated() {
  for (const watch of watches.values()) {
    try {
      check(watch);
    } catch {
      // una carpeta que ya no está, por ejemplo: no puede impedir lo que se iba a hacer
    }
  }
}
