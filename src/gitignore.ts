// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Las reglas de los .gitignore, sin ejecutar git ni convertir sus patrones en expresiones regulares: el fichero lo trae el
// proyecto, y un patrón como *a*a*a*a*b convertido en una dejaría vipcode colgado. Aquí cada comparación tarda, como mucho,
// lo que mide el texto por lo que mide el patrón

export interface IgnoreRule {
  // «!algo»: vuelve a incluir lo que otra regla ignoraba
  negated: boolean;
  // Acaba en /: solo carpetas
  dirOnly: boolean;
  // El patrón por trozos (entre barras); «**» vale por cualquier número de carpetas
  segments: string[];
}

// Un .gitignore más grande que esto no se mira
export const MAX_IGNORE_BYTES = 64 * 1024;
const MAX_RULES = 500;
const MAX_PATTERN = 200;

// Lo que queda por gastar comparando, en caracteres mirados. Cada comparación es corta, pero cientos de reglas por cientos de
// ficheros de nombre largo suman minutos. Al acabarse, nada encaja: quien llama tiene que mirarlo (spent) y no fiarse
export interface IgnoreBudget {
  steps: number;
}
export const spent = (budget: IgnoreBudget) => budget.steps <= 0;
// Lo que cuesta empezar una comparación, aunque no haya comodines
const STEP_COST = 20;

export function parseIgnore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trimEnd();
    if (line === "" || line.startsWith("#") || line.length > MAX_PATTERN) {
      continue;
    }
    const negated = line.startsWith("!");
    if (negated) {
      line = line.slice(1);
    }
    const dirOnly = line.endsWith("/");
    const clean = line.replace(/^\/+/, "").replace(/\/+$/, "");
    if (clean === "") {
      continue;
    }
    const segments = clean.split("/");
    // Sin barras (salvo la del final) vale en cualquier carpeta; con ellas, desde la del .gitignore
    if (segments.length === 1 && !line.startsWith("/")) {
      segments.unshift("**");
    }
    rules.push({ negated, dirOnly, segments });
    if (rules.length >= MAX_RULES) {
      break;
    }
  }
  return rules;
}

// Si el carácter encaja con lo que hay en pattern[at]; devuelve dónde sigue el patrón, o -1 si no encaja
function matchChar(pattern: string, at: number, char: string): number {
  if (pattern[at] === "?") {
    return at + 1;
  }
  if (pattern[at] === "\\" && at + 1 < pattern.length) {
    return pattern[at + 1] === char ? at + 2 : -1;
  }
  if (pattern[at] === "[") {
    const end = pattern.indexOf("]", at + 2);
    if (end > 0) {
      let i = at + 1;
      const not = pattern[i] === "!" || pattern[i] === "^";
      if (not) {
        i++;
      }
      let found = false;
      for (; i < end; i++) {
        if (pattern[i + 1] === "-" && i + 2 < end) {
          found ||= char >= pattern[i] && char <= pattern[i + 2];
          i += 2;
        } else {
          found ||= char === pattern[i];
        }
      }
      return found !== not ? end + 1 : -1;
    }
  }
  return pattern[at] === char ? at + 1 : -1;
}

// Un nombre contra un trozo del patrón. Al fallar solo se vuelve al último «*», así que no se dispara nunca
function matchSegment(pattern: string, name: string, budget: IgnoreBudget): boolean {
  budget.steps -= STEP_COST;
  if (!/[*?[\\]/.test(pattern)) {
    return pattern === name;
  }
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    // Un grupo ([a-z]) se recorre entero
    budget.steps -= pattern[p] === "[" ? pattern.length : 1;
    if (spent(budget)) {
      return false;
    }
    if (pattern[p] === "*") {
      star = ++p;
      mark = n;
      continue;
    }
    const next = p < pattern.length ? matchChar(pattern, p, name[n]) : -1;
    if (next >= 0) {
      p = next;
      n++;
    } else if (star >= 0) {
      p = star;
      n = ++mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === "*") {
    p++;
  }
  return p === pattern.length;
}

// Lo mismo con la ruta entera, donde el comodín es «**»
function matchPath(segments: string[], parts: string[], budget: IgnoreBudget): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < parts.length) {
    if (segments[p] === "**") {
      star = ++p;
      mark = n;
      // «carpeta/**» es todo lo que hay dentro
      if (p === segments.length) {
        return true;
      }
    } else if (p < segments.length && matchSegment(segments[p], parts[n], budget)) {
      p++;
      n++;
    } else if (star >= 0) {
      p = star;
      n = ++mark;
    } else {
      return false;
    }
  }
  return p === segments.length;
}

// Qué dicen las reglas de una ruta (relativa a la carpeta de su .gitignore): true si la ignoran, false si la incluyen
// expresamente y null si no dicen nada. Manda la última que encaja
export function ruleFor(rules: IgnoreRule[], relPath: string, isDir: boolean, budget: IgnoreBudget = { steps: Number.POSITIVE_INFINITY }): boolean | null {
  const parts = relPath.split("/");
  for (let i = rules.length - 1; i >= 0 && !spent(budget); i--) {
    const rule = rules[i];
    if ((!rule.dirOnly || isDir) && matchPath(rule.segments, parts, budget)) {
      return !rule.negated;
    }
  }
  return null;
}

// Con los .gitignore de varias carpetas («» es la raíz), si se ignora un fichero. Lo de dentro de una carpeta ignorada
// también se ignora, y manda el .gitignore más cercano
export class IgnoreTree {
  private rules = new Map<string, IgnoreRule[]>();
  private dirs = new Map<string, boolean>();

  constructor(private budget: IgnoreBudget = { steps: Number.POSITIVE_INFINITY }) {}

  add(dir: string, text: string) {
    this.rules.set(dir, parseIgnore(text));
    this.dirs.clear();
  }

  ignores(relPath: string, isDir = false): boolean {
    const cached = isDir ? this.dirs.get(relPath) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    const slash = relPath.lastIndexOf("/");
    let result = slash > 0 && this.ignores(relPath.slice(0, slash), true);
    if (!result) {
      for (let dir = slash > 0 ? relPath.slice(0, slash) : ""; ; dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")))) {
        const rules = this.rules.get(dir);
        const said = rules ? ruleFor(rules, dir === "" ? relPath : relPath.slice(dir.length + 1), isDir, this.budget) : null;
        if (said !== null) {
          result = said;
          break;
        }
        if (dir === "") {
          break;
        }
      }
    }
    if (isDir) {
      this.dirs.set(relPath, result);
    }
    return result;
  }
}
