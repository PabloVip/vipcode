// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";

// Ningún fichero de texto que se escriba a mano llega a esto
const MAX_PROJECT_FILE = 1024 * 1024;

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
    return stat.isFile() && stat.size <= max ? fs.readFileSync(fd, "utf8") : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}
