// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { isInside, realInside } from "./paths.js";
import { readRegular } from "./readfile.js";

// Separa la cabecera YAML (entre ---) del cuerpo de un .md
export function parseFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?([\s\S]*)$/.exec(text);
  if (!match) {
    return { data: {}, body: text };
  }
  let data: Record<string, unknown> = {};
  try {
    const parsed = YAML.parse(match[1]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  return { data, body: match[2] };
}

// Lee todos los .md de varias carpetas (las que no existen se ignoran); el nombre sale del fichero
// Con root: los ficheros que están en el proyecto solo se leen si de verdad están dentro (no enlaces que lleven fuera)
export function readMarkdownDir(dirs: string[], root?: string): { name: string; file: string; data: Record<string, unknown>; body: string }[] {
  const result: { name: string; file: string; data: Record<string, unknown>; body: string }[] = [];
  for (const dir of dirs) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir).filter((entry) => entry.endsWith(".md")).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry);
      if (root && isInside(path.resolve(file), path.resolve(root)) && !realInside(file, root)) {
        continue;
      }
      const text = readRegular(file);
      // Si no se puede leer o no es un fichero normal, lo saltamos
      if (text !== null) {
        const { data, body } = parseFrontmatter(text);
        result.push({ name: entry.replace(/\.md$/, ""), file, data, body: body.trim() });
      }
    }
  }
  return result;
}
