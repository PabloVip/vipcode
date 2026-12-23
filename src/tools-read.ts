// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { msg, t } from "./i18n.js";
import { isImagePath, toDataUrl } from "./images.js";
import { isPdf, readPdfFile } from "./pdf.js";
import { isSecretPath } from "./secrets.js";
import { decodeText } from "./text-encoding.js";
import { type Tool, type ToolContext, realPathOf, rejected, rel, resolvePath, truncate } from "./tools-base.js";

// Leer un fichero del proyecto: la herramienta read_file y lo que comparte con las demás

// Contenido de un fichero con las líneas numeradas (lo usan read_file y los @ficheros del mensaje)
// Más que esto no se lee entero (un fichero de varios GB agotaría la memoria)
const MAX_READ_BYTES = 20 * 1024 * 1024;

export function readNumbered(file: string, label: string, offset?: number, maxLines?: number): string {
  const stat = fs.statSync(file);
  if (!stat.isFile()) {
    return t`${label} no es un fichero normal (es una tubería o un dispositivo): no se lee.`;
  }
  if (stat.size > MAX_READ_BYTES) {
    return t`${label} ocupa más de 20 MB: no se lee entero. Busca lo que necesitas con grep.`;
  }
  const decoded = decodeText(fs.readFileSync(file));
  if (!decoded) {
    return t`${label} parece un fichero binario; no se muestra.`;
  }
  const lines = decoded.text.split(/\r?\n/);
  // El salto de línea del final no es otra línea: un fichero «hola\nmundo\n» tiene 2
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  let start = 1;
  if (offset && offset > 0) {
    start = Math.floor(offset);
  }
  let limit = 1500;
  if (maxLines && maxLines > 0) {
    limit = Math.floor(maxLines);
  }
  const slice = lines.slice(start - 1, start - 1 + limit);
  const numbered = slice.map((line, i) => `${start + i}\t${line}`).join("\n");
  let footer = "";
  if (start - 1 + limit < lines.length) {
    footer = t`\n[mostradas ${slice.length} de ${lines.length} líneas; usa offset para seguir]`;
  }
  return truncate(numbered) + footer;
}

export function markRead(ctx: ToolContext, file: string) {
  try {
    ctx.readTimes.set(file, fs.statSync(file).mtimeMs);
  } catch {
    // el fichero no existe
  }
}

// Antes de leer un fichero que puede guardar claves se pregunta, porque lo que se lee se manda al modelo. Devuelve el rechazo,
// o null si se puede leer. Un enlace a un secreto es un secreto; si ya lo has dejado leer, no se vuelve a preguntar
export async function secretRefused(ctx: ToolContext, file: string): Promise<string | null> {
  const name = rel(ctx.root, file);
  const real = path.relative(realPathOf(ctx.root), realPathOf(file));
  if ((!isSecretPath(name) && !isSecretPath(real)) || ctx.readTimes.has(file)) {
    return null;
  }
  const reply = await ctx.ask({
    kind: "secrets",
    title: t`Leer ${name}`,
    preview: t`${name} puede guardar claves o contraseñas.\nLo que se lee se envía al modelo que esté contestando, que puede ser de un proveedor sin cuenta.`,
    subject: name,
  });
  return reply.allow ? null : rejected(reply, t("leer el fichero"));
}

export const readFile: Tool = {
  name: "read_file",
  description:
    msg("Lee un fichero de texto o un PDF del proyecto. Devuelve las líneas numeradas. Usa offset/limit para ficheros grandes (en un PDF son páginas). Si es una imagen (png, jpg, gif, webp) te la enseña."),
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: msg("Ruta relativa a la raíz del proyecto") },
      offset: { type: "number", description: msg("Primera línea a leer (empieza en 1)") },
      limit: { type: "number", description: msg("Número de líneas (por defecto 1500)") },
    },
    required: ["path"],
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    const file = resolvePath(ctx.root, args.path);
    const refused = await secretRefused(ctx, file);
    if (refused) {
      return refused;
    }
    if (isImagePath(file)) {
      const image = toDataUrl(file);
      return { output: t`Imagen ${rel(ctx.root, file)} adjuntada a continuación para que la veas.`, images: [image] };
    }
    if (isPdf(file)) {
      markRead(ctx, file);
      return readPdfFile(file, rel(ctx.root, file), args.offset, args.limit, ctx.signal);
    }
    const text = readNumbered(file, String(args.path), args.offset, args.limit);
    markRead(ctx, file);
    return text;
  },
};
