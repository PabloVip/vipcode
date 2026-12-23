// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// PDF pequeños para las pruebas, escritos a mano: así se sabe exactamente qué llevan y no hacen falta ficheros aparte
import crypto from "node:crypto";
import zlib from "node:zlib";

// El € no está en latin1, pero sí en WinAnsi, la codificación de estos PDF
const latin1 = (text) => Buffer.from(text.replaceAll("€", "\x80"), "latin1");
const hex = (bytes) => `<${Buffer.from(bytes).toString("hex")}>`;

// Un texto colocado en la página: { x, y, text } (y desde abajo, en puntos; la página es un A4)
function place({ x, y, text }) {
  return `BT /F1 11 Tf ${x} ${y} Td ${hex(latin1(text))} Tj ET\n`;
}

// Las líneas de un texto, una debajo de otra
export function lines(text, x = 60, top = 780) {
  return text.split("\n").map((line, i) => ({ x, y: top - i * 14, text: line }));
}

// El relleno que manda el formato para las contraseñas de menos de 32 letras
const PADDING = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
const md5 = (...parts) => crypto.createHash("md5").update(Buffer.concat(parts)).digest();

// RC4: el cifrado de los PDF antiguos. Node ya no lo trae
function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  let a = 0;
  let b = 0;
  return Buffer.from(data).map((byte) => {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    [s[a], s[b]] = [s[b], s[a]];
    return byte ^ s[(s[a] + s[b]) & 255];
  });
}

// Cada página es una lista de textos colocados, unos bytes (el contenido tal cual) o { data, filter } si ya va comprimido.
// «password»: contraseña para abrirlo ("" cifra igual, pero se abre sin ella, como los que solo prohíben copiar).
// «unicode»: letras que dicen ser otra cosa ({ X: "\u001b" }): se ve una X, pero el texto que se saca es lo otro
export function makePdf(pages, { password, unicode, extra = "" } = {}) {
  const objects = [];
  const add = (body) => objects.push(body);
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const streams = new Map();
  add(`<< /Type /Catalog /Pages 2 0 R ${extra} >>`);
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`);
  // Con la «i» sin punto en el 1, como la necesitan las tildes de LaTeX
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [1 /dotlessi] >>" + (unicode ? ` /ToUnicode ${4 + pages.length * 2} 0 R >>` : " >>"));
  pages.forEach((page, i) => {
    const content = 5 + i * 2;
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`);
    const data = Array.isArray(page) ? latin1(page.map(place).join("")) : Buffer.isBuffer(page) ? page : page.data;
    streams.set(content, data);
    add(typeof page.filter === "string" ? `/Filter ${page.filter}` : "");
  });
  if (unicode) {
    const pairs = Object.entries(unicode).map(([letter, text]) => `<${latin1(letter).toString("hex")}> <${Buffer.from(text, "utf16le").swap16().toString("hex")}>`);
    streams.set(objects.length + 1, latin1(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <00> <ff> endcodespacerange ${pairs.length} beginbfchar ${pairs.join(" ")} endbfchar endcmap end end`));
    add("");
  }
  const id = md5(latin1("vipcode"));
  let key = null;
  if (password !== undefined) {
    const padded = Buffer.concat([latin1(password), PADDING]).subarray(0, 32);
    const owner = rc4(md5(Buffer.concat([latin1("dueño"), PADDING]).subarray(0, 32)).subarray(0, 5), padded);
    const permissions = Buffer.alloc(4);
    permissions.writeInt32LE(-64);
    key = md5(padded, owner, permissions, id).subarray(0, 5);
    add(`<< /Filter /Standard /V 1 /R 2 /O ${hex(owner)} /U ${hex(rc4(key, PADDING))} /P -64 >>`);
  }
  const parts = [latin1("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")];
  const offsets = [];
  let size = parts[0].length;
  const write = (bytes) => {
    parts.push(bytes);
    size += bytes.length;
  };
  objects.forEach((body, i) => {
    const number = i + 1;
    offsets.push(size);
    write(latin1(`${number} 0 obj\n`));
    let data = streams.get(number);
    if (data) {
      if (key) {
        data = rc4(md5(key, Buffer.from([number, 0, 0, 0, 0])).subarray(0, 10), data);
      }
      write(latin1(`<< /Length ${data.length} ${body} >>\nstream\n`));
      write(data);
      write(latin1("\nendstream"));
    } else {
      write(latin1(body));
    }
    write(latin1("\nendobj\n"));
  });
  const xref = size;
  const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  const encrypt = key ? ` /Encrypt ${objects.length} 0 R` : "";
  write(latin1(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /ID [${hex(id)} ${hex(id)}]${encrypt} >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// Contenidos de una página que ocupan mucho más al descomprimirlos (espacios, que no pintan nada): de menos de 1 kB a 48 MB. No
// más a propósito: si fallaran todas las protecciones, la prueba no puede dejar sin memoria a quien la pasa. Lo que se prueba
// es que se corta con un límite bajo
const BOMB_BYTES = 48 * 1024 * 1024;

export function bombs() {
  const deflate = (data) => zlib.deflateSync(data);
  return [
    { data: deflate(deflate(Buffer.alloc(BOMB_BYTES, 0x20))), filter: "[/FlateDecode /FlateDecode]" },
    // RunLength: cada dos bytes son 128
    { data: deflate(deflate(Buffer.alloc(BOMB_BYTES / 64, Buffer.from([129, 0x20])))), filter: "[/FlateDecode /FlateDecode /RunLengthDecode]" },
  ];
}
