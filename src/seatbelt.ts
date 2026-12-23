// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import path from "node:path";
import { LOCKED_GIT_NAMES, LOCKED_NAMES, type SandboxPolicy, parentsOf } from "./sandbox-policy.js";

// El aislamiento en macOS: un perfil de Seatbelt para sandbox-exec. Apple lo da por obsoleto desde hace años, pero no hay otra
// cosa para un programa de terminal, y es lo que usan también Codex, Gemini CLI y Claude Code.
//
// Todo está prohibido salvo lo que se permite aquí. Lo que no está permitido a propósito, porque sirve para ejecutar algo fuera:
// Launch Services (open), Apple Events (osascript), launchd (launchctl), montar discos y los sockets de otros programas (docker,
// el agente de ssh, tmux). Tampoco el llavero ni el portapapeles. Los programas con setuid (sudo, ps, at) no arrancan.
//
// Ninguna ruta va escrita en el perfil: van como parámetros (-D), así que un nombre con comillas o paréntesis no puede cambiarlo

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

// Un nombre sin distinguir mayúsculas (el disco de los Mac no las distingue: .GIT/Hooks es .git/hooks), como expresión regular
function anyCase(name: string): string {
  return name.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`).replace(/\./g, "\\.");
}

const BASE = `(version 1)
(deny default)

; Programas: los que quiera, y todos heredan este perfil. Solo ven y paran a los suyos
(allow process-exec process-fork)
(deny process-info*)
(allow process-info* signal (target same-sandbox))
; Datos del sistema, menos los argumentos y el entorno de otros procesos: en el de vipcode están tus claves
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.procargs"))
(allow sysctl-write (sysctl-name "kern.tcsm_enable"))
(allow system-fcntl)

; Servicios del sistema: usuarios y grupos, carpetas temporales, registro, avisos de cambios en ficheros
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.logd")
  (global-name "com.apple.system.notification_center")
  (global-name "com.apple.FSEvents"))
(allow ipc-posix-sem ipc-posix-shm)

; Leer, todo menos lo que se oculta más abajo
(allow file-read*)

; Terminales nuevas (script, expect, pty de Python), no las que ya están abiertas: en ellas se lee lo que tecleas
(deny file-read* (regex #"^/dev/ttys[0-9]+$"))
(allow pseudo-tty)
(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))
(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))
(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow file-write-data (regex #"^/dev/fd/[0-9]+$"))
`;

const NETWORK = `
; Internet, con lo que hace falta para los nombres y los certificados
(allow system-socket)
(allow network-outbound (remote ip "*:*") (literal "/private/var/run/mDNSResponder"))
(allow network-inbound network-bind (local ip "*:*"))
(allow mach-lookup
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.TrustEvaluationAgent")
  (global-name "com.apple.trustd")
  (global-name "com.apple.trustd.agent"))
`;

const LOCAL_NETWORK = `
; Solo este ordenador
(allow network-outbound (remote ip "localhost:*"))
(allow network-bind (local ip "*:*"))
(allow network-inbound (local ip "localhost:*"))
`;

// Lo que git quita solo al terminar un rebase, un «am» o un cherry-pick de varios
const GIT_STEPS = "(rebase-merge|rebase-apply|sequencer)";

// «pins»: las carpetas de git que ya hay y no se pueden mover (sandbox-guard.ts)
export function seatbeltArgs(policy: SandboxPolicy, pins: string[] = []): string[] {
  const params: string[] = [];
  const param = (value: string) => {
    params.push("-D", `P${params.length / 2}=${value}`);
    return `(param "P${params.length / 2 - 1}")`;
  };
  const each = (filter: string, files: string[]) => files.map((file) => `  (${filter} ${param(file)})`).join("\n");
  const open = policy.open.map(param);
  // En ningún sitio donde se escriba: se prepararía un repositorio en los temporales o en la caché y se traería entero al
  // proyecto, que al mover una carpeta el sistema no mira lo que lleva dentro
  const everywhere = [...policy.writable, policy.tmp].map(param);
  const git = LOCKED_GIT_NAMES.map(anyCase).join("|");
  // Contando desde esa carpeta, no la ruta entera: el proyecto puede estar en una que se llame «modules», «worktrees» o
  // «node_modules». La ruta tampoco va escrita aquí: la pone Seatbelt, con sus signos escapados
  const within = (dir: string, tail: string) => `(regex (string-append "^" (regex-quote ${dir}) #"${tail}"))`;
  // Los repositorios de los submódulos y las fichas de los worktrees, que están dentro de la carpeta de git: ni su configuración ni
  // mover sus carpetas (se pondrían otras en su lugar)
  const nested = (dir: string, prefix = "") => `(deny file-write*
  ${within(dir, `${prefix}/${anyCase("modules")}/(.*/)?(${git})(/|$)`)}
  ${within(dir, `${prefix}/${anyCase("worktrees")}/[^/]+/(${git}|gitdir)(/|$)`)})
(deny file-write-unlink (require-all ${within(dir, `${prefix}/(${anyCase("modules")}|${anyCase("worktrees")})(/|$)`)} (vnode-type DIRECTORY)
  (require-not ${within(dir, `${prefix}/(modules|worktrees)/(.*/)?${GIT_STEPS}(/|$)`)})))`;
  const sections = [
    BASE,
    policy.network === true ? NETWORK : policy.network === "local" ? LOCAL_NETWORK : "",
    // Sockets de Unix: solo los que se crean aquí
    `(allow system-socket (socket-domain AF_UNIX))\n(allow network-outbound network-bind network-inbound\n${each("subpath", [policy.root, policy.tmp])})`,
    `\n; Escribir\n(allow file-write*\n${each("subpath", [...policy.writable, policy.tmp])})`,
    // Lo que git ejecuta: los hooks y la configuración de cualquier repositorio del proyecto, los de sus submódulos y worktrees, y
    // el propio .git, que no se puede crear, mover ni cambiar por otro
    `\n; Lo que se ejecutaría después sin aislar\n(deny file-write*\n${each("subpath", policy.locked)}
${everywhere.map((dir) => `  (require-all (subpath ${dir}) (regex #"/${anyCase(".git")}(/(${git})(/|$)|$)"))`).join("\n")}
${open.map((dir) => `  (require-all (subpath ${dir}) (require-not ${within(dir, "/(.*/)?node_modules/")}) (regex #"/(${LOCKED_NAMES.map(anyCase).join("|")})(/|$)"))`).join("\n")})`,
    ...open.map((dir) => nested(dir, `/(.*/)?${anyCase(".git")}`)),
    ...[...policy.gitDirs, ...policy.open.filter((dir) => path.basename(dir) === ".git")].map((dir) => nested(param(dir))),
    // Los secretos: ni leerlos ni cambiarlos. Que existen y cuánto ocupan sí se ve (si no, fallaría hasta «ls -la ~»)
    `\n; Secretos\n(deny file-read* file-write*\n${each("subpath", policy.hidden)})\n(allow file-read-metadata)`,
    // Ni quitar o mover las carpetas que llevan a todo lo anterior: en su lugar se pondría otra, o un enlace a tu carpeta personal
    // que el siguiente comando seguiría
    `(deny file-write-unlink\n${each("literal", [...parentsOf([...[...policy.writable, policy.tmp].map((dir) => `${dir}/x`), ...policy.locked, ...policy.hidden]), ...pins])})`,
  ];
  return ["-p", sections.join("\n"), ...params];
}
