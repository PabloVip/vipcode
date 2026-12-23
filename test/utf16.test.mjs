// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Carpeta de datos temporal para no tocar ~/.vipcode
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-utf16-"));
process.env.VIPCODE_HOME = HOME;
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const tools = await import("../dist/tools.js");

const run = async (ctx, name, args) => tools.runTool(tools.CORE_TOOLS, name, JSON.stringify(args), ctx, false);
const newCtx = (root) => ({ root, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: true }) });

// Bytes de un texto en UTF-16, con o sin BOM
const utf16le = (text, bom = true) => Buffer.concat([Buffer.from(bom ? [0xff, 0xfe] : []), Buffer.from(text, "utf16le")]);
const utf16be = (text, bom = true) => Buffer.concat([Buffer.from(bom ? [0xfe, 0xff] : []), Buffer.from(text, "utf16le").swap16()]);

const REG = 'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Año]\r\n"Nombre"="Señor café"\r\n';

test("UTF-16: se reconoce por la BOM o por los ceros, y lo demás sigue igual", () => {
  assert.equal(tools.utf16Encoding(utf16le("hola")), "utf16le");
  assert.equal(tools.utf16Encoding(utf16be("hola")), "utf16be");
  assert.equal(tools.utf16Encoding(utf16le("hola\r\nmundo", false)), "utf16le");
  assert.equal(tools.utf16Encoding(utf16be("hola\r\nmundo", false)), "utf16be");
  // Texto normal, UTF-32 y binarios no
  assert.equal(tools.utf16Encoding(Buffer.from("hola mundo\n")), null);
  assert.equal(tools.utf16Encoding(Buffer.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])), null);
  assert.equal(tools.utf16Encoding(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48])), null);
  assert.equal(tools.utf16Encoding(Buffer.from([1, 0, 2, 0, 3, 0, 4, 0])), null);
  assert.equal(tools.utf16Encoding(Buffer.from([0x00, 0xff, 0x41, 0x0a, 0x42])), null);
});

test("read_file, edit_file y write_file: los ficheros UTF-16 conservan su codificación, su BOM y sus saltos de línea", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-utf16-tools-"));
  const ctx = newCtx(root);
  const cases = [
    { name: "ajustes.reg", encode: (text) => utf16le(text) },
    { name: "proyecto.sln", encode: (text) => utf16be(text) },
    { name: "recursos.rc", encode: (text) => utf16le(text, false) },
  ];
  for (const { name, encode } of cases) {
    const file = path.join(root, name);
    fs.writeFileSync(file, encode(REG));
    let result = await run(ctx, "read_file", { path: name });
    assert.ok(!result.output.includes("binario"), result.output);
    // Sin la BOM delante y con sus letras
    assert.match(result.output, /^1\tWindows Registry Editor Version 5\.00$/m);
    assert.match(result.output, /^4\t"Nombre"="Señor café"$/m);
    result = await run(ctx, "edit_file", { path: name, old_string: '"Nombre"="Señor café"', new_string: '"Nombre"="Niño €"\n"Otro"=dword:00000001' });
    assert.ok(!result.isError, result.output);
    const edited = REG.replace('"Nombre"="Señor café"', '"Nombre"="Niño €"\r\n"Otro"=dword:00000001');
    assert.deepEqual(fs.readFileSync(file), encode(edited));
    // Sobrescribir: el modelo escribe con \n y sin BOM; queda como estaba el fichero
    result = await run(ctx, "write_file", { path: name, content: "Windows Registry Editor Version 5.00\n\n[HKEY_CURRENT_USER\\Año]\n" });
    assert.ok(!result.isError, result.output);
    assert.deepEqual(fs.readFileSync(file), encode("Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Año]\r\n"));
    // Y si el modelo pone la BOM, no va dos veces
    result = await run(ctx, "write_file", { path: name, content: "\ufeffuno\r\n" });
    assert.ok(!result.isError, result.output);
    assert.deepEqual(fs.readFileSync(file), encode(name === "recursos.rc" ? "\ufeffuno\r\n" : "uno\r\n"));
  }
  // Un fichero en UTF-8 con saltos de Windows también los conserva al sobrescribirlo; uno nuevo va tal cual
  fs.writeFileSync(path.join(root, "win.txt"), "uno\r\ndos\r\n");
  await run(ctx, "read_file", { path: "win.txt" });
  await run(ctx, "write_file", { path: "win.txt", content: "uno\ntres\n" });
  assert.equal(fs.readFileSync(path.join(root, "win.txt"), "utf8"), "uno\r\ntres\r\n");
  fs.writeFileSync(path.join(root, "mixto.txt"), "uno\r\ndos\n");
  await run(ctx, "read_file", { path: "mixto.txt" });
  await run(ctx, "write_file", { path: "mixto.txt", content: "uno\ntres\n" });
  assert.equal(fs.readFileSync(path.join(root, "mixto.txt"), "utf8"), "uno\ntres\n");
  // Un binario sigue siendo binario
  fs.writeFileSync(path.join(root, "x.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48]));
  const result = await run(ctx, "read_file", { path: "x.bin" });
  assert.match(result.output, /binario/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("/undo deja los ficheros UTF-16 con sus bytes de antes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-utf16-undo-"));
  const ctx = newCtx(root);
  const file = path.join(root, "ajustes.reg");
  fs.writeFileSync(file, utf16le(REG));
  await run(ctx, "read_file", { path: "ajustes.reg" });
  const edits = tools.beginTurn();
  const result = await run(ctx, "edit_file", { path: "ajustes.reg", old_string: "Señor", new_string: "Señora" });
  assert.ok(!result.isError, result.output);
  assert.deepEqual(tools.undoEdits(root, edits).files, ["ajustes.reg"]);
  assert.deepEqual(fs.readFileSync(file), utf16le(REG));
  fs.rmSync(root, { recursive: true, force: true });
});

test("instantáneas: un .gitattributes del proyecto no cambia los bytes al restaurar", async () => {
  const { Snapshots } = await import("../dist/snapshot.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-utf16-snap-"));
  // Con esto, git convertiría los saltos de línea al guardar y al sacar, y un UTF-16 quedaría roto
  fs.writeFileSync(path.join(root, ".gitattributes"), "* text eol=crlf\n");
  const reg = utf16le("Windows Registry\n[HKEY]\r\n");
  fs.writeFileSync(path.join(root, "ajustes.reg"), reg);
  fs.writeFileSync(path.join(root, "a.txt"), "uno\r\ndos\n");
  const snapshots = new Snapshots(root, true);
  const before = await snapshots.track();
  if (!before) {
    // Sin git no hay instantáneas
    return;
  }
  fs.writeFileSync(path.join(root, "ajustes.reg"), utf16le("otra cosa\r\n"));
  fs.writeFileSync(path.join(root, "a.txt"), "tres\n");
  await snapshots.revert(before, await snapshots.track());
  assert.deepEqual(fs.readFileSync(path.join(root, "ajustes.reg")), reg);
  assert.deepEqual(fs.readFileSync(path.join(root, "a.txt")), Buffer.from("uno\r\ndos\n"));
  fs.rmSync(root, { recursive: true, force: true });
});

test("grep encuentra texto dentro de los ficheros UTF-16, con rg y sin él", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-utf16-grep-"));
  fs.writeFileSync(path.join(root, "le.reg"), utf16le(REG));
  fs.writeFileSync(path.join(root, "be.sln"), utf16be("Project(\"x\") = \"Señor\"\r\nEndProject\r\n"));
  fs.writeFileSync(path.join(root, "sinbom.rc"), utf16le("IDS_HOLA \"Señor sin BOM\"\r\n", false));
  const ctx = newCtx(root);
  try {
    for (const rg of ["1", "0"]) {
      process.env.VIPCODE_RIPGREP = rg;
      let result = await run(ctx, "grep", { pattern: "Señor" });
      assert.match(result.output, /^le\.reg:4: "Nombre"="Señor café"$/m, `rg=${rg}\n${result.output}`);
      assert.match(result.output, /^be\.sln:1: Project\("x"\) = "Señor"$/m, `rg=${rg}\n${result.output}`);
      // La BOM no se cuela en la primera línea
      result = await run(ctx, "grep", { pattern: "^Windows Registry" });
      assert.match(result.output, /^le\.reg:1: Windows Registry Editor Version 5\.00$/m, `rg=${rg}\n${result.output}`);
      // Sin BOM: rg solo lo entiende si se le pide ese fichero; sin rg, siempre
      result = await run(ctx, "grep", { pattern: "sin BOM", path: "sinbom.rc" });
      assert.equal(result.output, 'sinbom.rc:1: IDS_HOLA "Señor sin BOM"', `rg=${rg}`);
      if (rg === "0") {
        result = await run(ctx, "grep", { pattern: "sin BOM" });
        assert.equal(result.output, 'sinbom.rc:1: IDS_HOLA "Señor sin BOM"');
      }
    }
  } finally {
    delete process.env.VIPCODE_RIPGREP;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
