// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { type ChildProcess, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bwrapPlan, findBwrap } from "./bubblewrap.js";
import { debugLog } from "./debug.js";
import { msg, t } from "./i18n.js";
import { realPath } from "./permissions.js";
import { atExit } from "./process.js";
import { type SandboxSettings, sandboxSettings } from "./sandbox-config.js";
import { type Scene, approvedChild, checkIsolated, emptyScene, startWatch } from "./sandbox-guard.js";
import { type SandboxPolicy, sandboxCacheDir, sandboxEnv, sandboxPolicy } from "./sandbox-policy.js";
import { SANDBOX_EXEC, seatbeltArgs } from "./seatbelt.js";
import type { Shell } from "./shell.js";

// Los comandos del agente, aislados del resto del ordenador («sandbox» en la configuración): escriben solo en el proyecto y en
// temporales, no leen tus secretos y tienen la red que digas. Es una segunda barrera, no la única: se siguen pidiendo los
// permisos de siempre. Solo es para lo que ejecuta el agente con bash; lo que escribes tú (!comando), los hooks y los
// servidores MCP y de lenguaje son tuyos y van sin aislar.
//
// Si no se puede aislar, no se ejecuta sin más: se te dice y se te pregunta, también con /yolo

type Env = Record<string, string | undefined>;

interface Launch {
  file: string;
  args: string[];
  env: Env;
}

interface Wrapped extends Launch {
  // Sus temporales, que se borran al terminar
  tmp: string;
  // Carpetas que hay que crear antes y quitar al terminar (solo en Linux)
  placeholders: string[];
}

const PROBE_MS = 15000;

let session: { dir: string; tmp: string; empty: string } | null = null;
let commands = 0;

// Lo de los comandos aislados fuera del proyecto. «tmp» es la carpeta de temporales de la prueba de que se puede aislar; cada
// comando tiene la suya (newTmp)
function sessionDirs(): { dir: string; tmp: string; empty: string } {
  if (!session || !fs.existsSync(session.tmp)) {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vipcode-"));
    session = { dir, tmp: path.join(dir, "t"), empty: path.join(dir, "vacio") };
    fs.mkdirSync(session.tmp, { mode: 0o700 });
    fs.writeFileSync(session.empty, "", { mode: 0o400 });
    atExit(() => {
      removePlaceholders();
      removeAway(dir, (away) => fs.rmSync(away, { recursive: true, force: true }));
    });
  }
  return session;
}

// Los temporales de un comando: una carpeta nueva que se borra al terminar. Los de siempre (/tmp) los comparten todos los
// programas: ahí están los sockets con los que se les manda (tmux, por ejemplo) y cosas que otros ejecutan
function newTmp(): string {
  const tmp = path.join(sessionDirs().dir, `c${++commands}`);
  fs.mkdirSync(tmp, { mode: 0o700 });
  return tmp;
}

// Primero se le cambia el nombre: en macOS puede quedar vivo algo que haya soltado el comando, y con el nombre nuevo ya no
// puede escribir ahí. Si pudiera, cambiaría una carpeta por un enlace a la tuya mientras se borra
function removeAway(dir: string, remove: (away: string) => void) {
  try {
    fs.renameSync(dir, `${dir}-x`);
    remove(`${dir}-x`);
  } catch {
    // ya no está, o la limpia el sistema
  }
}

let usernsFlag: boolean | null = null;

function wrap(policy: SandboxPolicy, command: { file: string; args: string[] }, cwd: string, env: Env, scene: Scene): Wrapped {
  if (process.platform === "darwin") {
    return { file: SANDBOX_EXEC, args: [...seatbeltArgs(policy, scene.pins), command.file, ...command.args], env: sandboxEnv(env, policy, policy.tmp), tmp: policy.tmp, placeholders: [] };
  }
  const bwrap = findBwrap(policy.root)!;
  // Sin espacios de nombres dentro de este: solo lo saben hacer las versiones nuevas (0.8 o más)
  usernsFlag ??= String(spawnSync(bwrap, ["--help"], { encoding: "utf8", timeout: PROBE_MS }).stdout).includes("--disable-userns");
  const plan = bwrapPlan(policy, realPath(cwd), { empty: sessionDirs().empty, disableUserns: usernsFlag, scene });
  return { file: bwrap, args: [...plan.args, command.file, ...command.args], env: sandboxEnv(env, policy, "/tmp"), tmp: policy.tmp, placeholders: plan.placeholders };
}

// Las carpetas vacías que se ponen para protegerlas se comparten entre los comandos que haya a la vez: quitar una deshace la
// protección de los demás, así que se quitan cuando no queda ninguno
let active = 0;
const pending = new Set<string>();

function enter(wrapped: Wrapped) {
  active++;
  for (const dir of wrapped.placeholders) {
    fs.mkdirSync(dir, { recursive: true });
    pending.add(dir);
  }
}

function leave() {
  active--;
  if (active === 0) {
    removePlaceholders();
  }
}

function removePlaceholders() {
  for (const dir of pending) {
    try {
      // Solo si sigue vacía: rmdir no borra nada más
      fs.rmdirSync(dir);
    } catch {
      // ya no está, o tiene algo
    }
  }
  pending.clear();
}

const APPARMOR = msg("En Ubuntu 24.04: sudo apt install apparmor-profiles && sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict");

// El comando, sin que la terminal lea antes tus ficheros de arranque (.bash_profile, .zshenv…): volverían a poner en el entorno
// las claves que se han quitado. El PATH es el que ya tiene vipcode
function quietShell(shell: Shell, command: string): string[] {
  const options: Record<string, string[]> = { zsh: ["-f"], fish: ["--no-config"] };
  return [...(options[shell.name] ?? []), "-c", command];
}

export type SandboxState = { policy: SandboxPolicy } | { problem: string; fix: string };

const probes = new Map<string, string | null>();

// ¿Se puede aislar aquí? Se prueba de verdad, con las mismas opciones y un programa que no hace nada (y se recuerda)
export function prepareSandbox(settings: SandboxSettings, root: string): SandboxState {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return { problem: t("en Windows no hay nada parecido que vipcode pueda usar"), fix: t("Úsalo dentro de WSL 2 (con bubblewrap instalado) para tener los comandos aislados") };
  }
  let policy: SandboxPolicy;
  try {
    fs.mkdirSync(sandboxCacheDir(), { recursive: true, mode: 0o700 });
    policy = sandboxPolicy(settings, root, sessionDirs().tmp);
  } catch (err) {
    return { problem: (err as Error).message, fix: "" };
  }
  if (process.platform === "linux" && !findBwrap(policy.root)) {
    return { problem: t("no está bubblewrap"), fix: t("Instálalo: sudo apt install bubblewrap (o dnf, pacman o apk)") };
  }
  if (process.platform === "darwin" && !fs.existsSync(SANDBOX_EXEC)) {
    return { problem: t("este macOS no tiene sandbox-exec"), fix: "" };
  }
  const wrapped = wrap(policy, { file: fs.existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true", args: [] }, policy.root, { PATH: process.env.PATH }, emptyScene());
  const key = JSON.stringify([wrapped.file, wrapped.args]);
  if (!probes.has(key)) {
    enter(wrapped);
    const result = spawnSync(wrapped.file, wrapped.args, { env: wrapped.env, encoding: "utf8", timeout: PROBE_MS });
    leave();
    probes.set(key, result.status === 0 ? null : (result.error?.message || result.stderr || t`código ${result.status}`).trim().split("\n").slice(-1)[0].slice(0, 200));
  }
  const failure = probes.get(key);
  if (failure) {
    const namespaces = process.platform === "linux" && /uid map|namespace|not permitted|permission denied|RTM_NEWADDR/i.test(failure);
    const nested = process.platform === "darwin" && /sandbox_apply/.test(failure);
    return {
      problem: t`${process.platform === "linux" ? "bubblewrap" : "sandbox-exec"} no funciona aquí (${failure})`,
      fix: namespaces ? t`El sistema no deja crear espacios de nombres de usuario (pasa también dentro de un contenedor). ${t(APPARMOR)}` : nested ? t("vipcode ya se está ejecutando dentro de otro aislamiento") : "",
    };
  }
  return { policy };
}

function networkText(settings: SandboxSettings): string {
  return settings.network === true ? t("con internet") : settings.network === "local" ? t("sin internet (solo este ordenador)") : t("sin red");
}

// Para vipcode doctor y /yolo: en una frase, cómo van los comandos del agente
export function sandboxStatus(config: unknown, root: string): { state: "off" | "on" | "missing"; text: string } {
  const settings = sandboxSettings(config);
  if (!settings.enabled) {
    return { state: "off", text: t("Los comandos del agente no van aislados: pueden tocar todo lo que tocas tú (para aislarlos, «\"sandbox\": true» en tu configuración)") };
  }
  const ready = prepareSandbox(settings, root);
  if ("problem" in ready) {
    return { state: "missing", text: t`Has pedido aislar los comandos, pero aquí no se puede: ${ready.problem}. Se te preguntará antes de cada uno${ready.fix ? `. ${ready.fix}` : ""}` };
  }
  return { state: "on", text: t`Los comandos del agente van aislados con ${process.platform === "darwin" ? "sandbox-exec" : "bubblewrap"}: escriben solo en el proyecto y en temporales, no leen tus secretos y van ${networkText(settings)}` };
}

// Lo que delata que ha fallado por el aislamiento, y no por otra cosa. Lo de pnpm: no usa tu almacén, y con otro no sigue con lo
// que ya está instalado
const DENIED = /operation not permitted|read-only file system|permission denied|device or resource busy|\bE(PERM|ROFS|ACCES|BUSY)\b|could not read username|gpg failed to sign|host key verification failed|ERR_PNPM_UNEXPECTED_STORE/i;
// Con código 0 (un «npm test | tail» siempre lo da) solo vale un error con su forma entera, no que se nombre en un texto
const DENIED_LINE = /: (operation not permitted|read-only file system)|\b(EPERM|EROFS): |ERR_PNPM_UNEXPECTED_STORE/i;
// Ha querido usar los temporales de todos (en Linux, /tmp es ya el suyo)
const SHARED_TMP = /(^|[\s'"`:=(])(\/private)?\/(tmp|var\/tmp|var\/folders)\/|\bmktemp\b/m;
const DENIED_NETWORK = /could not resolve|name resolution|nodename nor servname|network is unreachable|failed to connect|couldn't connect|connection refused|\bE(NOTFOUND|AI_AGAIN|NETUNREACH|CONNREFUSED)\b/i;

export interface Isolation {
  // Se pregunta siempre, aunque los comandos se aprueben solos
  force: boolean;
  title: string;
  // Delante del comando, al preguntar
  label: string;
  // Lo que se añade si dices que no
  rejected: string;
  launch(shell: Shell, command: string, cwd: string, env: Env): Launch;
  started(child: ChildProcess): void;
  // Lo que se le cuenta al modelo detrás de la salida
  note(code: number | null, output: string): string;
}

const PLAIN: Isolation = {
  force: false,
  title: "",
  label: "",
  rejected: "",
  launch: (shell, command, _cwd, env) => {
    checkIsolated();
    return { file: shell.file, args: shell.args(command), env };
  },
  started: approvedChild,
  note: () => "",
};

// Cómo se ejecuta un comando del agente. «outside»: lo ha pedido fuera del aislamiento, y eso lo decides siempre tú. «notice»
// es para avisarte de lo que haya aparecido mientras tanto y git podría ejecutar
export function isolate(config: unknown, root: string, outside: boolean, notice?: (text: string) => void): Isolation {
  const settings = sandboxSettings(config);
  if (!settings.enabled) {
    return PLAIN;
  }
  const rejected = t(" No lo repitas ni lo pidas de otra forma: sigue sin él o dile al usuario qué comando tiene que ejecutar.");
  if (outside) {
    return { ...PLAIN, force: true, title: t(" FUERA DEL AISLAMIENTO (podrá tocar todo lo que tocas tú)"), rejected };
  }
  const ready = prepareSandbox(settings, root);
  if ("problem" in ready) {
    return { ...PLAIN, force: true, title: t` SIN AISLAR: ${ready.problem}`, rejected };
  }
  const { policy } = ready;
  let wrapped: Wrapped | null = null;
  let watch: ReturnType<typeof startWatch> | null = null;
  const notes: string[] = [];
  return {
    ...PLAIN,
    label: t("(aislado) "),
    launch(shell, command, cwd, env) {
      watch = startWatch(policy, notice);
      try {
        const { scene } = watch;
        wrapped = wrap({ ...policy, tmp: newTmp(), locked: [...new Set([...policy.locked, ...scene.locked])] }, { file: shell.file, args: quietShell(shell, command) }, cwd, env, scene);
        enter(wrapped);
        return wrapped;
      } catch (err) {
        watch.end();
        throw err;
      }
    },
    started(child) {
      const current = wrapped!;
      let left = false;
      const done = () => {
        if (!left) {
          left = true;
          leave();
          removeAway(current.tmp, (away) => fs.rm(away, { recursive: true, force: true }, () => {}));
          try {
            notes.push(...watch!.end());
          } catch (err) {
            // Aquí nadie recoge los errores: mirar lo que ha dejado un comando no puede cerrar vipcode
            debugLog("sandbox end", String(err));
          }
        }
      };
      child.once("exit", done);
      child.once("error", done);
    },
    note(code, text) {
      // Avisos de programas que siguen igual: el «git» de macOS, que no puede guardar una caché suya, y pnpm sin tu .npmrc
      const output = text.replace(/^.*(xcrun_db|\bWARN\b).*$/gm, "");
      if (code === 0 ? DENIED_LINE.test(output) : DENIED.test(output) || (settings.network !== true && DENIED_NETWORK.test(output))) {
        notes.push(
          t`[Aislamiento] Parece que ha fallado porque los comandos van aislados: escriben solo en el proyecto y en temporales, no leen secretos (~/.ssh, ~/.npmrc…), no cambian .git/config ni los hooks y van ${networkText(settings)}. No lo repitas igual: hazlo sin salir de ahí o, si hace falta de verdad, repítelo con sandbox: false y se le preguntará al usuario.`,
        );
        if (process.platform === "darwin" && SHARED_TMP.test(output)) {
          notes.push(t("Para ficheros temporales usa $TMPDIR (/tmp no vale): cada comando tiene el suyo y se borra al terminar."));
        }
      }
      return notes.length > 0 ? `\n\n${notes.join("\n")}` : "";
    },
  };
}

// Con el aislamiento activado, bash le explica al modelo cómo pedir salir de él (sin activarlo no gasta ni un token)
export function sandboxedTools<T extends { name: string; description: string; parameters: Record<string, unknown> }>(tools: T[], config: unknown): T[] {
  if (!sandboxSettings(config).enabled) {
    return tools;
  }
  return tools.map((tool) =>
    tool.name === "bash"
      ? {
          ...tool,
          parameters: {
            ...tool.parameters,
            properties: {
              ...(tool.parameters.properties as Record<string, unknown>),
              sandbox: { type: "boolean", description: t("Los comandos van aislados: solo escriben en el proyecto y en $TMPDIR (nuevo en cada comando). false: fuera del aislamiento, preguntando al usuario; solo si aislado ha fallado por eso") },
            },
          },
        }
      : tool,
  );
}
