// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitLinks } from "./git-index.js";
import { t } from "./i18n.js";
import { isInside } from "./paths.js";
import { realPath } from "./permissions.js";
import { readRegular } from "./readfile.js";
import { showLine } from "./sanitize.js";
import { LOCKED_GIT_NAMES, type SandboxPolicy, parentsOf } from "./sandbox-policy.js";
import { distrustGit, related } from "./trust.js";
import { joinList } from "./trustinfo.js";

// Lo que git o vipcode ejecutarían después, ya sin aislar: la configuración y los hooks de los repositorios del proyecto (los
// de dentro, los submódulos, los que se llaman de otra forma), lo que esa configuración incluye y la de vipcode.
//
// Se apunta lo que hay antes de cada comando aislado, para que el aislamiento lo proteja, y se compara al terminar. Si ha
// aparecido o cambiado algo, se avisa y se deja de confiar en ese git: no se puede saber si ha sido el comando o tú en otra terminal,
// así que aquí no se mueve, se repone ni se borra nada. Lo que impide que se ejecute es otra cosa: el aislamiento, que no deja tocar lo que ya
// hay (ni crearlo, en macOS), y preguntar antes de usar git (git-risk.ts)

// Hasta dónde se busca dentro del proyecto. Los submódulos y lo que ya se conocía se miran siempre, estén donde estén
const SCAN_DEPTH = 5;
const SCAN_DIRS = 3000;
const SCAN_SKIP = new Set(["node_modules", ".venv", "venv", "target", "dist", "build", "__pycache__", ".next"]);
const MAX_INCLUDES = 20;

// Una cosa de esas, tal como está
interface Thing {
  file: string;
  // Si cambia, ha cambiado. Vacío: una carpeta de hooks sin ninguno
  print: string;
  // La carpeta en la que está. El aislamiento protege lo que hay mientras siga en la misma…
  parent: string;
  // …menos esto: un enlace, un .git o la lista de un rebase, que se pueden cambiar
  loose?: boolean;
  // La carpeta interna de git de la que es: sin ella no la usa nadie
  owner?: string;
  // La carpeta del proyecto en la que se ha encontrado
  place?: string;
}

export interface Scene {
  things: Map<string, Thing>;
  gitDirs: Set<string>;
  // Las carpetas a las que no se ha llegado, porque el proyecto es muy grande
  unseen: Set<string>;
  // Las que ha mirado porque un repositorio que ya se conocía las tiene en su índice
  linked: Set<string>;
  // Las que no se han podido mirar
  blind: Set<string>;
  // Para bubblewrap: las carpetas de git que no se pueden mover y los ficheros .git
  pins: string[];
  pointers: string[];
  // Lo que hay que proteger además de lo que dice la política (exista o no)
  locked: string[];
}

const idOf = (stat: fs.Stats) => `${stat.dev}:${stat.ino}`;
// Con los enlaces de las carpetas por las que se pasa ya seguidos: es lo que se protege
const place = (file: string) => path.join(realPath(path.dirname(file)), path.basename(file));
const readLine = (file: string) => (readRegular(file) ?? "").trim();

function dirId(dir: string): string {
  try {
    const stat = fs.statSync(dir);
    return stat.isDirectory() ? idOf(stat) : "";
  } catch {
    return "";
  }
}

// Por niveles, para que lo que se quede sin mirar sea lo más hondo: devuelve esas carpetas
function walk(start: string, list: (dir: string) => fs.Dirent[], visit: (dir: string, names: string[]) => boolean): string[] {
  let level = [start];
  let count = 0;
  for (let depth = 0; depth <= SCAN_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const [i, dir] of level.entries()) {
      if (++count > SCAN_DIRS) {
        return [...level.slice(i), ...next];
      }
      const entries = list(dir);
      if (visit(dir, entries.map((entry) => entry.name))) {
        next.push(...entries.filter((entry) => entry.isDirectory() && entry.name !== ".git" && !SCAN_SKIP.has(entry.name)).map((entry) => path.join(dir, entry.name)));
      }
    }
    level = next;
  }
  return [];
}

// El nombre como lo entiende el sistema: macOS no distingue mayúsculas ni letras equivalentes («.huſky» es .husky)
const sameName = (name: string) => (process.platform === "darwin" ? name.normalize("NFKC").toLowerCase() : name);
const GUARDED = new Set([".git", ".vipcode", ".gitmodules", "vipcode.json", ".husky", ".githooks"]);

function guardedName(name: string): string | null {
  // Casi ninguno empieza así: no hace falta mirar más
  const first = name.charCodeAt(0);
  if (first !== 46 && first !== 118 && first !== 86 && first < 128) {
    return null;
  }
  const clean = sameName(name);
  return GUARDED.has(clean) ? clean : null;
}

// Lo que importa de un fichero de configuración de git: qué otros incluye, dónde están los hooks y la carpeta de trabajo
function readGitConfig(file: string): { includes: string[]; hooks: string[]; worktree: string } {
  const found = { includes: [] as string[], hooks: [] as string[], worktree: "" };
  let section = "";
  for (const line of (readRegular(file) ?? "").replace(/\\\r?\n/g, "").split(/\r?\n/)) {
    let rest = line.trim();
    const header = /^\[\s*([\w.-]+)\s*(?:"(?:[^"\\]|\\.)*")?\s*\]/.exec(rest);
    if (header) {
      section = header[1].toLowerCase();
      rest = rest.slice(header[0].length).trim();
    }
    const pair = /^([\w-]+)\s*=\s*(.*)$/.exec(rest);
    // Sin comillas, escapes ni comentarios
    const value = [...(pair?.[2] ?? "").matchAll(/"((?:[^"\\]|\\.)*)"?|\\(.)|([^"\\#;]+)|[#;].*/g)]
      .map(([, quoted, escaped, plain]) => quoted?.replace(/\\(.)/g, "$1") ?? escaped ?? plain ?? "")
      .join("")
      .trim()
      .replace(/^~(?=\/|$)/, os.homedir());
    const key = `${section}.${pair?.[1].toLowerCase()}`;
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

export function emptyScene(): Scene {
  return { things: new Map(), gitDirs: new Set(), unseen: new Set(), linked: new Set(), blind: new Set(), pins: [], pointers: [], locked: [] };
}

// Lo que hay ahora. Con «before» se vuelve a mirar también todo lo que ya se conocía. No falla nunca: lo que no se puede mirar
// queda en «blind»
export function scanScene(policy: SandboxPolicy, before?: Scene): Scene {
  const scene = emptyScene();
  try {
    fill(scene, policy, before);
  } catch {
    // Algo que ha cambiado mientras se miraba, por ejemplo: a medias no se sabe qué proteger, así que todo
    scene.blind.add(policy.root);
    scene.locked.push(policy.root);
  }
  return scene;
}

function fill(scene: Scene, policy: SandboxPolicy, before?: Scene) {
  const looked = new Set<string>();
  const writable = (file: string) => policy.writable.some((dir) => isInside(file, dir));
  // El sitio de los hooks según tu configuración de siempre: si es relativo, cambia con cada repositorio
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const always = [path.join(os.homedir(), ".gitconfig"), path.join(config, "git", "config")].flatMap((file) => readGitConfig(file).hooks);

  // Sin permiso para mirar no se sabe lo que hay, y puede haberlo quitado el comando para que no se vea: se apunta la carpeta que
  // no deja pasar, y los comandos siguientes no pueden tocarla
  const blind = (file: string, err: unknown) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((err as NodeJS.ErrnoException).code ?? "")) {
      return;
    }
    for (let dir = file; writable(dir); dir = path.dirname(dir)) {
      if (fs.existsSync(dir)) {
        scene.blind.add(dir);
        scene.locked.push(dir);
        return;
      }
    }
  };
  const lstat = (file: string) => {
    try {
      return fs.lstatSync(file, { throwIfNoEntry: false });
    } catch (err) {
      blind(path.dirname(file), err);
      return undefined;
    }
  };
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      blind(dir, err);
      return [];
    }
  };

  const put = (file: string, thing: Omit<Thing, "file" | "parent">, key = file) => scene.things.set(key, { ...thing, file, parent: dirId(path.dirname(file)) });

  // Un fichero o una carpeta de hooks. De un enlace, también lo que hay al otro lado, si está donde se puede escribir
  const add = (file: string, from: { owner?: string; place?: string }) => {
    const stat = lstat(file);
    if (!stat || scene.things.has(file)) {
      return;
    }
    if (stat.isSymbolicLink()) {
      put(file, { ...from, loose: true, print: `link ${fs.readlinkSync(file)}` });
      const target = realPath(file);
      if (target !== file && writable(target) && !policy.open.includes(target)) {
        scene.locked.push(target);
        add(target, from);
      }
    } else if (stat.isDirectory()) {
      put(file, { ...from, print: list(file).every((entry) => entry.name.endsWith(".sample")) ? "" : `dir ${idOf(stat)}` });
    } else {
      // Con la hora del último cambio, que no se puede falsear, no hace falta leerlo
      put(file, { ...from, print: `${idOf(stat)} ${stat.mode} ${stat.size} ${stat.ctimeMs}` });
    }
  };

  // Las carpetas de un repositorio con su propia configuración: la suya, las de sus submódulos y las de sus worktrees
  const gitHolders = (gitDir: string) => {
    const holders = [gitDir];
    const modules = path.join(gitDir, "modules");
    if (lstat(modules)) {
      walk(modules, list, (dir, names) => {
        const found = names.includes("HEAD") && names.includes("config");
        if (found) {
          holders.push(dir);
        }
        return !found || names.includes("modules");
      });
    }
    return { holders, linked: list(path.join(gitDir, "worktrees")).map((entry) => path.join(gitDir, "worktrees", entry.name)) };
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
    scene.pins.push(...parentsOf([...holders, ...linked].map((dir) => path.join(dir, "x"))).filter((dir) => isInside(dir, gitDir)));
    for (const dir of [...holders, ...linked]) {
      const owner = dirId(dir);
      const main = !linked.includes(dir);
      scene.gitDirs.add(owner);
      for (const name of main ? ["config", "config.worktree", "commondir", "hooks"] : ["commondir", "gitdir", "config.worktree"]) {
        add(path.join(dir, name), { owner });
      }
      // El perfil de macOS ya protege las que se llaman .git
      if (!/\/\.git(\/|$)/i.test(dir)) {
        scene.locked.push(...[...LOCKED_GIT_NAMES, ...(main ? [] : ["gitdir"])].map((name) => path.join(dir, name)));
      }
      // Un «git rebase» a medias ejecuta los «exec» de su lista cuando sigues con él. Cada uno por su lado, porque la va gastando
      const todo = path.join(dir, "rebase-merge", "git-rebase-todo");
      for (const step of readRegular(todo)?.match(/^\s*(x|exec)\s.*$/gm) ?? []) {
        put(todo, { owner, loose: true, print: step }, `${todo}\n${step}`);
      }

      let work = main ? top : path.dirname(readLine(path.join(dir, "gitdir")));
      const queue = main ? [path.join(dir, "config"), path.join(dir, "config.worktree")] : [path.join(dir, "config.worktree")];
      const hooks = [...always, ...(main ? [] : shared)];
      for (let i = 0; i < queue.length && i < MAX_INCLUDES; i++) {
        const found = readGitConfig(queue[i]);
        work = found.worktree && dir !== gitDir ? path.resolve(dir, found.worktree) : work;
        hooks.push(...found.hooks);
        queue.push(...found.includes.map(place).filter((one) => !queue.includes(one)));
      }
      shared = dir === gitDir ? hooks : shared;
      const used = [...queue.slice(main ? 2 : 1), ...hooks.map((one) => place(path.resolve(work, one)))];
      for (const file of used.filter((one) => writable(one) && !policy.open.includes(one))) {
        scene.locked.push(file);
        add(file, { owner });
      }
      // «git status» entra en los submódulos, y el comando puede apuntar uno nuevo en el índice, en cualquier carpeta
      for (const folder of gitLinks(path.join(dir, "index")).map((link) => path.join(work, link.name))) {
        if (writable(folder) && lstat(path.join(folder, ".git")) && realPath(folder) === folder) {
          look(folder);
          if (before?.gitDirs.has(owner)) {
            scene.linked.add(folder);
          }
        }
      }
    }
  };

  const addGit = (entry: string, dir: string) => {
    const stat = lstat(entry);
    if (stat?.isDirectory()) {
      // Sin HEAD no es un repositorio: git no la usa (y así son las que se ponen en Linux para que no se cree otra)
      if (lstat(path.join(entry, "HEAD"))) {
        put(entry, { place: dir, loose: true, print: idOf(stat) });
        addGitDir(entry, dir);
      }
    } else if (stat) {
      const link = stat.isSymbolicLink() ? fs.readlinkSync(entry) : (/^gitdir:\s*(.+)$/m.exec(readRegular(entry) ?? "")?.[1].trim() ?? "");
      const target = link && realPath(path.resolve(dir, link));
      // Uno que no lleva a ningún repositorio no cuenta hasta que lo haya
      if (target && dirId(target)) {
        put(entry, { place: dir, loose: true, print: `${link} ${dirId(target)}` });
        addGitDir(target, dir);
      }
      scene.pointers.push(entry);
    }
  };

  const look = (dir: string, names = list(dir).map((entry) => entry.name)) => {
    if (looked.has(dir)) {
      return;
    }
    looked.add(dir);
    for (const name of names) {
      const kind = guardedName(name);
      const file = path.join(dir, name);
      if (kind === ".git") {
        addGit(file, dir);
      } else if (kind) {
        add(kind === ".vipcode" && !lstat(file)?.isSymbolicLink() ? path.join(file, "config.json") : file, { place: dir });
      }
    }
  };

  for (const dir of policy.gitDirs) {
    addGitDir(dir, path.basename(dir) === ".git" ? path.dirname(dir) : policy.repo);
  }
  // El repositorio del proyecto puede estar en una carpeta de más arriba, y lo que ya se conocía se sigue mirando aunque el recorrido
  // no llegue
  const known = [...(before?.things.values() ?? [])].flatMap((thing) => thing.place ?? []);
  for (const dir of new Set([...(policy.repo ? [policy.repo] : []), ...known])) {
    if (realPath(dir) === dir) {
      look(dir);
    }
  }
  for (const start of policy.open) {
    const left = walk(start, list, (dir, names) => {
      look(dir, names);
      return true;
    });
    left.forEach((dir) => scene.unseen.add(dir));
  }
}

// Lo que ha aparecido o cambiado y el aislamiento no protegía
export function changes(before: Scene, now: Scene): string[] {
  // Mover la carpeta en la que está no es cambiarlo…
  const same = (thing: Thing) => `${thing.print} ${thing.parent} ${path.basename(thing.file)}`;
  const known = new Set([...before.things.values()].map(same));
  // …salvo que así acabe donde un repositorio busca los hooks o parte de su configuración
  const used = new Set(now.locked);
  // Lo que hay en una carpeta a la que antes no se había llegado podía estar ya. Pero si está en el índice, o es nuevo (el índice se
  // mira siempre entero) o lo es que git entre ahí
  const unseen = (dir: string): boolean => before.unseen.has(dir) || (path.dirname(dir) !== dir && unseen(path.dirname(dir)));
  const found = [...now.things].filter(([key, thing]) => {
    const old = before.things.get(key);
    return !(
      thing.print === "" ||
      old?.print === thing.print ||
      // Ya estaba y sigue en su carpeta: el comando no ha podido, lo has cambiado tú
      (old && !old.loose && old.parent === thing.parent) ||
      (known.has(same(thing)) && !used.has(thing.file)) ||
      // De un repositorio nuevo: basta con nombrar su .git
      (thing.owner !== undefined && !before.gitDirs.has(thing.owner)) ||
      (before.unseen.size > 0 && thing.place !== undefined && !now.linked.has(thing.place) && unseen(thing.place))
    );
  });
  return [...new Set(found.map(([, thing]) => thing.file))];
}

const names = (files: string[], root: string) => joinList(files.slice(0, 5).map((file) => showLine(path.relative(root, file) || file))) + (files.length > 5 ? "…" : "");

interface Watch {
  policy: SandboxPolicy;
  scene: Scene;
  // Los comandos aislados en marcha, con lo que hay que contarle al modelo de cada uno
  running: Set<{ notice?: (text: string) => void; notes: string[] }>;
}
const watches = new Map<string, Watch>();
// Los comandos en marcha que has aprobado sin aislar, los tuyos y los hooks
let approvals = 0;
// Lo que ha aparecido o cambiado así, con las carpetas a las que afecta. No se comprueba si sigue ahí: puede estar en otro sitio
const doubts = new Map<string, string[]>();

// La carpeta de cada repositorio, además del proyecto y las de «write»
const foldersOf = (policy: SandboxPolicy) => [...policy.open, policy.repo, ...policy.gitDirs.map((dir) => (path.basename(dir) === ".git" ? path.dirname(dir) : dir))].filter(Boolean);

function check(watch: Watch, edited?: string) {
  const { policy, scene } = watch;
  const now = scanScene(policy, scene);
  watch.scene = now;
  const found = changes(scene, now).filter((file) => !edited || !isInside(edited, file));
  const blind = [...now.blind].filter((dir) => !scene.blind.has(dir));
  const files = [...found, ...blind];
  // Tantas carpetas nuevas que ya no se ven todas: puede haber algo donde no se ha llegado
  const crowded = scene.unseen.size === 0 && now.unseen.size > 0;
  if (files.length === 0 && !crowded) {
    return;
  }
  const folders = [policy.root, ...foldersOf(policy).filter((dir) => files.some((file) => isInside(file, dir)))];
  files.forEach((file) => doubts.set(file, folders));
  const distrusted = distrustGit(folders);
  const told = [
    found.length > 0 ? t`[Aislamiento] Mientras se ejecutaba un comando aislado ha aparecido o cambiado ${names(found, policy.root)}: con eso, git o vipcode podrían ejecutar programas fuera del aislamiento. No lo he tocado. Si no sabes de dónde sale, míralo antes de usar git ahí.` : "",
    blind.length > 0 ? t`[Aislamiento] No tengo permiso para mirar ${names(blind, policy.root)}, así que no sé si un comando aislado ha dejado ahí algo que git o vipcode ejecutarían. Míralo antes de usar git ahí.` : "",
  ].filter(Boolean);
  // Con algo aprobado en marcha no se sabe de quién es, y no se avisa: se pregunta antes de usar git. Que se ha perdido la confianza se
  // dice siempre, pero solo a ti: al modelo no le toca devolverla
  if (approvals === 0) {
    watch.running.forEach((one) => one.notes.push(...told));
  }
  if (distrusted.length > 0) {
    told.push(
      ...(told.length === 0 ? [t("[Aislamiento] Mientras se ejecutaba un comando aislado han aparecido tantas carpetas que no puedo mirarlas todas.")] : []),
      t`Por si acaso, ya no me fío del git de ${joinList(distrusted.map(showLine))}, aunque lo hayas dicho antes. Cuando lo hayas mirado, vuelve a escribir «vipcode trust» en esa carpeta, en la terminal.`,
    );
  } else if (approvals > 0) {
    return;
  }
  if (told.length > 0) {
    new Set([...watch.running].map((one) => one.notice)).forEach((notice) => notice?.(told.join("\n")));
  }
}

// Antes de lanzar un comando aislado: apunta lo que hay. «end», al terminar, devuelve lo que hay que contarle al modelo
export function startWatch(policy: SandboxPolicy, notice?: (text: string) => void): { scene: Scene; end: () => string[] } {
  const key = JSON.stringify([policy.root, policy.open]);
  const known = watches.get(key);
  if (known) {
    check(known);
  }
  const watch = known ?? { policy, scene: scanScene(policy), running: new Set() };
  watches.set(key, watch);
  const one = { notice, notes: [] as string[] };
  watch.running.add(one);
  return {
    scene: watch.scene,
    end: () => {
      if (watch.running.has(one)) {
        check(watch);
        watch.running.delete(one);
        if (watch.running.size === 0) {
          watches.delete(key);
        }
      }
      return one.notes;
    },
  };
}

// Con algún comando aislado en marcha (en segundo plano), mira ya si hay algo nuevo
export function checkIsolated(edited?: string) {
  watches.forEach((watch) => check(watch, edited));
}

// Una edición que has aprobado: de ese fichero no se avisa ni se duda
export function approved<T>(file: string, run: () => T): T {
  checkIsolated();
  const result = run();
  approvals++;
  checkIsolated(realPath(file));
  approvals--;
  return result;
}

// Un comando que has aprobado y va sin aislar. Si a la vez hay uno aislado, lo que aparezca puede ser de cualquiera de los dos
export function approvedChild(child: ChildProcess): void {
  approvals++;
  let ended = false;
  const done = () => {
    if (!ended) {
      ended = true;
      checkIsolated();
      approvals--;
    }
  };
  child.once("exit", done);
  child.once("error", done);
}

function doubtful(folder: string): string[] {
  const dir = realPath(folder);
  return [...doubts].filter(([, folders]) => folders.some((one) => related(one, dir))).map(([file]) => file);
}

// Lo que ha aparecido en esta sesión y es de esta carpeta, para preguntar antes de usar git en ella, o null. Quien la llama mira antes
// si te fías de su git: si es que sí, lo has dicho después, porque al aparecer se quita la confianza
export function doubtsIn(folder: string): string | null {
  checkIsolated();
  const found = doubtful(folder);
  return found.length > 0 ? t`${names(found, realPath(folder))} ha aparecido o cambiado con un comando aislado en marcha` : null;
}

// Has dicho que sigas: no se vuelve a preguntar por lo mismo
export function settleDoubts(folder: string) {
  doubtful(folder).forEach((file) => doubts.delete(file));
}
