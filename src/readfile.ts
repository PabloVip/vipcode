// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";

// Ningún fichero de texto que se escriba a mano llega a esto
const MAX_PROJECT_FILE = 1024 * 1024;

// Los editores de Windows ponen a veces una marca delante de los ficheros en UTF-8, y JSON.parse no la admite
export function parseJson(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

// El texto de un fichero que puede venir con el proyecto, o null si no es un fichero normal o pasa de «max» bytes. Un enlace a
// /dev/zero o una tubería con el nombre de un fichero de siempre dejarían vipcode leyendo hasta agotar la memoria, o esperando
// para siempre. Con «links» en false, tampoco se siguen los enlaces
export function readRegular(file: string, max = MAX_PROJECT_FILE, links = true): string | null {
  let fd: number | null = null;
  try {
    // Se mira antes de abrir, porque abrir un dispositivo ya puede hacer algo; y después, por si ha cambiado entre medias
    if (!(links ? fs.statSync(file) : fs.lstatSync(file)).isFile()) {
      return null;
    }
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (links ? 0 : fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > max) {
      return null;
    }
    // Solo lo que dice que ocupa: en Linux hay ficheros de /proc que dicen 0 y no se acaban
    const buffer = Buffer.alloc(stat.size);
    let length = 0;
    for (let read = -1; read !== 0 && length < buffer.length; length += read) {
      read = fs.readSync(fd, buffer, length, buffer.length - length, null);
    }
    return buffer.toString("utf8", 0, length);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}

// Lo que ocupa un fichero que van a leer otros programas, siguiendo los enlaces: 0 si no existe o es una carpeta, y null si no es
// un fichero normal
export function regularSize(file: string): number | null {
  try {
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      return 0;
    }
    return stat.isFile() && !(process.platform === "linux" && /^\/(proc|sys)\//.test(fs.realpathSync.native(file))) ? stat.size : null;
  } catch {
    return 0;
  }
}
