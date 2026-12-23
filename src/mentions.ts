// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import { listFiles } from "./filelist.js";
import { t } from "./i18n.js";
import { isImagePath, toDataUrl } from "./images.js";
import { isPdf } from "./pdf.js";
import { protectedIgnore, rel, resolvePath } from "./tools-base.js";
import { readNumbered } from "./tools-read.js";

// Las @rutas de un mensaje: adjuntar lo que nombran y sugerirlas mientras se escriben

export interface Mentions {
  text: string;
  files: string[];
  images: string[];
  // Los PDF no van en el texto: leerlos tarda y se hace aparte (attachPdfs)
  pdfs: { file: string; label: string }[];
}

// Adjunta al mensaje el contenido de cada @ruta que exista en el proyecto (las imágenes van aparte)
export function expandMentions(text: string, root: string, readTimes?: Map<string, number>): Mentions {
  const files: string[] = [];
  const images: string[] = [];
  const pdfs: Mentions["pdfs"] = [];
  const blocks: string[] = [];
  const pattern = /(^|\s)@([^\s@]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null && files.length < 10) {
    // Probamos tal cual y sin la puntuación final ("mira @src/a.ts.")
    const candidates = [match[2], match[2].replace(/[.,;:!?)\]'"]+$/, "")];
    for (const candidate of candidates) {
      let abs: string;
      try {
        abs = resolvePath(root, candidate);
      } catch {
        continue;
      }
      if (!fs.existsSync(abs)) {
        continue;
      }
      const label = rel(root, abs);
      if (!files.includes(label)) {
        files.push(label);
        if (fs.statSync(abs).isDirectory()) {
          const entries = fs
            .readdirSync(abs, { withFileTypes: true })
            .filter((e) => e.name !== ".git" && e.name !== "node_modules")
            .slice(0, 300)
            .map((e) => {
              if (e.isDirectory()) {
                return `${e.name}/`;
              }
              return e.name;
            });
          blocks.push(`<carpeta ruta="${label}">\n${entries.join("\n")}\n</carpeta>`);
        } else if (isImagePath(abs)) {
          images.push(toDataUrl(abs));
        } else if (isPdf(abs)) {
          pdfs.push({ file: abs, label });
          readTimes?.set(abs, fs.statSync(abs).mtimeMs);
        } else {
          blocks.push(`<fichero ruta="${label}">\n${readNumbered(abs, label)}\n</fichero>`);
          if (readTimes) {
            readTimes.set(abs, fs.statSync(abs).mtimeMs);
          }
        }
      }
      break;
    }
  }
  if (blocks.length === 0) {
    return { text, files, images, pdfs };
  }
  return { text: t`${text}\n\nFicheros adjuntos con @ (ya leídos):\n\n${blocks.join("\n\n")}`, files, images, pdfs };
}

// Lista de ficheros del proyecto para autocompletar @rutas: se recorre en segundo plano y con límites (ver filelist.ts), así
// que la primera vez puede salir vacía o a medias y crecer después (onFileListChange avisa)
export function projectFiles(root: string): string[] {
  return listFiles(root, protectedIgnore(root).map((pattern) => pattern.replace(/\/\*\*$/, "")));
}

// Sugerencias para @ruta: primero lo que empieza igual, luego lo que contiene el texto
export function suggestFiles(root: string, typed: string, max = 8): string[] {
  const query = typed.toLowerCase();
  const files = projectFiles(root);
  const scored: { file: string; score: number }[] = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const base = lower.slice(lower.replace(/\/$/, "").lastIndexOf("/") + 1);
    let score = -1;
    if (query === "") {
      score = file.split("/").length * 10 + file.length / 100;
    } else if (lower.startsWith(query)) {
      score = file.length / 100;
    } else if (base.startsWith(query)) {
      score = 10 + file.length / 100;
    } else if (lower.includes(query)) {
      score = 20 + file.length / 100;
    }
    if (score >= 0) {
      scored.push({ file, score });
    }
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, max).map((entry) => entry.file);
}

// Autocompletado con Tab de @rutas en el modo de texto simple
export function completeMention(root: string, typed: string): string[] {
  let dirPart = "";
  const slash = typed.lastIndexOf("/");
  if (slash >= 0) {
    dirPart = typed.slice(0, slash + 1);
  }
  const base = typed.slice(dirPart.length);
  try {
    const dir = resolvePath(root, dirPart || ".");
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name.startsWith(base) && e.name !== ".git" && e.name !== "node_modules")
      .map((e) => {
        if (e.isDirectory()) {
          return `@${dirPart}${e.name}/`;
        }
        return `@${dirPart}${e.name}`;
      })
      .sort();
  } catch {
    return [];
  }
}
