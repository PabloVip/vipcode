// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import fg from "fast-glob";
import { debugLog } from "./debug.js";
import { msg, t } from "./i18n.js";
import { oddForSearch } from "./odd-files.js";
import { projectMap } from "./projectmap.js";
import { isSecretPath } from "./secrets.js";
import { findProgram } from "./shell.js";
import { utf16Encoding, utf16WithoutBom } from "./text-encoding.js";
import { type Tool, isTrue, protectedIgnore, rel, resolvePath } from "./tools-base.js";
import { secretRefused } from "./tools-read.js";

// Encontrar cosas en el proyecto: list_dir, project_map, glob y grep

const IGNORE = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/.next/**",
  "**/vendor/**",
  "**/.venv/**",
  "**/__pycache__/**",
  // Si alguien abre vipcode en su carpeta personal de Windows: AppData es enorme y está llena de carpetas sin permiso
  "**/AppData/**",
  "**/$RECYCLE.BIN/**",
];

// Los patrones glob van siempre con /; en Windows el modelo a veces los escribe con \
function globPattern(pattern: string): string {
  return process.platform === "win32" ? pattern.replace(/\\/g, "/") : pattern;
}

// Un patrón glob no puede salir del proyecto: nada de rutas absolutas ni de «..» (si no, «../**» llegaría a tus claves)
function outsidePattern(pattern: string): boolean {
  const clean = globPattern(pattern);
  return path.isAbsolute(clean) || /^[a-zA-Z]:/.test(clean) || clean.startsWith("~") || /(^|[/{,])\.\.([/},]|$)/.test(clean);
}

// Lo que encuentra fast-glob, comprobado como cualquier otra ruta (enlaces simbólicos y carpetas de vipcode incluidos)
function insideProject(root: string, cwd: string, files: string[]): string[] {
  return files.filter((file) => {
    try {
      resolvePath(root, path.relative(root, path.resolve(cwd, file)));
      return true;
    } catch {
      return false;
    }
  });
}

const OUTSIDE_PATTERN = msg("Error: el patrón tiene que ser relativo a la carpeta del proyecto (sin rutas absolutas ni «..»).");

export const listDir: Tool = {
  name: "list_dir",
  description: msg("Lista el contenido de una carpeta (las carpetas terminan en /)."),
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: msg("Carpeta relativa al proyecto, por ejemplo «src» (por defecto «.», la carpeta del proyecto)") } },
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    const dir = resolvePath(ctx.root, args.path);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const lines = entries
      .filter((e) => e.name !== ".git" && e.name !== "node_modules")
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .slice(0, 500)
      .map((e) => {
        if (e.isDirectory()) {
          return `${e.name}/`;
        }
        return e.name;
      });
    if (lines.length === 0) {
      return t("(carpeta vacía)");
    }
    return lines.join("\n");
  },
};

export const mapTool: Tool = {
  name: "project_map",
  description: msg("Mapa del código: los ficheros importantes y sus funciones y clases, para saber dónde está cada cosa."),
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: msg("Carpeta o fichero (por defecto, todo)") } },
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    const target = resolvePath(ctx.root, args.path);
    return await projectMap(ctx.root, target, { skip: protectedIgnore(target).map((pattern) => pattern.replace(/\/\*\*$/, "")), signal: ctx.signal });
  },
};

export const globTool: Tool = {
  name: "glob",
  description: msg("Busca ficheros por patrón glob, por ejemplo src/**/*.ts"),
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string" },
      path: { type: "string", description: msg("Carpeta donde buscar, relativa al proyecto (por defecto «.», la carpeta del proyecto)") },
    },
    required: ["pattern"],
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    const cwd = resolvePath(ctx.root, args.path);
    if (outsidePattern(String(args.pattern))) {
      return t(OUTSIDE_PATTERN);
    }
    // suppressErrors: una carpeta sin permiso (en Windows pasa en AppData\Local\Temp) se salta en vez de tumbar la búsqueda
    const found = await fg(globPattern(String(args.pattern)), {
      cwd,
      ignore: [...IGNORE, ...protectedIgnore(cwd)],
      dot: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      suppressErrors: true,
    });
    const files = insideProject(ctx.root, cwd, found);
    if (files.length === 0) {
      return t("Sin resultados.");
    }
    files.sort();
    let extra = "";
    if (files.length > 300) {
      extra = t`\n[… y ${files.length - 300} más]`;
    }
    return files.slice(0, 300).join("\n") + extra;
  },
};

let ripgrepPath: string | null | undefined;

// Ruta completa de ripgrep, si está instalado (VIPCODE_RIPGREP=0 hace que no se use)
function ripgrepProgram(): string | null {
  if (process.env.VIPCODE_RIPGREP === "0") {
    return null;
  }
  if (ripgrepPath === undefined) {
    const found = findProgram("rg");
    try {
      ripgrepPath = found && spawnSync(found, ["--version"], { stdio: "ignore" }).status === 0 ? found : null;
    } catch {
      ripgrepPath = null;
    }
  }
  return ripgrepPath;
}

// Lo que se espera a rg como mucho
const SEARCH_MS = 60000;

// ripgrep es mucho más rápido en proyectos grandes; devuelve null si falla para usar la búsqueda propia. «cut»: se ha parado
// porque no terminaba, y lo encontrado es solo una parte
function ripgrep(args: string[], cwd: string, signal?: AbortSignal): Promise<{ code: number; stdout: string; cut?: boolean } | null> {
  return new Promise((resolve) => {
    let cut = false;
    const child = spawn(ripgrepProgram() || "rg", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    const onAbort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(() => {
      cut = true;
      child.kill("SIGKILL");
    }, Number(process.env.VIPCODE_SEARCH_MS) || SEARCH_MS);
    // Como texto: así una letra de varios bytes (ñ, á, €) no se rompe si llega partida entre dos trozos
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      if (stdout.length < 2000000) {
        stdout += text;
      }
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (cut) {
        resolve({ code: 0, stdout: stdout.slice(0, stdout.lastIndexOf("\n") + 1), cut });
      } else if (code === 0 || code === 1) {
        resolve({ code: code ?? 1, stdout });
      } else if (code === 2 && stdout.trim() !== "") {
        // 2 con resultados: ha encontrado cosas pero alguna carpeta no se podía leer (sin permiso): valen igual
        resolve({ code: 0, stdout });
      } else {
        resolve(null);
      }
    });
  });
}

export const grepTool: Tool = {
  name: "grep",
  description:
    msg("Busca una expresión regular dentro de los ficheros del proyecto, o solo en una carpeta o fichero con path. Devuelve fichero:línea: texto (rutas relativas a la raíz del proyecto)."),
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: msg("Expresión regular") },
      path: { type: "string", description: msg("Carpeta o fichero donde buscar, relativo a la raíz (por defecto, todo el proyecto)") },
      include: { type: "string", description: msg("Glob de ficheros donde buscar, por ejemplo **/*.php") },
      ignore_case: { type: "boolean" },
    },
    required: ["pattern"],
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    const pattern = String(args.pattern);
    if (args.include && outsidePattern(String(args.include))) {
      return t(OUTSIDE_PATTERN);
    }
    // Dónde se busca: todo el proyecto o lo que diga path (una carpeta o un fichero)
    const target = resolvePath(ctx.root, args.path);
    let dir = target;
    let single: string | null = null;
    try {
      if (fs.statSync(target).isFile()) {
        dir = path.dirname(target);
        single = path.basename(target);
      }
    } catch {
      return t`Error: ${args.path} no existe.`;
    }
    // Pedir un fichero con secretos por su nombre se pregunta, como al leerlo
    if (single) {
      const refused = await secretRefused(ctx, target);
      if (refused) {
        return refused;
      }
    }
    // Lo que devuelve la búsqueda va relativo a «dir»; el modelo lo ve relativo a la raíz
    const prefix = rel(ctx.root, dir);
    const fromRoot = (file: string) => (prefix === "." ? file : `${prefix}/${file}`);
    // Lo que sale de los ficheros con secretos no se enseña (salvo si lo has pedido por su nombre), pero se dice que hay más
    const hideSecrets = (lines: string[]): string[] => {
      if (single) {
        return lines;
      }
      const hidden = new Set<string>();
      const shown = lines.filter((line) => {
        const file = /^([^:]+):\d+:/.exec(line)?.[1] || "";
        if (isSecretPath(file)) {
          hidden.add(file);
          return false;
        }
        return true;
      });
      if (hidden.size > 0) {
        const names = [...hidden].slice(0, 5).join(", ");
        shown.push(
          hidden.size > 1
            ? t`[se ha omitido ${hidden.size} ficheros que pueden guardar claves: ${names}. Léelos con read_file si hace falta]`
            : t`[se ha omitido 1 fichero que puede guardar claves: ${names}. Léelo con read_file si hace falta]`,
        );
      }
      return shown;
    };

    if (ripgrepProgram()) {
      // --crlf: en los ficheros con saltos de línea de Windows, $ también encaja antes del \r\n
      const rgArgs = ["--line-number", "--no-heading", "--color", "never", "--with-filename", "--no-messages", "--crlf", "--max-columns", "300", "--max-columns-preview", "-e", pattern];
      if (process.platform === "win32") {
        rgArgs.push("--path-separator", "/");
      }
      if (isTrue(args.ignore_case)) {
        rgArgs.push("-i");
      }
      if (args.include) {
        rgArgs.push("-g", globPattern(String(args.include)));
      }
      // Si no se puede fiar de los ficheros de ignorar del proyecto, se busca sin ellos y se salta lo mismo que sin rg
      const odd = await oddForSearch(dir, { single: single !== null, include: args.include ? globPattern(String(args.include)) : undefined, signal: ctx.signal });
      if (ctx.signal?.aborted) {
        return t("Cancelado por el usuario");
      }
      if (odd) {
        rgArgs.push("--no-ignore");
      }
      for (const ignored of [...(odd ? IGNORE : ["**/node_modules", "**/.git"]), ...protectedIgnore(dir)]) {
        rgArgs.push("-g", `!${ignored}`);
      }
      // rg entiende solo el UTF-16 con BOM; si buscas en un fichero UTF-16 sin ella, se le dice cuál es
      const utf16 = single ? utf16WithoutBom(target) : null;
      if (utf16) {
        rgArgs.push("--encoding", utf16 === "utf16le" ? "utf-16le" : "utf-16be");
      }
      // «--»: un fichero del proyecto puede llamarse «--pre=sh», y rg ejecutaría ese programa con lo que busca
      rgArgs.push("--", single ?? ".");
      const found = await ripgrep(rgArgs, dir, ctx.signal);
      if (found) {
        const notes = [
          ...(found.cut ? [t("[la búsqueda tardaba demasiado y se ha parado: puede haber más. Busca en una carpeta más concreta con path]")] : []),
          ...(odd ? [t`[sin tener en cuenta los .gitignore y parecidos: ${t(odd)}]`] : []),
        ];
        if (found.code === 1 || found.stdout.trim() === "") {
          return [found.cut ? t("Error: no ha dado tiempo a encontrar nada.") : t("Sin coincidencias."), ...notes].join("\n");
        }
        const lines = found.stdout
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => line.replace(/\r$/, "").replace(/^\.\//, "").replace(/^([^:]+):(\d+):/, (_, file: string, n: string) => `${fromRoot(file)}:${n}: `));
        const shown = hideSecrets(lines);
        if (shown.length > 200) {
          return [...shown.slice(0, 200), t("[… limitado a 200 resultados]"), ...notes].join("\n");
        }
        return [...(shown.length > 0 ? shown : [t("Sin coincidencias.")]), ...notes].join("\n");
      }
    }

    const flags = isTrue(args.ignore_case) ? "i" : "";
    try {
      new RegExp(pattern, flags);
    } catch (err) {
      return t`Expresión regular inválida: ${(err as Error).message}`;
    }
    let include = "**/*";
    if (args.include) {
      include = globPattern(String(args.include));
    }
    let files: string[];
    if (single) {
      files = [single];
    } else {
      // suppressErrors: una carpeta sin permiso se salta en vez de tumbar la búsqueda entera
      files = insideProject(
        ctx.root,
        dir,
        await fg(include, { cwd: dir, ignore: [...IGNORE, ...protectedIgnore(dir)], dot: false, onlyFiles: true, followSymbolicLinks: false, suppressErrors: true }),
      );
    }
    const found = await searchInWorker(dir, files, pattern, flags, ctx.signal);
    const results = hideSecrets(found.matches.map((match) => `${rel(ctx.root, path.join(dir, match.file))}:${match.line}: ${match.text}`));
    if (found.cancelled) {
      return [t("Cancelado por el usuario"), ...results].join("\n");
    }
    if (found.stalled) {
      const note = t`la expresión regular tarda demasiado (la búsqueda se ha parado en ${rel(ctx.root, path.join(dir, found.stalled))}): prueba con una más sencilla`;
      return results.length > 0 ? `${results.join("\n")}\n[… ${note}]` : t`Error: ${note}.`;
    }
    if (results.length === 0) {
      return t("Sin coincidencias.");
    }
    return results.join("\n") + (found.limited ? t("\n[… limitado a 200 resultados]") : "");
  },
};

// La búsqueda sin rg va en otro hilo. Una expresión regular mal escrita, como (a+)+$, puede tardar años en una sola línea, y
// en el hilo principal dejaría vipcode colgado para siempre, sin que funcione ni Esc. Rg no tiene ese problema
const SEARCH_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const { dir, files, pattern, flags, limit } = workerData;
const regex = new RegExp(pattern, flags);
${utf16Encoding.toString()}
function decode(buffer) {
  const utf16 = utf16Encoding(buffer);
  if (utf16) {
    const bytes = Buffer.from(buffer);
    if (utf16 === "utf16be") {
      bytes.swap16();
    }
    return bytes.toString("utf16le").replace(/^\\uFEFF/, "");
  }
  return buffer.includes(0) ? null : buffer.toString("utf8");
}
function search() {
  let found = 0;
  for (const file of files) {
    parentPort.postMessage({ at: file });
    const abs = path.join(dir, file);
    let buffer;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 1024 * 1024) {
        continue;
      }
      buffer = fs.readFileSync(abs);
    } catch {
      // sin permiso para leerlo: se salta
      continue;
    }
    const text = decode(buffer);
    if (text === null) {
      continue;
    }
    const lines = text.split(/\\r?\\n/);
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        parentPort.postMessage({ file, line: i + 1, text: lines[i].slice(0, 300) });
        if (++found >= limit) {
          parentPort.postMessage({ limited: true });
          return;
        }
      }
    }
  }
}
search();
parentPort.postMessage({ done: true });
`;
// Sin noticias de un fichero en este tiempo (ocupan como mucho 1 MB) es que la expresión no va a terminar
const SEARCH_STALL_MS = 10000;

interface WorkerSearch {
  matches: { file: string; line: number; text: string }[];
  limited: boolean;
  // El fichero en el que se ha quedado, si la expresión tarda demasiado
  stalled: string | null;
  cancelled: boolean;
}

function searchInWorker(dir: string, files: string[], pattern: string, flags: string, signal?: AbortSignal): Promise<WorkerSearch> {
  const result: WorkerSearch = { matches: [], limited: false, stalled: null, cancelled: false };
  if (files.length === 0) {
    return Promise.resolve(result);
  }
  return new Promise((resolve) => {
    const worker = new Worker(SEARCH_WORKER, { eval: true, workerData: { dir, files, pattern, flags, limit: 200 } });
    const stallMs = Number(process.env.VIPCODE_GREP_STALL_MS) || SEARCH_STALL_MS;
    let current = files[0];
    let timer: NodeJS.Timeout;
    let finished = false;
    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      void worker.terminate();
      resolve(result);
    };
    const cancel = () => {
      result.cancelled = true;
      finish();
    };
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        result.stalled = current;
        finish();
      }, stallMs);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    watch();
    worker.on("message", (message: { at?: string; file?: string; line?: number; text?: string; limited?: boolean; done?: boolean }) => {
      if (message.at !== undefined) {
        current = message.at;
        watch();
      } else if (message.file !== undefined) {
        result.matches.push({ file: message.file, line: message.line!, text: message.text! });
      } else if (message.limited) {
        result.limited = true;
        finish();
      } else if (message.done) {
        finish();
      }
    });
    worker.on("error", (err) => {
      debugLog("grep", err);
      finish();
    });
    worker.on("exit", finish);
  });
}
