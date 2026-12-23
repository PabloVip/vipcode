// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Comparación con comodines: "*" vale cualquier cosa ("gemini/*", "npm run *", "github_*").
// Sin expresiones regulares a propósito: hay patrones que trae un proyecto o que escribe el modelo, y uno como *a*a*a*a*b
// convertido en una dejaría vipcode colgado con un nombre largo. Así cada trozo se busca una vez, desde donde acabó el anterior
export function wildcardMatch(pattern: string, text: string): boolean {
  const pieces = pattern.split("*");
  const first = pieces[0];
  if (pieces.length === 1) {
    return text === first;
  }
  const last = pieces[pieces.length - 1];
  const end = text.length - last.length;
  if (end < first.length || !text.startsWith(first) || !text.endsWith(last)) {
    return false;
  }
  let at = first.length;
  for (const piece of pieces.slice(1, -1)) {
    const found = text.indexOf(piece, at);
    if (found < 0 || found + piece.length > end) {
      return false;
    }
    at = found + piece.length;
  }
  return true;
}
