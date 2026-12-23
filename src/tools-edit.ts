// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { diffCounts, unifiedDiff } from "./diff.js";
import { isText, msg, t } from "./i18n.js";
import { pdfWriteError } from "./pdf.js";
import { approved } from "./sandbox-guard.js";
import { perScope } from "./scope.js";
import { isSecretPath } from "./secrets.js";
import { allCrlf, decodeText, encodeText } from "./text-encoding.js";
import { type Tool, type ToolContext, type ToolOutput, isTrue, realPathOf, rejected, rel, resolvePath } from "./tools-base.js";
import { markRead, readNumbered } from "./tools-read.js";

// Cambiar ficheros: write_file, edit_file y multi_edit, y cómo se deshace lo que escriben cuando no hay git

// Para /undo cuando no hay instantáneas: lo que escriben las herramientas con cada mensaje, con el contenido previo de cada fichero
interface Change {
  file: string;
  // null si el fichero no existía antes. Los bytes tal cual: como texto se perdería lo que no esté en UTF-8
  previous: Buffer | null;
  // Lo último que escribió el agente: si el fichero ya no está así, alguien lo ha cambiado después y /undo no lo toca
  written: Buffer;
}
export type Edits = Change[];

const current = perScope<{ edits: Edits }>(() => ({ edits: [] }));

// Empieza un mensaje: devuelve dónde se irá apuntando lo que escriba
export function beginTurn(): Edits {
  const edits: Edits = [];
  current().edits = edits;
  return edits;
}

function recordChange(file: string, previous: Buffer | null, written: Buffer) {
  const group = current().edits;
  // Solo guardamos el estado anterior al turno (las siguientes ediciones del mismo fichero no lo cambian) y lo último escrito
  const existing = group.find((change) => change.file === file);
  if (existing) {
    existing.written = written;
  } else {
    group.push({ file, previous, written });
  }
}

// Los bytes de un fichero; null si no hay nada con ese nombre y undefined si hay otra cosa o no se puede leer
function bytesOf(file: string): Buffer | null | undefined {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" && !fs.lstatSync(file, { throwIfNoEntry: false }) ? null : undefined;
  }
}

const same = (a: Buffer | null | undefined, b: Buffer | null) => (a && b ? a.equals(b) : a === b);

// Deshace lo que escribió un mensaje, o lo vuelve a escribir («again»), salvo los ficheros que han cambiado después: esos se dejan como
// están y se devuelven en «kept», porque deshacerlos borraría tu trabajo
export function undoEdits(root: string, edits: Edits, again = false): { files: string[]; kept: string[] } {
  const files: string[] = [];
  const kept: string[] = [];
  for (const { file, previous, written } of edits) {
    const [from, to] = again ? [previous, written] : [written, previous];
    const now = bytesOf(file);
    if (same(now, to)) {
      continue;
    }
    if (!same(now, from)) {
      kept.push(rel(root, file));
      continue;
    }
    if (to === null) {
      fs.rmSync(file, { force: true });
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, to);
    }
    files.push(rel(root, file));
  }
  return { files, kept };
}

function legacyError(name: string): string {
  return t`Error: ${name} está en Windows-1252, no en UTF-8, y lo que quieres escribir lleva caracteres que no existen en esa codificación. No se ha cambiado nada: usa solo los que existen en ella (letras con tilde, ñ, €…).`;
}

// Antes de modificar un fichero que ya existe hay que haberlo leído, y no debe haber cambiado desde entonces
// Si no lo había leído (por ejemplo lo vio con cat en bash) y es pequeño, se le enseña en el propio error y cuenta como
// leído: así no gasta otro paso en read_file
const SHOW_UNREAD_LINES = 400;

function checkFresh(ctx: ToolContext, file: string): string | null {
  const readAt = ctx.readTimes.get(file);
  const name = rel(ctx.root, file);
  if (readAt === undefined) {
    // Un fichero con secretos se lee con read_file, que pregunta: aquí no se enseña
    if (isSecretPath(name) || isSecretPath(path.relative(realPathOf(ctx.root), realPathOf(file)))) {
      return t`Error: lee ${name} con read_file antes de modificarlo.`;
    }
    try {
      const text = decodeText(fs.readFileSync(file))?.text;
      if (text !== undefined && text.split(/\r?\n/).length <= SHOW_UNREAD_LINES) {
        const numbered = readNumbered(file, name, 1, SHOW_UNREAD_LINES);
        markRead(ctx, file);
        return t`Error: lee ${name} con read_file antes de modificarlo. Este es su contenido actual (ya cuenta como leído): vuelve a hacer el cambio a partir de él.\n${numbered}`;
      }
    } catch {
      // si no se puede leer, el aviso de siempre
    }
    return t`Error: lee ${name} con read_file antes de modificarlo.`;
  }
  if (fs.statSync(file).mtimeMs > readAt + 1) {
    return t`Error: ${name} ha cambiado desde que lo leíste; vuelve a leerlo con read_file.`;
  }
  return null;
}

// Tras escribir, preguntamos al LSP si el fichero tiene errores para que el modelo los arregle
async function withDiagnostics(ctx: ToolContext, file: string, text: string): Promise<string> {
  if (!ctx.diagnostics) {
    return text;
  }
  try {
    const found = await ctx.diagnostics(file, false);
    if (found) {
      return t`${text}\n\nEl servidor de lenguaje encontró estos errores tras el cambio (arréglalos si son tuyos):\n${found}`;
    }
  } catch {
    // sin LSP no pasa nada
  }
  return text;
}

export const writeFile: Tool = {
  name: "write_file",
  description: msg("Crea un fichero o lo sobrescribe entero. Para cambios parciales usa edit_file."),
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string", description: msg("Contenido completo del fichero") },
    },
    required: ["path", "content"],
  },
  permission: "write",
  readOnly: false,
  async run(args, ctx) {
    const file = resolvePath(ctx.root, args.path, { write: true });
    let content = String(args.content ?? "");
    const pdfError = pdfWriteError(file, rel(ctx.root, file), content);
    if (pdfError) {
      return { output: pdfError, isError: true };
    }
    const exists = fs.existsSync(file);
    if (exists && !fs.statSync(file).isFile()) {
      return notRegular(args.path);
    }
    const before = exists ? fs.readFileSync(file) : null;
    // Un binario se sustituye entero (old es null)
    const old = before ? decodeText(before) : null;
    // Si ya existe y no está en UTF-8 (Windows-1252, UTF-16), sigue en su codificación y con su BOM
    const keep = old && old.encoding !== "utf8" ? old : null;
    // Windows PowerShell 5.1 lee los .ps1 sin BOM como ANSI: «está» saldría «estÃ¡». Con BOM los lee en UTF-8
    if (!keep && process.platform === "win32" && /\.(ps1|psm1|psd1)$/i.test(file) && !content.startsWith("\uFEFF") && /[^\x00-\x7f]/.test(content)) {
      content = `\uFEFF${content}`;
    }
    // Si todo el fichero usaba saltos de línea de Windows y el modelo los escribe con \n solo, se dejan como estaban
    if (old && allCrlf(old.text) && !content.includes("\r")) {
      content = content.replace(/\n/g, "\r\n");
    }
    const bytes = keep ? encodeText(content, keep) : Buffer.from(content);
    let previous: string | null = null;
    let title = t`Crear ${rel(ctx.root, file)}`;
    const newLines = content.split("\n");
    // El salto de línea del final no es otra línea
    const lineCount = newLines.length - (newLines.length > 1 && newLines[newLines.length - 1] === "" ? 1 : 0);
    // Un fichero nuevo se enseña recortado, pero la cuenta de líneas es la de verdad
    let preview = newLines.slice(0, Math.min(40, lineCount)).map((l) => `+ ${l}`).join("\n");
    if (lineCount > 40) {
      preview += t`\n[… ${lineCount - 40} líneas más]`;
    }
    let stats = { added: lineCount, removed: 0 };
    if (exists) {
      const stale = checkFresh(ctx, file);
      if (stale) {
        return { output: stale, isError: true };
      }
      if (!bytes) {
        return { output: legacyError(rel(ctx.root, file)), isError: true };
      }
      previous = old ? old.text : "";
      title = t`Sobrescribir ${rel(ctx.root, file)}`;
      preview = unifiedDiff(previous, content);
      stats = diffCounts(previous, content);
    }
    const reply = await ctx.ask({ kind: "write", title, preview, subject: rel(ctx.root, file), change: { file, before: exists ? previous : null, after: content } });
    if (!reply.allow) {
      return rejected(reply, t("escribir el fichero"));
    }
    recordChange(file, before, Buffer.from(bytes!));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    approved(file, () => fs.writeFileSync(file, bytes!));
    markRead(ctx, file);
    const output = await withDiagnostics(ctx, file, t`Escrito ${rel(ctx.root, file)} (${content.split("\n").length} líneas).`);
    return { output, display: preview, stats };
  },
};

// Los modelos a veces copian old_string de la salida de read_file con el número de línea delante («12\tcódigo»): si todas
// las líneas lo llevan, se quita
export function stripLineNumbers(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const withText = lines.filter((line) => line.trim() !== "");
  if (withText.length === 0 || !withText.every((line) => /^\s*\d+\t/.test(line))) {
    return text;
  }
  return lines.map((line) => line.replace(/^\s*\d+\t/, "")).join("\n");
}

// Parecido entre dos líneas (de 0 a 1), por pares de letras (coeficiente de Dice), sin espacios de los bordes
function similarity(a: string, b: string): number {
  const x = a.trim();
  const y = b.trim();
  if (x === y) {
    return 1;
  }
  if (x.length < 2 || y.length < 2) {
    return 0;
  }
  const pairs = new Map<string, number>();
  for (let i = 0; i < x.length - 1; i++) {
    const pair = x.slice(i, i + 2);
    pairs.set(pair, (pairs.get(pair) || 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const pair = y.slice(i, i + 2);
    const count = pairs.get(pair) || 0;
    if (count > 0) {
      shared++;
      pairs.set(pair, count - 1);
    }
  }
  return (2 * shared) / (x.length - 1 + (y.length - 1));
}

// Dónde empieza en el fichero el trozo que más se parece a «wanted» (las líneas tal cual, sin espacios de los bordes
// comparados), o -1 si nada se parece de verdad
function closestBlock(fileLines: string[], wanted: string[]): { at: number; score: number } {
  let best = { at: -1, score: 0 };
  if (wanted.length === 0) {
    return best;
  }
  for (let i = 0; i < fileLines.length; i++) {
    let total = 0;
    for (let j = 0; j < wanted.length && i + j < fileLines.length; j++) {
      total += similarity(fileLines[i + j], wanted[j]);
    }
    const score = total / wanted.length;
    if (score > best.score) {
      best = { at: i, score };
    }
  }
  return best.score >= 0.6 ? best : { at: -1, score: best.score };
}

// Líneas (desde 1) donde aparece «text» sin contar los espacios de los bordes. Un texto de una línea puede ser un trozo
// de una línea; en uno de varias, la primera puede ser el final de una línea y la última, el principio de otra
function findTrimmed(fileLines: string[], text: string): number[] {
  const wanted = text.replace(/\r\n/g, "\n").split("\n").map((line) => line.trim());
  while (wanted.length > 1 && wanted[wanted.length - 1] === "") {
    wanted.pop();
  }
  while (wanted.length > 1 && wanted[0] === "") {
    wanted.shift();
  }
  if (wanted.every((line) => line === "")) {
    return [];
  }
  const found: number[] = [];
  const last = wanted.length - 1;
  for (let i = 0; i + wanted.length <= fileLines.length; i++) {
    const ok = wanted.every((line, j) => {
      const real = fileLines[i + j].trim();
      if (wanted.length === 1) {
        // Un trozo muy corto («x», «)») aparece en cualquier parte: tiene que ser la línea entera
        return real === line || (line.length >= 8 && real.includes(line));
      }
      if (j === 0) {
        return real.endsWith(line);
      }
      if (j === last) {
        return real.startsWith(line);
      }
      return real === line;
    });
    if (ok) {
      found.push(i + 1);
    }
  }
  return found;
}

// Qué decirle al modelo cuando old_string no aparece: si lo nuevo está justo donde iría el cambio, que no repita la
// edición; si no, el trozo del fichero que más se parece, con sus números de línea, para que copie el texto exacto sin
// otra llamada. Que lo nuevo aparezca en otra parte no dice nada: «return result;» puede estar en cualquier función
function notFoundMessage(original: string, oldString: string, newString: string): { message: string; applied: boolean; line?: number } {
  const fileLines = original.replace(/\r\n/g, "\n").split("\n");
  const wanted = oldString.replace(/\r\n/g, "\n").split("\n").filter((line) => line.trim() !== "").slice(0, 30);
  const near = closestBlock(fileLines, wanted);
  const appearsAt = newString.trim() !== "" ? findTrimmed(fileLines, newString) : [];
  const newCount = newString.trim().split("\n").length;
  const inPlace = appearsAt.find((line) => near.at >= 0 && line - 1 < near.at + wanted.length && near.at < line - 1 + newCount);
  if (inPlace !== undefined) {
    return {
      message: t`Nada que cambiar: old_string no está en el fichero y new_string ya aparece en la línea ${inPlace}, justo donde iría este cambio. Parece ya hecho: no repitas esta edición y sigue con el siguiente paso.`,
      applied: true,
      line: inPlace,
    };
  }
  let message = t("Error: old_string no aparece en el fichero (ni ignorando la sangría y los espacios de los bordes).");
  if (near.at >= 0) {
    const from = Math.max(0, near.at - 2);
    const to = Math.min(fileLines.length, near.at + wanted.length + 2);
    const block = fileLines.slice(from, to).map((line, i) => `${from + i + 1}\t${line}`).join("\n");
    message += t` Lo más parecido está en la línea ${near.at + 1}; cópialo tal cual de aquí (sin el número ni el tabulador del principio):\n${block}`;
  } else {
    message += t(" Ningún trozo del fichero se le parece: vuelve a leerlo con read_file (puede que ya lo hayas cambiado) antes de editar.");
  }
  if (appearsAt.length > 0) {
    message += t`\nnew_string aparece en la línea ${appearsAt[0]}, pero no donde iría este cambio, y no se ha cambiado nada: comprueba si esa línea es lo que querías.`;
  }
  return { message, applied: false };
}

// Busca old_string en el fichero; si no aparece exacto, prueba ignorando saltos de línea de Windows y los espacios de los bordes
function replaceInText(
  original: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): { updated: string; count: number; note: string } | { error: string } {
  const exact = (text: string, from: string, to: string) => {
    const count = text.split(from).length - 1;
    if (count === 0) {
      return null;
    }
    if (count > 1 && !replaceAll) {
      return { error: t`Error: old_string aparece ${count} veces. Añade más contexto para que sea único o usa replace_all.` };
    }
    if (replaceAll) {
      return { updated: text.split(from).join(to), count, note: "" };
    }
    const index = text.indexOf(from);
    return { updated: text.slice(0, index) + to + text.slice(index + from.length), count, note: "" };
  };

  // En un fichero con saltos de línea de Windows, las líneas nuevas que escribe el modelo con \n solo también los llevan
  const direct = exact(original, oldString, allCrlf(original) && !newString.includes("\r") ? newString.replace(/\n/g, "\r\n") : newString);
  if (direct) {
    return direct;
  }
  // Copiado de read_file con los números de línea delante
  const unnumbered = stripLineNumbers(oldString);
  if (unnumbered !== oldString) {
    const result = replaceInText(original, unnumbered, stripLineNumbers(newString), replaceAll);
    if (!("error" in result)) {
      return { ...result, note: t`${result.note} (se quitaron los números de línea copiados de read_file)` };
    }
  }

  const crlf = original.includes("\r\n");
  if (crlf && !oldString.includes("\r\n")) {
    const windows = exact(original, oldString.replace(/\n/g, "\r\n"), newString.replace(/\n/g, "\r\n"));
    if (windows) {
      return windows;
    }
  }

  // Coincidencia por líneas ignorando la sangría y los espacios finales
  const fileLines = original.split("\n");
  const oldLines = oldString.replace(/\r\n/g, "\n").split("\n");
  while (oldLines.length > 1 && oldLines[oldLines.length - 1].trim() === "") {
    oldLines.pop();
  }
  while (oldLines.length > 1 && oldLines[0].trim() === "") {
    oldLines.shift();
  }
  const matches: number[] = [];
  for (let i = 0; i + oldLines.length <= fileLines.length; i++) {
    let ok = true;
    for (let j = 0; j < oldLines.length; j++) {
      if (fileLines[i + j].trim() !== oldLines[j].trim()) {
        ok = false;
        break;
      }
    }
    if (ok) {
      matches.push(i);
    }
  }
  if (matches.length === 0 || oldLines.every((line) => line.trim() === "")) {
    return { error: t("Error: old_string no aparece en el fichero.") };
  }
  if (matches.length > 1 && !replaceAll) {
    return { error: t`Error: old_string aparece ${matches.length} veces. Añade más contexto para que sea único o usa replace_all.` };
  }

  const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];
  let lines = fileLines;
  // De abajo arriba para que los índices no se muevan
  for (const at of [...matches].reverse()) {
    // Si el modelo se comió la sangría, se la devolvemos línea a línea:
    // las que coinciden con una línea vieja usan la sangría real de esa línea; el resto, la de la línea vieja en su misma posición
    let newLines = newString
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line, index) => {
        if (line.trim() === "") {
          return line;
        }
        let k = oldLines.findIndex((old) => old.trim() === line.trim());
        if (k < 0) {
          k = Math.min(index, oldLines.length - 1);
        }
        const fileIndent = indentOf(lines[at + k].replace(/\r$/, ""));
        const oldIndent = indentOf(oldLines[k]);
        if (fileIndent !== oldIndent && fileIndent.startsWith(oldIndent)) {
          return fileIndent.slice(oldIndent.length) + line;
        }
        return line;
      });
    if (crlf) {
      newLines = newLines.map((line) => `${line}\r`);
    }
    lines = [...lines.slice(0, at), ...newLines, ...lines.slice(at + oldLines.length)];
  }
  return { updated: lines.join("\n"), count: matches.length, note: t(" (coincidencia aproximada: se ignoraron los espacios de los bordes)") };
}

// Un cambio de edit_file, o uno de la lista de multi_edit (con los mismos nombres)
interface TextEdit {
  old_string?: unknown;
  new_string?: unknown;
  replace_all?: unknown;
}

// Leer una tubería o un dispositivo antes de escribir dejaría vipcode esperando para siempre
function notRegular(name: unknown): ToolOutput {
  return { output: t`Error: ${name} no es un fichero normal (es una carpeta, una tubería o un dispositivo): no se puede escribir en él.`, isError: true };
}

// Lo común de edit_file y multi_edit: aplica los cambios en orden, cada uno sobre el resultado del anterior, y escribe el
// fichero con una sola pregunta. Si uno no encaja no se escribe nada («multi»: el error dice qué cambio de la lista falló)
async function applyEdits(ctx: ToolContext, pathArg: unknown, edits: TextEdit[], multi: boolean): Promise<ToolOutput> {
  const file = resolvePath(ctx.root, pathArg as string | undefined, { write: true });
  if (!fs.existsSync(file)) {
    return { output: t`Error: ${pathArg} no existe. Para crear un fichero usa write_file.`, isError: true };
  }
  if (!fs.statSync(file).isFile()) {
    return notRegular(pathArg);
  }
  const pdfError = pdfWriteError(file, rel(ctx.root, file));
  if (pdfError) {
    return { output: pdfError, isError: true };
  }
  const stale = checkFresh(ctx, file);
  if (stale) {
    return { output: stale, isError: true };
  }
  const before = fs.readFileSync(file);
  const decoded = decodeText(before);
  if (!decoded) {
    return { output: t`Error: ${rel(ctx.root, file)} parece un fichero binario: no se puede editar sin estropearlo.`, isError: true };
  }
  const original = decoded.text;
  // En multi_edit, cada error dice qué cambio ha fallado y que no se ha escrito nada
  const failed = (index: number, message: string, note = ""): ToolOutput => {
    if (!multi) {
      return { output: message, isError: true };
    }
    const reason = message.replace(/^Error: /, "");
    return {
      output: t`Error en el cambio ${index + 1} de ${edits.length}: ${reason}${note}\nNo se ha cambiado nada en el fichero: corrige ese cambio y vuelve a mandar multi_edit con toda la lista.`,
      isError: true,
    };
  };
  let updated = original;
  let count = 0;
  const notes = new Set<string>();
  for (const [index, edit] of edits.entries()) {
    const oldString = String(edit?.old_string ?? "");
    const newString = String(edit?.new_string ?? "");
    if (oldString === "") {
      return failed(index, t("Error: old_string está vacío. Para crear un fichero usa write_file."));
    }
    if (oldString === newString) {
      // Suele pasar cuando el modelo cree que aún tiene que aplicar un cambio que ya hizo: que no lo repita
      if (findTrimmed(updated.replace(/\r\n/g, "\n").split("\n"), oldString).length > 0) {
        if (multi) {
          continue;
        }
        return { output: t("Nada que cambiar: old_string y new_string son iguales y ese texto ya está en el fichero. El cambio ya está hecho: sigue con el siguiente paso.") };
      }
      return failed(index, t("Error: old_string y new_string son iguales; no hay nada que cambiar."));
    }
    const result = replaceInText(updated, oldString, newString, isTrue(edit?.replace_all));
    if ("error" in result) {
      if (!isText(result.error, "Error: old_string no aparece")) {
        return failed(index, result.error);
      }
      const { message, applied, line } = notFoundMessage(updated, stripLineNumbers(oldString), stripLineNumbers(newString));
      if (!multi) {
        return { output: message, isError: !applied };
      }
      // Los números de línea del aviso son los del texto con los cambios anteriores de la lista ya hechos
      if (applied) {
        const where = index > 0 ? t(" (contando los cambios anteriores de la lista)") : "";
        return failed(index, t`parece ya hecho: old_string no está y new_string ya aparece en la línea ${line}${where}, justo donde iría. Quítalo de la lista.`);
      }
      return failed(index, message, index > 0 && /\n\d+\t/.test(message) ? t("\n(Esos números de línea ya cuentan los cambios anteriores de la lista.)") : "");
    }
    updated = result.updated;
    count += result.count;
    if (result.note) {
      notes.add(result.note);
    }
  }
  if (multi && updated === original) {
    return { output: t("Nada que cambiar: con estos cambios el fichero queda como ya está. Parecen ya hechos: sigue con el siguiente paso.") };
  }
  const bytes = encodeText(updated, decoded);
  if (!bytes) {
    return { output: legacyError(rel(ctx.root, file)), isError: true };
  }
  const diff = unifiedDiff(original, updated);
  const changes = multi ? t` (${edits.length} cambios)` : "";
  const reply = await ctx.ask({ kind: "write", title: t`Editar ${rel(ctx.root, file)}${changes}`, preview: diff, subject: rel(ctx.root, file), change: { file, before: original, after: updated } });
  if (!reply.allow) {
    return { output: rejected(reply, t("la edición")) };
  }
  recordChange(file, before, Buffer.from(bytes));
  approved(file, () => fs.writeFileSync(file, bytes));
  markRead(ctx, file);
  const done = multi ? t`${edits.length} cambios, ${count} sustitución/es` : t`${count} sustitución/es`;
  const output = await withDiagnostics(ctx, file, t`Editado ${rel(ctx.root, file)} (${done})${[...notes].join("")}.`);
  return { output, display: diff, stats: diffCounts(original, updated) };
}

export const editFile: Tool = {
  name: "edit_file",
  description:
    msg("Sustituye un texto exacto por otro en un fichero. old_string debe aparecer exactamente una vez (incluye contexto para que sea único) salvo que uses replace_all. Lee el fichero con read_file antes. Para varios cambios en el mismo fichero usa multi_edit."),
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      old_string: { type: "string", description: msg("Texto exacto a sustituir") },
      new_string: { type: "string", description: msg("Texto nuevo") },
      replace_all: { type: "boolean", description: msg("Sustituir todas las apariciones") },
    },
    required: ["path", "old_string", "new_string"],
  },
  permission: "write",
  readOnly: false,
  async run(args, ctx) {
    return await applyEdits(ctx, args.path, [args], false);
  },
};

export const multiEdit: Tool = {
  name: "multi_edit",
  description:
    msg("Varios cambios en un mismo fichero en una sola llamada. Cada uno funciona como edit_file y se aplica sobre el resultado del anterior. Si alguno no encaja, no se cambia nada. Lee el fichero con read_file antes."),
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      edits: {
        type: "array",
        description: msg("Cambios, en orden"),
        items: {
          type: "object",
          properties: {
            old_string: { type: "string", description: msg("Texto exacto a sustituir") },
            new_string: { type: "string", description: msg("Texto nuevo") },
            replace_all: { type: "boolean", description: msg("Sustituir todas las apariciones") },
          },
          required: ["old_string", "new_string"],
        },
      },
    },
    required: ["path", "edits"],
  },
  permission: "write",
  readOnly: false,
  async run(args, ctx) {
    let edits = args.edits;
    // Los modelos flojos a veces mandan la lista como texto JSON
    if (typeof edits === "string") {
      try {
        edits = JSON.parse(edits);
      } catch {
        // se queda como está y se avisa abajo
      }
    }
    if (!Array.isArray(edits) || edits.length === 0) {
      return { output: t("Error: edits tiene que ser una lista con al menos un cambio { old_string, new_string }."), isError: true };
    }
    return await applyEdits(ctx, args.path, edits, true);
  },
};
