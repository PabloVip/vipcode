// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { MAX_RUNNING, type BackgroundJob, allJobs, findJob, jobState, readJob, runningJobs, startJob, stopJob, waitForJob } from "./background.js";
import { DEFAULT_PERMISSION } from "./config.js";
import { isText, msg, t } from "./i18n.js";
import { findLongRunning, looksLikeServer } from "./long-running.js";
import { evaluate } from "./permissions.js";
import { spawnGroup, watchChild } from "./process.js";
import { isolate } from "./sandbox.js";
import { commandShell, decodeClixml } from "./shell.js";
import { type Tool, isTrue, realPathOf, rejected, rel, resolvePath, truncate } from "./tools-base.js";

// Ejecutar comandos: la herramienta bash, el entorno de git con el que van y la herramienta background

// Lo que haría que git ejecutara algo del repositorio al mirarlo (git status, git diff… se aprueban solos), apagado: el
// programa de core.fsmonitor, el hook que salta cuando git status refresca el índice (GIT_OPTIONAL_LOCKS), entrar en los
// submódulos para enseñar sus cambios y repetir las mezclas con sus programas. Es la segunda barrera: antes, git-risk.ts mira
// si hay que preguntar. diff.autoRefreshIndex no se apaga: git diff daría por cambiado lo que solo tiene otra fecha
const GIT_SAFETY = { "core.fsmonitor": "false", "diff.submodule": "short", "status.submoduleSummary": "false", "log.diffMerges": "separate" };

export function gitSafetyEnv(command: string): Record<string, string> {
  let count = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const env: Record<string, string> = { GIT_OPTIONAL_LOCKS: "0" };
  for (const [key, value] of Object.entries(GIT_SAFETY)) {
    env[`GIT_CONFIG_KEY_${count}`] = key;
    env[`GIT_CONFIG_VALUE_${count}`] = value;
    count++;
  }
  env.GIT_CONFIG_COUNT = String(count);
  // Para enseñar cambios, Git LFS no tiene que bajar nada: lo haría con el programa de ssh que diga el repositorio. En lo
  // demás (cambiar de rama, git pull…) sí, o te dejaría los ficheros sin su contenido
  if (evaluate(DEFAULT_PERMISSION, "bash", command) === "allow") {
    env.GIT_LFS_SKIP_SMUDGE = "1";
    // Un objeto de unos KB puede ocupar gigas al descomprimirlo: git se niega a reservar tanto de una vez. Un fichero
    // normal no llega: por encima de 512 MB no los carga enteros
    env.GIT_ALLOC_LIMIT = process.env.GIT_ALLOC_LIMIT || "1g";
  }
  return env;
}

// Lo que se espera a un comando en segundo plano antes de dar por bueno que ha arrancado: si falla enseguida (no existe, el
// puerto está ocupado…) el agente lo sabe ya
const BACKGROUND_START_MS = 2000;
const BACKGROUND_WAIT_MS = 30000;
// Un comando que lleva esto sin escribir nada y cuya última salida parece la de un servidor listo se corta
const SERVER_IDLE_MS = 30000;

function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10);
}

// Si la salida de bash es la de un comando que no terminó a tiempo (el mismo texto que pone más abajo)
export function ranOutOfTime(output: string): boolean {
  return isText(output, "Cortado por tiempo tras {0} s. Si es un servidor o algo que no termina, lo tiene que arrancar el usuario; para comprobar que compila, usa el build");
}

export const bashTool: Tool = {
  name: "bash",
  description:
    msg("Ejecuta un comando de shell (tests, git, instalar dependencias…). Cada llamada empieza de nuevo en la raíz del proyecto: un cd no se conserva para la siguiente; para trabajar en una subcarpeta usa workdir. No lo uses para leer o editar ficheros: para eso están las otras herramientas. No es interactivo: evita comandos que esperen que escribas algo. No lances servidores de desarrollo ni comandos en modo watch: no terminan y se rechazan. Una tarea larga que termina sola (pruebas, un build grande) puedes lanzarla con background: true."),
  parameters: {
    type: "object",
    properties: {
      command: { type: "string" },
      workdir: { type: "string", description: msg("Carpeta donde ejecutarlo, relativa a la raíz del proyecto (por defecto, la raíz)") },
      description: { type: "string", description: msg("Qué hace el comando, en 5-10 palabras") },
      timeout_ms: { type: "number", description: msg("Tiempo máximo en milisegundos (máximo 600000)") },
      background: { type: "boolean", description: msg("Déjalo en marcha y sigue trabajando; se mira y se para con la herramienta background") },
    },
    required: ["command"],
  },
  permission: "bash",
  readOnly: false,
  async run(args, ctx) {
    const command = String(args.command ?? "");
    // Lo que no termina solo no se ejecuta, y ni se pregunta: es lo que dejaba a vipcode esperando horas
    const endless = findLongRunning(command);
    if (endless) {
      return t`Error: no se ejecuta «${endless.command}» porque no termina solo (es un servidor de desarrollo o un modo watch). Para comprobar que compila usa ${endless.alternative}. Los servidores de desarrollo los arranca el usuario en su propia terminal: si hace falta uno, díselo.`;
    }
    let cwd = ctx.root;
    if (args.workdir && String(args.workdir).trim() !== "" && String(args.workdir).trim() !== ".") {
      // Con write: el comando puede escribir, así que tampoco vale la instalación de vipcode
      cwd = resolvePath(ctx.root, String(args.workdir), { write: true });
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
        return t`Error: la carpeta ${args.workdir} no existe.`;
      }
      // Lo que se escribe en .git (hooks, config) lo ejecuta git después; con workdir, el comando ya no nombraría .git
      const inner = path.relative(realPathOf(ctx.root), realPathOf(cwd));
      if (inner.split(/[\\/]/).some((part) => part.toLowerCase() === ".git")) {
        return t("Error: workdir no puede estar dentro de .git.");
      }
    }
    const background = isTrue(args.background);
    if (background && runningJobs().length >= MAX_RUNNING) {
      return t`Error: ya hay ${MAX_RUNNING} comandos en segundo plano. Para alguno con la herramienta background antes de lanzar otro.`;
    }
    const isolation = isolate(ctx.sandbox, ctx.root, args.sandbox === false || /^(false|0)$/i.test(String(args.sandbox)), ctx.notice);
    let title = `${background ? t("Ejecutar en segundo plano") : t("Ejecutar comando")}${isolation.title}`;
    if (args.description) {
      title = `${title}: ${String(args.description).slice(0, 80)}`;
    }
    const workdir = cwd === ctx.root ? undefined : rel(ctx.root, cwd);
    const where = `${isolation.label}${background ? t("(en segundo plano) ") : ""}${workdir ? t`(en ${workdir}) ` : ""}`;
    const reply = await ctx.ask({ kind: "bash", title, preview: `${where}$ ${command}`, subject: command, workdir, force: isolation.force });
    if (!reply.allow) {
      return rejected(reply, t("ejecutar el comando")) + isolation.rejected;
    }
    let timeout = ctx.bashTimeoutMs;
    if (args.timeout_ms && args.timeout_ms > 0) {
      timeout = Math.min(args.timeout_ms, 600000);
    }
    const environment = (shell: ReturnType<typeof commandShell>) => ({ ...process.env, ...shell.env(command), ...gitSafetyEnv(command), VIPCODE: "1", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", PAGER: "cat" });

    if (background) {
      const shell = commandShell();
      const job = startJob({
        command,
        workdir,
        cwd,
        ...isolation.launch(shell, command, cwd, environment(shell)),
        timeoutMs: args.timeout_ms > 0 ? timeout : undefined,
      });
      isolation.started(job.child);
      job.note = isolation.note;
      // Mientras lo espera, si termina lo ve aquí el agente: no hace falta avisar a nadie
      job.attended++;
      try {
        await waitForJob(job, BACKGROUND_START_MS, ctx.signal, false);
      } finally {
        job.attended--;
      }
      // Esc mientras arranca: lo has cancelado. Después ya no le afecta: para eso está en segundo plano
      if (ctx.signal?.aborted && job.finished === null) {
        job.reported = true;
        void stopJob(job);
        return t("Cancelado por el usuario");
      }
      const body = truncate(readJob(job).trim()) || t("(sin salida)");
      if (job.finished !== null) {
        job.reported = true;
        return t`Código de salida: ${job.code} (ha terminado enseguida: ya no está en marcha)\n${body}${isolation.note(job.code, body)}`;
      }
      return t`En marcha en segundo plano con el id ${job.id}; se para al cerrar vipcode. Con la herramienta background ves lo que escribe (action: "output") y lo paras (action: "stop").\nSalida hasta ahora:\n${body}`;
    }

    const shell = commandShell();
    // En su propio grupo de procesos, para poder parar también a los hijos (npm test, servidores…)
    const launch = isolation.launch(shell, command, cwd, environment(shell));
    const child = spawnGroup(launch.file, launch.args, { cwd, env: launch.env, windowsHide: true });
    isolation.started(child);
    const idleMs = Number(process.env.VIPCODE_SERVER_IDLE_MS) || SERVER_IDLE_MS;
    const result = await watchChild(child, { timeoutMs: timeout, signal: ctx.signal, onOutput: ctx.onProgress, idleMs, isIdle: looksLikeServer });
    if (result.error) {
      return t`No se pudo ejecutar: ${result.error}`;
    }
    let header = t`Código de salida: ${result.code}`;
    if (result.reason === "timeout") {
      header = t`Cortado por tiempo tras ${seconds(timeout)} s. Si es un servidor o algo que no termina, lo tiene que arrancar el usuario; para comprobar que compila, usa el build`;
    } else if (result.reason === "abort") {
      header = t("Cancelado por el usuario");
    } else if (result.reason === "idle") {
      header = t`Cortado: llevaba ${seconds(idleMs)} s sin escribir nada y lo último parece un servidor ya listo, que no va a terminar. Lo ha dejado parado; para comprobar que compila, usa el build, y los servidores los arranca el usuario`;
    } else if (result.lingering) {
      header += t(" (había dejado algo en marcha con su salida abierta, y se ha parado)");
    }
    // Por si PowerShell manda algún error en CLIXML («#< CLIXML <Objs…»): en texto normal
    let body = decodeClixml(result.output).trim();
    if (body === "") {
      body = t("(sin salida)");
    }
    return `${header}\n${truncate(body)}${isolation.note(result.reason === null ? result.code : 0, body)}`;
  },
};

// Una línea por cada comando en segundo plano
function describeJob(job: BackgroundJob): string {
  return `${job.id}: ${jobState(job)} · ${job.workdir ? t`(en ${job.workdir}) ` : ""}${job.command.replace(/\s+/g, " ").slice(0, 120)}`;
}

export const backgroundTool: Tool = {
  name: "background",
  description:
    msg('Mira o para lo que lanzaste con bash y background: true. action: "list" (qué hay), "output" (lo que ha escrito desde la última vez; con wait_ms espera a que escriba algo, por ejemplo a que arranque un servidor) o "stop" (lo para con todo lo que haya lanzado).'),
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "output", "stop"] },
      id: { type: "string", description: msg("El id que te dio bash, por ejemplo bg1 (no hace falta si solo hay uno)") },
      wait_ms: { type: "number", description: msg("Con output: lo que se espera a que escriba algo, en milisegundos (máximo 30000)") },
    },
    required: ["action"],
  },
  permission: "none",
  readOnly: false,
  async run(args, ctx) {
    const action = String(args.action);
    const list = allJobs();
    if (action === "list") {
      return list.length > 0 ? list.map(describeJob).join("\n") : t("No hay nada en segundo plano.");
    }
    if (action !== "output" && action !== "stop") {
      return t`Error: action tiene que ser list, output o stop, no «${action}».`;
    }
    let job: BackgroundJob | undefined;
    if (args.id) {
      // Solo los que ha lanzado vipcode: esto nunca para un proceso cualquiera del ordenador
      job = findJob(String(args.id));
    } else {
      const running = runningJobs();
      job = running.length === 1 ? running[0] : undefined;
    }
    if (!job) {
      return t`Error: no encuentro ese comando. ${list.length > 0 ? t`Hay estos:\n${list.map(describeJob).join("\n")}` : t("No hay nada en segundo plano.")}`;
    }
    if (action === "stop") {
      await stopJob(job);
      job.reported = true;
      return describeJob(job);
    }
    if (args.wait_ms > 0) {
      job.attended++;
      try {
        await waitForJob(job, Math.min(Number(args.wait_ms), BACKGROUND_WAIT_MS), ctx.signal, true);
      } finally {
        job.attended--;
      }
    }
    const text = readJob(job).trim();
    // Ya ha visto cómo terminó y lo que escribió: no hace falta avisarle
    if (job.finished !== null) {
      job.reported = true;
    }
    return `${describeJob(job)}\n${text ? truncate(text) : t("(no ha escrito nada nuevo)")}${job.finished !== null ? (job.note?.(job.code, text) ?? "") : ""}`;
  },
};
