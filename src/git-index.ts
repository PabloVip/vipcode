// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";

// Los submódulos apuntados en el índice de git (.git/index), leídos sin ejecutar git: su configuración la puede traer el
// proyecto, y esto se mira antes y después de cada comando aislado. El formato está en gitformat-index(5)

export interface GitLink {
  name: string;
  // Tal cual, si no es UTF-8
  raw?: Buffer;
}

// El de un proyecto con medio millón de ficheros ocupa unos 60 MB
const MAX_INDEX = 128 * 1024 * 1024;
// Con menos, bastaría con apuntar muchos de mentira delante para que no se mirara el que importa
const MAX_LINKS = 100000;
const GITLINK = 0o160000;
const cache = new Map<string, { stamp: string; links: GitLink[] }>();

export function gitLinks(file: string): GitLink[] {
  let fd: number | null = null;
  try {
    // Lo mismo que la última vez: casi siempre
    const before = fs.statSync(file, { bigint: true });
    if (!before.isFile() || before.size > MAX_INDEX) {
      return [];
    }
    const stamp = `${before.dev} ${before.ino} ${before.size} ${before.mtimeNs} ${before.ctimeNs}`;
    const known = cache.get(file);
    if (known?.stamp === stamp) {
      return known.links;
    }
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const links = fs.fstatSync(fd).isFile() ? parseLinks(fs.readFileSync(fd)) : [];
    if (cache.size > 200) {
      cache.clear();
    }
    cache.set(file, { stamp, links });
    return links;
  } catch {
    // no hay índice, o está a medias
    return [];
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}

export function parseLinks(data: Buffer): GitLink[] {
  if (data.length < 12 || data.toString("latin1", 0, 4) !== "DIRC") {
    return [];
  }
  const version = data.readUInt32BE(4);
  const count = data.readUInt32BE(8);
  // Cada entrada: 40 bytes con sus fechas y permisos, el hash (20 bytes, o 32 en los repositorios SHA-256), las marcas y el nombre
  for (const size of [20, 32]) {
    const links = version >= 2 && version <= 4 ? readEntries(data, version, count, size) : null;
    if (links) {
      return links;
    }
  }
  return [];
}

function readEntries(data: Buffer, version: number, count: number, hashSize: number): GitLink[] | null {
  const links: GitLink[] = [];
  let at = 12;
  let previous: Buffer = Buffer.alloc(0);
  for (let i = 0; i < count; i++) {
    const start = at;
    const flagsAt = at + 40 + hashSize;
    if (flagsAt + 2 > data.length) {
      return null;
    }
    const mode = data.readUInt32BE(at + 24);
    const type = mode & 0o170000;
    // Fichero, enlace, submódulo o carpeta de un índice disperso: con otro tamaño de hash saldría cualquier cosa
    if (type !== 0o100000 && type !== 0o120000 && type !== GITLINK && type !== 0o040000) {
      return null;
    }
    const flags = data.readUInt16BE(flagsAt);
    at = flagsAt + (version >= 3 && flags & 0x4000 ? 4 : 2);
    let name: Buffer;
    if (version === 4) {
      // El nombre va a partir del anterior: cuánto se le quita por detrás y qué se le añade
      let byte = data[at++];
      let strip = byte & 0x7f;
      while (byte & 0x80) {
        byte = data[at++];
        strip = ((strip + 1) << 7) | (byte & 0x7f);
      }
      const end = data.indexOf(0, at);
      if (end < 0 || strip > previous.length) {
        return null;
      }
      name = Buffer.concat([previous.subarray(0, previous.length - strip), data.subarray(at, end)]);
      previous = name;
      at = end + 1;
    } else {
      const end = data.indexOf(0, at);
      if (end < 0) {
        return null;
      }
      name = data.subarray(at, end);
      // Relleno hasta un múltiplo de 8, con un cero como mínimo
      at = start + ((end - start + 8) & ~7);
    }
    if (type === GITLINK && links.length < MAX_LINKS) {
      const text = name.toString("utf8");
      links.push(Buffer.from(text).equals(name) ? { name: text } : { name: text, raw: Buffer.from(name) });
    }
  }
  return links;
}
