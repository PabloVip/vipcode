// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { debugLog } from "./debug.js";
import { parseFrontmatter } from "./frontmatter.js";
import { t } from "./i18n.js";
import { HOME_DIR, TRUST_PATH, ensureHomeDir, isDataDir, isInside, realInside, writeFileAtomic } from "./paths.js";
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
  // true si además has dicho que te fías de su git, que puede ejecutar programas: solo con «vipcode trust». Al abrir la carpeta se te
  // pregunta por su configuración de vipcode, y decir que sí a eso no es decir que sí a lo demás. Se pierde con distrustGit
  gitTrusted: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Qué pasa con los de «unreadable»
export function unreadableReason(trust: ProjectTrust): string {
  return t`No uso la configuración de vipcode que trae esta carpeta: ${trust.unreadable.join(t(" y "))} no se puede leer, no es un fichero normal o pasa de 1 MB`;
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

interface TrustEntry {
  fingerprint: string;
  date: string;
  git?: boolean;
}

function readStore(): Record<string, TrustEntry> {
  try {
    const data = JSON.parse(fs.readFileSync(TRUST_PATH, "utf8"));
    return isObject(data) ? (data as Record<string, TrustEntry>) : {};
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
    return { files, sources, unreadable, fingerprint: null, trusted: false, folderTrusted: false, gitTrusted: false };
  }
  const entry = readStore()[key(root)];
  const git = entry?.git === true && !withdrawn.has(stamp(key(root), entry));
  if (files.length === 0) {
    // Si ya no trae configuración, la confianza que diste sigue valiendo: quitarla no la hace más peligrosa
    return { files, sources, unreadable, fingerprint: null, trusted: true, folderTrusted: entry !== undefined, gitTrusted: git };
  }
  const parts = sources.map((source) => `${source.file}\u0000${source.text}`);
  const fingerprint = crypto.createHash("sha256").update(parts.join("\u0000\u0000")).digest("hex");
  // Si la configuración ha cambiado desde que confiaste, tampoco vale para la carpeta hasta que vuelvas a confiar
  const trusted = entry?.fingerprint === fingerprint;
  return { files, sources, unreadable, fingerprint, trusted, folderTrusted: trusted, gitTrusted: trusted && git };
}

// Confías en la carpeta y en la configuración que trae tal como la has visto: si cambia después, no vale y se te vuelve
// a preguntar. Sin configuración, se apunta igual (con la huella vacía): es confiar en la carpeta
// «git»: si te fías también de su git. Si ya lo habías dicho, sigue valiendo
export function trustProject(root: string, seen: ProjectTrust = projectTrust(root), options: { git?: boolean } = {}): ProjectTrust {
  const store = readStore();
  const git = options.git === true || store[key(root)]?.git === true;
  store[key(root)] = { fingerprint: seen.fingerprint ?? "", date: new Date().toISOString(), ...(git ? { git } : {}) };
  ensureHomeDir();
  writeFileAtomic(TRUST_PATH, JSON.stringify(store, null, 2), { mode: 0o600 });
  return { ...seen, trusted: true, folderTrusted: true, gitTrusted: git };
}

// Una dentro de la otra: el git de una carpeta entra en los repositorios que tiene dentro y usa el de la que la contiene
export const related = (a: string, b: string) => isInside(a, b) || isInside(b, a);

// Las quitadas que no se han podido escribir: al menos no valen hasta que se cierre vipcode o las repitas
const withdrawn = new Set<string>();
const stamp = (dir: string, entry: TrustEntry) => `${entry.date} ${dir}`;

// Ha aparecido en estas carpetas algo que git ejecutaría y puede que no lo hayas puesto tú (sandbox-guard.ts): lo que dijiste del git de
// ellas, y de las que las contienen o están dentro, no vale hasta que lo repitas. Devuelve de cuáles, para decirlo
export function distrustGit(folders: string[]): string[] {
  const store = readStore();
  const found = Object.keys(store).filter((dir) => store[dir].git && !withdrawn.has(stamp(dir, store[dir])) && folders.some((folder) => related(dir, folder)));
  if (found.length === 0) {
    return [];
  }
  found.forEach((dir) => delete store[dir].git);
  try {
    writeFileAtomic(TRUST_PATH, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch (err) {
    debugLog("distrustGit", String(err));
    found.forEach((dir) => withdrawn.add(stamp(dir, store[dir])));
  }
  return found;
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
