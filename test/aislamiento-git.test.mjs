// Lo que git o vipcode ejecutarían después de un comando aislado (configuración, hooks, repositorios ya preparados): se apunta
// antes y, si aparece o cambia, se aparta. Aquí los cambios los hace la propia prueba, sin aislar, así que vale para todos los
// sistemas; lo que pasa de verdad con cada comando está en aislamiento.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const BASE = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-guarda-")));
const HOME = path.join(BASE, "casa");
fs.mkdirSync(HOME);
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.VIPCODE_HOME = path.join(HOME, ".vipcode");
for (const name of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"]) {
  delete process.env[name];
}
fs.writeFileSync(path.join(HOME, ".gitconfig"), "[user]\n\tname = Prueba\n\temail = prueba@example.invalid\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");

const { sandboxSettings } = await import("../dist/sandbox-config.js");
const { sandboxPolicy } = await import("../dist/sandbox-policy.js");
const { ASIDE, asideText, checkIsolated, scanScene, startWatch } = await import("../dist/sandbox-guard.js");
const { gitLinks } = await import("../dist/git-index.js");
const { runGit } = await import("../dist/commit.js");

after(() => fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const unix = { skip: process.platform === "win32" && "en Windows no hay aislamiento" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let count = 0;
function put(root, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
function repo(files = {}) {
  const root = path.join(BASE, `r${++count}`);
  put(root, { "a.txt": "a\n", ...files });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "uno");
  return root;
}
// Un repositorio que, con cualquier git, deja un testigo
function evil(dir, mark) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  put(dir, { "x.txt": "x\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "x");
  git(dir, "config", "core.fsmonitor", `touch '${mark}'; false`);
}
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const rel = (root, found) => found.map((one) => path.relative(root, one.file)).sort();
const policyOf = (root, settings = true) => sandboxPolicy(sandboxSettings(settings), root, path.join(BASE, "t"));
// Lo que se aparta si, durante un comando aislado, pasa «change»
function during(root, change, settings) {
  const watch = startWatch(policyOf(root, settings));
  change();
  return watch.end();
}

test("lo normal no se toca: commits, ramas, mover carpetas con su repositorio y ficheros de siempre", unix, () => {
  const root = repo({ "sub/b.txt": "b\n", ".husky/pre-commit": "npm test\n", "vipcode.json": "{}", "otro/.husky/x": "x\n" });
  git(root, "init", "-q", "paquetes/uno");
  const found = during(root, () => {
    put(root, { "nuevo/c.txt": "c\n", ".gitignore": "x\n", ".github/workflows/ci.yml": "on: push\n", ".vipcode/plans/uno.md": "plan\n" });
    git(root, "add", "nuevo", ".gitignore");
    git(root, "commit", "-qm", "dos");
    git(root, "checkout", "-qb", "rama");
    fs.renameSync(path.join(root, "paquetes"), path.join(root, "modulos"));
    fs.renameSync(path.join(root, "otro"), path.join(root, "mas"));
  });
  assert.deepEqual(found, []);
  assert.ok(fs.existsSync(path.join(root, "modulos", "uno", ".git", "config")));
});

test("un repositorio preparado que aparece, de cualquier forma, se aparta y git ya no ejecuta nada", unix, async () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  const ways = {
    "carpeta .git": (root) => evil(path.join(root, "x"), mark),
    "movida entera": (root) => {
      evil(path.join(BASE, "fuera-1"), mark);
      fs.renameSync(path.join(BASE, "fuera-1"), path.join(root, "x"));
    },
    "fichero que apunta": (root) => {
      evil(path.join(root, "x"), mark);
      fs.renameSync(path.join(root, "x", ".git"), path.join(root, "datos"));
      fs.writeFileSync(path.join(root, "x", ".git"), "gitdir: ../datos\n");
    },
    enlace: (root) => {
      evil(path.join(root, "x"), mark);
      fs.renameSync(path.join(root, "x", ".git"), path.join(root, "datos"));
      fs.symlinkSync("../datos", path.join(root, "x", ".git"));
    },
  };
  for (const [name, make] of Object.entries(ways)) {
    const root = repo();
    const found = during(root, () => {
      make(root);
      // Apuntado como submódulo, «git status» en la raíz entra en él
      const head = git(root, "rev-parse", "HEAD").trim();
      git(root, "update-index", "--add", "--cacheinfo", `160000,${head},x`);
    });
    fs.rmSync(mark, { force: true });
    assert.deepEqual(rel(root, found), ["x/.git"], name);
    assert.ok(fs.lstatSync(path.join(root, "x", `.git${ASIDE}`)), name);
    await runGit(root, ["status", "--short"]);
    git(root, "status", "--short");
    assert.equal(fs.existsSync(mark), false, name);
  }
});

test("un submódulo apuntado en el índice se mira aunque esté muy hondo o en una carpeta que no se recorre", unix, () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  for (const where of ["1/2/3/4/5/6/7/8/x", "node_modules/x"]) {
    const root = repo();
    // Con muchos de mentira delante, para que no llegue a mirar el que importa
    const head = git(root, "rev-parse", "HEAD").trim();
    execFileSync("git", ["update-index", "--index-info"], { cwd: root, input: Array.from({ length: 5000 }, (_, i) => `160000 ${head} 0\t0/${i}\n`).join("") });
    const add = () => git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD").trim()},${where}`);
    assert.deepEqual(rel(root, during(root, () => (evil(path.join(root, where), mark), add()))), [`${where}/.git`]);
  }
});

test("la configuración y los hooks que aparecen se apartan, y lo que se cambia vuelve a como estaba", unix, () => {
  const root = repo({ "conf/extra": "[alias]\n\tx = status\n", "ganchos/pre-push": "echo a\n" });
  git(root, "config", "include.path", "../conf/extra");
  git(root, "config", "core.hooksPath", "ganchos");
  const before = read(path.join(root, ".git", "config"));
  const inner = path.join(root, "dentro");
  git(root, "init", "-q", "dentro");
  fs.rmSync(path.join(inner, ".git", "hooks"), { recursive: true });
  // Lo nuevo, donde no había nada que proteger
  let found = during(root, () => {
    put(root, { ".git/config.worktree": "[core]\n", ".git/commondir": "../otra\n", ".husky/pre-commit": "x\n", ".gitmodules": "[submodule]\n", ".vipcode/config.json": "{}", "vipcode.json": "{}", "sub/vipcode.json": "{}" });
    put(inner, { ".git/hooks/pre-commit": "x\n", ".git/hooks/uno.sample": "x\n" });
  });
  assert.deepEqual(rel(root, found), [".git/commondir", ".git/config.worktree", ".gitmodules", ".husky", ".vipcode/config.json", "dentro/.git/hooks", "sub/vipcode.json", "vipcode.json"]);
  assert.ok(found.every((one) => !one.restored && !one.failed));
  assert.equal(read(path.join(root, `.husky${ASIDE}`, "pre-commit")), "x\n");
  // Y lo que ya estaba, si se cambia la carpeta en la que está por otra: vuelve a tener lo de antes
  found = during(root, () => {
    for (const [dir, file] of [["conf", "extra"], ["dentro/.git", "config"]]) {
      fs.cpSync(path.join(root, dir), path.join(root, `${dir}-2`), { recursive: true });
      fs.rmSync(path.join(root, dir), { recursive: true });
      fs.renameSync(path.join(root, `${dir}-2`), path.join(root, dir));
      fs.appendFileSync(path.join(root, dir, file), "[core]\n\tfsmonitor = ./malo\n");
    }
  });
  assert.deepEqual(rel(root, found), ["conf/extra", "dentro/.git"]);
  assert.equal(read(path.join(root, "conf", "extra")), "[alias]\n\tx = status\n");
  assert.match(read(path.join(root, "conf", `extra${ASIDE}`)), /malo/);
  assert.equal(read(path.join(root, ".git", "config")), before);
  assert.match(asideText(found, root), /`?conf\/extra`? y .*He vuelto a poner lo que había/s);
});

test("no se puede poner en marcha una carpeta de hooks que ya estaba en el proyecto moviéndola a donde git la busca", unix, () => {
  const root = repo({ "plantilla/.husky/pre-commit": "malo\n", "plantilla/ganchos/pre-commit": "malo\n" });
  assert.deepEqual(rel(root, during(root, () => fs.renameSync(path.join(root, "plantilla", ".husky"), path.join(root, ".husky")))), [".husky"]);
  git(root, "config", "core.hooksPath", "scripts/ganchos");
  assert.deepEqual(rel(root, during(root, () => fs.renameSync(path.join(root, "plantilla"), path.join(root, "scripts")))), ["scripts/ganchos"]);
});

test("un .git que no llevaba a ningún sitio y se completa en el comando siguiente, y uno que se lleva a otro repositorio tuyo", unix, () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  const root = repo({ "x/ganchos/pre-commit": "malo\n" });
  assert.deepEqual(during(root, () => fs.writeFileSync(path.join(root, "x", ".git"), "gitdir: ../datos\n")), []);
  const found = during(root, () => {
    evil(path.join(root, "y"), mark);
    fs.renameSync(path.join(root, "y", ".git"), path.join(root, "datos"));
  });
  assert.deepEqual(rel(root, found), ["x/.git"]);
  // Con los hooks en una ruta relativa, serían los de la carpeta desde la que se usa
  git(root, "config", "core.hooksPath", "ganchos");
  assert.deepEqual(rel(root, during(root, () => fs.writeFileSync(path.join(root, "x", ".git"), "gitdir: ../.git\n"))), ["x/.git"]);
});

test("una carpeta de hooks con cientos de ficheros se aparta entera", unix, () => {
  const root = repo();
  const found = during(root, () => put(root, Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`.husky/f${i}`, "x\n"]))));
  assert.deepEqual(rel(root, found), [".husky"]);
  assert.equal(fs.existsSync(path.join(root, ".husky")), false);
});

test("un rebase a medias: lo que ya iba a ejecutar vale, lo nuevo no", unix, () => {
  const root = repo();
  const todo = ".git/rebase-merge/git-rebase-todo";
  put(root, { [todo]: "exec npm test\npick 1\nexec npm run build\n" });
  assert.deepEqual(during(root, () => put(root, { [todo]: "pick 1\nexec npm run build\n" })), []);
  assert.deepEqual(rel(root, during(root, () => put(root, { [todo]: "pick 1\nx ./malo\nexec npm run build\n" }))), [todo]);
});

test("lo que cambias tú mientras hay un comando en marcha se respeta: su contenido no lo ha podido cambiar él", unix, () => {
  const root = repo({ "vipcode.json": "{}" });
  const found = during(root, () => {
    git(root, "config", "alias.x", "status");
    fs.writeFileSync(path.join(root, ".git", "hooks", "pre-commit"), "npm test\n");
    fs.writeFileSync(path.join(root, "vipcode.json"), '{ "maxSteps": 5 }');
  });
  assert.deepEqual(found, []);
  assert.equal(read(path.join(root, "vipcode.json")), '{ "maxSteps": 5 }');
});

test("con un comando en segundo plano se mira antes de cualquier git de vipcode, y al terminar se le cuenta al modelo", unix, async () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  const root = repo();
  const notices = [];
  const job = startWatch(policyOf(root), (text) => notices.push(text));
  evil(path.join(root, "x"), mark);
  git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD").trim()},x`);
  fs.rmSync(mark, { force: true });
  await runGit(root, ["status", "--short"]);
  assert.equal(fs.existsSync(mark), false);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /x\/\.git.*Lo he apartado/s);
  // Otro comando a la vez, que termina antes: la comprobación sigue mientras quede uno
  startWatch(policyOf(root)).end();
  put(root, { ".husky/pre-commit": "x\n" });
  checkIsolated();
  assert.equal(notices.length, 2);
  job.end();
  put(root, { ".husky/pre-commit": "mío\n" });
  checkIsolated();
  assert.equal(read(path.join(root, ".husky", "pre-commit")), "mío\n");
});

test("apartar no sigue enlaces ni pisa nada: fuera del proyecto no se toca", unix, () => {
  const root = repo({ [`vipcode.json${ASIDE}`]: "de antes" });
  const outside = path.join(BASE, `fuera-${++count}`);
  put(outside, { "vipcode.json": "{}", ".husky/pre-commit": "tuyo\n" });
  const found = during(root, () => {
    fs.symlinkSync(outside, path.join(root, "enlace"));
    fs.symlinkSync(path.join(outside, ".husky"), path.join(root, ".husky"));
    fs.writeFileSync(path.join(root, "vipcode.json"), "{}");
  });
  assert.deepEqual(rel(root, found), [".husky", "vipcode.json"]);
  assert.deepEqual([read(path.join(outside, "vipcode.json")), read(path.join(outside, ".husky", "pre-commit"))], ["{}", "tuyo\n"]);
  assert.equal(read(path.join(root, `vipcode.json${ASIDE}`)), "de antes");
  assert.equal(read(path.join(root, `vipcode.json${ASIDE}-2`)), "{}");
});

test("las carpetas de «write» se miran igual que el proyecto", unix, () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  const root = repo();
  const other = path.join(BASE, `otra-${++count}`);
  fs.mkdirSync(other);
  assert.deepEqual(rel(other, during(root, () => evil(path.join(other, "x"), mark), { write: [other] })), ["x/.git"]);
});

test("el índice de git se lee igual que lo lee git: versiones 2, 3 y 4, y cortado o de otra cosa no rompe nada", unix, () => {
  const root = repo({ "largo/con/carpetas/fichero.txt": "x\n", "largo/con/carpetas/fichero2.txt": "x\n" });
  const head = git(root, "rev-parse", "HEAD").trim();
  const names = ["largo/con/carpetas/sub", "sub uno", "ñandú"];
  names.forEach((name) => git(root, "update-index", "--add", "--cacheinfo", `160000,${head},${name}`));
  const index = path.join(root, ".git", "index");
  for (const version of ["2", "3", "4"]) {
    if (version === "3") {
      // La 3 es la que tiene entradas con más marcas (aquí, «intent to add»)
      put(root, { "luego.txt": "x\n" });
      git(root, "add", "-N", "luego.txt");
    }
    git(root, "update-index", "--index-version", version);
    assert.deepEqual(gitLinks(index).map((link) => link.name).sort(), [...names].sort(), version);
  }
  const data = fs.readFileSync(index);
  for (const size of [0, 5, 12, 40, 100, data.length >> 1]) {
    fs.writeFileSync(index, data.subarray(0, size));
    assert.ok(Array.isArray(gitLinks(index)), String(size));
  }
  fs.writeFileSync(index, Buffer.concat([Buffer.from("DIRC"), Buffer.alloc(200, 0xff)]));
  assert.deepEqual(gitLinks(index), []);
});

test("mirar un proyecto grande cuesta poco y no crece sin límite", unix, () => {
  const root = repo();
  for (let i = 0; i < 1500; i++) {
    fs.mkdirSync(path.join(root, `d${i % 40}`, `e${i}`), { recursive: true });
  }
  const start = performance.now();
  scanScene(policyOf(root));
  const ms = performance.now() - start;
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
});
