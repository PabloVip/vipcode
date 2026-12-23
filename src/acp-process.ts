// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawn } from "node:child_process";
import tty from "node:tty";
import { fileURLToPath } from "node:url";
import { AcpServer } from "./acp.js";
import type { SessionDefaults } from "./acp-session.js";
import { msg, t } from "./i18n.js";
import { stopAllProcesses } from "./process.js";
import { JsonRun } from "./runjson.js";

// Los procesos de «vipcode acp». El que lanza el editor solo es el portero: el trabajo lo hace otro, en su propio grupo.
//
// Hace falta porque los editores no cierran un agente por las buenas: Zed, por ejemplo, manda SIGKILL a todo su grupo de
// procesos, y a eso no se le puede contestar. Con un solo proceso, vipcode moriría sin guardar nada y dejando en marcha lo
// que hubiera lanzado el agente (unas pruebas, un servidor), que va en grupos aparte para poder pararlo. Así, el que muere
// es el portero; el otro se entera (se corta su canal con él y se cierra la entrada), lo para todo y se va

const MARK = "VIPCODE_ACP_SERVER";
// Lo que se espera a que se cierre todo por las buenas
const SHUTDOWN_MS = 8000;

const HELP = msg(`«vipcode acp» lo abre tu editor, no tú: habla con él por la entrada y la salida (Agent Client Protocol).

En Zed, añade esto a tu configuración (settings.json) y elige vipcode al abrir una conversación nueva en el panel del agente:

  "agent_servers": {
    "vipcode": { "type": "custom", "command": "vipcode", "args": ["acp"], "env": {} }
  }

Para otros editores, mira «En tu editor» en el README.`);

function killGroup(pid: number) {
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // ya no queda nadie
    }
  }
}

// El portero. No toca la entrada ni la salida: son del otro, que las hereda
function guard(): Promise<number> {
  // Tampoco él puede ensuciar la salida: es la misma
  JsonRun.captureStdout();
  return new Promise((resolve) => {
    const entry = fileURLToPath(new URL("./index.js", import.meta.url));
    const child = spawn(process.execPath, [...process.execArgv, entry, ...process.argv.slice(2)], {
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      detached: process.platform !== "win32",
      windowsHide: true,
      env: { ...process.env, [MARK]: "1" },
    });
    let asked = false;
    // Al cortar el canal, el otro se cierra por las buenas (en Windows, mandarle una señal lo mataría sin más)
    const stop = () => {
      if (asked) {
        return;
      }
      asked = true;
      if (child.connected) {
        child.disconnect();
      }
      setTimeout(() => child.kill("SIGKILL"), SHUTDOWN_MS + 2000).unref();
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, stop);
    }
    child.on("error", (err) => {
      console.error(t`No puedo arrancar vipcode: ${err.message}`);
      resolve(1);
    });
    child.on("exit", (code) => {
      // Si se ha caído, lo que tuviera en su grupo (los servidores MCP y de lenguaje) no se queda huérfano
      if (child.pid) {
        killGroup(child.pid);
      }
      resolve(code ?? (asked ? 0 : 1));
    });
  });
}

function serve(defaults: SessionDefaults): Promise<never> {
  // Que no lo hereden los comandos del agente: un «vipcode acp» lanzado desde uno de ellos creería ser este
  delete process.env[MARK];
  // Por la salida solo va el protocolo; lo demás que se escriba, a la de errores (los editores la guardan en su registro)
  const out = JsonRun.captureStdout();
  const server = new AcpServer((text) => out(text), defaults);
  let closing = false;
  const close = async (code: number) => {
    if (closing) {
      return;
    }
    closing = true;
    await Promise.race([server.shutdown().then(() => stopAllProcesses()), new Promise((resolve) => setTimeout(resolve, SHUTDOWN_MS))]).catch(() => {});
    if (!process.connected) {
      // El portero ya no está para limpiar el grupo. Se apunta ahora para que vaya detrás de lo que para process.ts al salir
      process.on("exit", () => killGroup(process.pid));
    }
    process.exit(code);
  };
  process.on("disconnect", () => void close(0));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => void close(0));
  }
  // El editor ha cerrado su lado
  process.stdout.on("error", () => void close(0));
  process.stdin.on("error", () => void close(0));
  process.stdin.on("end", () => void close(0));
  process.stdin.on("close", () => void close(0));
  process.stderr.on("error", () => {});
  process.stdin.on("data", (chunk: Buffer) => server.peer.receive(chunk));
  process.on("unhandledRejection", (err) => console.error(t("error sin recoger:"), err));
  process.on("uncaughtException", (err) => {
    console.error(err);
    void close(1);
  });
  // Hasta que se vaya el editor
  return new Promise<never>(() => {});
}

export async function runAcp(defaults: SessionDefaults): Promise<number> {
  if (process.env[MARK] === "1" && process.connected) {
    return serve(defaults);
  }
  if (tty.isatty(0)) {
    console.error(t(HELP));
    return 1;
  }
  return guard();
}
