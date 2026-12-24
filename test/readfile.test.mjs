// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-readfile-"));
// Lo que se comprueba está en español, y el sistema puede estar en otro idioma
process.env.VIPCODE_LANG = "es";
process.env.VIPCODE_HOME = path.join(HOME, ".vipcode");
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const { readRegular, regularSize } = await import("../dist/readfile.js");
const { scanFiles } = await import("../dist/filelist.js");
const windows = process.platform === "win32" && "en Windows no hay tuberías con nombre, y los enlaces piden permisos";
const project = (name) => fs.mkdtempSync(path.join(HOME, `${name}-`));

// Aquí no se usa nunca /dev/zero: si la protección fallara, la prueba agotaría la memoria del ordenador. /dev/null es un
// dispositivo igual, pero vacío, y una tubería sin nadie al otro lado deja esperando a quien la abra
test("ficheros del proyecto: solo se lee lo que es un fichero normal", { skip: windows }, () => {
  const root = project("normal");
  const file = path.join(root, "a.txt");
  fs.writeFileSync(file, "hola");
  fs.symlinkSync(file, path.join(root, "enlace"));
  fs.symlinkSync("/dev/null", path.join(root, "dispositivo"));
  assert.equal(readRegular(file), "hola");
  assert.equal(readRegular(file, 4), "hola");
  assert.equal(readRegular(file, 3), null);
  assert.equal(readRegular(path.join(root, "enlace")), "hola");
  assert.equal(readRegular(path.join(root, "enlace"), 100, false), null);
  assert.equal(readRegular(path.join(root, "dispositivo")), null);
  assert.equal(readRegular(root), null);
  assert.equal(readRegular(path.join(root, "no-existe")), null);
});

test("ficheros del proyecto: uno de /proc que dice ocupar 0 y no se acaba no se lee", { skip: process.platform !== "linux" }, () => {
  const file = path.join(project("proc"), "vipcode.json");
  fs.symlinkSync("/proc/self/maps", file);
  assert.equal(readRegular(file), "");
  assert.equal(regularSize(file), null);
});

test("ficheros del proyecto: un .gitignore que es un enlace no se lee", { skip: windows }, async () => {
  const rules = path.join(HOME, "reglas");
  fs.writeFileSync(rules, "generado/\n");
  // Las mismas reglas en un fichero normal sí cuentan
  for (const link of [true, false]) {
    const root = project("gitignore");
    fs.mkdirSync(path.join(root, "generado"));
    fs.writeFileSync(path.join(root, "generado", "a.txt"), "x");
    if (link) {
      fs.symlinkSync(rules, path.join(root, ".gitignore"));
    } else {
      fs.copyFileSync(rules, path.join(root, ".gitignore"));
    }
    const { files } = await scanFiles(root);
    assert.equal(files.includes("generado/a.txt"), link, files.join(" "));
  }
});

// Leer una tubería para el hilo entero, así que cada cosa va en su proceso, con un tiempo máximo
const dist = (name) => JSON.stringify(pathToFileURL(path.resolve("dist", name)).href);
const tool = (root, name, args) =>
  `const { CORE_TOOLS, runTool } = await import(${dist("tools.js")});
  const result = await runTool(CORE_TOOLS, "${name}", ${JSON.stringify(JSON.stringify(args))}, { root: ${root}, readTimes: new Map(), ask: async () => ({ allow: true }) }, false);
  if (!/no es un fichero normal/.test(result.output)) throw new Error(result.output)`;
const cases = {
  "el .gitignore": { pipe: ".gitignore", code: (root) => `await (await import(${dist("filelist.js")})).scanFiles(${root})` },
  "un comando .md": { pipe: "ordenes/a.md", code: (root) => `(await import(${dist("frontmatter.js")})).readMarkdownDir([${root} + "/ordenes"], ${root})` },
  "la configuración de vipcode": {
    pipe: "vipcode.json",
    code: (root) => `const { App } = await import(${dist("app.js")});
      const { configNotices } = await import(${dist("config.js")});
      if (new App(${root}).trusted || !/vipcode\\.json no se puede leer, no es un fichero normal/.test(configNotices.join())) throw new Error("no lo dice")`,
  },
  "la configuración de git": { pipe: "sub/.git/config", code: (root) => `(await import(${dist("permissions.js")})).gitInternalPath("sub/a.txt", ${root})` },
  "la configuración de git, con los comandos aislados": {
    pipe: "fuera/config",
    files: { "sub/.git": "gitdir: ../fuera\n" },
    code: (root) => `(await import(${dist("sandbox-policy.js")})).gitDirsOf(${root} + "/sub")`,
  },
  "un fichero que lee el modelo": { pipe: "a.txt", code: (root) => tool(root, "read_file", { path: "a.txt" }) },
  "una imagen que lee el modelo": { pipe: "a.png", code: (root) => tool(root, "read_file", { path: "a.png" }) },
  "un fichero que escribe el modelo": { pipe: "a.txt", code: (root) => tool(root, "write_file", { path: "a.txt", content: "x" }) },
  "un fichero que edita el modelo": { pipe: "a.txt", code: (root) => tool(root, "edit_file", { path: "a.txt", old_string: "a", new_string: "b" }) },
};
for (const [name, { pipe, files = {}, code }] of Object.entries(cases)) {
  test(`ficheros del proyecto: una tubería en lugar de ${name} no deja vipcode colgado`, { skip: windows }, () => {
    const root = project("tuberia");
    fs.mkdirSync(path.dirname(path.join(root, pipe)), { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    execFileSync("mkfifo", [path.join(root, pipe)]);
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", `${code(JSON.stringify(root))}; console.log("sigue");`], { encoding: "utf8", timeout: 10000, killSignal: "SIGKILL" });
    assert.match(run.stdout, /sigue/, run.stderr || "se ha quedado esperando");
  });
}

test("seguridad: con una configuración del proyecto que no se puede leer no se confía en la carpeta", async () => {
  const { projectTrust, trustProject } = await import("../dist/trust.js");
  const root = project("enorme");
  trustProject(root);
  assert.equal(projectTrust(root).folderTrusted, true);
  const file = path.join(root, "vipcode.json");
  fs.writeFileSync(file, `{"maxSteps": 7}${" ".repeat(1024 * 1024)}`);
  const trust = projectTrust(root);
  assert.deepEqual([trust.trusted, trust.folderTrusted, trust.unreadable], [false, false, ["vipcode.json"]]);
  const run = spawnSync(process.execPath, [path.resolve("dist", "index.js"), "trust"], { cwd: root, encoding: "utf8", timeout: 30000 });
  assert.equal(run.status, 1);
  assert.match(run.stdout + run.stderr, /vipcode\.json no se puede leer.*pasa de 1 MB/);
  assert.equal(projectTrust(root).folderTrusted, false);
  // Un poco más pequeña, sí
  fs.writeFileSync(file, `{"maxSteps": 7}${" ".repeat(1000 * 1024)}`);
  assert.deepEqual(projectTrust(root).files, ["vipcode.json"]);
});
