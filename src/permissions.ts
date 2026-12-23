// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type PermissionAction, type PermissionConfig, deepMerge } from "./config.js";
import { msg, t } from "./i18n.js";
import { findGitFolder } from "./git-folder.js";
import { wildcardMatch } from "./match.js";
import { HOME_DIR, INSTALL_DIR, isInside, realInside } from "./paths.js";
import { readRegular } from "./readfile.js";
import { showLine } from "./sanitize.js";
import { mentionsSecret } from "./secrets.js";
import { splitArgs } from "./shell.js";

// Tipo de acción con riesgo; "web" y "none" no modifican nada, así que valen en modo plan
export type Permission = "none" | "write" | "bash" | "web" | "mcp" | "secrets";

export interface PermissionRequest {
  kind: Permission;
  title: string;
  // Preguntar siempre, aunque una regla allow o un «sí a todo» de la sesión lo permitan (solo deny lo para antes)
  force?: boolean;
  preview: string;
  // Lo que se compara con las reglas: el comando, la URL, la ruta o el nombre de la herramienta MCP
  subject: string;
  // Solo bash: la carpeta donde se ejecuta, si no es la raíz. Lo aprobado para la raíz no vale aquí: «npm test» en otra
  // carpeta ejecuta otro programa
  workdir?: string;
  // Solo write: el cambio entero, para quien pueda enseñarlo mejor que «preview» (un editor, con vipcode acp)
  change?: { file: string; before: string | null; after: string };
  // La llamada a la herramienta que lo pide (ToolEvent.uid)
  call?: number;
}

export interface PermissionReply {
  allow: boolean;
  // Si el usuario explica por qué no, se lo pasamos al modelo
  feedback?: string;
}

const STRICTNESS: Record<PermissionAction, number> = { allow: 0, ask: 1, deny: 2 };

function strictest(a: PermissionAction, b: PermissionAction): PermissionAction {
  if (STRICTNESS[b] > STRICTNESS[a]) {
    return b;
  }
  return a;
}

// Reglas tipo { "*": "ask", "git status*": "allow" }: gana el patrón más concreto (el más largo)
export function matchRules(
  rules: PermissionAction | Record<string, PermissionAction> | undefined,
  subject: string,
  fallback: PermissionAction,
): PermissionAction {
  if (!rules) {
    return fallback;
  }
  if (typeof rules === "string") {
    return rules;
  }
  let best: { length: number; action: PermissionAction } | null = null;
  for (const [pattern, action] of Object.entries(rules)) {
    if (wildcardMatch(pattern, subject) && (!best || pattern.length >= best.length)) {
      best = { length: pattern.length, action };
    }
  }
  if (best) {
    return best.action;
  }
  return fallback;
}

// Parte "a && b | c; d" en comandos sueltos para que "git status && rm -rf x" no pase como "git status"
// Redirecciones que no escriben ficheros (2>&1, >/dev/null): no cuentan como separadores ni como escritura
const HARMLESS_REDIRECTS = /\d*>&\d+|&>\s*\/dev\/null|\d*>>?\s*\/dev\/null/g;

export function splitCommand(command: string): string[] {
  // Un & suelto (segundo plano) también separa: «ls & rm -rf ~» son dos comandos
  return command
    .replace(HARMLESS_REDIRECTS, " ")
    .split(/&&|\|\||;|\||\n|&/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

// Lo que se pregunta siempre, aunque una regla o un «sí siempre» de la sesión permita ese comando: sustituciones
// ($(…), `…`), escribir en ficheros (> o --output) y retornos de carro que pueden disfrazarlo. Si no, «ls > ~/.zshrc»
// pasaría por «ls*», o «echo x > fichero» por un «sí siempre» a echo
export function alwaysAsk(command: string): boolean {
  // Las opciones, también como le llegarán al programa: «--out""put» y «--out\put» son --output
  const forms = [command, command.replace(/["'\\^\u2018-\u201f]/g, "")];
  const writes = /[<>]\(|>/.test(command.replace(HARMLESS_REDIRECTS, " ")) || forms.some((form) => /--output\b|\r/.test(form));
  // La ayuda de git se abre con el programa, o en la dirección, que diga el repositorio
  const help = forms.some((form) => /\bgit\b.*\s--help\b/i.test(form));
  if (writes || help || /\$\(|`/.test(command) || forms.some((form) => RISKY_GIT.test(form)) || hasBareParentheses(command)) {
    return true;
  }
  // Los que se aprueban solos (git status/diff/log/show, ls) no pueden mirar fuera del proyecto: «git diff /dev/null
  // ~/.ssh/id_rsa» enseña la clave (git compara ficheros sueltos si uno está fuera del repositorio)
  return splitCommand(command).some((part) => {
    const first = splitArgs(part)[0];
    return (first === "git" || first === "ls") && reachesOutside(part);
  });
}

// ¿Hay paréntesis fuera de las comillas? PowerShell ejecuta lo que llevan dentro: «ls (Remove-Item x)». Se mira de todas las
// formas en las que se puede entender un comando, porque las shells no leen igual las comillas: para PowerShell una comilla
// tipográfica cierra como una normal y \" no es ningún escape
function hasBareParentheses(command: string): boolean {
  const curly = command.replace(/[\u201c\u201d\u201e]/g, '"').replace(/[\u2018\u2019\u201a\u201b]/g, "'");
  return [command, curly].some((text) => [true, false].some((escapes) => outsideQuotes(text, escapes).includes("(") || outsideQuotes(text, escapes).includes(")")));
}

function outsideQuotes(text: string, escapes: boolean): string {
  let result = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const letter = text[i];
    if (quote) {
      if (letter === quote) {
        quote = "";
      }
    } else if (escapes && letter === "\\") {
      i++;
    } else if (letter === '"' || letter === "'") {
      quote = letter;
    } else {
      result += letter;
    }
  }
  return result;
}

// Las palabras de un comando tal como le llegarán al programa, sin comillas, o null si lleva algo que la shell puede convertir
// en otra cosa: variables, llaves, corchetes… Es una lista de lo que se deja pasar, no de lo que se prohíbe, porque «."."/x» o
// «.{.,}/x» son «../x» y hay demasiadas formas de escribirlo
export function shellWords(text: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const letter = text[i];
    if (quote === "'") {
      if (letter === "'") {
        quote = "";
      } else {
        word += letter;
      }
    } else if (quote === '"') {
      if (letter === '"') {
        quote = "";
      } else if (letter === "$" || letter === "`") {
        return null;
      } else {
        word += letter;
      }
    } else if (letter === "'" || letter === '"') {
      quote = letter;
      started = true;
    } else if (/\s/.test(letter)) {
      if (started) {
        words.push(word);
      }
      word = "";
      started = false;
    } else if (letter === "{" && /[@^]$/.test(word)) {
      // Revisiones de git: stash@{0}, HEAD^{tree}
      const end = text.indexOf("}", i);
      if (end < 0 || /[,.$`]/.test(text.slice(i, end))) {
        return null;
      }
      word += text.slice(i, end + 1);
      i = end;
    } else if (/[$`(){}[\]<>\u2018-\u201f]/.test(letter)) {
      return null;
    } else {
      word += letter;
      started = true;
    }
  }
  if (quote) {
    return null;
  }
  if (started) {
    words.push(word);
  }
  return words;
}

// ¿Puede llevar fuera del proyecto? La barra \ es un separador en Windows y un escape en bash: «..\x» y «.\./x» son «../x»
function leavesProject(word: string): boolean {
  return [word.replace(/\\/g, "/"), word.replace(/\\/g, "")].some((form) => {
    const value = form.slice(form.indexOf("=") + 1);
    return (
      // «git diff -O/ruta»: la ruta va pegada a la opción
      OUTSIDE_PATH.test(form.replace(/^-\w*?O/, "")) ||
      OUTSIDE_PATH.test(form) ||
      OUTSIDE_PATH.test(value) ||
      // Un «..» como parte de una ruta (main..feature es otra cosa)
      /\.\.\/|(^|[/=:])\.\.$/.test(form) ||
      /^[a-z]:\.\./i.test(form) ||
      // Comodines que encajan con «..»: «.?/x»
      /(^|\/)\.[^/]*[*?]/.test(form) ||
      // Variables de cmd (%h%n% en un --format es otra cosa)
      (!/^--(format|pretty|date)\b/.test(form) && /%[a-z_][a-z0-9_]+%/i.test(form))
    );
  });
}

function reachesOutside(part: string): boolean {
  const words = shellWords(part);
  return words === null || words.slice(1).some(leavesProject);
}

// Lo mismo mirando el disco, para lo que se aprueba solo: ¿pasa por un enlace que lleva fuera? «ls enlace/x» enseña lo que hay al
// otro lado. En un repositorio git no los sigue; fuera de uno, «git diff» compara ficheros sueltos, y se pregunta siempre
export function linksOutside(command: string, root: string): boolean {
  const outside = (file: string | null) => file === null || (fs.existsSync(file) && !realInside(file, root));
  return splitCommand(command).some((part) => {
    const [program, ...words] = shellWords(part) || [];
    if (program !== "git" && program !== "ls") {
      return false;
    }
    if (program === "git" && words[0] === "diff" && !findGitFolder(root)) {
      return true;
    }
    // Con -L, ls sigue los enlaces que se encuentra
    if (program === "ls" && words.some((word) => /^(-\w*L|--deref)/.test(word.replace(/\\/g, "")))) {
      return true;
    }
    // Un comodín puede sacar un fichero que se llame como una opción: con uno «--output=x», «git diff *» escribe en x
    if (words.some((word) => optionFiles(root, word))) {
      return true;
    }
    return words
      .flatMap((word) => [word, word.replace(/\\/g, ""), word.slice(word.indexOf("=") + 1), word.replace(/^-\w*?O/, "")])
      .some((word) => (program === "ls" ? expand(root, word) : [path.join(root, word)]).some(outside));
  });
}

// ¿Puede salir de esta palabra el nombre de algo del proyecto que empiece por un guion?
function optionFiles(root: string, word: string): boolean {
  const first = word.split(process.platform === "win32" ? /[\\/]/ : "/")[0];
  return /^[-*?[]/.test(first) && /[*?[]/.test(first) && names(root).some((name) => name.startsWith("-") && wildcardMatch(first.replace(/\[[^\]]*\]?|\?/g, "*"), name));
}

// Las rutas que pueden salir de una palabra con comodines (null: no se sabe, o son demasiadas)
function expand(root: string, word: string): (string | null)[] {
  let found = [root];
  let looked = 0;
  for (const part of word.split(process.platform === "win32" ? /[\\/]/ : "/")) {
    // «**» entra en las subcarpetas, según la shell
    if (part.includes("**")) {
      return [null];
    }
    if (!/[*?]/.test(part)) {
      found = found.map((dir) => path.join(dir, part));
      continue;
    }
    const next: string[] = [];
    for (const dir of found) {
      const inside = names(dir);
      looked += inside.length + 1;
      if (looked > 20000) {
        return [null];
      }
      next.push(...inside.filter((name) => wildcardMatch(part.replace(/\?/g, "*"), name)).map((name) => path.join(dir, name)));
    }
    if (next.length > 2000) {
      return [null];
    }
    found = next;
  }
  return found;
}

function names(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

// git que ejecuta programas o lee ficheros de fuera aunque parezca de solo lectura: «git difftool -x orden» ejecuta
// la orden, «git diff --no-index» lee cualquier fichero, --remerge-diff y --diff-merges usan los programas de mezclar del
// repositorio y --submodule entra en los submódulos, también en los que ya no están en el índice (git-risk.ts no los ve)
const RISKY_GIT = /\b(difftool|mergetool)\b|--(no-index|ext-diff|extcmd|textconv|exec|upload-pack|receive-pack|remerge-diff|diff-merges)\b|--submodule(?!=short\b)/;
// Rutas que salen del proyecto: absolutas, ~, .., la carpeta personal
const OUTSIDE_PATH = /^(\/|~|\.\.([/\\]|$)|[a-z]:[/\\]|\\\\|\$home\b|\$\{home\}|%userprofile%|\$env:)/i;

// La configuración de git y sus hooks: lo que se escriba ahí se ejecuta después, cuando uses git. Con «root» se mira
// también el disco (repositorios anidados, enlaces, core.hooksPath); «workdir» es la carpeta donde se ejecuta el comando
export function touchesGitInternals(kind: Permission, subject: string, root?: string, workdir?: string): boolean {
  if (kind === "write") {
    return gitInternalPath(subject, root, { writing: true });
  }
  if (kind === "bash") {
    return gitCommandRisk(subject, root, workdir);
  }
  return false;
}

// Cambiar la configuración de vipcode del proyecto (vipcode.json o .vipcode/config.json) puede añadir hooks, que ejecutan
// comandos solos: el agente no la cambia sin preguntarte, ni con «sí a todo» ni con edit en allow. Aunque lo hiciera, no se
// usaría hasta que volvieras a confiar en la carpeta (trust.ts)
export function touchesVipcodeConfig(kind: Permission, subject: string): boolean {
  const file = subject.replace(/\\/g, "/").split("/").map(cleanSegment).join("/");
  return kind === "write" && /^(\.\/)?(vipcode\.json|\.vipcode\/config\.json)$/.test(file);
}

// Lo que hace que git ejecute programas sin que se lo pidas: la carpeta .git (o el fichero .git que apunta a otra, en
// submódulos y worktrees), .gitmodules y las carpetas de hooks que se suelen poner en core.hooksPath (husky y otros)
const GIT_NAMES = [".git", ".gitmodules", ".husky", ".githooks"];
// Caracteres invisibles que el sistema de ficheros de los Mac antiguos (HFS+) ignora: «.g\u200cit» es .git
const IGNORABLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

// Un trozo de ruta como lo entiende el sistema: sin distinguir mayúsculas (macOS y Windows) ni las letras que macOS da por
// iguales («vipcode.jſon» abre vipcode.json), sin los puntos y espacios del final ni los flujos de NTFS (para Windows «.git.»
// y «.git::$INDEX_ALLOCATION» son .git) y con los nombres cortos de Windows («GIT~1» es .git)
function cleanSegment(segment: string): string {
  let text = segment.normalize("NFKC").toLowerCase().replace(IGNORABLE, "");
  if (text === "." || text === "..") {
    return text;
  }
  text = text.replace(/:.*$/, "").replace(/[. ]+$/, "");
  const short = /^([^.~]{1,6})~\d+$/.exec(text);
  if (short) {
    return GIT_NAMES.find((name) => name.slice(1).startsWith(short[1])) || text;
  }
  return text;
}

// ¿Un comodín («.g?t», «.gi[t]», «.g*») que puede ser uno de esos nombres? Un «*» solo no cuenta: sería cualquier comando
function globReachesGit(segment: string): boolean {
  if (!/[*?[]/.test(segment) || /^\*+$/.test(segment)) {
    return false;
  }
  const pattern = segment.replace(/\[[^\]]*\]?/g, "?");
  return GIT_NAMES.some((name) => globMatches(pattern, name));
}

// ¿Encaja «name» con un comodín de la shell? Letra a letra y sin expresiones regulares: uno muy largo daría error o no acabaría
function globMatches(pattern: string, name: string): boolean {
  // reached[i]: lo que va de comodín vale para las i primeras letras
  let reached = Array.from({ length: name.length + 1 }, (_, i) => i === 0);
  for (const letter of pattern) {
    const before = reached;
    let some = false;
    reached = before.map((here, i) => {
      some ||= here;
      return letter === "*" ? some : i > 0 && before[i - 1] && (letter === "?" || letter === name[i - 1]);
    });
  }
  return reached[name.length];
}

// ¿La ruta pasa por alguno de esos nombres? (con / o con \, «./», «..» o mayúsculas, da igual)
function namesGitPath(file: string, globs = false): boolean {
  return file
    .replace(/\\/g, "/")
    .split("/")
    .some((segment) => GIT_NAMES.includes(cleanSegment(segment)) || (globs && globReachesGit(segment.toLowerCase())));
}

// Ruta real siguiendo los enlaces simbólicos, aunque el final todavía no exista
export function realPath(file: string): string {
  const missing: string[] = [];
  let current = file;
  for (let i = 0; i < 100; i++) {
    try {
      return path.join(fs.realpathSync.native(current), ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
  return file;
}

function statOf(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

// La carpeta interna de un repositorio, aunque no se llame .git: un repositorio «desnudo» metido en el proyecto o la
// carpeta a la que apunta un fichero .git («gitdir: …»). Git la reconoce por su HEAD y sus objects, refs o config.
// «adding» es lo que se va a crear en ella: si un fichero nuevo la completa, también cuenta
function looksLikeGitDir(dir: string, adding?: string): boolean {
  const has = (name: string, folder: boolean) => {
    if (adding === name.toLowerCase()) {
      return true;
    }
    const stat = statOf(path.join(dir, name));
    return stat !== null && (folder ? stat.isDirectory() : stat.isFile());
  };
  return has("HEAD", false) && (has("config", false) || has("objects", true) || has("refs", true) || has("commondir", false));
}

// Carpetas de hooks de un repositorio (core.hooksPath en su configuración o en la tuya; relativa, es desde el repositorio)
export function hooksPaths(repo: string, gitEntry: string): string[] {
  let gitDir = gitEntry;
  const configs: string[] = [];
  try {
    if (fs.statSync(gitEntry).isFile()) {
      const pointer = /gitdir:\s*(.+)/.exec(fs.readFileSync(gitEntry, "utf8"));
      gitDir = pointer ? path.resolve(repo, pointer[1].trim()) : "";
    }
    if (gitDir) {
      configs.push(path.join(gitDir, "config"), path.join(gitDir, "config.worktree"));
      const common = (readRegular(path.join(gitDir, "commondir")) || "").trim();
      if (common) {
        configs.push(path.join(path.resolve(gitDir, common), "config"));
      }
    }
  } catch {
    // no se puede leer: no hay hooksPath que mirar
  }
  const home = os.homedir();
  configs.push(path.join(home, ".gitconfig"), path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "git", "config"));
  const found: string[] = [];
  for (const config of configs) {
    let section = "";
    // Sin tope: si no se leyera por ser grande, no se reconocerían los hooks que pone
    const text = readRegular(config, Number.POSITIVE_INFINITY) || "";
    for (const line of text.split(/\r?\n/)) {
      const header = /^\s*\[\s*([^\]\s"]+)/.exec(line);
      if (header) {
        section = header[1].toLowerCase();
        continue;
      }
      const value = /^\s*hookspath\s*=\s*"?([^"#;]*)"?/i.exec(line);
      if (section === "core" && value && value[1].trim() !== "") {
        const hooks = value[1].trim().replace(/^~(?=[/\\]|$)/, home);
        found.push(path.resolve(repo, hooks));
      }
    }
  }
  return found;
}

// ¿Escribir en esta ruta (relativa al proyecto, o una palabra de un comando) puede hacer que git ejecute programas después?
// Con «root» se mira además el disco: enlaces simbólicos, core.hooksPath y carpetas internas de git con otro nombre
export function gitInternalPath(subject: string, root?: string, options: { writing?: boolean; cwd?: string; globs?: boolean } = {}): boolean {
  if (namesGitPath(subject, options.globs)) {
    return true;
  }
  if (!root) {
    return false;
  }
  const base = path.resolve(root, options.cwd || ".");
  const file = path.resolve(base, process.platform === "win32" ? subject : subject.replace(/\\/g, "/"));
  const realRoot = realPath(root);
  const real = realPath(file);
  const inside = isInside(file, root) || isInside(real, realRoot);
  // Un enlace simbólico del proyecto que lleva a .git
  if (inside && namesGitPath(path.relative(realRoot, real))) {
    return true;
  }
  // Los hooks de cada repositorio que la contiene (también uno anidado o el de una carpeta superior)
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    const entry = path.join(dir, ".git");
    if (statOf(entry) && hooksPaths(dir, entry).some((hooks) => isInside(real, realPath(hooks)))) {
      return true;
    }
    if (path.dirname(dir) === dir) {
      break;
    }
  }
  if (!inside || !isInside(real, realRoot)) {
    return false;
  }
  // Una carpeta interna de git dentro del proyecto, aunque se llame de otra forma (o la propia ruta, si es una carpeta)
  let child = "";
  for (let dir = real; isInside(dir, realRoot); dir = path.dirname(dir)) {
    if (dir !== real || statOf(real)?.isDirectory()) {
      if (looksLikeGitDir(dir, options.writing ? child.toLowerCase() : undefined)) {
        return true;
      }
    }
    child = path.basename(dir);
    if (path.dirname(dir) === dir) {
      break;
    }
  }
  return false;
}

// ¿Llega git, detrás de sus opciones, a «config» o a una opción que cambia la configuración? Palabra a palabra: con una expresión
// regular, un comando con muchas opciones seguidas dejaría vipcode colgado
function setsGitConfig(raw: string): boolean {
  const words = raw.split(/\s+/);
  // Las que pueden ser una opción o el subcomando de un git
  const open = new Set<number>();
  return words.some((word, i) => {
    if (open.has(i)) {
      if (/^(config|-c|--config-env)\b/.test(word)) {
        return true;
      }
      if (/^--?[\w-]+(=.*)?$/.test(word)) {
        open.add(i + 1);
      }
      // Llevan el valor detrás, separado
      if (/^(-C|--git-dir|--work-tree|--namespace|--attr-source)$/.test(word)) {
        open.add(i + 2);
      }
    }
    if (/\bgit(\.exe)?$/i.test(word)) {
      open.add(i + 1);
    }
    return false;
  });
}

// Variables de entorno con las que git usa otra configuración, otra carpeta interna u otros programas
const GIT_ENV = /\bgit_(dir|work_tree|common_dir|index_file|object_directory|config\w*|exec_path|ssh\w*|editor|sequence_editor|pager|external_diff|askpass|proxy_command|template_dir)\b/;

// ¿El comando toca la configuración de git, sus hooks o su carpeta interna? Se mira cada palabra como una ruta, sin
// comillas ni escapes (las shells las quitan: «.g''it» y «.g\it» son .git) y con las llaves como comodines
export function gitCommandRisk(command: string, root?: string, workdir?: string): boolean {
  // Las opciones de git distinguen mayúsculas (-C es «en esta carpeta», -c cambia la configuración); el programa no en Windows
  const raw = command.replace(IGNORABLE, "");
  // Sin comillas, y con la \ como escape de bash o como separador de Windows
  const bare = raw.replace(/["']/g, "");
  if (setsGitConfig(bare) || setsGitConfig(bare.replace(/\\/g, ""))) {
    return true;
  }
  const text = raw.toLowerCase();
  if (/core\.(hookspath|fsmonitor|sshcommand|pager|editor|gitproxy|askpass)/.test(text) || GIT_ENV.test(text)) {
    return true;
  }
  if (workdir && gitInternalPath(workdir, root)) {
    return true;
  }
  let clean = text.replace(/['"`^]/g, "").replace(/\$\{[^}]*\}|\$\w+/g, "*");
  // {a,b} se expande a varias palabras: lo tratamos como un comodín
  for (let i = 0; i < 5 && /\{[^{}]*\}/.test(clean); i++) {
    clean = clean.replace(/\{[^{}]*\}/g, "*");
  }
  const words = [...new Set(clean.split(/[\s=:;&|<>(),]+/))].filter((word) => word !== "");
  // La barra \ es un separador en Windows y un escape en bash: se mira de las dos formas
  return words.some((word) => [word, word.replace(/\\/g, "")].some((form) => gitInternalPath(form, root, { cwd: workdir, globs: true })));
}

// Lo que se contesta cuando no hay a quién preguntar: con «vipcode run» y con un programa que use vipcode por dentro
export const NOBODY_RUN = msg("no hay nadie para aprobarlo (usa --yolo o ajusta los permisos)");
export const NOBODY = msg("no hay nadie para aprobarlo (usa --yolo)");

export function evaluate(config: PermissionConfig, kind: Permission, subject: string): PermissionAction {
  if (kind === "none") {
    return "allow";
  }
  if (kind === "write") {
    return config.edit || "ask";
  }
  if (kind === "web") {
    return config.webfetch || "ask";
  }
  if (kind === "secrets") {
    return config.secrets || "ask";
  }
  if (kind === "mcp") {
    return matchRules(config.mcp, subject, "ask");
  }
  const parts = splitCommand(subject);
  let result: PermissionAction = "allow";
  if (parts.length === 0) {
    result = matchRules(config.bash, subject, "ask");
  }
  for (const part of parts) {
    result = strictest(result, matchRules(config.bash, part, "ask"));
  }
  if (alwaysAsk(subject)) {
    result = strictest(result, "ask");
  }
  return result;
}

// Mezcla los permisos generales con los de un agente concreto
export function permissionsFor(base: PermissionConfig, override?: PermissionConfig): PermissionConfig {
  if (!override) {
    return base;
  }
  return deepMerge(base, override);
}

// Sugerencia de patrón para "siempre este comando": "npm test -- --watch" → "npm test*". Vacía si no se puede ofrecer: con
// caracteres que no se ven o que mueven el cursor (podrían borrar la pregunta y pintar otra), o con un comodín, que valdría
// para mucho más de lo que parece
export function suggestPattern(command: string): string {
  const first = splitCommand(command)[0] || command.trim();
  const words = first.split(/\s+/);
  const start = words.slice(0, 2).join(" ");
  if (showLine(start) !== start || /[*?]/.test(start)) {
    return "";
  }
  const twoWords = ["npm", "pnpm", "yarn", "bun", "git", "cargo", "go", "pip", "pip3", "python", "python3", "node", "npx", "docker", "make", "uv", "poetry", "deno", "composer", "php", "dotnet", "mvn", "gradle", "./gradlew", "bundle", "rails", "rake", "pytest", "php artisan"];
  if (words.length >= 2 && twoWords.includes(words[0])) {
    return `${words[0]} ${words[1]}*`;
  }
  return `${words[0]}*`;
}

// Permisos concedidos durante la sesión ("sí a todo", "siempre este comando")
export class SessionGrants {
  private kinds = new Set<Permission>();
  private patterns: { kind: Permission; pattern: string; workdir?: string }[] = [];

  allowKind(kind: Permission) {
    this.kinds.add(kind);
  }

  // «Sí a todo» para este tipo de acción
  allowsAll(kind: Permission): boolean {
    return this.kinds.has(kind);
  }

  allowPattern(kind: Permission, pattern: string, workdir?: string) {
    this.patterns.push({ kind, pattern, workdir });
  }

  allows(kind: Permission, subject: string, workdir?: string): boolean {
    if (this.kinds.has(kind)) {
      return true;
    }
    const patterns = this.patterns.filter((entry) => entry.kind === kind && entry.workdir === workdir).map((entry) => entry.pattern);
    if (patterns.length === 0) {
      return false;
    }
    if (kind === "bash") {
      // «Sí siempre a este comando» no cubre que escriba en ficheros ni que lleve sustituciones
      if (alwaysAsk(subject)) {
        return false;
      }
      const parts = splitCommand(subject);
      return parts.length > 0 && parts.every((part) => patterns.some((pattern) => wildcardMatch(pattern, part)));
    }
    return patterns.some((pattern) => wildcardMatch(pattern, subject));
  }
}

// Decide si una acción se permite sola, se bloquea o hay que preguntar
// Un comando que nombra la carpeta de datos de vipcode o su instalación (para leer tus claves, cambiar la
// configuración o tocar su propio código) se pregunta siempre: no vale ninguna regla allow ni «sí a todo»
export function touchesVipcode(command: string): boolean {
  // Sin distinguir mayúsculas (macOS y Windows no las distinguen) ni / de \ (en Windows valen las dos)
  const normalize = (text: string) => text.replace(/\\/g, "/").toLowerCase();
  const home = os.homedir();
  const names = [HOME_DIR, INSTALL_DIR, "node_modules/vipcode"];
  if (normalize(HOME_DIR).startsWith(normalize(home + path.sep))) {
    const inHome = HOME_DIR.slice(home.length + 1);
    for (const prefix of ["~", "$HOME", "${HOME}", "%USERPROFILE%", "$env:USERPROFILE", "${env:USERPROFILE}"]) {
      names.push(`${prefix}/${inHome}`);
    }
  }
  const text = normalize(command);
  // También dando un rodeo: «cat ../../.vipcode/auth.json», «cd ~ && cat .vipcode/auth.json»
  const folder = normalize(path.basename(HOME_DIR)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`(^|[\\s"'=/:])${folder}([\\s"'/]|$)`).test(text) && /\.\.\/|~|\$|%|\bcd\b/.test(text)) {
    return true;
  }
  return names.some((name) => {
    const clean = normalize(name);
    // C:\Users\… también se escribe /c/Users/… en el bash de Git para Windows
    const msys = /^[a-z]:\//.test(clean) ? `/${clean[0]}${clean.slice(2)}` : null;
    return text.includes(clean) || (msys !== null && text.includes(msys));
  });
}

export function createAsker(
  getConfig: () => PermissionConfig,
  grants: SessionGrants,
  prompt: (request: PermissionRequest) => Promise<PermissionReply>,
  // La carpeta del proyecto: con ella se reconocen también los repositorios anidados y las carpetas de hooks
  root?: string,
): (request: PermissionRequest) => Promise<PermissionReply> {
  return async (request) => {
    const action = evaluate(getConfig(), request.kind, request.subject);
    if (action === "deny") {
      return { allow: false, feedback: t("bloqueado por la configuración de permisos (deny)") };
    }
    if (request.kind === "bash" && touchesVipcode(request.subject)) {
      return prompt({ ...request, title: t`${request.title} (toca la carpeta de vipcode)` });
    }
    // Ni las reglas allow, ni «sí siempre», ni /yolo: solo deny lo para antes
    if (touchesGitInternals(request.kind, request.subject, root, request.workdir)) {
      return prompt({ ...request, title: t`${request.title} (toca la configuración de git: puede hacer que git ejecute programas)` });
    }
    if (touchesVipcodeConfig(request.kind, request.subject)) {
      return prompt({ ...request, title: t`${request.title} (es la configuración de vipcode del proyecto: puede hacer que se ejecuten comandos)` });
    }
    if (request.force) {
      return prompt(request);
    }
    // Un comando que nombra un fichero con secretos no se aprueba solo: «git show HEAD:.env» lo enseñaría. «Sí a todo» sí vale
    if (request.kind === "bash" && mentionsSecret(request.subject) && !grants.allowsAll("bash") && evaluate(getConfig(), "secrets", "") !== "allow") {
      return prompt({ ...request, title: t`${request.title} (nombra un fichero que puede guardar claves)` });
    }
    // Las reglas allow se piensan para la raíz del proyecto; en otra carpeta solo vale lo aprobado para esa carpeta
    if (grants.allows(request.kind, request.subject, request.workdir)) {
      return { allow: true };
    }
    if (action === "allow" && !request.workdir) {
      if (request.kind === "bash" && root && linksOutside(request.subject, root)) {
        return prompt({ ...request, title: t`${request.title} (puede enseñar ficheros de fuera del proyecto)` });
      }
      return { allow: true };
    }
    return prompt(request);
  };
}
