// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInside } from "./paths.js";
import type { Scene } from "./sandbox-guard.js";
import type { SandboxPolicy } from "./sandbox-policy.js";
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

const isDir = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
const exists = (file: string) => fs.existsSync(file);
const isRepo = (file: string) => path.basename(file) === ".git" && isDir(file);

export interface BwrapPlan {
  args: string[];
  // Carpetas vacías que tienen que existir para poder protegerlas: se quitan al terminar
  placeholders: string[];
}

// Solo se puede proteger lo que ya existe: lo demás (un repositorio nuevo en una subcarpeta, unos hooks donde no había) lo aparta
// después sandbox-guard.ts, con la misma «scene» que dice aquí lo que hay
export function bwrapPlan(policy: SandboxPolicy, cwd: string, options: { empty: string; disableUserns: boolean; scene: Scene }): BwrapPlan {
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

  // Un repositorio sin su carpeta de hooks, o un proyecto sin repositorio: se podría crear entero con lo que se quisiera. Puede
  // que esté puesta ya, por otro comando en marcha
  const wanted = [...policy.gitDirs.map((dir) => path.join(dir, "hooks")), ...(policy.gitDirs.length === 0 ? [path.join(policy.root, ".git")] : [])].filter((dir) => isDir(path.dirname(dir)));
  const placeholders = wanted.filter((dir) => !exists(dir));
  // Un punto de montaje no se puede mover ni borrar: así no se cambia una carpeta de git por otra. Primero las de fuera, que cada
  // montaje tapa lo que tenga debajo. Las carpetas madre no se montan (mover ficheros entre dos montajes falla): si se cambia
  // una por otra, se ve al terminar
  const { scene } = options;
  const real = (file: string) => !fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink();
  const guards = [...scene.guards].filter(([file, guard]) => !guard.loose && !isRepo(file)).map(([file]) => file);
  const locked = [...new Set([...policy.locked, ...guards, ...scene.pointers, ...scene.locked, ...wanted])].filter((file) => (exists(file) || placeholders.includes(file)) && real(file));
  const mounts = new Map(scene.pins.filter(isDir).map((dir) => [dir, "--bind"]));
  for (const file of locked.filter((one) => writable.some((dir) => isInside(one, dir)))) {
    mounts.set(file, "--ro-bind");
  }
  for (const [file, how] of [...mounts].sort(([a], [b]) => a.length - b.length)) {
    args.push(how, file, file);
  }

  // Los secretos: carpetas vacías y ficheros vacíos en su lugar. Lo que ya ha quedado tapado con /tmp o /run no hace falta
  const covered = (file: string) => [...PRIVATE, "/run"].some((dir) => isInside(file, dir)) && !writable.some((dir) => isInside(file, dir));
  for (const file of policy.hidden.filter((one) => exists(one) && fs.realpathSync.native(one) === one && !covered(one))) {
    args.push(...(isDir(file) ? ["--tmpfs", file, "--remount-ro", file] : ["--ro-bind", options.empty, file]));
  }
  args.push("--chdir", cwd, "--");
  return { args, placeholders };
}
