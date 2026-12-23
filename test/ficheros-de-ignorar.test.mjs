// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// git (en las instantáneas) y rg (en las búsquedas) leen solos los .gitignore y parecidos del proyecto. Uno que no sea un fichero
// normal no puede dejarlos esperando ni agotar la memoria. Aquí solo hay tuberías, /dev/null y ficheros pequeños o con hueco
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-ignorar-"));
process.env.VIPCODE_HOME = path.join(HOME, ".vipcode");
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
for (const name of Object.keys(process.env)) {
  if (name.startsWith("GIT_")) {
    delete process.env[name];
  }
}

const { Snapshots } = await import("../dist/snapshot.js");
const { oddForGit, oddForSearch } = await import("../dist/odd-files.js");
const windows = process.platform === "win32" && "en Windows no hay tuberías con nombre";

const write = (file, text = "hola\n") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const pipe = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  execFileSync("mkfifo", [file]);
};
const huge = (file) => {
  write(file, "");
  fs.truncateSync(file, 33 * 1024 * 1024);
};
function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(HOME, "proyecto-")));
  write(path.join(root, "src", "a.txt"));
  write(path.join(root, "dist", "b.txt"));
  return root;
}
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function repo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  write(path.join(dir, "a.txt"));
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "uno");
  return dir;
}
test("seguridad: las instantáneas no se quedan esperando ni leen sin fin, y se dice una sola vez", { skip: windows }, async () => {
  const cases = {
    ".gitignore": pipe,
    "src/.gitattributes": pipe,
    "src/.gitignore": huge,
    // Las que no se miran, si el proyecto dice que sí
    "node_modules/x/.gitignore": (file) => (pipe(file), write(path.join(path.dirname(file), "..", "..", ".gitignore"), "!node_*/\n")),
    // Un repositorio dentro del proyecto: git lee en qué commit está
    "sub/.git/refs/heads/main": (file) => (repo(path.join(path.dirname(file), "..", "..", "..")), pipe(file)),
    "sub/.git/HEAD": (file) => (repo(path.join(path.dirname(file), "..")), fs.rmSync(file), fs.symlinkSync("/dev/null", file)),
    "sub/.git": pipe,
  };
  for (const [name, make] of Object.entries(cases)) {
    const root = project();
    const snapshots = new Snapshots(root, true);
    snapshots.maxMs = 5000;
    const said = [];
    snapshots.onDisabled = (reason) => said.push(reason);
    assert.ok(await snapshots.track(), name);
    make(path.join(root, name));
    const started = Date.now();
    assert.equal(await snapshots.track(), null, name);
    assert.equal(await snapshots.track(), null, name);
    assert.ok(Date.now() - started < 4000, `${name}: no se espera a nada`);
    assert.equal(said.length, 1, name);
    assert.match(said[0], /no es un fichero normal|es un enlace|no es una carpeta/, name);
    // Al quitarlo, vuelven
    fs.rmSync(path.join(root, name.split("/")[0]), { recursive: true });
    fs.rmSync(path.join(root, ".gitignore"), { force: true });
    assert.ok(await snapshots.track(), name);
    assert.equal(snapshots.disabledReason, "");
  }
});

test("las instantáneas se quitan si git tarda demasiado, y se dice", { skip: windows }, async () => {
  const root = project();
  const snapshots = new Snapshots(root, true);
  assert.ok(await snapshots.track());
  const said = [];
  snapshots.onDisabled = (reason) => said.push(reason);
  write(path.join(root, "src", "a.txt"), "otra\n");
  snapshots.maxMs = 1;
  assert.equal(await snapshots.track(), null);
  assert.match(snapshots.disabledReason, /demasiado grande/);
  assert.equal(await snapshots.track(), null);
  assert.deepEqual(said, ["el proyecto es demasiado grande para hacerlas rápido"]);
});

test("un proyecto normal, con repositorios dentro, no tiene nada raro", async () => {
  const root = project();
  repo(path.join(root, "sub"));
  write(path.join(root, ".gitignore"), "# reglas\nnode_modules/\n!.env.example\n");
  write(path.join(root, "src", ".gitattributes"), "* text=auto\n");
  write(path.join(root, "node_modules", ".gitignore"), "*\n");
  assert.equal(await oddForGit(root, ["node_modules"]), null);
  assert.equal(await oddForSearch(root), null);
});
