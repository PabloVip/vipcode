// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { type Language, language } from "./i18n.js";

// Las teclas con las que se contesta a una pregunta de permiso, en la interfaz y en el modo de texto. La letra que se
// enseña es la que funciona y ninguna otra: en español «s» y «t», en inglés «y» y «a». Una letra no puede dar permiso en un
// idioma y quitarlo en el otro (test/idiomas.test.mjs)

// once: sí, esta vez · kind: sí, y todo lo de esa clase en esta sesión · pattern: sí, y siempre ese comando · no · explain:
// no, y decirle qué hacer
export type PermissionAnswer = "once" | "kind" | "pattern" | "no" | "explain";

export const PERMISSION_KEYS: Record<Language, Record<PermissionAnswer, string>> = {
  es: { once: "s", kind: "t", pattern: "p", no: "n", explain: "e" },
  en: { once: "y", kind: "a", pattern: "p", no: "n", explain: "e" },
};

// Lo que también vale escrito entero. En español se acepta además el «yes» de siempre
const WORDS: Record<Language, Record<string, PermissionAnswer>> = {
  es: { si: "once", sí: "once", y: "once", yes: "once", no: "no" },
  en: { yes: "once", no: "no" },
};

export function permissionKey(answer: PermissionAnswer): string {
  return PERMISSION_KEYS[language()][answer];
}

// Qué se ha contestado, o null si lo escrito no es ninguna respuesta: entonces no se da permiso ni se niega, se vuelve a
// preguntar
export function permissionAnswer(typed: string, from: Language = language()): PermissionAnswer | null {
  const text = typed.trim().toLowerCase();
  const found = (Object.keys(PERMISSION_KEYS[from]) as PermissionAnswer[]).find((answer) => PERMISSION_KEYS[from][answer] === text);
  return found ?? (Object.hasOwn(WORDS[from], text) ? WORDS[from][text] : null);
}

// Lo que vale como «sí» en las preguntas de sí o no de la terminal, que con cualquier otra cosa se quedan en no
export function saysYes(typed: string): boolean {
  return permissionAnswer(typed) === "once";
}
