// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInside } from "./paths.js";
import { type SandboxPolicy, parentsOf } from "./sandbox-policy.js";
import { findProgram } from "./shell.js";

// El aislamiento en Linux: bubblewrap (el de Flatpak), que monta el disco de solo lectura y encima, con permiso para escribir,
// solo lo que toca. Landlock no necesita instalar nada, pero no sirve aquí: solo sabe permitir carpetas enteras, así que no
// puede proteger .git/hooks dentro de un proyecto en el que se escribe, y Node no puede usarlo sin un programa aparte.
//
// Va en su propio espacio de procesos: no ve los demás (ni su entorno, donde están tus claves) y al terminar, o al pararlo,
// no queda nada suyo en marcha

// Los de siempre primero: uno que esté en el PATH podría ser del proyecto (node_modules/.bin), y este se ejecuta sin aislar
const PLACES = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/run/current-system/sw/bin/bwrap"];

export function findBwrap(root: string): string | null {
  const found = PLACES.find((file) => fs.existsSync(file)) || findProgram("bwrap");
  return found && !isInside(fs.realpathSync.native(found), root) ? found : null;
}

// /run tiene los sockets con los que se manda al resto del sistema (docker, systemd, el escritorio): se tapa entera menos lo
// que hace falta para resolver nombres y, en NixOS, para encontrar los programas
const RUN_NEEDED = ["/run/systemd/resolve", "/run/NetworkManager/resolv.conf", "/run/NetworkManager/no-stub-resolv.conf", "/run/resolvconf", "/run/nscd", "/run/current-system", "/run/opengl-driver"];
const PRIVATE = ["/tmp", "/var/tmp"];

// Al buscar repositorios dentro del proyecto: hasta dónde y dónde no
const SCAN_DEPTH = 5;
const SCAN_DIRS = 3000;
const SCAN_SKIP = new Set(["node_modules", ".venv", "venv", "target", "dist", "build", "__pycache__", ".next"]);

const isDir = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
const exists = (file: string) => fs.existsSync(file);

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
        // sin permiso
      }
      if (visit(dir, entries.map((entry) => entry.name))) {
        next.push(...entries.filter((entry) => entry.isDirectory() && entry.name !== ".git" && !SCAN_SKIP.has(entry.name)).map((entry) => path.join(dir, entry.name)));
      }
    }
    level = next;
  }
}

// Lo que hay que proteger en una carpeta interna de git: «pins» son carpetas que no se pueden mover (en un punto de montaje no
// se puede), y «locked», lo que no se puede escribir
function gitProtection(gitDir: string): { pins: string[]; locked: string[] } {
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
  const linked = exists(worktrees) ? fs.readdirSync(worktrees).map((name) => path.join(worktrees, name)) : [];
  const inner = parentsOf([...holders, ...linked].map((dir) => path.join(dir, "x"))).filter((dir) => isInside(dir, gitDir));
  return {
    pins: inner.sort((a, b) => a.length - b.length),
    locked: [...holders.flatMap((dir) => ["config", "config.worktree", "hooks"].map((name) => path.join(dir, name))), ...linked.flatMap((dir) => ["commondir", "gitdir", "config.worktree"].map((name) => path.join(dir, name)))].filter(exists),
  };
}

export interface BwrapPlan {
  args: string[];
  // Carpetas vacías que tienen que existir para poder protegerlas: se quitan al terminar
  placeholders: string[];
  // Lo que no se puede impedir que aparezca y hay que mirar al terminar
  watch: string[];
}

export function bwrapPlan(policy: SandboxPolicy, cwd: string, options: { empty: string; disableUserns: boolean }): BwrapPlan {
  const args = ["--die-with-parent", "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try", "--cap-drop", "ALL"];
  if (options.disableUserns) {
    args.push("--disable-userns");
  }
  // Una red propia y vacía: solo su 127.0.0.1, que no es el del ordenador. Por eso "local" y false son aquí lo mismo
  if (policy.network !== true) {
    args.push("--unshare-net");
  }
  args.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc");
  if (exists("/run")) {
    args.push("--tmpfs", "/run", ...RUN_NEEDED.filter(exists).flatMap((file) => ["--ro-bind", file, file]));
  }
  for (const dir of PRIVATE.filter(isDir)) {
    args.push("--bind", policy.tmp, dir);
  }
  // En WSL, ejecutar un .exe lo lanza Windows, fuera de todo esto, a través de /init
  if (/microsoft/i.test(os.release()) && exists("/init")) {
    args.push("--ro-bind", options.empty, "/init");
  }
  const writable = policy.writable.filter(exists);
  for (const dir of writable) {
    args.push("--bind", dir, dir);
  }

  // Los repositorios del proyecto: el suyo y los que haya dentro (los nuevos que se creen en una subcarpeta no se pueden impedir)
  const repos = [...policy.gitDirs];
  const pointers: string[] = [];
  walk(policy.root, (dir, names) => {
    if (names.includes(".git")) {
      const entry = path.join(dir, ".git");
      if (!isDir(entry)) {
        pointers.push(entry);
      } else if (!repos.includes(entry)) {
        repos.push(entry);
      }
    }
    return true;
  });
  const git = repos.filter(isDir).map(gitProtection);
  // Un repositorio sin su carpeta de hooks, o un proyecto sin repositorio: se podría crear entero con lo que se quisiera
  const wanted = [...policy.gitDirs.map((dir) => path.join(dir, "hooks")), ...(policy.gitDirs.length === 0 ? [path.join(policy.root, ".git")] : [])];
  const placeholders = wanted.filter((dir) => !exists(dir) && isDir(path.dirname(dir)));
  for (const dir of git.flatMap((one) => one.pins)) {
    args.push("--bind", dir, dir);
  }
  const locked = [...new Set([...policy.locked.filter(exists), ...pointers, ...git.flatMap((one) => one.locked), ...placeholders])];
  for (const file of locked.filter((one) => writable.some((dir) => isInside(one, dir)))) {
    args.push("--ro-bind", file, file);
  }

  // Los secretos: carpetas vacías y ficheros vacíos en su lugar. Lo que ya ha quedado tapado con /tmp o /run no hace falta
  const covered = (file: string) => [...PRIVATE, "/run"].some((dir) => isInside(file, dir)) && !writable.some((dir) => isInside(file, dir));
  for (const file of policy.hidden.filter((one) => exists(one) && fs.realpathSync.native(one) === one && !covered(one))) {
    args.push(...(isDir(file) ? ["--tmpfs", file, "--remount-ro", file] : ["--ro-bind", options.empty, file]));
  }
  args.push("--chdir", cwd, "--");
  return { args, placeholders, watch: repos.flatMap((dir) => ["commondir", "config.worktree"].map((name) => path.join(dir, name))).filter((file) => !exists(file)) };
}
