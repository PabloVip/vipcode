// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type PermissionAction, type PermissionConfig, deepMerge } from "./config.js";
import { wildcardMatch } from "./match.js";
import { HOME_DIR, INSTALL_DIR } from "./paths.js";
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
  const writes = /[<>]\(|>/.test(command.replace(HARMLESS_REDIRECTS, " ")) || /--output\b|\r/.test(command);
  if (writes || /\$\(|`/.test(command) || RISKY_GIT.test(command) || hasBareParentheses(command)) {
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
function shellWords(text: string): string[] | null {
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

// git que ejecuta programas o lee ficheros de fuera aunque parezca de solo lectura: «git difftool -x orden» ejecuta
// la orden, y «git diff --no-index» lee cualquier fichero
const RISKY_GIT = /\b(difftool|mergetool)\b|--(no-index|ext-diff|extcmd|textconv|exec|upload-pack|receive-pack)\b/;
// Rutas que salen del proyecto: absolutas, ~, .., la carpeta personal
const OUTSIDE_PATH = /^(\/|~|\.\.([/\\]|$)|[a-z]:[/\\]|\\\\|\$home\b|\$\{home\}|%userprofile%|\$env:)/i;

// La configuración de git y sus hooks: lo que se escriba ahí se ejecuta después, cuando uses git
export function touchesGitInternals(kind: Permission, subject: string): boolean {
  const text = subject.replace(/\\/g, "/").toLowerCase();
  if (kind === "write") {
    return /^\.git(\/|$)/.test(text);
  }
  if (kind === "bash") {
    return /\.git\/(hooks|config|info\/attributes)\b/.test(text) || /\bgit\s+(-c\s+\S+\s+)*config\b/.test(text) || /core\.(hookspath|fsmonitor|sshcommand|pager|editor)/.test(text);
  }
  return false;
}

// Cambiar la configuración de vipcode del proyecto (vipcode.json o .vipcode/config.json) puede añadir hooks, que ejecutan
// comandos solos: el agente no la cambia sin preguntarte, ni con «sí a todo» ni con edit en allow. Aunque lo hiciera, no se
// usaría hasta que volvieras a confiar en la carpeta (trust.ts)
export function touchesVipcodeConfig(kind: Permission, subject: string): boolean {
  return kind === "write" && /^(\.\/)?(vipcode\.json|\.vipcode\/config\.json)$/i.test(subject.replace(/\\/g, "/"));
}

// Un repositorio cuya configuración local hace que git ejecute programas (filtros clean/smudge, textconv, diff
// externo, includes): ahí ni «git status» se aprueba solo. Git LFS se reconoce y no cuenta
export function riskyGitConfig(root: string): boolean {
  let gitDir = path.join(root, ".git");
  try {
    if (fs.statSync(gitDir).isFile()) {
      const pointer = /gitdir:\s*(.+)/.exec(fs.readFileSync(gitDir, "utf8"));
      if (!pointer) {
        return false;
      }
      gitDir = path.resolve(root, pointer[1].trim());
    }
    const lines = fs.readFileSync(path.join(gitDir, "config"), "utf8").split(/\r?\n/);
    return lines.some((line) => /^\s*\[\s*include(if)?\b/i.test(line) || (/^\s*(textconv|external|clean|smudge|process|fsmonitor)\s*=/i.test(line) && !/=\s*"?git-lfs\s/i.test(line)));
  } catch {
    return false;
  }
}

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

// Sugerencia de patrón para "siempre este comando": "npm test -- --watch" → "npm test*"
export function suggestPattern(command: string): string {
  const first = splitCommand(command)[0] || command.trim();
  const words = first.split(/\s+/);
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
): (request: PermissionRequest) => Promise<PermissionReply> {
  return async (request) => {
    const action = evaluate(getConfig(), request.kind, request.subject);
    if (action === "deny") {
      return { allow: false, feedback: "bloqueado por la configuración de permisos (deny)" };
    }
    if (request.kind === "bash" && touchesVipcode(request.subject)) {
      return prompt({ ...request, title: `${request.title} (toca la carpeta de vipcode)` });
    }
    if (touchesGitInternals(request.kind, request.subject)) {
      return prompt({ ...request, title: `${request.title} (toca la configuración de git: puede hacer que git ejecute programas)` });
    }
    if (touchesVipcodeConfig(request.kind, request.subject)) {
      return prompt({ ...request, title: `${request.title} (es la configuración de vipcode del proyecto: puede hacer que se ejecuten comandos)` });
    }
    if (request.force) {
      return prompt(request);
    }
    // Un comando que nombra un fichero con secretos no se aprueba solo: «git show HEAD:.env» lo enseñaría. «Sí a todo» sí vale
    if (request.kind === "bash" && mentionsSecret(request.subject) && !grants.allowsAll("bash") && evaluate(getConfig(), "secrets", "") !== "allow") {
      return prompt({ ...request, title: `${request.title} (nombra un fichero que puede guardar claves)` });
    }
    // Las reglas allow se piensan para la raíz del proyecto; en otra carpeta solo vale lo aprobado para esa carpeta
    if ((action === "allow" && !request.workdir) || grants.allows(request.kind, request.subject, request.workdir)) {
      return { allow: true };
    }
    return prompt(request);
  };
}
