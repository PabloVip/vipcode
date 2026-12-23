// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { type Language, language, msg, setLanguage, t } from "./i18n.js";
import { CONFIG_PATH, NOTICES_PATH, ensureHomeDir } from "./paths.js";
import { parseJson } from "./readfile.js";

// Qué idioma toca: el de VIPCODE_LANG, el de «language» en tu configuración o, en "auto", el del sistema. La configuración
// de un proyecto no puede cambiarlo (config.ts)

export type LanguageSetting = "auto" | Language;

// Los nombres de los idiomas van siempre en el suyo, para encontrarlos aunque no entiendas el que está puesto
export const LANGUAGE_NAMES: Record<Language, string> = { es: "Español", en: "English" };

// En estos se entiende mejor el español que el inglés
const SPANISH = /^(es|ca|gl|eu)(?![a-z])/i;

export function languageSetting(value: unknown): LanguageSetting {
  const text = String(value ?? "").trim().toLowerCase();
  if (/^es(?![a-zñ])|^español$|^espanol$|^spanish$|^castellano$/.test(text)) {
    return "es";
  }
  return /^en(?![a-z])|^english$|^ingl[eé]s$/.test(text) ? "en" : "auto";
}

// El idioma del sistema, como «es_ES.UTF-8» o «en-US», o null si no se sabe. Primero lo que diga el entorno (la terminal);
// un programa abierto desde el escritorio, como un editor, no lo tiene: en Mac y en Windows se le pregunta al sistema
export function systemLocale(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, ask: () => string | null = askSystem): string | null {
  const value = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  // «C» y «POSIX» no son un idioma: es que nadie lo ha elegido
  if (value && !/^(C|POSIX)\b/i.test(value)) {
    return value;
  }
  return platform === "darwin" || platform === "win32" ? ask() : null;
}

function askSystem(): string | null {
  if (process.platform === "win32") {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  }
  try {
    // Los idiomas de Ajustes del Sistema, por orden: ("es-ES", "en-ES")
    const list = execFileSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"] });
    return /[a-z]{2,3}(?:-[A-Za-z0-9]+)*/.exec(list)?.[0] ?? null;
  } catch {
    return null;
  }
}

// Español si el sistema está en español, catalán, gallego o euskera, o si no se sabe; si no, inglés
export function pickLanguage(setting: LanguageSetting, system: () => string | null = systemLocale): Language {
  if (setting !== "auto") {
    return setting;
  }
  const locale = system();
  return !locale || SPANISH.test(locale) ? "es" : "en";
}

// Al arrancar, antes de escribir nada (también para «vipcode --help»): solo se mira el idioma. Si la configuración no se
// puede leer ya lo dirá loadConfig, pero en el idioma que toca
export function initLanguage() {
  let setting = languageSetting(process.env.VIPCODE_LANG);
  let chosen = setting !== "auto";
  if (!chosen) {
    try {
      setting = languageSetting((parseJson(fs.readFileSync(CONFIG_PATH, "utf8")) as { language?: unknown }).language);
      chosen = setting !== "auto";
    } catch {
      // primera vez, o un JSON que no vale
    }
  }
  setLanguage(pickLanguage(setting));
  automatic = !chosen;
}

// true si el idioma lo ha elegido vipcode y no tú
let automatic = false;

// La primera vez que vipcode sale en inglés sin que se lo hayas pedido, cómo cambiarlo (una sola vez)
export function languageNotice(): string | null {
  if (!automatic || language() !== "en") {
    return null;
  }
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(fs.readFileSync(NOTICES_PATH, "utf8"));
  } catch {
    // primera vez
  }
  if (data.language) {
    return null;
  }
  data.language = new Date().toISOString();
  try {
    ensureHomeDir();
    fs.writeFileSync(NOTICES_PATH, JSON.stringify(data, null, 2));
  } catch {
    // no es grave
  }
  return t("vipcode está en inglés porque tu sistema no está en español. Para cambiarlo: /idioma es");
}

// Las opciones de /idioma
export const LANGUAGE_OPTIONS: { value: LanguageSetting; description: string }[] = [
  { value: "auto", description: msg("el de tu sistema: español si está en español, catalán, gallego o euskera; si no, inglés") },
  { value: "es", description: "" },
  { value: "en", description: "" },
];
