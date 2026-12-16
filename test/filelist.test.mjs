// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Una carpeta personal de mentira: la de verdad no se recorre nunca en las pruebas
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-filelist-"));
process.env.VIPCODE_HOME = path.join(HOME, ".vipcode");
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const { listFiles, scanFiles, onFileListChange } = await import("../dist/filelist.js");
const tools = await import("../dist/tools.js");

const write = (root, name, text = "x") => {
  const file = path.join(root, ...name.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// Muchas carpetas con muchos ficheros, como una carpeta personal pequeña
function bigTree(root) {
  for (let i = 0; i < 40; i++) {
    for (let j = 0; j < 50; j++) {
      write(root, `datos/d${i}/f${j}.txt`);
    }
  }
  for (let i = 0; i < 1500; i++) {
    write(root, `node_modules/paquete${i % 30}/f${i}.js`);
    write(root, `.cache/c${i % 30}/f${i}`);
  }
  for (let i = 0; i < 300; i++) {
    write(root, `Library/Caches/c${i % 10}/f${i}`);
    write(root, `AppData/Local/f${i}`);
  }
  write(root, "notas.md");
  write(root, "proyecto/src/main.ts");
  write(root, "proyecto/salida/generado.js");
  write(root, ".gitignore", "# comentario\nsalida/\n/tmp\n*.log\n");
  write(root, "tmp/borrar.txt");
  // Más hondo que el límite de profundidad
  write(root, "a/b/c/d/e/f/g/h/i/j/k/hondo.txt");
}

test("@ en la carpeta personal: no bloquea, salta las carpetas pesadas y respeta los límites", async () => {
  bigTree(HOME);
  // Lo de vipcode no se sugiere
  write(HOME, ".vipcode/auth.json", "{}");
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  let notices = 0;
  const stop = onFileListChange(() => notices++);
  try {
    // Pedir la lista no espera al recorrido: vuelve enseguida (vacía o a medias)
    const started = Date.now();
    const first = tools.projectFiles(HOME);
    assert.ok(Date.now() - started < 200, `tardó ${Date.now() - started} ms`);
    assert.ok(first.length < 4000);
    const { files, partial } = await scanFiles(HOME);
    // Mientras recorría, la interfaz seguía viva
    assert.ok(ticks > 0);
    assert.ok(notices > 0);
    // Se ha parado solo por la profundidad (hondo.txt)
    assert.ok(partial);
    assert.ok(files.includes("notas.md"));
    assert.ok(files.includes("proyecto/src/main.ts"));
    assert.ok(files.includes("datos/d39/f49.txt"));
    assert.ok(files.includes("proyecto/"));
    for (const file of files) {
      assert.ok(!/^(node_modules|\.cache|Library|AppData|tmp|\.vipcode)\//.test(file), file);
      assert.ok(!file.startsWith("proyecto/salida"), file);
    }
    assert.ok(!files.some((file) => file.endsWith("hondo.txt")));
    // Las sugerencias salen de esa lista
    assert.deepEqual(tools.suggestFiles(HOME, "main"), ["proyecto/src/main.ts"]);
  } finally {
    clearInterval(timer);
    stop();
  }
});

test("@: límite de ficheros y de tiempo, primero lo de arriba", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-filelist-limite-"));
  bigTree(root);
  let result = await scanFiles(root, [], { maxEntries: 100, freshMs: 0 });
  assert.ok(result.partial);
  assert.ok(result.files.length <= 100);
  // A lo ancho: lo de la raíz está aunque se corte
  assert.ok(result.files.includes("notas.md"));
  assert.ok(result.files.includes("datos/"));
  result = await scanFiles(root, [], { maxMs: 0, freshMs: 0 });
  assert.ok(result.partial);
  fs.rmSync(root, { recursive: true, force: true });
});

test("@: la lista se guarda un rato y se renueva sin esperar", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-filelist-cache-"));
  write(root, "uno.txt");
  let result = await scanFiles(root);
  assert.deepEqual(result.files, ["uno.txt"]);
  write(root, "dos.txt");
  // Aún vale lo de antes
  assert.deepEqual(listFiles(root), ["uno.txt"]);
  // Cuando caduca, se enseña lo de antes mientras se vuelve a mirar, y luego lo nuevo
  assert.deepEqual(listFiles(root, [], { freshMs: 0 }), ["uno.txt"]);
  result = await scanFiles(root);
  assert.deepEqual(result.files.sort(), ["dos.txt", "uno.txt"]);
  // Una carpeta que desaparece no rompe nada
  fs.rmSync(root, { recursive: true, force: true });
  result = await scanFiles(root, [], { freshMs: 0 });
  assert.deepEqual(result.files, []);
});
