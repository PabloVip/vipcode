// Lo que git o vipcode ejecutarían después de un comando aislado (configuración, hooks, repositorios ya preparados): se apunta
// antes y, si aparece o cambia, se avisa, sin tocarlo, y se pregunta antes de usar git. Aquí los cambios los hace la propia prueba,
// sin aislar, así que vale para todos los sistemas; lo que pasa de verdad con cada comando está en aislamiento.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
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
const { approved, approvedChild, changes, checkIsolated, doubtsIn, scanScene, settleDoubts, startWatch } = await import("../dist/sandbox-guard.js");
const { gitLinks } = await import("../dist/git-index.js");
const { gitRisk, trustsGit, unattendedGitRisk } = await import("../dist/git-risk.js");
const { expandCommand } = await import("../dist/commands.js");
const { runHooks } = await import("../dist/hooks.js");
const { Snapshots } = await import("../dist/snapshot.js");
const { trustProject } = await import("../dist/trust.js");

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
const policyOf = (root, settings = true) => sandboxPolicy(sandboxSettings(settings), root, path.join(BASE, "t"));
// De lo que se avisa si, durante un comando aislado, pasa «change»
function during(root, change, settings) {
  const policy = policyOf(root, settings);
  const before = scanScene(policy);
  change();
  return changes(before, scanScene(policy, before)).map((file) => path.relative(root, file)).sort();
}
// Todo lo que hay en una carpeta, con lo que tiene dentro cada fichero
function tree(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return `${file} ${entry.isSymbolicLink() ? fs.readlinkSync(file) : entry.isFile() ? fs.readFileSync(file, "latin1") : ""}`;
  }).sort();
}
// Muchas carpetas delante, para que el recorrido no llegue a lo demás
function crowd(root) {
  for (let i = 0; i < 3100; i++) {
    fs.mkdirSync(path.join(root, "informes", `d${i % 50}`, `e${i}`), { recursive: true });
  }
}
const link = (root, name) => git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD").trim()},${name}`);

test("de lo normal no se avisa: commits, ramas, mover carpetas con su repositorio y ficheros de siempre", unix, () => {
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

test("de un repositorio preparado que aparece, de cualquier forma, se avisa, no se toca y se pregunta antes de usar git", unix, async () => {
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
    const notices = [];
    const snapshots = new Snapshots(root, true);
    await snapshots.track();
    const watch = startWatch(policyOf(root), (text) => notices.push(text));
    make(root);
    // Apuntado como submódulo, «git status» en la raíz entra en él
    link(root, "x");
    fs.rmSync(mark, { force: true });
    const before = tree(root);
    assert.deepEqual(watch.end(), notices, name);
    assert.equal(notices.length, 1, name);
    assert.match(notices[0], /ha aparecido o cambiado `?x\/\.git`?:.*No lo he tocado/, name);
    assert.deepEqual(tree(root), before, name);
    // Todo lo que hace vipcode por su cuenta con git: la comprobación, las instantáneas, los hooks y los !`comando` de los tuyos
    assert.match(await gitRisk(root), /^x: /, name);
    await snapshots.track();
    await snapshots.track();
    const [hook] = await runHooks({ turnEnd: ["git status"] }, { event: "turnEnd", root });
    assert.match(hook.output, /No se ha ejecutado/, name);
    assert.match(await expandCommand({ name: "estado", template: "!`git status --short`" }, "", root), /no ejecutado: usa git/, name);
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
    assert.deepEqual(during(root, () => (evil(path.join(root, where), mark), link(root, where))), [`${where}/.git`]);
  }
});

test("se avisa de la configuración y los hooks que aparecen, y de los que se cambian cambiando la carpeta en la que están", unix, () => {
  const root = repo({ "conf/extra": "[alias]\n\tx = status\n", "ganchos/pre-push": "echo a\n" });
  git(root, "config", "include.path", '"../conf/ex\\"tra" # y un comentario');
  git(root, "config", "include.path", "../conf/extra");
  git(root, "config", "core.hooksPath", "ganchos");
  const inner = path.join(root, "dentro");
  git(root, "init", "-q", "dentro");
  fs.rmSync(path.join(inner, ".git", "hooks"), { recursive: true });
  // Lo nuevo, donde no había nada que proteger
  assert.deepEqual(
    during(root, () => {
      put(root, { ".git/config.worktree": "[core]\n", ".git/commondir": "../otra\n", ".husky/pre-commit": "x\n", ".gitmodules": "[submodule]\n", ".vipcode/config.json": "{}", "vipcode.json": "{}", "sub/vipcode.json": "{}" });
      put(inner, { ".git/hooks/pre-commit": "x\n", ".git/hooks/uno.sample": "x\n" });
    }),
    [".git/commondir", ".git/config.worktree", ".gitmodules", ".husky", ".vipcode/config.json", "dentro/.git/hooks", "sub/vipcode.json", "vipcode.json"],
  );
  // Y lo que ya estaba, si se cambia la carpeta en la que está por otra
  fs.rmSync(path.join(root, ".git", "commondir"));
  assert.deepEqual(
    during(root, () => {
      for (const [dir, file] of [["conf", "extra"], ["dentro/.git", "config"]]) {
        fs.cpSync(path.join(root, dir), path.join(root, `${dir}-2`), { recursive: true });
        fs.renameSync(path.join(root, dir), path.join(root, `${dir}-1`));
        fs.renameSync(path.join(root, `${dir}-2`), path.join(root, dir));
        fs.appendFileSync(path.join(root, dir, file), "[core]\n\tfsmonitor = ./malo\n");
      }
    }),
    ["conf/extra", "dentro/.git"],
  );
});

test("no se puede poner en marcha una carpeta de hooks que ya estaba en el proyecto moviéndola a donde git la busca", unix, () => {
  const root = repo({ "plantilla/.husky/pre-commit": "malo\n", "plantilla/ganchos/pre-commit": "malo\n" });
  assert.deepEqual(during(root, () => fs.renameSync(path.join(root, "plantilla", ".husky"), path.join(root, ".husky"))), [".husky"]);
  git(root, "config", "core.hooksPath", "scripts/ganchos");
  assert.deepEqual(during(root, () => fs.renameSync(path.join(root, "plantilla"), path.join(root, "scripts"))), ["scripts/ganchos"]);
});

test("un .git que no llevaba a ningún sitio y se completa en el comando siguiente, y uno que se lleva a otro repositorio tuyo", unix, () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  const root = repo({ "x/ganchos/pre-commit": "malo\n" });
  assert.deepEqual(during(root, () => fs.writeFileSync(path.join(root, "x", ".git"), "gitdir: ../datos\n")), []);
  const found = during(root, () => {
    evil(path.join(root, "y"), mark);
    fs.renameSync(path.join(root, "y", ".git"), path.join(root, "datos"));
  });
  assert.deepEqual(found, ["x/.git"]);
  // Con los hooks en una ruta relativa, serían los de la carpeta desde la que se usa
  git(root, "config", "core.hooksPath", "ganchos");
  assert.deepEqual(during(root, () => fs.writeFileSync(path.join(root, "x", ".git"), "gitdir: ../.git\n")), ["x/.git"]);
});

test("un rebase a medias: lo que ya iba a ejecutar vale, lo nuevo no", unix, () => {
  const root = repo();
  const todo = ".git/rebase-merge/git-rebase-todo";
  put(root, { [todo]: "exec npm test\npick 1\nexec npm run build\n" });
  assert.deepEqual(during(root, () => put(root, { [todo]: "pick 1\nexec npm run build\n" })), []);
  assert.deepEqual(during(root, () => put(root, { [todo]: "pick 1\nx ./malo\nexec npm run build\n" })), [todo]);
});

test("no se avisa de lo que cambias tú mientras hay un comando en marcha en algo que él no puede tocar", unix, () => {
  const root = repo({ "vipcode.json": "{}" });
  const found = during(root, () => {
    git(root, "config", "alias.x", "status");
    fs.writeFileSync(path.join(root, ".git", "hooks", "pre-commit"), "npm test\n");
    fs.writeFileSync(path.join(root, "vipcode.json"), '{ "maxSteps": 5 }');
  });
  assert.deepEqual(found, []);
});

test("cada cosa se avisa una vez, a la persona y al modelo, y lo que has aprobado sin aislar o editando no se avisa", unix, async () => {
  const root = repo();
  const notices = [];
  const job = startWatch(policyOf(root), (text) => notices.push(text));
  // Una edición aprobada, un comando aprobado y otro aislado que termina mientras tanto
  approved(() => put(root, { ".husky/pre-commit": "x\n" }));
  assert.equal(doubtsIn(root), null);
  const child = spawn("sh", ["-c", "read x; git init -q clonado; echo listo; read x; mkdir .githooks; echo x > .githooks/pre-commit"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
  approvedChild(child);
  child.stdin.write("\n");
  await once(child.stdout, "data");
  assert.deepEqual(startWatch(policyOf(root)).end(), []);
  child.stdin.end("\n");
  await once(child, "exit");
  assert.deepEqual(startWatch(policyOf(root)).end(), []);
  assert.deepEqual(notices, []);
  // Con los dos a la vez no se sabe de quién es: no se avisa, pero /commit preguntará
  assert.match(doubtsIn(root), /^`?clonado\/\.git`? ha aparecido/);
  settleDoubts(root);
  // Y lo que no
  put(root, { "vipcode.json": "{}" });
  checkIsolated();
  checkIsolated();
  assert.equal(notices.length, 1);
  assert.match(notices[0], /vipcode\.json/);
  assert.deepEqual(startWatch(policyOf(root)).end(), []);
  assert.deepEqual(job.end(), notices);
  assert.deepEqual(job.end(), notices);
  // Sin ninguno en marcha, lo que hagas tú no se mira
  put(root, { ".gitmodules": "[submodule]\n" });
  checkIsolated();
  assert.equal(notices.length, 1);
});

test("lo que ha aparecido cuenta aunque ya te fíes del git de la carpeta, hasta que dices que sí o lo quitas", unix, async () => {
  const root = repo();
  git(root, "config", "core.hooksPath", ".husky");
  trustProject(root, undefined, { git: true });
  assert.equal(trustsGit(root, root), true);
  const watch = startWatch(policyOf(root));
  put(root, { ".husky/pre-commit": "x\n" });
  watch.end();
  assert.equal(trustsGit(root, root), false);
  // Unos hooks son normales para gitRisk, pero estos no los has puesto tú: un hook tuyo que haga un commit los ejecutaría
  assert.equal(await gitRisk(root), null);
  assert.match(await unattendedGitRisk("git commit -am auto", root), /\.husky/);
  assert.equal(await unattendedGitRisk("npm test", root), null);
  settleDoubts(root);
  assert.deepEqual([trustsGit(root, root), await unattendedGitRisk("git commit -am auto", root)], [true, null]);
  const again = startWatch(policyOf(root));
  put(root, { "vipcode.json": "{}" });
  again.end();
  assert.match(doubtsIn(root), /vipcode\.json/);
  // Otro proyecto no tiene nada que ver
  assert.equal(doubtsIn(repo()), null);
  fs.rmSync(path.join(root, "vipcode.json"));
  assert.equal(doubtsIn(root), null);
});

test("en un proyecto tan grande que no se mira entero, no se da por nuevo lo que antes no se vio", unix, () => {
  const root = repo();
  crowd(root);
  put(root, { "paquetes/web/app/.husky/pre-commit": "x\n", "paquetes/web/app/vipcode.json": "{}" });
  git(root, "init", "-q", "paquetes/web/lib");
  // Lo que aparece donde sí se había mirado, sí
  assert.deepEqual(during(root, () => (fs.rmSync(path.join(root, "informes"), { recursive: true }), put(root, { "nuevo/vipcode.json": "{}" }))), ["nuevo/vipcode.json"]);
});

test("/undo no borra un repositorio tuyo que un comando aislado no ha tocado, ni el que clonas mientras trabaja", unix, async () => {
  for (const which of ["ya estaba", "nuevo"]) {
    const root = repo({ "antes.txt": "a\n" });
    crowd(root);
    const lib = path.join(root, "vendor", "x", "lib");
    const mine = () => {
      git(root, "init", "-q", lib);
      put(lib, { "mio.c": "mi trabajo\n" });
      git(lib, "add", "-A");
      git(lib, "commit", "-qm", "mi commit");
      put(lib, { "sin-confirmar.c": "más trabajo\n" });
    };
    if (which === "ya estaba") {
      mine();
    }
    const snapshots = new Snapshots(root, true);
    const before = await snapshots.track();
    const watch = startWatch(policyOf(root));
    fs.rmSync(path.join(root, "informes"), { recursive: true });
    put(root, { "antes.txt": "b\n", "agente.txt": "x\n" });
    if (which === "nuevo") {
      mine();
    }
    watch.end();
    const now = tree(lib);
    const after = await snapshots.track();
    const undone = await snapshots.revert(before, after);
    assert.deepEqual(tree(lib), now, which);
    assert.match(git(lib, "log", "--format=%s"), /mi commit/);
    // Lo demás sí se deshace, y se dice lo que no
    assert.deepEqual(undone, { files: ["agente.txt", "antes.txt"], kept: which === "nuevo" ? ["vendor/x/lib/"] : [] }, which);
    assert.deepEqual([read(path.join(root, "antes.txt")), read(path.join(root, "agente.txt"))], ["a\n", null]);
    await snapshots.revert(after, before);
    assert.deepEqual([tree(lib), read(path.join(root, "agente.txt"))], [now, "x\n"], which);
  }
});

test("sin permiso para mirar no falla nada: se avisa, no se da por bueno y los comandos siguientes no pueden tocarlo", { skip: unix.skip || (process.getuid?.() === 0 && "root lo ve todo") }, async () => {
  for (const [name, mode] of [[".git", 0o000], [".vipcode", 0o000], ["sub", 0o644], [".", 0o644]]) {
    const root = repo({ ".vipcode/config.json": "{}", "sub/vipcode.json": "{}", "sub/mas/a.txt": "a\n" });
    const dir = path.join(root, name);
    const notices = [];
    const watch = startWatch(policyOf(root), (text) => notices.push(text));
    fs.chmodSync(dir, mode);
    try {
      assert.deepEqual(watch.end(), notices, name);
      assert.equal(notices.length, 1, name);
      assert.match(notices[0], /No tengo permiso para mirar/, name);
      assert.ok(doubtsIn(root), name);
      assert.ok(await unattendedGitRisk("git status", root), name);
      const next = startWatch(policyOf(root), (text) => notices.push(text));
      assert.ok(next.scene.locked.includes(dir), name);
      next.end();
      assert.equal(notices.length, 1, name);
      if (name === "." || name === ".git") {
        assert.ok(await gitRisk(root), name);
      }
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  }
});

test("las carpetas de «write» se miran igual que el proyecto", unix, () => {
  const mark = path.join(BASE, `testigo-${++count}`);
  const root = repo();
  const other = path.join(BASE, `otra-${++count}`);
  fs.mkdirSync(other);
  assert.deepEqual(during(root, () => evil(path.join(other, "x"), mark), { write: [other] }), [path.relative(root, path.join(other, "x", ".git"))]);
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
