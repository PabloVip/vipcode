// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "./frontmatter.js";
import { HOME_DIR, TRUST_PATH, ensureHomeDir, isDataDir, realInside, writeFileAtomic } from "./paths.js";
import { readRegular } from "./readfile.js";

// Lo que un proyecto puede traer y que cambia qué ejecuta vipcode o a dónde manda tus claves: servidores MCP y
// de lenguaje, proveedores, permisos, agentes con permisos propios y comandos que lanzan órdenes. No se usa hasta
// que confías en la carpeta, y si cambia (por ejemplo tras un git pull) se vuelve a preguntar.
const CONFIG_FILES = ["vipcode.json", path.join(".vipcode", "config.json")];
const AGENT_DIRS = [path.join(".vipcode", "agents"), path.join(".opencode", "agent"), path.join(".opencode", "agents")];
const COMMAND_DIRS = [path.join(".vipcode", "commands"), path.join(".opencode", "command"), path.join(".opencode", "commands")];

// Un fichero que necesita tu confianza, con el texto leído: lo que se te cuenta (trustinfo.ts) es justo lo que apruebas
export interface TrustSource {
  file: string;
  text: string;
  kind: "config" | "agent" | "command";
}

export interface ProjectTrust {
  // Ficheros del proyecto que necesitan tu confianza (relativos a la carpeta)
  files: string[];
  sources: TrustSource[];
  // Los de configuración que hay pero no se leen, porque no se puede, no son ficheros normales o son enormes. Con alguno así, no se confía
  // en nada de lo que traiga la carpeta
  unreadable: string[];
  fingerprint: string | null;
  // true si no trae nada de eso o si ya confiaste en esta misma versión
  trusted: boolean;
  // true si has dicho que confías en esta carpeta (con «vipcode trust» o al abrirla), traiga configuración o no. Hace
  // falta para lo que ejecuta código del proyecto aunque no venga en su configuración, como los servidores de lenguaje
  // que cargan sus dependencias (rust-analyzer y los build.rs, por ejemplo)
  folderTrusted: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Qué pasa con los de «unreadable»
export function unreadableReason(trust: ProjectTrust): string {
  return `No uso la configuración de vipcode que trae esta carpeta: ${trust.unreadable.join(" y ")} no se puede leer, no es un fichero normal o pasa de 1 MB`;
}

function markdownFiles(root: string, dirs: string[]): string[] {
  const files: string[] = [];
  for (const dir of dirs) {
    try {
      for (const name of fs.readdirSync(path.join(root, dir)).sort()) {
        if (name.endsWith(".md")) {
          files.push(path.join(dir, name));
        }
      }
    } catch {
      // la carpeta no existe
    }
  }
  return files;
}

function readStore(): Record<string, { fingerprint: string; date: string }> {
  try {
    const data = JSON.parse(fs.readFileSync(TRUST_PATH, "utf8"));
    return isObject(data) ? (data as Record<string, { fingerprint: string; date: string }>) : {};
  } catch {
    return {};
  }
}

function key(root: string): string {
  try {
    // La ruta real con sus mayúsculas: en macOS y Windows ~/Proyecto y ~/proyecto son la misma carpeta
    return fs.realpathSync.native(root);
  } catch {
    return path.resolve(root);
  }
}

export function projectTrust(root: string): ProjectTrust {
  const sources: TrustSource[] = [];
  const unreadable: string[] = [];
  // Abierto en tu carpeta personal, su .vipcode es la carpeta de datos de vipcode: lo que hay ahí es tuyo
  const own = isDataDir(path.join(root, ".vipcode"));
  const fromProject = (relative: string) => !(own && relative.split(path.sep)[0] === ".vipcode");
  // Con / también en Windows: así se enseñan igual en todos los sistemas
  const add = (file: string, text: string, kind: TrustSource["kind"]) => sources.push({ file: file.split(path.sep).join("/"), text, kind });
  for (const relative of CONFIG_FILES.filter(fromProject)) {
    const text = readRegular(path.join(root, relative));
    if (text !== null) {
      add(relative, text, "config");
    } else if (fs.existsSync(path.join(root, relative))) {
      unreadable.push(relative.split(path.sep).join("/"));
    }
  }
  for (const relative of markdownFiles(root, AGENT_DIRS.filter(fromProject))) {
    const text = readRegular(path.join(root, relative)) || "";
    const { data } = parseFrontmatter(text);
    // Un agente que solo trae instrucciones es como un AGENTS.md: no hace falta confiar
    if (data.permission !== undefined || data.readOnly !== undefined) {
      add(relative, text, "agent");
    }
  }
  for (const relative of markdownFiles(root, COMMAND_DIRS.filter(fromProject))) {
    const text = readRegular(path.join(root, relative)) || "";
    if (/!`[^`]+`/.test(text)) {
      add(relative, text, "command");
    }
  }
  const files = sources.map((source) => source.file);
  if (unreadable.length > 0) {
    return { files, sources, unreadable, fingerprint: null, trusted: false, folderTrusted: false };
  }
  const entry = readStore()[key(root)];
  if (files.length === 0) {
    // Si ya no trae configuración, la confianza que diste sigue valiendo: quitarla no la hace más peligrosa
    return { files, sources, unreadable, fingerprint: null, trusted: true, folderTrusted: entry !== undefined };
  }
  const parts = sources.map((source) => `${source.file}\u0000${source.text}`);
  const fingerprint = crypto.createHash("sha256").update(parts.join("\u0000\u0000")).digest("hex");
  // Si la configuración ha cambiado desde que confiaste, tampoco vale para la carpeta hasta que vuelvas a confiar
  const trusted = entry?.fingerprint === fingerprint;
  return { files, sources, unreadable, fingerprint, trusted, folderTrusted: trusted };
}

// Confías en la carpeta y en la configuración que trae tal como la has visto: si cambia después, no vale y se te vuelve
// a preguntar. Sin configuración, se apunta igual (con la huella vacía): es confiar en la carpeta
export function trustProject(root: string, seen: ProjectTrust = projectTrust(root)): ProjectTrust {
  const store = readStore();
  store[key(root)] = { fingerprint: seen.fingerprint ?? "", date: new Date().toISOString() };
  ensureHomeDir();
  writeFileAtomic(TRUST_PATH, JSON.stringify(store, null, 2), { mode: 0o600 });
  return { ...seen, trusted: true, folderTrusted: true };
}

export function untrustProject(root: string): boolean {
  const store = readStore();
  if (!store[key(root)]) {
    return false;
  }
  delete store[key(root)];
  ensureHomeDir();
  writeFileAtomic(TRUST_PATH, JSON.stringify(store, null, 2), { mode: 0o600 });
  return true;
}

// Ficheros de un agente o comando que están dentro del proyecto (los tuyos de ~/.vipcode no cuentan, tampoco si abres
// vipcode en tu carpeta personal)
export function isProjectFile(root: string, file: string | undefined): boolean {
  if (!file || realInside(file, HOME_DIR)) {
    return false;
  }
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}
