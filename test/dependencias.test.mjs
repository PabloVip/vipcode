// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Lo que vipcode da por hecho de sus dependencias: si una versión nueva (o vieja) deja de cumplirlo, se ve aquí
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { ROOT, systemEnv, tempWorkspace } from "./helpers/mock-llm.mjs";

const SHELL = pathToFileURL(path.join(ROOT, "dist", "shell.js")).href;

// Argumentos que en Windows se salían de sus comillas al pasar por cmd.exe (GHSA-ghv9-86vm-4v8m y GHSA-m6qr-m48x-3xhh)
const HOSTILE = [
  '" & echo colado> colado.txt & "',
  '"&echo colado>colado.txt&"',
  "& echo colado> colado.txt",
  "a | b < c > d ^& (e)",
  'x\\\\" --colado',
  "C:\\una carpeta\\\\",
  "%PATH%",
  "!PATH!",
  "con espacios",
  "",
  "normal",
];

// Lo que hace cmd.exe con una línea: quita los ^ y busca &, |, < y > fuera de las comillas, que ahí son otra orden
function cmdPass(line) {
  let quoted = false;
  let text = "";
  let loose = "";
  for (let i = 0; i < line.length; i++) {
    if (!quoted && line[i] === "^") {
      text += line[++i] ?? "";
      continue;
    }
    if (line[i] === '"') {
      quoted = !quoted;
    } else if (!quoted && "&|<>".includes(line[i])) {
      loose += line[i];
    }
    text += line[i];
  }
  return { text, loose };
}

test("Windows: un argumento no puede colar otra orden al lanzar un .cmd (comprobado sobre la línea que recibiría cmd.exe)", () => {
  // Un proceso que se cree que está en Windows y en el que spawn solo apunta lo que le piden
  const script = `
    import cp from "node:child_process";
    import { EventEmitter } from "node:events";
    Object.defineProperty(process, "platform", { value: "win32" });
    const lines = [];
    cp.spawn = (command, args) => {
      lines.push(args.at(-1));
      return new EventEmitter();
    };
    const { spawnProgram } = await import(${JSON.stringify(SHELL)});
    for (const arg of ${JSON.stringify(HOSTILE)}) {
      spawnProgram("C:\\\\npm\\\\npm.cmd", [arg], {});
    }
    console.log(JSON.stringify(lines));
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const lines = JSON.parse(run.stdout);
  assert.equal(lines.length, HOSTILE.length);
  for (const [index, line] of lines.entries()) {
    // cmd /s quita las comillas de fuera. El .cmd le pasa los argumentos a su programa con %*, y cmd.exe los lee otra vez
    const first = cmdPass(line.slice(1, -1));
    const second = cmdPass(first.text);
    assert.equal(first.loose + second.loose, "", `se cuela otra orden con ${JSON.stringify(HOSTILE[index])}: ${line}`);
  }
});

test("Windows: a un .cmd le llegan los argumentos tal cual, y no se ejecuta lo que lleven dentro", { skip: process.platform !== "win32" && "solo en Windows" }, async () => {
  const { spawnProgram } = await import("../dist/shell.js");
  const ws = tempWorkspace({
    "eco.cjs": "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
    // Como los .cmd que instala npm: le pasan todo a su programa con %*
    "mi programa.cmd": `@"${process.execPath}" "%~dp0eco.cjs" %*\r\n`,
  });
  const file = path.join(ws.proj, "mi programa.cmd");
  const result = await new Promise((resolve, reject) => {
    const child = spawnProgram(file, HOSTILE, { cwd: ws.proj, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), HOSTILE);
  assert.ok(!ws.exists("colado.txt"), "se ha ejecutado lo que iba en un argumento");
  // Un salto de línea no se puede escapar: se rechaza antes de lanzar nada
  assert.throws(() => spawnProgram(file, ["a\r\necho colado> colado.txt"], { cwd: ws.proj }), TypeError);
  assert.ok(!ws.exists("colado.txt"));
  ws.cleanup();
});

test("LSP: el TypeScript que trae vipcode no se baja nada de npm al editar JavaScript", async () => {
  const ws = tempWorkspace({
    "package.json": JSON.stringify({ dependencies: { express: "^5.0.0" } }),
    "a.mjs": 'import express from "express";\nexport const app = express(;\n',
  });
  // Un npm de mentira, el primero del PATH: apunta que lo han llamado
  const bin = path.join(ws.dir, "bin");
  const called = path.join(ws.dir, "npm.txt");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\necho "$@" >> "${called}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "npm.cmd"), `@echo %* >> "${called}"\r\n`);
  // Con una carpeta personal vacía: los tipos se guardan en su caché
  const before = { ...process.env };
  Object.assign(process.env, systemEnv(ws.home), { PATH: `${bin}${path.delimiter}${process.env.PATH}`, XDG_CACHE_HOME: path.join(ws.home, "cache"), LOCALAPPDATA: path.join(ws.home, "local") });
  const { LspManager } = await import("../dist/lsp.js");
  const lsp = new LspManager(ws.proj, {});
  try {
    // El servidor funciona: ve el error de sintaxis
    assert.match(await lsp.report(path.join(ws.proj, "a.mjs"), false), /a\.mjs:2:\d+ error/);
    // Lo lanzaba enseguida, en segundo plano: se le da tiempo de sobra
    for (let i = 0; i < 30 && !fs.existsSync(called); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(!fs.existsSync(called), fs.existsSync(called) ? `ha lanzado: npm ${fs.readFileSync(called, "utf8")}` : "");
  } finally {
    await lsp.shutdown();
    for (const name of Object.keys(process.env)) {
      if (!(name in before)) {
        delete process.env[name];
      }
    }
    Object.assign(process.env, before);
    ws.cleanup();
  }
});
