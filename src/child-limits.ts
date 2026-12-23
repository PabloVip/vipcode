// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Límites de un proceso que trata datos de fuera y que no dependen de él: si está atascado, o si vipcode se ha cerrado de golpe
// y no queda nadie para pararlo, se cumplen igual
import { execFile } from "node:child_process";
import fs from "node:fs";
import { findProgram, system32 } from "./shell.js";

// La orden para lanzar un programa con un máximo de segundos de procesador, que hace cumplir el sistema: pasado ese tiempo lo
// mata, aunque no conteste a nada ni quede quien lo vigile. Un proceso que se atasca o que no para de pedir memoria gasta
// procesador, así que no puede seguir para siempre. Windows no tiene «ulimit» y no le hace falta: ahí Node ata sus procesos al
// suyo y el sistema los cierra con él
export function withCpuLimit(file: string, args: string[], seconds: number): { file: string; args: string[] } {
  const shell = process.platform === "win32" ? null : (findProgram("/bin/sh") ?? findProgram("sh"));
  if (!shell) {
    return { file, args };
  }
  // Con exec, la shell se convierte en el programa: es el mismo proceso, y pararlo para el programa. Nada va escrito en la orden
  return { file: shell, args: ["-c", 'ulimit -t "$0" 2>/dev/null; exec "$@"', String(Math.ceil(seconds)), file, ...args] };
}

// La memoria que ocupa un proceso, en bytes, o null si no se sabe (por ejemplo, porque ya ha terminado)
export async function memoryOf(pid: number): Promise<number | null> {
  let text = "";
  if (process.platform === "linux") {
    try {
      text = /^VmRSS:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? "";
    } catch {
      // ya no está
    }
  } else {
    const [program, args] =
      process.platform === "win32" ? [system32("tasklist.exe"), ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]] : ["/bin/ps", ["-o", "rss=", "-p", String(pid)]];
    const output = await new Promise<string>((resolve) => {
      execFile(program as string, args as string[], { timeout: 5000, windowsHide: true }, (err, stdout) => resolve(err ? "" : stdout));
    });
    // Windows contesta "node.exe","1234","Console","1","75.432 K", con el punto o la coma de cada idioma
    text = process.platform === "win32" ? (output.includes(`"${pid}"`) ? (output.trim().split('","').pop() ?? "") : "") : output;
    text = text.replace(/\D/g, "");
  }
  return text === "" ? null : Number(text) * 1024;
}
