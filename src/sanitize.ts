// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Lo que llega del modelo, de las herramientas o de los proveedores no puede mover el cursor, borrar la pantalla,
// cambiar el portapapeles (OSC 52) ni disfrazar un comando en el diálogo de permiso

// Secuencias completas (CSI, OSC, DCS…) y escapes sueltos
const SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[PX^_][^\x1b]*(?:\x1b\\)?|\x1b[@-Z\\-_]?/g;
// Caracteres de control salvo el tabulador y el salto de línea (incluye \r y los C1, como el CSI de un byte)
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
// Colores y estilos (SGR): son inofensivos salvo «oculto» (8), que escondería texto
const SGR = /\x1b\[([0-9;]*)m/g;
// Invisibles que cambian cómo se lee un texto: los de dirección (pueden poner un trozo del revés) y los de anchura cero
const INVISIBLE = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

// Para enseñar texto que no es nuestro
export function stripControl(text: string): string {
  return String(text).replace(SEQUENCES, "").replace(CONTROLS, "");
}

// Los invisibles, más las letras «etiqueta» (U+E0000…), con las que se esconden instrucciones para el modelo, y el guion
// opcional, que solo se ve si la palabra se parte. Para textos en los que no hacen falta
const HIDDEN = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;

export function stripInvisible(text: string): string {
  return String(text).replace(HIDDEN, "");
}

// Para nuestros propios bloques (tablas con colores) que llevan dentro datos de fuera: deja solo los colores
export function stripUnsafe(text: string): string {
  const input = String(text);
  let result = "";
  let last = 0;
  for (const match of input.matchAll(SGR)) {
    result += stripControl(input.slice(last, match.index));
    if (!match[1].split(";").includes("8")) {
      result += match[0];
    }
    last = (match.index || 0) + match[0].length;
  }
  return result + stripControl(input.slice(last));
}

// Para lo que vas a aprobar (comandos, rutas, diffs): los caracteres de control y los invisibles se ven en vez de actuar
export function showControl(text: string): string {
  return String(text)
    .replace(CONTROLS, (char) => {
      if (char === "\x1b") {
        return "␛";
      }
      if (char === "\r") {
        return "␍";
      }
      return `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`;
    })
    .replace(INVISIBLE, (char) => `<U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);
}

// Lo mismo para una sola línea: un salto de línea también se ve, así no puede fingir otra línea debajo
export function showLine(text: string): string {
  return showControl(text).replace(/\n/g, "\\n").replace(/\t/g, " ");
}
