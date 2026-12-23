// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { isText, t } from "./i18n.js";
import { isInside, protectedDirs } from "./paths.js";
import type { Permission, PermissionReply, PermissionRequest } from "./permissions.js";

// Lo común de todas las herramientas: qué es una herramienta, las rutas (que ninguna salga del proyecto) y los textos

export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  priority?: "high" | "medium" | "low";
}

export interface ToolContext {
  root: string;
  bashTimeoutMs: number;
  // Si los comandos van aislados («sandbox» de la configuración)
  sandbox?: unknown;
  signal?: AbortSignal;
  // Pide permiso (según la configuración puede contestar solo)
  ask: (request: PermissionRequest) => Promise<PermissionReply>;
  // Ficheros leídos en esta sesión y su fecha de modificación, para no editar a ciegas
  readTimes: Map<string, number>;
  // Errores del servidor de lenguaje (LSP) de un fichero, ya formateados
  diagnostics?: (file: string, all: boolean) => Promise<string>;
  todos?: { get(): Todo[]; set(list: Todo[]): void };
  // Lanza un subagente y devuelve su informe final
  subagent?: (type: string, prompt: string, description: string) => Promise<string>;
  // Salida parcial de un comando largo, para enseñarla mientras se ejecuta
  onProgress?: (text: string) => void;
  // Un aviso para ti, no para el modelo
  notice?: (text: string) => void;
}

export interface ToolOutput {
  output: string;
  // Lo que se enseña en pantalla además del resumen (por ejemplo el diff aplicado)
  display?: string;
  // Imágenes para que el modelo las vea (data URLs)
  images?: string[];
  isError?: boolean;
  // Líneas añadidas y quitadas de verdad (el diff de «display» puede ir recortado)
  stats?: { added: number; removed: number };
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  permission: Permission;
  // Se puede usar en modo plan (no cambia nada)
  readOnly: boolean;
  run: (args: any, ctx: ToolContext) => Promise<string | ToolOutput>;
}

const MAX_OUTPUT = 20000;

export function truncate(text: string, max = MAX_OUTPUT): string {
  if (text.length <= max) {
    return text;
  }
  const half = Math.floor(max / 2);
  return t`${text.slice(0, half)}\n\n[… ${text.length - max} caracteres omitidos …]\n\n${text.slice(-half)}`;
}

// Ruta real siguiendo los enlaces simbólicos, aunque el destino (o parte de él) todavía no exista.
// La versión nativa devuelve además las mayúsculas reales de cada carpeta
export function realPathOf(file: string, depth = 0): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    // no existe (todavía) o es un enlace roto
  }
  if (depth < 40) {
    try {
      if (fs.lstatSync(file).isSymbolicLink()) {
        return realPathOf(path.resolve(path.dirname(file), fs.readlinkSync(file)), depth + 1);
      }
    } catch {
      // no existe
    }
  }
  const parent = path.dirname(file);
  if (parent === file || depth >= 40) {
    return file;
  }
  return path.join(realPathOf(parent, depth + 1), path.basename(file));
}

// Convierte una ruta relativa en absoluta y comprueba que no sale del proyecto
export function resolvePath(root: string, p: string | undefined, options: { write?: boolean } = {}): string {
  let input = p;
  if (!input) {
    input = ".";
  }
  const abs = path.resolve(root, input);
  if (!isInside(abs, root)) {
    // Los modelos pequeños piden «/» creyendo que es la carpeta del proyecto: se les dice cómo es, para que lo corrijan
    let hint = "";
    if (path.isAbsolute(input)) {
      hint = t(". Usa rutas relativas al proyecto: «.» es la carpeta del proyecto");
    }
    throw new Error(t`La ruta ${p} está fuera del proyecto (${root})${hint}`);
  }
  // Un enlace simbólico dentro del proyecto tampoco puede llevar fuera (por ejemplo a ~/.ssh o a tus claves)
  const real = realPathOf(abs);
  const realRoot = realPathOf(root);
  if (!isInside(real, realRoot)) {
    throw new Error(t`La ruta ${p} es un enlace que lleva fuera del proyecto (${real})`);
  }
  // vipcode no puede tocarse a sí mismo: ni sus datos (claves, configuración) ni, para escribir, su instalación
  for (const { dir, read } of protectedDirs()) {
    const realDir = realPathOf(dir);
    if ((read || options.write) && isInside(real, realDir)) {
      if (read) {
        throw new Error(t`La ruta ${p} está en la carpeta de datos de vipcode (${dir}), que guarda tus claves y tu configuración: no se puede leer ni cambiar desde aquí.`);
      }
      throw new Error(t`La ruta ${p} es parte de la instalación de vipcode (${dir}): vipcode no puede modificarse a sí mismo.`);
    }
  }
  return abs;
}

// Patrones para que glob y grep no recorran la carpeta de datos de vipcode si está dentro del proyecto
export function protectedIgnore(root: string): string[] {
  const realRoot = realPathOf(root);
  const patterns: string[] = [];
  for (const { dir, read } of protectedDirs()) {
    const relative = path.relative(realRoot, realPathOf(dir));
    if (read && relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      patterns.push(`${relative.split(path.sep).join("/")}/**`);
    }
  }
  return patterns;
}

// Ruta relativa al proyecto, siempre con / (también en Windows): es lo que ve el modelo y lo que comparan los permisos
export function rel(root: string, abs: string): string {
  const r = path.relative(root, abs);
  if (r === "") {
    return ".";
  }
  return r.split(path.sep).join("/");
}

// El resultado de una herramienta a la que le has dicho que no (sin mirar el texto a mano: cambia con el idioma)
export function wasRejected(output: string): boolean {
  return isText(output, "El usuario ha rechazado");
}

export function rejected(reply: PermissionReply, what: string): string {
  if (reply.feedback) {
    return t`El usuario ha rechazado ${what}. Motivo: ${reply.feedback}`;
  }
  return t`El usuario ha rechazado ${what}.`;
}

// Los modelos flojos mandan a veces los booleanos como texto, y «"false"» no puede contar como verdadero
export function isTrue(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === "string" && /^(true|1)$/i.test(value.trim()));
}
