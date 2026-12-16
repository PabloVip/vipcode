// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later

// Algunos modelos (qwen2.5-coder por Ollama, por ejemplo) no mandan las llamadas a herramientas aparte: las escriben
// como texto, un JSON con "name" y "arguments", a veces dentro de <tool_call> o de un bloque ```json. Si la respuesta
// entera es eso y las herramientas existen, son llamadas de verdad; si sobra cualquier otra cosa, es texto normal

export interface TextCall {
  name: string;
  arguments: string;
}

const TAG_OPEN = "<tool_call>";
const TAG_CLOSE = "</tool_call>";
const FENCE = "```";
// Claves que puede llevar una llamada escrita como texto: con cualquier otra, es un JSON que el modelo quería enseñar
const CALL_KEYS = new Set(["name", "arguments", "parameters"]);
const WRAPPER_KEYS = new Set(["type", "id", "function"]);

// Mientras llega la respuesta: si lo escrito hasta ahora aún puede ser una llamada en texto, se guarda sin enseñarlo
export function couldBeTextCall(text: string): boolean {
  const start = text.trimStart();
  if (start === "" || TAG_OPEN.startsWith(start) || FENCE.startsWith(start)) {
    return true;
  }
  if (start.startsWith(TAG_OPEN)) {
    return true;
  }
  if (start.startsWith(FENCE)) {
    const newline = start.indexOf("\n");
    const lang = (newline < 0 ? start.slice(FENCE.length) : start.slice(FENCE.length, newline)).trim().toLowerCase();
    if (newline < 0) {
      return "json".startsWith(lang);
    }
    if (lang !== "" && lang !== "json") {
      return false;
    }
    const body = start.slice(newline + 1).trimStart();
    return body === "" || body[0] === "{" || body[0] === "[";
  }
  return start[0] === "{" || start[0] === "[";
}

// Las llamadas que contiene la respuesta entera, o null si no es solo eso o si nombra una herramienta que no existe
export function parseTextCalls(text: string, tools: ReadonlySet<string>): TextCall[] | null {
  if (tools.size === 0) {
    return null;
  }
  const body = text.trim();
  const items = body.startsWith(TAG_OPEN) ? taggedItems(body) : jsonItems(unfence(body));
  if (!items || items.length === 0) {
    return null;
  }
  const calls: TextCall[] = [];
  for (const item of items) {
    const call = toCall(item, tools);
    if (!call) {
      return null;
    }
    calls.push(call);
  }
  return calls;
}

// <tool_call>{...}</tool_call>, una o varias, sin nada entre ellas (a la última le puede faltar el cierre)
function taggedItems(body: string): unknown[] | null {
  const items: unknown[] = [];
  const parts = body.split(TAG_OPEN).slice(1);
  for (const [index, part] of parts.entries()) {
    let inner = part;
    const close = part.indexOf(TAG_CLOSE);
    if (close >= 0) {
      inner = part.slice(0, close);
      if (part.slice(close + TAG_CLOSE.length).trim() !== "") {
        return null;
      }
    } else if (index < parts.length - 1) {
      return null;
    }
    const found = jsonItems(inner.trim());
    if (!found) {
      return null;
    }
    items.push(...found);
  }
  return items;
}

// ```json ... ``` que ocupa toda la respuesta
function unfence(body: string): string {
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(body);
  return fenced ? fenced[1].trim() : body;
}

// Un objeto, una lista de objetos o un objeto por línea
function jsonItems(text: string): unknown[] | null {
  if (text === "") {
    return null;
  }
  const whole = parseJson(text);
  if (whole !== undefined) {
    return Array.isArray(whole) ? whole : [whole];
  }
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length < 2) {
    return null;
  }
  const items: unknown[] = [];
  for (const line of lines) {
    const item = parseJson(line);
    if (item === undefined || Array.isArray(item)) {
      return null;
    }
    items.push(item);
  }
  return items;
}

// {"name", "arguments"} (o "parameters"), suelto o dentro de {"type": "function", "function": {...}}
function toCall(item: unknown, tools: ReadonlySet<string>): TextCall | null {
  if (!isObject(item)) {
    return null;
  }
  let source = item;
  if (isObject(item.function)) {
    if (!onlyKeys(item, WRAPPER_KEYS)) {
      return null;
    }
    source = item.function;
  }
  if (!onlyKeys(source, CALL_KEYS) || !("arguments" in source || "parameters" in source)) {
    return null;
  }
  const name = source.name;
  if (typeof name !== "string" || !tools.has(name)) {
    return null;
  }
  let args: unknown = source.arguments ?? source.parameters ?? {};
  if (typeof args === "string") {
    args = args.trim() === "" ? {} : parseJson(args);
  }
  if (!isObject(args)) {
    return null;
  }
  return { name, arguments: JSON.stringify(args) };
}

function onlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
