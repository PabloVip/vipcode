// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";

// Borra una carpeta temporal, aunque un programa que se está cerrando siga escribiendo en ella (o, en Windows, la tenga
// abierta). El maxRetries de fs.rmSync no basta: en Node 22 solo repite quitar la carpeta, sin volver a vaciarla, así que
// un fichero creado a mitad del borrado lo hace fallar siempre (ENOTEMPTY). Aquí se repite entero, esperando cada vez un
// poco más (unos 3 s en total). Devuelve null, o el error si no ha podido: quien llama decide si es grave
export function removeTemp(dir, tries = 10) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    } catch (err) {
      if (attempt >= tries) {
        return err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 70);
    }
  }
}

// Para los scripts que ya tienen su resultado: no poder borrar una carpeta temporal no lo estropea, pero se dice
export function removeTempOrWarn(dir) {
  const error = removeTemp(dir);
  if (error) {
    console.error(`Aviso: no he podido borrar la carpeta temporal ${dir} (${error.code || error.message}). Puede que algún programa siga usándola: bórrala tú cuando termine.`);
  }
}
