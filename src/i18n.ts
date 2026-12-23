// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { EN } from "./i18n/en.js";

// Los idiomas de vipcode. El texto en español se escribe en su sitio y hace de clave: t("Texto") o, con valores dentro,
// t`Faltan ${n} páginas` (clave «Faltan {0} páginas»). El inglés está en src/i18n/en-*.ts. Si falta una traducción sale el
// español, nunca una clave rara (test/idiomas.test.mjs comprueba que no falte ninguna).
// Este módulo no importa nada más de vipcode, para que lo pueda usar cualquiera; qué idioma toca lo decide language.ts

export type Language = "es" | "en";

const ENGLISH = new Map(Object.entries(EN));

let current: Language = "es";

export function language(): Language {
  return current;
}

export function setLanguage(next: Language) {
  current = next;
}

// Para fechas y números. En inglés, el del sistema si es inglés: el 3 de enero no se escribe igual en Londres que en Boston
const SYSTEM_LOCALE = Intl.DateTimeFormat().resolvedOptions().locale;

export function locale(): string {
  if (current === "es") {
    return "es-ES";
  }
  return /^en\b/.test(SYSTEM_LOCALE) ? SYSTEM_LOCALE : "en-US";
}

// Para las fechas que en español salen como las tenga puestas el sistema
export function dateLocale(): string | undefined {
  return current === "es" ? undefined : locale();
}

// La clave de cada plantilla: siempre es la misma lista de trozos, así que se calcula una vez
const templateKeys = new WeakMap<TemplateStringsArray, string>();

function templateKey(strings: TemplateStringsArray): string {
  let key = templateKeys.get(strings);
  if (key === undefined) {
    key = strings.reduce((text, piece, i) => `${text}{${i - 1}}${piece}`);
    templateKeys.set(strings, key);
  }
  return key;
}

// El texto en el idioma de ahora. Se llama al enseñarlo, no al cargar el módulo: el idioma puede cambiar después (para las
// constantes y las tablas está msg)
export function t(text: string): string;
export function t(strings: TemplateStringsArray, ...values: unknown[]): string;
export function t(text: string | TemplateStringsArray, ...values: unknown[]): string {
  if (typeof text === "string") {
    return current === "en" ? (ENGLISH.get(text) ?? text) : text;
  }
  const translated = current === "en" ? ENGLISH.get(templateKey(text)) : undefined;
  if (translated === undefined) {
    return text.reduce((result, piece, i) => `${result}${values[i - 1]}${piece}`);
  }
  // De una vez: si un valor lleva dentro «{1}» (un comando, un fichero), se queda tal cual
  return translated.replace(/\{(\d+)\}/g, (_match, i) => String(values[Number(i)]));
}

// Marca un texto de una constante o de una tabla, que se calcula al cargar el módulo: se queda en español y se traduce con
// t(…) al enseñarlo
export function msg<T extends string>(text: T): T {
  return text;
}

// Lo que hay detrás de un texto nuestro, esté en el idioma que esté, o null si no empieza por él. Para reconocer lo que ha
// escrito vipcode (el resultado de una herramienta, un error, una conversación guardada en otro idioma) sin comparar con
// un texto a mano. «key» es la clave en español y puede llevar {0}
export function afterText(text: string, key: string): string | null {
  for (const item of [key, ENGLISH.get(key)]) {
    const match = item === undefined ? null : textMatcher(item).exec(text);
    if (match) {
      return text.slice(match[0].length);
    }
  }
  return null;
}

export function isText(text: string, key: string): boolean {
  return afterText(text, key) !== null;
}

const matchers = new Map<string, RegExp>();

function textMatcher(text: string): RegExp {
  let matcher = matchers.get(text);
  if (!matcher) {
    matcher = new RegExp(`^${text.split(/\{\d+\}/).map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*?")}`);
    matchers.set(text, matcher);
  }
  return matcher;
}
