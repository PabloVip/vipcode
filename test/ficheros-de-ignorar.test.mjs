// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// git (en las instantáneas) y rg (en las búsquedas) leen solos los .gitignore y parecidos del proyecto. Uno que no sea un fichero
// normal no puede dejarlos esperando ni agotar la memoria. Aquí solo hay tuberías, /dev/null y ficheros pequeños o con hueco
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-ignorar-"));
process.env.VIPCODE_HOME = path.join(HOME, ".vipcode");
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
for (const name of Object.keys(process.env)) {
  if (name.startsWith("GIT_")) {
    delete process.env[name];
  }
}

const { CORE_TOOLS, runTool } = await import("../dist/tools.js");
const { Snapshots } = await import("../dist/snapshot.js");
const { oddForGit, oddForSearch } = await import("../dist/odd-files.js");
const windows = process.platform === "win32" && "en Windows no hay tuberías con nombre";
const noRg = spawnSync("rg", ["--version"]).status !== 0 && "no está instalado rg";

const write = (file, text = "hola\n") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const pipe = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  execFileSync("mkfifo", [file]);
};
// Justo por encima del tope de cada uno: si la protección fallara, tampoco gastarían mucha memoria
const huge = (bytes) => (file) => {
  write(file, "");
  fs.truncateSync(file, bytes);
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
// Si la protección fallara, se para a los 10 segundos y la prueba no pasa
const search = (root, args, name = "grep") => runTool(CORE_TOOLS, name, JSON.stringify(args), { root, readTimes: new Map(), ask: async () => ({ allow: true }), signal: AbortSignal.timeout(10000) }, false).then((result) => result.output);

test("seguridad: grep no se queda esperando ni lee sin fin por un fichero de ignorar, y lo dice", { skip: windows || noRg }, async () => {
  const cases = {
    ".ignore": pipe,
    ".gitignore": huge(600 * 1024),
    "src/.rgignore": pipe,
    ".git/info/exclude": pipe,
    // Un «!» hace que rg entre también en una carpeta oculta
    ".oculta/.ignore": (file) => (pipe(file), write(path.join(path.dirname(file), "..", ".gitignore"), "\ufeff!.oculta\n")),
    "src/.gitignore": (file) => fs.symlinkSync("/dev/null", file),
    // Fuera de un repositorio rg no hace caso al .gitignore, y entra en lo que descarta aunque al lado haya uno
    "medio/fuera/.ignore": (file) => {
      const root = path.join(path.dirname(file), "..", "..");
      pipe(file);
      write(path.join(root, "medio", ".gitignore"), "fuera/\n");
      for (const name of ["a", "z"]) {
        write(path.join(root, name, ".git", "HEAD"), "ref: refs/heads/main\n");
      }
    },
    ".git": (file) => {
      write(file, "gitdir: otra\n");
      pipe(path.join(path.dirname(file), "otra", "commondir"));
    },
  };
  for (const [name, make] of Object.entries(cases)) {
    const root = project();
    make(path.join(root, name));
    const output = await search(root, { pattern: "hola" });
    // Sin los ficheros de ignorar se salta lo mismo que sin rg
    assert.match(output, /^src\/a\.txt:1: hola$/m, name);
    assert.doesNotMatch(output, /dist\/b\.txt/, name);
    assert.match(output, /sin tener en cuenta los \.gitignore y parecidos: .* no es un fichero normal/, name);
    assert.match(await search(root, { pattern: "**/a.txt" }, "glob"), /src\/a\.txt/, name);
  }
  // Tampoco si es tu configuración de rg la que le dice que entre en las ocultas
  const hidden = project();
  pipe(path.join(hidden, ".oculta", ".ignore"));
  assert.equal(await oddForSearch(hidden), null);
  write(path.join(HOME, "rgrc"), "--hidden\n");
  process.env.RIPGREP_CONFIG_PATH = path.join(HOME, "rgrc");
  try {
    assert.match(await search(hidden, { pattern: "hola" }), /^src\/a\.txt:1: hola$/m);
  } finally {
    delete process.env.RIPGREP_CONFIG_PATH;
  }
  // Los de las carpetas de arriba también los lee
  const root = project();
  pipe(path.join(root, ".ignore"));
  for (const where of ["src", "src/a.txt"]) {
    assert.match(await search(root, { pattern: "hola", path: where }), /^src\/a\.txt:1: hola$/m, where);
  }
});

test("grep sigue haciendo caso a los ficheros de ignorar normales, también enlazados y en un worktree", { skip: noRg }, async () => {
  const main = repo(path.join(HOME, "principal"));
  const tree = path.join(HOME, "arbol");
  git(main, "worktree", "add", "-q", tree);
  fs.appendFileSync(path.join(main, ".git", "info", "exclude"), "privado\n");
  write(path.join(tree, "privado", "x.txt"));
  write(path.join(tree, "node_modules", "x.txt"));
  write(path.join(tree, "generado", "x.txt"));
  write(path.join(tree, "dist", "x.txt"));
  if (process.platform === "win32") {
    write(path.join(tree, ".gitignore"), "generado\n");
  } else {
    write(path.join(HOME, "reglas"), "generado\n");
    fs.symlinkSync(path.join(HOME, "reglas"), path.join(tree, ".gitignore"));
  }
  assert.equal(await oddForSearch(tree), null);
  assert.deepEqual((await search(tree, { pattern: "hola" })).split("\n").sort(), ["a.txt:1: hola", "dist/x.txt:1: hola"]);
  if (process.platform !== "win32") {
    // En lo que descarta el proyecto no entra, así que lo que haya ahí da igual
    pipe(path.join(tree, "generado", ".ignore"));
    assert.equal(await oddForSearch(tree), null);
    assert.match(await search(tree, { pattern: "hola" }), /^a\.txt:1: hola$/m);
  }
  // Si se pide, también en node_modules
  assert.equal(await search(tree, { pattern: "hola", path: "node_modules" }), "node_modules/x.txt:1: hola");
});

test("grep se para si rg no termina, y da lo que ha encontrado", { skip: windows || noRg }, async () => {
  const root = project();
  const bin = path.join(HOME, "bin");
  write(path.join(bin, "rg"), '#!/bin/sh\n[ "$1" = --version ] && exit 0\necho "./src/a.txt:1:hola"\nprintf "./src/a.t"\nexec sleep 20\n');
  fs.chmodSync(path.join(bin, "rg"), 0o755);
  // En otro proceso: la ruta de rg se busca una sola vez
  const code = `const { CORE_TOOLS, runTool } = await import(${JSON.stringify(new URL("../dist/tools.js", import.meta.url).href)});
    const result = await runTool(CORE_TOOLS, "grep", '{"pattern":"hola"}', { root: ${JSON.stringify(root)}, readTimes: new Map(), ask: async () => ({ allow: true }) }, false);
    console.log(result.output);`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 15000, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, VIPCODE_SEARCH_MS: "500" } });
  assert.match(run.stdout, /^src\/a\.txt:1: hola\n\[la búsqueda tardaba demasiado y se ha parado[^\n]*\n$/, run.stderr);
});

test("seguridad: las instantáneas no se quedan esperando ni leen sin fin, y se dice una sola vez", { skip: windows }, async () => {
  const cases = {
    ".gitignore": pipe,
    "src/.gitattributes": pipe,
    "src/.gitignore": huge(17 * 1024 * 1024),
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

test("las instantáneas se quitan si git tarda demasiado, y se dice", { skip: windows }, async (t) => {
  const root = project();
  // Un git que tarda siempre en «git add»: con el de verdad y un tope muy corto, a veces le da tiempo
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const slow = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-git-lento-"));
  fs.writeFileSync(path.join(slow, "git"), `#!/bin/sh\n[ -f "${slow}/lento" ] && case " $* " in *" add "*) exec sleep 20;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${slow}${path.delimiter}${before}`;
  t.after(() => {
    process.env.PATH = before;
    fs.rmSync(slow, { recursive: true, force: true });
  });
  const snapshots = new Snapshots(root, true);
  assert.ok(await snapshots.track());
  const said = [];
  snapshots.onDisabled = (reason) => said.push(reason);
  write(path.join(root, "src", "a.txt"), "otra\n");
  fs.writeFileSync(path.join(slow, "lento"), "");
  snapshots.maxMs = 200;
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

test("seguridad: miles de reglas y de carpetas no paran la interfaz mientras se comprueban", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-reglas-"));
  let dir = root;
  for (let level = 0; level < 30; level++) {
    fs.writeFileSync(path.join(dir, ".gitignore"), Array.from({ length: 1000 }, (_, i) => `n${level}-${i}\n`).join("") + "!z*a\n");
    dir = path.join(dir, "Z");
    fs.mkdirSync(dir);
  }
  for (let i = 0; i < 3000; i++) {
    fs.mkdirSync(path.join(dir, `D${i}`));
  }
  let last = Date.now();
  let longest = 0;
  const timer = setInterval(() => {
    longest = Math.max(longest, Date.now() - last);
    last = Date.now();
  }, 5);
  assert.equal(await oddForGit(root, []), null);
  await new Promise((resolve) => setTimeout(resolve, 10));
  clearInterval(timer);
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(longest < 1000, `se ha parado ${longest} ms`);
});

test("comodines: comparan igual que siempre y no se atascan con un patrón hecho para eso", async () => {
  const { wildcardMatch } = await import("../dist/match.js");
  const yes = [["*", ""], ["*", "a\nb"], ["**", "x"], ["npm run *", "npm run test"], ["gemini/*", "gemini/"], ["*.md", "a.md"], ["a*b*c", "a1b2b3c"], ["*ab*ab", "abab"], ["a.b", "a.b"], ["(x)*[y]", "(x)z[y]"]];
  const no = [["a", "ab"], ["npm run *", "npm run"], ["*.md", "a.mdx"], ["a*a", "a"], ["*ab*ab", "ab"], ["a*b*c", "acb"], ["a.b", "axb"], ["A*", "a1"], ["", "a"]];
  for (const [pattern, text] of yes) {
    assert.ok(wildcardMatch(pattern, text), `${pattern} · ${text}`);
  }
  for (const [pattern, text] of no) {
    assert.ok(!wildcardMatch(pattern, text), `${pattern} · ${text}`);
  }
  // Al azar, contra una expresión regular (con textos cortos no se atasca)
  let seed = 7;
  const random = (max) => (seed = (seed * 48271) % 2147483647) % max;
  const word = (letters, max) => Array.from({ length: random(max) }, () => letters[random(letters.length)]).join("");
  for (let i = 0; i < 20000; i++) {
    const [pattern, text] = [word("ab*", 7), word("ab", 9)];
    assert.equal(wildcardMatch(pattern, text), new RegExp(`^${pattern.replaceAll("*", ".*")}$`).test(text), `${pattern} · ${text}`);
  }
  const started = Date.now();
  assert.ok(!wildcardMatch(`${"*a".repeat(5000)}*b`, "a".repeat(20000)));
  assert.ok(Date.now() - started < 1000);
});

test("seguridad: un patrón de .gitignore o de ls hecho para atascar no deja vipcode colgado", { skip: process.platform === "win32" && "Windows no admite nombres tan largos" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-atasco-"));
  const name = "a".repeat(200);
  fs.mkdirSync(path.join(root, name));
  fs.writeFileSync(path.join(root, ".gitignore"), `${name}/\n!${"*a".repeat(12)}*b\n`);
  for (const part of ["objects", "refs"]) {
    fs.mkdirSync(path.join(root, ".git", part), { recursive: true });
  }
  fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  // Se queda ocupado el hilo entero, así que va en otro proceso y con un tiempo máximo
  const url = (file) => JSON.stringify(pathToFileURL(path.resolve("dist", file)).href);
  const code = `const odd = await import(${url("odd-files.js")}); const { linksOutside } = await import(${url("permissions.js")});
    const root = ${JSON.stringify(root)}; await odd.oddForGit(root, []); await odd.oddForSearch(root); linksOutside("ls ${"*a".repeat(12)}*b", root); console.log("sigue");`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 10000, killSignal: "SIGKILL" });
  fs.rmSync(root, { recursive: true, force: true });
  assert.match(run.stdout, /sigue/, run.stderr || "se ha quedado colgado");
});
