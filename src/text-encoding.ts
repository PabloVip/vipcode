// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { isUtf8 } from "node:buffer";
import fs from "node:fs";

// En qué codificación está un fichero de texto (UTF-8, Windows-1252 o UTF-16), para leerlo bien y guardarlo igual

// Muchos ficheros antiguos no están en UTF-8 sino en Windows-1252 (con ñ y tildes). Leídos como UTF-8, esas letras se
// convierten en «�» y al guardar se perderían para siempre. Se leen y se escriben byte a byte en su codificación
const CP1252_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

// En Windows también hay ficheros de texto en UTF-16 (.reg, algunos .ps1, .sln, .rc, ficheros de Visual Studio): llevan un
// byte cero en cada letra normal y parecerían binarios. Se reconocen por la BOM del principio (FF FE o FE FF) o, sin ella,
// porque la mitad o más son letras normales con su cero al mismo lado y no hay caracteres de control raros. Sin la BOM solo
// se mira el principio. Esta función se copia tal cual en el hilo de grep: no puede usar nada de fuera
export function utf16Encoding(buffer: Uint8Array): "utf16le" | "utf16be" | null {
  if (buffer.length < 2 || buffer.length % 2 !== 0) {
    return null;
  }
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    // FF FE 00 00 es la BOM de UTF-32, que no es esto
    return buffer.length >= 4 && buffer[2] === 0 && buffer[3] === 0 ? null : "utf16le";
  }
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    return "utf16be";
  }
  const units = Math.min(buffer.length / 2, 4096);
  if (units < 2 || !buffer.subarray(0, units * 2).includes(0)) {
    return null;
  }
  const orders: ["utf16le" | "utf16be", number][] = [
    ["utf16le", 1],
    ["utf16be", 0],
  ];
  for (const [order, highAt] of orders) {
    let plain = 0;
    let text = true;
    for (let i = 0; i < units; i++) {
      const high = buffer[i * 2 + highAt];
      const low = buffer[i * 2 + 1 - highAt];
      const code = high * 256 + low;
      // Un cero entero, un control (salvo tabulador y saltos de línea) o FFFE/FFFF no salen en un texto
      if (code === 0 || code === 0xfffe || code === 0xffff || (high === 0 && (low < 0x20 || low === 0x7f) && low !== 9 && low !== 10 && low !== 12 && low !== 13)) {
        text = false;
        break;
      }
      if (high === 0 && low < 0x80) {
        plain++;
      }
    }
    if (text && plain * 2 >= units) {
      return order;
    }
  }
  return null;
}

type TextEncoding = "utf8" | "cp1252" | "utf16le" | "utf16be";

interface DecodedText {
  text: string;
  encoding: TextEncoding;
  // Si el fichero empieza con la BOM de UTF-16 (no va en el texto: se vuelve a poner al guardar)
  bom: boolean;
}

// El texto de un fichero en su codificación, o null si es binario
export function decodeText(buffer: Buffer): DecodedText | null {
  const utf16 = utf16Encoding(buffer);
  if (utf16) {
    const bytes = Buffer.from(buffer);
    if (utf16 === "utf16be") {
      bytes.swap16();
    }
    const text = bytes.toString("utf16le");
    const bom = text.startsWith("\uFEFF");
    return { text: bom ? text.slice(1) : text, encoding: utf16, bom };
  }
  if (buffer.includes(0)) {
    return null;
  }
  if (isUtf8(buffer)) {
    return { text: buffer.toString("utf8"), encoding: "utf8", bom: false };
  }
  let text = "";
  for (const byte of buffer) {
    text += byte >= 0x80 && byte < 0xa0 ? CP1252_HIGH[byte - 0x80] : String.fromCharCode(byte);
  }
  return { text, encoding: "cp1252", bom: false };
}

// Los bytes de un texto en Windows-1252, o null si lleva algo que no existe en esa codificación
function encodeLegacy(text: string): Buffer | null {
  const bytes: number[] = [];
  for (const letter of text) {
    const code = letter.codePointAt(0)!;
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) {
      bytes.push(code);
    } else {
      const high = CP1252_HIGH.indexOf(letter);
      if (high < 0) {
        return null;
      }
      bytes.push(0x80 + high);
    }
  }
  return Buffer.from(bytes);
}

// Los bytes de un texto en la codificación que tenía el fichero (con su BOM), o null si no cabe en ella
export function encodeText(text: string, like: Pick<DecodedText, "encoding" | "bom">): Buffer | null {
  if (like.encoding === "cp1252") {
    return encodeLegacy(text);
  }
  if (like.encoding === "utf16le" || like.encoding === "utf16be") {
    // La BOM la pone vipcode: si el modelo la ha escrito, no va dos veces
    const bytes = Buffer.from(like.bom ? text.replace(/^\uFEFF/, "") : text, "utf16le");
    if (like.encoding === "utf16be") {
      bytes.swap16();
    }
    return like.bom ? Buffer.concat([Buffer.from(like.encoding === "utf16be" ? [0xfe, 0xff] : [0xff, 0xfe]), bytes]) : bytes;
  }
  return Buffer.from(text);
}

// La codificación de un fichero en UTF-16 sin BOM (solo se mira el principio), o null
export function utf16WithoutBom(file: string): "utf16le" | "utf16be" | null {
  try {
    // Solo ficheros normales: abrir una tubería (FIFO) dejaría vipcode esperando para siempre
    if (!fs.statSync(file).isFile()) {
      return null;
    }
    const fd = fs.openSync(file, "r");
    try {
      const head = Buffer.alloc(8192);
      const read = fs.readSync(fd, head, 0, head.length, 0);
      const sample = head.subarray(0, read - (read % 2));
      if ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff)) {
        return null;
      }
      return utf16Encoding(sample);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

// Si todos los saltos de línea del texto son de Windows (\r\n)
export function allCrlf(text: string): boolean {
  return text.includes("\r\n") && !/(^|[^\r])\n/.test(text);
}
