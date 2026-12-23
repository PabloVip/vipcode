// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Leer el texto de los PDF (read_file, @fichero.pdf y webfetch). Lo saca PDF.js, el lector de Firefox, dentro de un proceso
// aparte y encerrado (pdf-child.ts). La biblioteca solo se carga ahí, así que quien no abra ningún PDF no la nota
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { memoryOf, withCpuLimit } from "./child-limits.js";
import { debugLog } from "./debug.js";
import { t } from "./i18n.js";
import type { ChildMessage, ChildOptions } from "./pdf-child.mjs";
import { spawnGroup } from "./process.js";
import { stripControl, stripInvisible } from "./sanitize.js";

// Más que esto no se lee ni se descarga
export const MAX_PDF_BYTES = 50 * 1024 * 1024;
// Lo que cabe en una respuesta: tantas páginas enteras como entren en estos caracteres (los mismos que en un fichero de texto)
const MAX_CHARS = 20000;
const MAX_PAGES = 50;
const TIMEOUT_MS = 20000;
const MEMORY_MB = 512;
// Cada cuánto se mide desde aquí la memoria del proceso. Un PDF normal termina antes de la primera vez
const MEMORY_CHECK_MS = 250;
// Lo que puede llegar a escribir el proceso, contando con una página enorme
const MAX_REPLY_BYTES = 16 * 1024 * 1024;
// Con lo que se cierra el proceso si se pasa de memoria (EXIT_MEMORY en pdf-child.mts)
const EXIT_MEMORY = 21;

export interface PdfLimits {
  timeoutMs?: number;
  memoryMb?: number;
  // Otra biblioteca en vez de unpdf: solo para las pruebas (una que intenta escaparse)
  library?: string;
}

interface PdfPages {
  // Páginas que tiene el documento (0 si no se ha llegado a abrir)
  total: number;
  pages: { number: number; text: string; failed: boolean }[];
  error?: ChildMessage["error"] | "memory" | "timeout" | "start" | "cancelled";
  detail?: string;
}

// ¿Es un PDF? Se mira cómo empieza, porque la extensión engaña: una página web guardada como .pdf es texto y se lee como texto,
// y un PDF sin extensión sigue siendo un PDF. Uno vacío o estropeado cuenta como PDF, para poder decir que lo está
export function isPdf(file: string): boolean {
  const named = path.extname(file).toLowerCase() === ".pdf";
  let head: Buffer;
  try {
    // Solo ficheros normales: abrir una tubería (FIFO) dejaría vipcode esperando para siempre
    if (!fs.statSync(file).isFile()) {
      return false;
    }
    const fd = fs.openSync(file, "r");
    try {
      const buffer = Buffer.alloc(1024);
      head = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
  if (!named) {
    return head.subarray(0, 5).toString("latin1") === "%PDF-";
  }
  // Algunos programas ponen algo antes de la cabecera, y los lectores de PDF lo aceptan
  return head.length === 0 || head.includes(0) || head.includes("%PDF-");
}

// Por qué no se puede escribir en este fichero, o null si no es un PDF. «content» es lo que quiere guardar write_file
export function pdfWriteError(file: string, name: string, content?: string): string | null {
  if (content === undefined) {
    return isPdf(file)
      ? t`Error: ${name} es un PDF: se puede leer, pero no editar. Escribe el resultado en un fichero nuevo (.md, .html…), o cambia el documento del que salió (Word, LaTeX…) y vuelve a exportarlo.`
      : null;
  }
  // Un PDF nuevo escrito a mano, con su cabecera, sí puede abrirse
  if (isPdf(file) || (path.extname(file).toLowerCase() === ".pdf" && !content.startsWith("%PDF-"))) {
    return t`Error: write_file solo escribe texto, y ${name} es un PDF: quedaría un fichero que no se abre. Escribe el contenido en un .md, .html o .tex y, si hace falta el PDF, conviértelo con un programa (pandoc, LibreOffice…) o con un script.`;
  }
  return null;
}

// En los PDF hechos con LaTeX a la antigua, la tilde es un dibujo aparte y sale antes que su letra: «Diferenciaci´on», «a˜no»,
// «met´ıa» (con la i sin punto)
const ACCENTS: Record<string, string> = { "´": "\u0301", "¨": "\u0308", "˜": "\u0303", "ˆ": "\u0302", "˚": "\u030a", "¸": "\u0327" };

function joinAccents(text: string): string {
  return text.replace(/([´¨˜ˆ˚¸])([a-zA-Zı])/g, (match, accent: string, letter: string) => {
    const joined = `${letter === "ı" ? "i" : letter}${ACCENTS[accent]}`.normalize("NFC");
    // Si esa letra no existe con ese acento, el signo no era una tilde
    return joined.length === 1 ? joined : match;
  });
}

// El texto de una página, sin nada que mueva la terminal ni caracteres que no se ven
function cleanText(text: string): string {
  return joinAccents(stripInvisible(stripControl(text)).normalize("NFC"))
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Los permisos del proceso: leer su propio fichero y la biblioteca. Lo demás (escribir, leer cualquier otra cosa, lanzar
// programas o hilos, módulos nativos y, desde Node 25, la red) está prohibido, y también convertir texto en código (eval)
function childArgs(library: string, options: ChildOptions): string[] {
  // Desde el código (npm run dev) es el .mts, que Node también sabe ejecutar
  const self = fileURLToPath(import.meta.url);
  const child = fs.realpathSync.native(path.join(path.dirname(self), `pdf-child${path.extname(self).replace(".", ".m")}`));
  return [
    // Hasta Node 22.13 se llamaba de otra manera
    process.allowedNodeEnvironmentFlags.has("--permission") ? "--permission" : "--experimental-permission",
    `--allow-fs-read=${child}`,
    `--allow-fs-read=${path.join(path.dirname(library), "*")}`,
    "--disallow-code-generation-from-strings",
    `--max-old-space-size=${Math.ceil(options.memoryMb / 2)}`,
    "--no-warnings",
    child,
    JSON.stringify(options),
  ];
}

// Las páginas de un PDF desde «from», hasta llenar una respuesta
function readPages(data: Uint8Array, from: number, maxPages: number, limits: PdfLimits, signal?: AbortSignal): Promise<PdfPages> {
  const result: PdfPages = { total: 0, pages: [] };
  const timeoutMs = limits.timeoutMs ?? TIMEOUT_MS;
  const memoryMb = limits.memoryMb ?? MEMORY_MB;
  return new Promise((resolve) => {
    let args: string[];
    try {
      const library = fs.realpathSync.native(limits.library ?? fileURLToPath(import.meta.resolve("unpdf/pdfjs")));
      args = childArgs(library, {
        library: pathToFileURL(library).href,
        from,
        maxPages,
        maxChars: MAX_CHARS,
        memoryMb,
      });
    } catch (err) {
      resolve({ ...result, error: "start", detail: (err as Error).message });
      return;
    }
    // Sin nada del entorno: ni tus claves ni un NODE_OPTIONS que le cambie los permisos. Windows necesita SystemRoot para arrancar
    const env = process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {};
    // El tiempo lo corta el temporizador de abajo; el límite de procesador es para cuando vipcode ya no está
    const command = withCpuLimit(process.execPath, args, (timeoutMs / 1000) * 2);
    const child = spawnGroup(command.file, command.args, { env, windowsHide: true, input: data });
    let finished = false;
    let done = false;
    let buffered = "";
    let received = 0;
    let stderr = "";
    const finish = (error?: PdfPages["error"], detail?: string) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      clearTimeout(memoryTimer);
      signal?.removeEventListener("abort", cancel);
      child.kill("SIGKILL");
      if (error) {
        debugLog("pdf", `${error}: ${detail || ""}`);
        result.error = error;
        result.detail = detail;
      }
      resolve(result);
    };
    const cancel = () => finish("cancelled");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    // El proceso ya vigila lo que pide PDF.js; esto lo mide desde fuera, por si algo se le escapa
    const maxBytes = memoryMb * 1024 * 1024;
    const checkMemory = async () => {
      const used = child.pid ? await memoryOf(child.pid) : null;
      if (used !== null && used > maxBytes) {
        finish("memory", `${Math.round(used / 1024 / 1024)} MB`);
      } else if (!finished) {
        memoryTimer = setTimeout(checkMemory, MEMORY_CHECK_MS);
      }
    };
    let memoryTimer = setTimeout(checkMemory, MEMORY_CHECK_MS);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    const receive = (line: string) => {
      const message = JSON.parse(line) as ChildMessage;
      if (message.pages !== undefined) {
        result.total = message.pages;
      } else if (message.page !== undefined) {
        result.pages.push({ number: message.page, text: cleanText(message.text || ""), failed: Boolean(message.failed) });
      } else if (message.error) {
        finish(message.error, message.detail);
      } else if (message.done) {
        done = true;
        finish();
      }
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      received += chunk.length;
      if (finished) {
        return;
      }
      if (received > MAX_REPLY_BYTES) {
        finish("memory");
        return;
      }
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() || "";
      try {
        for (const line of lines) {
          receive(line);
        }
      } catch (err) {
        finish("broken", (err as Error).message);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      // Lo que importa va al principio; al quedarse sin memoria, Node escribe después una traza larguísima
      stderr = (stderr + chunk).slice(0, 8000);
    });
    child.on("error", (err) => finish("start", err.message));
    child.on("close", (code, closedBy) => {
      if (!done) {
        // El límite de procesador puede llegar antes que el temporizador si Node usa varios hilos
        if (closedBy === "SIGXCPU") {
          finish("timeout");
          return;
        }
        if (code === EXIT_MEMORY || /heap out of memory/.test(stderr)) {
          finish("memory");
          return;
        }
        // Si se cierra sin haber dicho nada y protestando es que no ha llegado a arrancar
        finish(result.total === 0 && stderr !== "" ? "start" : "broken", stderr.trim());
      }
    });
  });
}

function range(first: number, last: number): string {
  return first === last ? t`página ${first}` : t`páginas ${first}-${last}`;
}

export interface PdfRequest {
  // Cómo se llama en los mensajes: la ruta en el proyecto o la dirección
  label: string;
  // Primera página y cuántas (lo que mande el modelo, que puede ser cualquier cosa)
  from?: unknown;
  count?: unknown;
  // Cómo se pide la página siguiente
  next: (page: number) => string;
  signal?: AbortSignal;
  limits?: PdfLimits;
}

function positive(value: unknown, fallback: number): number {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

// El texto de un PDF tal como lo ve el modelo. Lo que no se puede leer empieza por «Error»
export async function pdfToText(data: Uint8Array, request: PdfRequest): Promise<string> {
  const { label, next } = request;
  const limits = request.limits ?? {};
  if (data.length > MAX_PDF_BYTES) {
    return tooBig(label);
  }
  const from = positive(request.from, 1);
  const { total, pages, error, detail } = await readPages(data, from, Math.min(positive(request.count, MAX_PAGES), MAX_PAGES), limits, request.signal);
  if (error === "cancelled") {
    return t("Error: lectura cancelada.");
  }
  // Si ya había leído alguna página antes de cortarse, esas valen
  if (pages.length === 0 && error) {
    if (error === "password") {
      return t`Error: ${label} está protegido con contraseña y no se puede leer. Hace falta una copia sin ella: se abre en un lector de PDF, se escribe la contraseña y se guarda o se imprime como otro PDF.`;
    }
    if (error === "timeout" || error === "memory") {
      const reason = error === "timeout" ? t`tarda más de ${Math.round((limits.timeoutMs ?? TIMEOUT_MS) / 1000)} s en leerse` : t("necesita demasiada memoria");
      return t`Error: ${label} ${reason}: puede estar dañado o hecho para atascar a quien lo abra. Si es de fiar, guárdalo otra vez desde un lector de PDF o divídelo en partes.`;
    }
    if (error === "start") {
      return t`Error: no se ha podido arrancar el lector de PDF${detail ? ` (${stripControl(detail).split("\n")[0].slice(0, 200)})` : ""}.`;
    }
    return t`Error: ${label} está dañado o no es un PDF de verdad: no se puede abrir. Si se ha descargado, prueba a descargarlo otra vez.`;
  }
  if (from > total) {
    return t`Error: ${label} tiene ${total} ${total === 1 ? t("página") : t("páginas")}: no hay página ${from}.`;
  }
  // Solo páginas enteras, salvo que la primera ya no quepa
  let used = 0;
  const shown = pages.filter((page, index) => {
    used += page.text.length;
    return index === 0 || used <= MAX_CHARS;
  });
  const last = shown[shown.length - 1].number;
  const more = last < total ? next(last + 1) : "";
  if (shown.every((page) => page.text === "" && !page.failed)) {
    const which = shown.length === total ? t("no tiene texto que se pueda leer") : t`no tiene texto que se pueda leer (${range(from, last)} de ${total})`;
    return t`Error: ${label} ${which}: seguramente es un documento escaneado o son imágenes. Para leerlo hay que pasarle un OCR (por ejemplo, «ocrmypdf entrada.pdf salida.pdf») o guardar las páginas que interesen como imagen PNG y adjuntarlas con @.${more ? t` Para mirar las demás páginas, ${more}.` : ""}`;
  }
  const blocks = shown.map((page) => {
    let text = page.text;
    if (page.failed) {
      text = t("(esta página está dañada y no se puede leer)");
    } else if (text === "") {
      text = t("(sin texto: puede ser una imagen)");
    } else if (text.length > MAX_CHARS) {
      text = t`${text.slice(0, MAX_CHARS)}\n[… faltan ${text.length - MAX_CHARS} caracteres de esta página …]`;
    }
    return t`--- página ${page.number} ---\n${text}`;
  });
  let footer = "";
  if (error && last === pages[pages.length - 1].number) {
    footer = t`\n[la página ${last + 1} no se ha podido leer: ${error === "timeout" ? t("tarda demasiado") : error === "memory" ? t("necesita demasiada memoria") : t("está dañada")}${last + 1 < total ? t`; para las siguientes, ${next(last + 2)}` : ""}]`;
  } else if (more) {
    footer = t`\n[para seguir, ${more}]`;
  }
  return t`PDF ${label} (${range(from, last)} de ${total})\n${blocks.join("\n")}${footer}`;
}

function tooBig(label: string): string {
  return t`Error: ${label} ocupa más de ${MAX_PDF_BYTES / 1024 / 1024} MB: no se lee. Divídelo en partes o guárdalo con las imágenes comprimidas.`;
}

// Un PDF del proyecto. La ruta tiene que venir ya comprobada (resolvePath, y el permiso si puede guardar secretos)
export async function readPdfFile(file: string, label: string, from?: unknown, count?: unknown, signal?: AbortSignal, limits?: PdfLimits): Promise<string> {
  if (fs.statSync(file).size > MAX_PDF_BYTES) {
    return tooBig(label);
  }
  return pdfToText(fs.readFileSync(file), { label, from, count, next: (page) => t`usa read_file con offset: ${page}`, signal, limits });
}

// Un PDF de internet: la página se pide como en los navegadores, con #page=N al final de la dirección
export async function readPdfUrl(data: Uint8Array, url: URL, hash: string, signal?: AbortSignal): Promise<string> {
  const label = url.href.replace(/#.*$/, "");
  return pdfToText(data, { label, from: /[#&]page=(\d+)/.exec(hash)?.[1], next: (page) => t`pide ${label}#page=${page}`, signal });
}

// ¿Dice el servidor que esto es un PDF? Muchos los mandan como un fichero cualquiera, con el nombre en la dirección
export function isPdfResponse(type: string, url: URL): boolean {
  return /\bpdf\b/i.test(type) || (/octet-stream/i.test(type) && /\.pdf$/i.test(url.pathname));
}

// Añade al mensaje los PDF que se han adjuntado con @, y dice cuáles no se han podido leer
export async function attachPdfs(text: string, pdfs: { file: string; label: string }[], signal?: AbortSignal): Promise<{ text: string; failed: string[] }> {
  const blocks: string[] = [];
  const failed: string[] = [];
  for (const { file, label } of pdfs) {
    let content: string;
    try {
      content = await readPdfFile(file, label, undefined, undefined, signal);
    } catch (err) {
      content = t`Error: ${label} no se puede leer (${(err as Error).message})`;
    }
    if (content.startsWith("Error")) {
      failed.push(content.replace(/^Error: /, ""));
    }
    blocks.push(`<fichero ruta="${label}">\n${content}\n</fichero>`);
  }
  if (blocks.length === 0) {
    return { text, failed };
  }
  return { text: t`${text}\n\nPDF adjuntos con @ (ya leídos):\n\n${blocks.join("\n\n")}`, failed };
}
