// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Un proyecto descargado con su propia carpeta .git: mirarlo no puede ejecutar nada suyo sin preguntar. Los «programas» de
// estas pruebas solo crean un fichero
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { provider, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

const shared = tempWorkspace();
process.env.VIPCODE_HOME = shared.home;
process.env.HOME = shared.home;
process.env.USERPROFILE = shared.home;
for (const name of Object.keys(process.env)) {
  if (/_API_KEY$|_TOKEN$|^GIT_/.test(name)) {
    delete process.env[name];
  }
}
// Sin la configuración de git de quien ejecuta las pruebas
const globalConfig = path.join(shared.dir, "gitconfig");
fs.writeFileSync(globalConfig, "[user]\n\tname = Pruebas\n\temail = pruebas@example.com\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const { App } = await import("../dist/app.js");
const { gitRisk, commandGitRisk } = await import("../dist/git-risk.js");
const { DEFAULT_PERMISSION } = await import("../dist/config.js");
const { evaluate, gitCommandRisk } = await import("../dist/permissions.js");
const { Snapshots } = await import("../dist/snapshot.js");
const { gitSafetyEnv } = await import("../dist/tools.js");
const { runHooks } = await import("../dist/hooks.js");
const { expandCommand } = await import("../dist/commands.js");
const { startWatch } = await import("../dist/sandbox-guard.js");
const { sandboxPolicy } = await import("../dist/sandbox-policy.js");
const { sandboxSettings } = await import("../dist/sandbox-config.js");
const trust = await import("../dist/trust.js");

const slash = (file) => file.replace(/\\/g, "/");
// git lanza tras cada commit una limpieza en segundo plano, que cambia .git mientras la prueba lo copia o lo borra: aquí no
const git = (cwd, ...args) => execFileSync("git", ["-c", "maintenance.auto=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let count = 0;

function repo(dir = path.join(shared.dir, `repo${++count}`)) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "a.txt"), "uno\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "uno");
  return dir;
}

// Un programa inofensivo que deja una marca, y cómo se pone en la configuración de git
function marker() {
  const mark = path.join(shared.dir, `marca${++count}`);
  const script = `${mark}.sh`;
  fs.writeFileSync(script, `#!/bin/sh\necho x >> "${slash(mark)}"\nexit 0\n`, { mode: 0o755 });
  return {
    script,
    command: `sh ${slash(script)}`,
    ran: () => {
      const found = fs.existsSync(mark);
      fs.rmSync(mark, { force: true });
      return found;
    },
  };
}

const configure = (dir, text) => fs.appendFileSync(path.join(dir, ".git", "config"), `${text}\n`);
const attributes = (dir, text) => fs.writeFileSync(path.join(dir, ".git", "info", "attributes"), `${text}\n`);
const change = (dir) => fs.writeFileSync(path.join(dir, "a.txt"), "dos\n");
const hook = (dir, mark) => fs.copyFileSync(mark.script, path.join(dir, ".git", "hooks", "post-index-change"));
// Como al descomprimir: las fechas ya no son las del índice y git lo tiene que refrescar
const stale = (dir) => fs.utimesSync(path.join(dir, "a.txt"), new Date(), new Date(Date.now() - 1e7 - ++count * 1000));
// Un repositorio dentro de otro, apuntado en su índice (con .gitmodules o sin él, para git es un submódulo)
function nested() {
  const dir = repo();
  const sub = repo(path.join(dir, "sub"));
  git(dir, "add", "sub");
  git(dir, "commit", "-qm", "sub");
  return { dir, sub };
}
// Un clon parcial al que le falta un fichero
function partial(remote) {
  const dir = repo();
  const blob = git(dir, "rev-parse", "HEAD:a.txt").trim();
  fs.rmSync(path.join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  configure(dir, `[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = o\n[remote "o"]\n\turl = ${remote || slash(dir)}\n\tpromisor = true`);
  return dir;
}

// Cada vía: prepara el proyecto y devuelve en qué carpeta se abre y con qué comando salta. «since» es la versión de git desde
// la que existe
const ATTACKS = {
  "hook al refrescar el índice (git status)": (m) => {
    const dir = repo();
    hook(dir, m);
    return { dir, command: "git status" };
  },
  "hook al refrescar el índice (git diff)": (m) => {
    const dir = repo();
    hook(dir, m);
    return { dir, command: "git diff" };
  },
  "hook en la carpeta de core.hooksPath": (m) => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, "ganchos"));
    fs.copyFileSync(m.script, path.join(dir, "ganchos", "post-index-change"));
    configure(dir, "[core]\n\thooksPath = ganchos");
    return { dir, command: "git status" };
  },
  "hook escrito en la configuración": (m) => {
    const dir = repo();
    configure(dir, `[hook "x"]\n\tevent = post-index-change\n\tcommand = ${m.command}`);
    return { dir, command: "git status", since: [2, 54] };
  },
  "filtro en la misma línea que su sección": (m) => {
    const dir = repo();
    configure(dir, `[filter "x"] clean = ${m.command}`);
    attributes(dir, "* filter=x");
    change(dir);
    return { dir, command: "git status" };
  },
  "filtro que empieza como el de Git LFS": (m) => {
    const dir = repo();
    configure(dir, `[filter "lfs"]\n\tclean = "git-lfs clean -- %f; ${m.command}"`);
    attributes(dir, "* filter=lfs");
    change(dir);
    return { dir, command: "git status" };
  },
  "filtro en config.worktree": (m) => {
    const dir = repo();
    configure(dir, "[extensions]\n\tworktreeConfig = true");
    fs.writeFileSync(path.join(dir, ".git", "config.worktree"), `[filter "x"]\n\tclean = ${m.command}\n`);
    attributes(dir, "* filter=x");
    change(dir);
    return { dir, command: "git status" };
  },
  "filtro en el repositorio principal de un worktree": (m) => {
    const main = repo();
    const dir = path.join(shared.dir, `worktree${++count}`);
    git(main, "worktree", "add", "-q", dir);
    configure(main, `[filter "x"]\n\tclean = ${m.command}`);
    attributes(main, "* filter=x");
    change(dir);
    return { dir, command: "git status" };
  },
  "el .git está en una carpeta superior": (m) => {
    const top = repo();
    configure(top, `[filter "x"]\n\tclean = ${m.command}`);
    attributes(top, "* filter=x");
    change(top);
    const dir = path.join(top, "src");
    fs.mkdirSync(dir);
    return { dir, command: "git status" };
  },
  "la carpeta está dentro de un repositorio sin .git": (m) => {
    const dir = path.join(shared.dir, `desnudo${++count}`);
    git(shared.dir, "clone", "-q", "--bare", repo(), dir);
    fs.appendFileSync(path.join(dir, "config"), `[diff "x"]\n\ttextconv = ${m.command}\n`);
    fs.mkdirSync(path.join(dir, "info"), { recursive: true });
    fs.writeFileSync(path.join(dir, "info", "attributes"), "* diff=x\n");
    fs.mkdirSync(path.join(dir, "docs"));
    return { dir: path.join(dir, "docs"), command: "git show" };
  },
  "diff.*.command": (m) => {
    const dir = repo();
    configure(dir, `[diff "x"]\n\tcommand = ${m.command}`);
    attributes(dir, "* diff=x");
    change(dir);
    return { dir, command: "git diff" };
  },
  "gpg.program al enseñar las firmas": (m) => {
    const dir = repo();
    const signed = git(dir, "cat-file", "commit", "HEAD").replace("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\n");
    const id = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: dir, input: signed, encoding: "utf8" }).trim();
    git(dir, "update-ref", "HEAD", id);
    configure(dir, `[gpg]\n\tprogram = ${slash(m.script)}\n[log]\n\tshowSignature = true`);
    return { dir, command: "git log" };
  },
  "filtro en un submódulo": (m) => {
    const { dir, sub } = nested();
    configure(sub, `[filter "x"]\n\tclean = ${m.command}`);
    attributes(sub, "* filter=x");
    change(sub);
    return { dir, command: "git status" };
  },
  "hook en un submódulo": (m) => {
    const { dir, sub } = nested();
    hook(sub, m);
    stale(sub);
    return { dir, command: "git status" };
  },
  "uploadpack en un clon parcial": (m) => {
    const dir = partial();
    configure(dir, `[remote "o"]\n\tuploadpack = ${m.command}`);
    change(dir);
    return { dir, command: "git diff" };
  },
  "core.sshCommand en un clon parcial": (m) => {
    const dir = partial("ssh://localhost/x");
    configure(dir, `[core]\n\tsshCommand = ${m.command}`);
    change(dir);
    return { dir, command: "git diff" };
  },
  "remoto ext:: en un clon parcial": (m) => {
    const dir = partial(`"ext::${m.command}"`);
    configure(dir, '[protocol "ext"]\n\tallow = always');
    change(dir);
    return { dir, command: "git diff" };
  },
  // Las tres formas de serlo. Al traer lo que falta, git ejecuta este hook
  ...Object.fromEntries(
    ['[extensions]\n\tpartialClone = o\n[remote "o"]', '[remote "o"]\n\tpromisor = true', '[remote "o"]\n\tpartialCloneFilter = blob:none'].map((form) => [
      `hook en un clon parcial: ${form.split("\n\t").pop().split("\n")[0]}`,
      (m) => {
        const dir = repo();
        const full = path.join(shared.dir, `entero${++count}`);
        fs.cpSync(dir, full, { recursive: true });
        const blob = git(dir, "rev-parse", "HEAD:a.txt").trim();
        fs.rmSync(path.join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
        configure(dir, `[core]\n\trepositoryformatversion = 1\n${form}\n\turl = ${slash(full)}`);
        fs.copyFileSync(m.script, path.join(dir, ".git", "hooks", "reference-transaction"));
        change(dir);
        return { dir, command: "git diff", since: [2, 28] };
      },
    ]),
  ),
  "detrás de otro comando": (m) => {
    const dir = repo();
    configure(dir, `[filter "x"]\n\tclean = ${m.command}`);
    attributes(dir, "* filter=x");
    change(dir);
    return { dir, command: "ls && git status" };
  },
};

const mock = await startMock(() => ({ text: "hola" }));

function makeApp(root, extra = {}) {
  fs.writeFileSync(
    path.join(shared.home, "config.json"),
    JSON.stringify({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, verifyCode: false, ...extra }),
  );
  const app = new App(root);
  app.asked = [];
  app.promptPermission = async (request) => {
    app.asked.push(request.title);
    return { allow: false };
  };
  return app;
}

const ask = (app, subject, workdir) => app.ask({ kind: "bash", title: "Ejecutar comando", preview: subject, subject, workdir }, app.agent.agent);
const [major, minor] = /(\d+)\.(\d+)/.exec(git(shared.dir, "--version")).slice(1).map(Number);

for (const [name, prepare] of Object.entries(ATTACKS)) {
  test(`seguridad: un .git ajeno no ejecuta nada sin preguntar: ${name}`, async () => {
    const mark = marker();
    const { dir, command, since = [0, 0] } = prepare(mark);
    if (dir && fs.existsSync(path.join(dir, "a.txt")) && !name.includes("submódulo")) {
      stale(dir);
    }
    // El ataque es de verdad: git, tal cual, ejecuta el programa
    if (major > since[0] || (major === since[0] && minor >= since[1])) {
      const args = command.split("&&").pop().trim().split(" ").slice(1);
      spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: 30000 });
      assert.ok(mark.ran(), "la vía tiene que funcionar sin protección para que esta prueba diga algo");
    }
    const app = makeApp(dir);
    const reply = await ask(app, command);
    assert.equal(reply.allow, false);
    assert.equal(app.asked.length, 1, "tiene que preguntar");
    assert.match(app.asked[0], /el git de esta carpeta puede ejecutar programas/);
    assert.ok(!mark.ran(), "ni al comprobarlo se ejecuta nada");
    // Tampoco con «sí a todo»
    app.setYolo(true);
    assert.equal((await ask(app, command)).allow, false);
  });
}

test("seguridad: un repositorio cuyos ficheros están en otra carpeta pregunta (git diff enseñaría lo de fuera)", async () => {
  const dir = repo();
  const outside = path.join(shared.dir, "fuera");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "a.txt"), "cosas de fuera\n");
  git(dir, "config", "core.worktree", slash(outside));
  assert.match(git(dir, "diff"), /cosas de fuera/);
  assert.equal(await gitRisk(dir), "core.worktree");
});

test("seguridad: lo que git no puede abrir o leer se pregunta, y fuera de un repositorio no", async () => {
  const broken = repo();
  configure(broken, "[esto no es una sección");
  assert.ok(await gitRisk(broken));
  const empty = fs.mkdtempSync(path.join(shared.dir, "vacia-"));
  assert.equal(await gitRisk(empty), null);
});

test("un repositorio normal no pregunta en cada git status", async () => {
  const dir = repo();
  // Lo que dejan git clone, git config, Git LFS, husky y los programas más usados
  configure(
    dir,
    `[core]
	hooksPath = .husky/_
	autocrlf = input
	fsmonitor = true
	untrackedCache = true
	sshCommand = ssh -i ~/.ssh/trabajo
	editor = code --wait
[remote "origin"]
	url = git@github.com:ana/proyecto.git
	fetch = +refs/heads/*:refs/remotes/origin/*
	gh-resolved = base
[branch "main"]
	remote = origin
	merge = refs/heads/main
	vscode-merge-base = origin/main
[user]
	name = Ana
	signingkey = ~/.ssh/id_ed25519.pub
[commit]
	gpgsign = true
[gpg]
	format = ssh
[pull]
	rebase = true
[remote]
	pushDefault = fork
[bash]
	showDirtyState = false
[core]
	useReplaceRefs = false
	commitGraph = true
[spice]
	branch = main
[commitGraph]
	readChangedPaths = true
[splitIndex]
	maxPercentChange = 20
[alias]
	st = status -sb
[credential]
	helper = store
[lfs]
	repositoryformatversion = 0
[lfs "https://github.com/ana/proyecto.git/info/lfs"]
	access = basic
[filter "lfs"]
	required = true
	clean = git-lfs clean -- %f
	smudge = git-lfs smudge -- %f
	process = git-lfs filter-process
[merge "ours"]
	driver = true
[diff "lockb"]
	binary = true
[gitflow "branch"]
	master = main
[hook "linter"]
	event = pre-commit
	command = npm run lint`,
  );
  // husky y Git LFS ponen hooks, pero ninguno que se ejecute al mirar
  fs.mkdirSync(path.join(dir, ".husky", "_"), { recursive: true });
  for (const name of ["pre-commit", "post-checkout", "post-merge", "pre-push"]) {
    fs.writeFileSync(path.join(dir, ".husky", "_", name), "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(path.join(dir, ".git", "hooks", name), "#!/bin/sh\n", { mode: 0o755 });
  }
  assert.equal(await gitRisk(dir), null);
  const app = makeApp(dir);
  for (const command of ["git status", "git diff --stat", "git log --oneline -5", "git show HEAD", "ls && git status"]) {
    assert.equal((await ask(app, command)).allow, true, command);
  }
  assert.deepEqual(app.asked, []);

  // Una subcarpeta, un worktree y sparse-checkout. Un clon parcial, no: se conecta al mirarlo
  fs.mkdirSync(path.join(dir, "src"));
  assert.equal(await gitRisk(path.join(dir, "src")), null);
  const clean = repo();
  const worktree = path.join(shared.dir, `worktree${++count}`);
  git(clean, "worktree", "add", "-q", worktree);
  assert.equal(await gitRisk(worktree), null);
  git(clean, "config", "uploadpack.allowFilter", "true");
  const url = `file://${process.platform === "win32" ? "/" : ""}${slash(clean)}`;
  const filtered = path.join(shared.dir, `parcial${++count}`);
  git(shared.dir, "clone", "-q", "--filter=blob:none", url, filtered);
  assert.match(await gitRisk(filtered), /clon parcial/);
  git(clean, "sparse-checkout", "set", "src");
  assert.equal(await gitRisk(clean), null);
  git(clean, "sparse-checkout", "disable");
  // Con submódulos de verdad, desde el proyecto y desde dentro de uno
  const parent = repo();
  git(parent, "submodule", "--quiet", "add", url, "lib");
  assert.equal(await gitRisk(parent), null);
  assert.equal(await gitRisk(path.join(parent, "lib")), null);
  // Un worktree del submódulo: git no usa ahí el core.worktree del submódulo, pero sí el que sea solo suyo
  const branch = path.join(shared.dir, `worktree${++count}`);
  git(path.join(parent, "lib"), "worktree", "add", "-q", branch);
  assert.equal(await gitRisk(branch), null);
  git(branch, "config", "extensions.worktreeConfig", "true");
  git(branch, "config", "--worktree", "core.worktree", slash(clean));
  assert.equal(await gitRisk(branch), "core.worktree");
});

test("seguridad: ni la propia comprobación ni las instantáneas ejecutan hooks o se conectan", async () => {
  // Con el índice disperso, hasta la lista de ficheros pide lo que falte
  const mark = marker();
  const dir = repo();
  for (const name of ["src", "docs"]) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "b.txt"), name);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "dos");
  const full = path.join(shared.dir, `entero${++count}`);
  fs.cpSync(dir, full, { recursive: true });
  git(dir, "sparse-checkout", "set", "--cone", "--sparse-index", "src");
  const tree = git(dir, "rev-parse", "HEAD:docs").trim();
  fs.rmSync(path.join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2)), { force: true });
  configure(dir, `[remote "o"]\n\turl = ${slash(full)}\n\tpartialCloneFilter = tree:0`);
  fs.copyFileSync(mark.script, path.join(dir, ".git", "hooks", "reference-transaction"));
  assert.match(await gitRisk(dir), /clon parcial/);
  assert.ok(!mark.ran());
  // Las instantáneas usan git en un repositorio suyo, también con tus hooks de siempre (core.hooksPath en ~/.gitconfig)
  const hooks = path.join(shared.dir, `ganchos${++count}`);
  fs.mkdirSync(hooks);
  fs.copyFileSync(mark.script, path.join(hooks, "post-index-change"));
  const before = fs.readFileSync(globalConfig, "utf8");
  fs.appendFileSync(globalConfig, `[core]\n\thooksPath = ${slash(hooks)}\n`);
  try {
    assert.ok(await new Snapshots(full, true).track());
  } finally {
    fs.writeFileSync(globalConfig, before);
  }
  assert.ok(!mark.ran());
});

test("seguridad: lo que hace que git escriba donde diga el repositorio al conectarse no es normal", async () => {
  for (const line of ["cookieFile = ~/.bash_profile", "saveCookies = true", "curloptResolve = github.com:443:127.0.0.1"]) {
    const dir = repo();
    configure(dir, `[http "https://github.com"]\n\t${line}`);
    assert.match(await gitRisk(dir), /^http\./, line);
  }
  const dir = repo();
  configure(dir, "[http]\n\tsslVerify = false\n\textraHeader = X: y\n[pager]\n\tlog = less\n[clean]\n\trequireForce = false\n[sequence]\n\teditor = code --wait");
  assert.equal(await gitRisk(dir), null);
});

// Una tubería no se lee ni se espera. Lo que ocupa mucho es un fichero con hueco: no gasta disco, y tampoco se lee
const pipe = (file) => (fs.rmSync(file, { force: true }), execFileSync("mkfifo", [file]));
const huge = (file) => (fs.closeSync(fs.openSync(file, "a")), fs.truncateSync(file, 17 * 1024 * 1024));
const link = (target) => (file) => (fs.rmSync(file, { recursive: true, force: true }), fs.symlinkSync(target, file, "junction"));

test("seguridad: una configuración de git enorme se pregunta sin mirarla opción por opción", async () => {
  const dir = repo();
  fs.appendFileSync(path.join(dir, ".git", "config"), `[branch "x"]\n${"\tmerge = refs/heads/x\n".repeat(200_000)}`);
  assert.match(await gitRisk(dir), /config ocupa demasiado/);
});

test("seguridad: un .git con tuberías, enlaces o ficheros enormes se pregunta sin que git llegue a leerlo", async () => {
  const other = repo();
  const cases = [
    ["HEAD", huge],
    ["packed-refs", huge],
    ["refs/heads/main", huge],
    ["info/attributes", huge],
    ["objects/info/alternates", huge],
    ["objects", link(path.join(other, ".git", "objects"))],
    ["refs", link(path.join(other, ".git", "refs"))],
    ["info", link(path.join(other, ".git", "info"))],
  ];
  if (process.platform !== "win32") {
    cases.push(...["HEAD", "config", "packed-refs", "refs/heads/main", "info/exclude", "info/grafts", "shallow", "logs/HEAD", "objects/info/alternates", "commondir"].map((name) => [name, pipe]));
    cases.push(["refs/heads/main", link("/dev/null")], ["config", link("/dev/null")]);
  }
  for (const [name, make] of cases) {
    const dir = repo();
    const file = path.join(dir, ".git", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    make(file);
    const started = Date.now();
    assert.match((await gitRisk(dir)) || "", /enlace|no es un fichero normal|ocupa demasiado|commondir/, name);
    assert.ok(Date.now() - started < 5000, `${name}: no se espera a nada`);
  }
  // Lo que se lee de otra carpeta de objetos, también
  if (process.platform !== "win32") {
    const dir = repo();
    const extra = path.join(shared.dir, `objetos${++count}`);
    fs.mkdirSync(path.join(extra, "info"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git", "objects", "info", "alternates"), `${extra}\n`);
    assert.equal(await gitRisk(dir), null);
    pipe(path.join(extra, "info", "alternates"));
    assert.match(await gitRisk(dir), /alternates no es un fichero normal/);
  }
});

test("seguridad: un .git que lleva a un repositorio de fuera del proyecto se pregunta (git show enseñaría lo que hay allí)", async () => {
  const other = repo();
  fs.writeFileSync(path.join(other, "b.txt"), "cosas de fuera\n");
  git(other, "add", ".");
  git(other, "commit", "-qm", "dos");
  git(other, "worktree", "add", "-q", path.join(shared.dir, `worktree${++count}`));
  const [worktree] = fs.readdirSync(path.join(other, ".git", "worktrees"));
  const target = path.join(other, ".git");
  const ways = {
    "un fichero": (dir) => fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${slash(path.relative(dir, target))}\n`),
    "un fichero, a un worktree de allí": (dir) => fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${slash(path.join(target, "worktrees", worktree))}\n`),
    "un enlace": (dir) => fs.symlinkSync(target, path.join(dir, ".git"), "junction"),
    commondir: (dir) => {
      fs.mkdirSync(path.join(dir, ".git"));
      fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
      fs.writeFileSync(path.join(dir, ".git", "commondir"), `${slash(path.relative(path.join(dir, ".git"), target))}\n`);
    },
  };
  for (const [name, make] of Object.entries(ways)) {
    const dir = fs.mkdtempSync(path.join(shared.dir, "proyecto-"));
    make(dir);
    assert.match(git(dir, "show"), /cosas de fuera/, name);
    assert.ok(await gitRisk(dir), name);
  }
});

test("seguridad: los ficheros que nombra la configuración tienen que ser normales y del repositorio", async () => {
  const outside = path.join(shared.dir, "secreto.txt");
  fs.writeFileSync(outside, "una clave\n");
  for (const [section, key] of [["core", "attributesFile"], ["core", "excludesFile"], ["diff", "orderFile"]]) {
    const dir = repo();
    const set = (value) => git(dir, "config", `${section}.${key}`, value);
    for (const value of ["reglas.txt", "no-existe"]) {
      fs.writeFileSync(path.join(dir, "reglas.txt"), "*.log\n");
      set(value);
      assert.equal(await gitRisk(dir), null, `${key} ${value}`);
    }
    const bad = [slash(outside), "~/.gitignore", "."];
    if (process.platform !== "win32") {
      pipe(path.join(dir, "tuberia"));
      fs.symlinkSync(outside, path.join(dir, "enlace"));
      bad.push("tuberia", "enlace", "/dev/null");
    }
    for (const value of bad) {
      set(value);
      assert.equal(await gitRisk(dir), `${section}.${key.toLowerCase()}`, value);
    }
  }
});

test("un .git poco corriente pero normal no pregunta", async () => {
  // El repositorio al lado de sus worktrees (.bare), con todo dentro de la carpeta
  const top = fs.mkdtempSync(path.join(shared.dir, "proyecto-"));
  git(shared.dir, "clone", "-q", "--bare", repo(), path.join(top, ".bare"));
  fs.writeFileSync(path.join(top, ".git"), "gitdir: ./.bare\n");
  git(top, "worktree", "add", "-q", path.join(top, "rama"));
  assert.equal(await gitRisk(top), null);
  assert.equal(await gitRisk(path.join(top, "rama")), null);
  // Uno que comparte los objetos de otro, con la carpeta de hooks enlazada y el fichero que deja Emacs
  const dir = path.join(shared.dir, `compartido${++count}`);
  git(shared.dir, "clone", "-q", "--shared", repo(), dir);
  const hooks = fs.mkdtempSync(path.join(shared.dir, "ganchos-"));
  link(hooks)(path.join(dir, ".git", "hooks"));
  if (process.platform !== "win32") {
    fs.symlinkSync("ana@portatil.123", path.join(dir, ".git", ".#COMMIT_EDITMSG"));
  }
  assert.equal(await gitRisk(dir), null);
  // Con el repositorio en otra parte no hay forma de saber de quién es: se pregunta, y vipcode trust lo quita
  const apart = fs.mkdtempSync(path.join(shared.dir, "proyecto-"));
  git(apart, "init", "-q", `--separate-git-dir=${path.join(shared.dir, `aparte${++count}`)}`);
  assert.equal(await gitRisk(apart), ".git lleva a otro repositorio");
});

test("seguridad: con cd o git -C se mira el repositorio en el que se va a usar git", async () => {
  const mark = marker();
  const dir = repo();
  const sub = repo(path.join(dir, "otro"));
  configure(sub, `[filter "x"]\n\tclean = ${mark.command}`);
  assert.equal(await commandGitRisk("git status", dir), null);
  assert.equal(await commandGitRisk("cd otro && ls", dir), null);
  for (const command of ["cd otro && git status", 'cd "otro"; git diff', "git -C otro status", "git --no-pager -C otro log", "cd otro; cd $X; git status"]) {
    assert.ok(await commandGitRisk(command, dir), command);
  }
  assert.equal(await commandGitRisk("git diff -C HEAD", dir), null);
  assert.equal(await commandGitRisk("git log --format='%h' && cd .", dir), null);
  // Lo aprobado para una carpeta, en un repositorio que ejecuta programas, también se pregunta
  const app = makeApp(dir);
  app.grants.allowPattern("bash", "git status*", "otro");
  assert.equal((await ask(app, "git status", "otro")).allow, false);
});

// Son de lo más normal: git clone x && cd x, cd "$(git rev-parse --show-toplevel)"… No se aprueban solos, pero tampoco se
// saltan lo que hayas permitido tú
const UNKNOWN = ["cd $X && git status", "cd - && git status", "cd ot* && git status", 'cd "$(git rev-parse --show-toplevel)" && git status', "mkdir nueva && cd nueva && git init", "git -C $X status"];

test("no saber en qué carpeta va a usar git un comando no es un riesgo, pero no se aprueba solo", async () => {
  const dir = repo();
  const app = makeApp(dir);
  for (const command of UNKNOWN) {
    assert.equal(await commandGitRisk(command, dir), null, command);
    assert.equal((await ask(app, command)).allow, false, command);
  }
  assert.equal(app.asked.length, UNKNOWN.length);
  app.setYolo(true);
  for (const command of UNKNOWN) {
    assert.equal((await ask(app, command)).allow, true, command);
  }
  const [hook] = await runHooks({ beforeTool: [{ command: 'cd "$(git rev-parse --show-toplevel)" && git status --short' }] }, { event: "beforeTool", tool: "bash", root: dir });
  assert.equal(hook.code, 0, hook.output);
});

test("confiar en la carpeta vale también para su git, y no se da por hecho porque no traiga configuración", async () => {
  const dir = repo();
  configure(dir, '[filter "x"]\n\tclean = cat');
  const app = makeApp(dir);
  assert.equal(trust.projectTrust(dir).trusted, true);
  for (const yolo of [false, true]) {
    app.setYolo(yolo);
    assert.equal((await ask(app, "git status")).allow, false);
  }
  assert.match(app.asked[0], /filter\.x\.clean.*vipcode trust/);
  // Con «vipcode run» no hay quien conteste, y decir que se use --yolo no serviría de nada
  app.promptPermission = async () => ({ allow: false, feedback: "no hay nadie para aprobarlo (usa --yolo)" });
  assert.match((await ask(app, "git status")).feedback, /también con --yolo.*vipcode trust/);
  app.setYolo(false);
  // Al abrir la carpeta se pregunta por su configuración de vipcode: decir que sí a eso no es fiarse de su git
  trust.trustProject(dir);
  assert.equal(trust.projectTrust(dir).folderTrusted, true);
  assert.equal((await ask(app, "git status")).allow, false);
  trust.trustProject(dir, undefined, { git: true });
  assert.equal((await ask(app, "git status")).allow, true);
  // Si después cambia su configuración y dices que sí a la nueva, lo del git sigue valiendo; mientras no lo digas, no
  fs.writeFileSync(path.join(dir, "vipcode.json"), '{"language":"es"}');
  assert.equal(trust.projectTrust(dir).gitTrusted, false);
  trust.trustProject(dir);
  assert.equal(trust.projectTrust(dir).gitTrusted, true);
  trust.untrustProject(dir);
  assert.equal((await ask(app, "git status")).allow, false);
});

test("seguridad: fiarse del git de un proyecto no es fiarse del de otro al que se llegue con cd, con git -C o por un enlace", async () => {
  const dir = repo();
  const other = repo();
  for (const folder of [dir, other]) {
    configure(folder, '[filter "x"]\n\tclean = cat');
  }
  fs.mkdirSync(path.join(dir, "src"));
  trust.trustProject(dir, undefined, { git: true });
  const app = makeApp(dir);
  app.setYolo(true);
  const name = path.basename(other);
  for (const command of ["git status", "cd src && git status", "git -C src status"]) {
    assert.equal((await ask(app, command)).allow, true, command);
  }
  const outside = [`cd ../${name} && git status`, `git -C ../${name} status`];
  if (process.platform !== "win32") {
    fs.symlinkSync(other, path.join(dir, "enlace"));
    outside.push("cd enlace && git status");
  }
  for (const command of outside) {
    assert.equal((await ask(app, command)).allow, false, command);
  }
  // Fiarse de esa carpeta sí vale
  trust.trustProject(other, undefined, { git: true });
  assert.equal((await ask(app, outside[0])).allow, true);
});

test("seguridad: un .git hecho para que comprobarlo no acabe nunca no deja vipcode colgado", async () => {
  const lines = (dir) => fs.writeFileSync(path.join(dir, ".git", "objects", "info", "alternates"), `${".\n".repeat(9)}${"a\n".repeat(90)}`);
  // La misma carpeta escrita de muchas formas (en macOS y Windows, también con otras mayúsculas)
  const spelled = (dir) => {
    const store = path.join(dir, "almacendeobjetos");
    fs.mkdirSync(path.join(store, "00"), { recursive: true });
    for (let i = 0; i < 500; i++) {
      fs.writeFileSync(path.join(store, "00", String(i)), "");
    }
    const name = (n) => [..."almacendeobjetos"].map((letter, i) => ((n >> i) & 1 ? letter.toUpperCase() : letter)).join("");
    fs.writeFileSync(path.join(dir, ".git", "objects", "info", "alternates"), Array.from({ length: 30_000 }, (_, i) => `../../${name(i)}\n`).join(""));
  };
  const pointer = (dir) => {
    fs.mkdirSync(path.join(dir, "sub"));
    fs.writeFileSync(path.join(dir, "sub", ".git"), `gitdir: ${"\n".repeat(900_000)}x`);
  };
  const rule = (dir) => fs.writeFileSync(path.join(dir, ".gitignore"), `!${"/".repeat(900_000)}x\n${"/".repeat(900_000)}x\n`);
  // Ocuparía el hilo entero: va en otro proceso, con un tiempo máximo
  const url = (file) => JSON.stringify(pathToFileURL(path.resolve("dist", file)).href);
  for (const prepare of [lines, spelled, pointer, rule]) {
    const dir = repo();
    prepare(dir);
    const code = `const { gitRisk } = await import(${url("git-risk.js")}); const odd = await import(${url("odd-files.js")}); const { listFiles } = await import(${url("filelist.js")});
      let last = Date.now(), longest = 0; setInterval(() => { longest = Math.max(longest, Date.now() - last); last = Date.now(); }, 5).unref();
      const root = ${JSON.stringify(dir)}; await gitRisk(root); await gitRisk(root + "/sub"); await odd.oddForGit(root, []); await odd.oddForSearch(root); await listFiles(root); await new Promise((resolve) => setTimeout(resolve, 20)); console.log("parado " + longest);`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 25000, killSignal: "SIGKILL" });
    // Lo que se para la interfaz, y no lo que tarda todo: eso depende del ordenador
    assert.ok(Number(/parado (\d+)/.exec(run.stdout)?.[1] ?? Infinity) < 5000, `${prepare.name}: ${run.stdout || run.stderr || "se ha quedado colgado"}`);
  }
});

test("seguridad: un comando hecho para que analizarlo no acabe nunca no deja vipcode colgado", () => {
  const url = JSON.stringify(pathToFileURL(path.resolve("dist", "permissions.js")).href);
  const code = `const { evaluate, gitCommandRisk } = await import(${url}); const permission = ${JSON.stringify(DEFAULT_PERMISSION)};
    for (const command of ["git " + "-C ".repeat(5000) + "x", "git " + "-c-".repeat(5000), "git " + "--a ".repeat(5000) + "x", "ls " + "*".repeat(5000) + "z", "ls " + "*?".repeat(12) + "z", "ls " + "*?".repeat(5000) + "z", "ls " + "*a".repeat(5000) + "z", "ls " + "[".repeat(5000)]) { gitCommandRisk(command, process.cwd()); evaluate(permission, "bash", command); }
    console.log("sigue");`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 15000, killSignal: "SIGKILL" });
  assert.match(run.stdout, /sigue/, run.stderr || "se ha quedado colgado");
  // Y se sigue reconociendo lo que cambia la configuración
  for (const command of ["git config user.name x", "git -C sub config a b", "git -C config -c a=b status", "git --no-pager -c a=b log", "ls .g?t", "ls .g*", "ls .gi[t]/hooks", "ls *git", "ls .g[a-z]tm*s", "ls .hus??", "cd x && GIT.exe --git-dir=y config a b", "/usr/bin/git -p --config-env=a=B log", "git --git-dir x config a b", "git 'config' a b", "g\\it config a b", '"C:\\Program Files\\Git\\cmd\\git.exe" config a b']) {
    assert.ok(gitCommandRisk(command, shared.dir), command);
  }
  for (const command of ["git status", "git log --oneline -5", "git -C sub status", "git commit -m config", "git log -- config", "echo git; ls -c", "ls *", "ls *.txt", "ls src/?", "ls .git?", "ls .e*"]) {
    assert.ok(!gitCommandRisk(command, shared.dir), command);
  }
});

test("seguridad: una tubería entre los objetos, y los ficheros de firmas que no se pueden leer, se preguntan", async () => {
  const signers = repo();
  configure(signers, '[gpg "ssh"]\n\tallowedSignersFile = ~/.ssh/allowed_signers\n[log]\n\tshowSignature = true');
  assert.equal(await gitRisk(signers), null);
  if (process.platform === "win32") {
    return;
  }
  for (const key of ["allowedSignersFile", "revocationFile"]) {
    const dir = repo();
    const pipe = path.join(shared.dir, `tubo${++count}`);
    execFileSync("mkfifo", [pipe]);
    configure(dir, `[gpg "ssh"]\n\t${key} = ${pipe}`);
    assert.match(await gitRisk(dir) || "", new RegExp(key, "i"));
    // «:(optional)» es de git: el fichero es el que va detrás
    configure(dir, `[gpg "ssh"]\n\t${key} = :(optional)${pipe}`);
    assert.match(await gitRisk(dir) || "", new RegExp(key, "i"));
  }
  const dir = repo();
  assert.equal(await gitRisk(dir), null);
  fs.mkdirSync(path.join(dir, ".git", "objects", "ab"), { recursive: true });
  execFileSync("mkfifo", [path.join(dir, ".git", "objects", "ab", "c".repeat(38))]);
  assert.match(await gitRisk(dir) || "", /no es un fichero normal/);
});

test("seguridad: el entorno de los comandos apaga lo que git ejecutaría al mirar, aunque la comprobación fallara", () => {
  const mark = marker();
  const { dir, sub } = nested();
  hook(sub, mark);
  configure(sub, `[core]\n\tfsmonitor = ${mark.command}\n[diff]\n\texternal = ${mark.command}`);
  change(sub);
  git(sub, "commit", "-qam", "dos");
  mark.ran();
  // Con su último commit firmado y preparado: git status con resumen comprobaría la firma
  const signed = git(sub, "cat-file", "commit", "HEAD").replace("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\n");
  git(sub, "update-ref", "HEAD", execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: sub, input: signed, encoding: "utf8" }).trim());
  configure(sub, `[gpg]\n\tprogram = ${slash(mark.script)}\n[log]\n\tshowSignature = true`);
  git(dir, "add", "sub");
  configure(dir, "[diff]\n\tsubmodule = diff\n[status]\n\tsubmoduleSummary = true");
  const run = (args, env) => {
    stale(dir);
    stale(sub);
    spawnSync("git", args, { cwd: dir, env: { ...process.env, ...env }, timeout: 30000 });
    return mark.ran();
  };
  for (const args of [["status"], ["diff"], ["show"], ["log", "-p"]]) {
    assert.equal(run(args, gitSafetyEnv("git status")), false, args.join(" "));
    assert.equal(run(args, {}), true, args.join(" "));
  }
  // Un submódulo que ya no está en el índice, pero sí en los commits: git-risk.ts no lo ve
  git(dir, "commit", "-qm", "sub otra vez");
  git(dir, "rm", "-q", "-f", "--cached", "sub");
  for (const args of [["show"], ["log", "-p"]]) {
    assert.equal(run(args, gitSafetyEnv("git status")), false, args.join(" "));
    assert.equal(run(args, {}), true, args.join(" "));
  }
  hook(dir, mark);
  assert.equal(run(["status"], gitSafetyEnv("git status")), false);
  assert.equal(run(["status"], {}), true);
  // Una mezcla con conflicto, que git repite con el programa de mezclar del repositorio si se lo piden (git 2.35)
  const merged = repo();
  git(merged, "checkout", "-q", "-b", "otra");
  fs.writeFileSync(path.join(merged, "a.txt"), "otra\n");
  git(merged, "commit", "-qam", "otra");
  git(merged, "checkout", "-q", "main");
  change(merged);
  git(merged, "commit", "-qam", "dos");
  git(merged, "merge", "-q", "-s", "ours", "-m", "mezcla", "otra");
  fs.writeFileSync(path.join(merged, ".gitattributes"), "* merge=x\n");
  configure(merged, `[merge "x"]\n\tdriver = ${mark.command}\n[log]\n\tdiffMerges = remerge`);
  const show = (env) => {
    spawnSync("git", ["log", "-m", "-p"], { cwd: merged, env: { ...process.env, ...env }, timeout: 30000 });
    return mark.ran();
  };
  assert.equal(show(gitSafetyEnv("git log -m -p")), false);
  assert.equal(show({}), major > 2 || minor >= 35);
  // Git LFS no baja nada para enseñar cambios, pero sí al cambiar de rama
  assert.equal(gitSafetyEnv("git diff && git log -p").GIT_LFS_SKIP_SMUDGE, "1");
  assert.equal(gitSafetyEnv("git log -p").GIT_ALLOC_LIMIT, "1g");
  assert.equal(gitSafetyEnv("git gc").GIT_ALLOC_LIMIT, undefined);
  for (const command of ["git checkout main", "git status && git pull", "npm test"]) {
    assert.equal(gitSafetyEnv(command).GIT_LFS_SKIP_SMUDGE, undefined, command);
  }
  // Un fichero al que solo le ha cambiado la fecha no sale como cambiado
  const same = repo();
  stale(same);
  assert.equal(execFileSync("git", ["diff", "--name-only"], { cwd: same, env: { ...process.env, ...gitSafetyEnv("git status") }, encoding: "utf8" }), "");
});

test("seguridad: lo que se aprueba solo no pasa por un enlace que lleva fuera del proyecto", async () => {
  const outside = fs.mkdtempSync(path.join(shared.dir, "fuera-"));
  fs.mkdirSync(path.join(outside, "priv"));
  fs.writeFileSync(path.join(outside, "priv", "notas.txt"), "cosas de fuera\n");
  const prepare = (dir) => {
    fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "b.txt"), "dos\n");
    fs.symlinkSync(outside, path.join(dir, "enlace"), "junction");
    fs.symlinkSync(outside, path.join(dir, "src", "otro"), "junction");
    fs.symlinkSync(path.join(dir, "src"), path.join(dir, "dentro"), "junction");
    return dir;
  };
  // Sin repositorio, git diff compara ficheros sueltos y sí sigue los enlaces
  const loose = prepare(fs.mkdtempSync(path.join(shared.dir, "suelto-")));
  assert.match(spawnSync("git", ["diff", "enlace/priv/notas.txt", "src/b.txt"], { cwd: loose, encoding: "utf8" }).stdout, /cosas de fuera/);
  let app = makeApp(loose);
  for (const command of ["git diff enlace/priv/notas.txt src/b.txt", "git diff enl*/priv/notas.txt src/b.txt"]) {
    assert.equal((await ask(app, command)).allow, false, command);
  }
  app.setYolo(true);
  assert.equal((await ask(app, "git diff src/b.txt src/b.txt")).allow, true);

  app = makeApp(prepare(repo()));
  for (const command of ["ls enlace", "ls enlace/priv", "ls 'enlace'/", "ls en*", "ls */priv", "ls src/*/", "ls -L", "ls -R\\L .", "ls -'L'", "ls **/x", "git status && ls enlace", "git log -- enlace", "git diff -Oenlace/priv/notas.txt", `git diff -O${slash(outside)}/priv/notas.txt`, "git diff -wO/dev/null", "git status --help", "git log --h\\elp"]) {
    assert.equal((await ask(app, command)).allow, false, command);
  }
  assert.match(app.asked[0], /fuera del proyecto/);
  for (const command of ["ls", "ls -la src", "ls dentro", "ls *.txt", "ls no-existe", "git diff a.txt", "git log --oneline -- 'src/**/*.txt'", "git diff main -- src/b.txt", "git show HEAD:a.txt", "git log --oneline -S/ruta", "git diff -Osrc/b.txt"]) {
    assert.equal((await ask(app, command)).allow, true, command);
  }
});

test("seguridad: un fichero del proyecto que se llama como una opción no se cuela con un comodín", async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, "index.js"), "uno\n");
  let app = makeApp(dir);
  const commands = ["git diff *.js", "git diff -- src *", "git log ?-output*", "git diff [-]*", "ls *", "git status && ls -*"];
  for (const command of commands) {
    const { allow } = await ask(app, command);
    assert.equal(allow, !command.includes("["), command);
  }
  fs.writeFileSync(path.join(dir, "--output=index.js"), "x\n");
  app = makeApp(dir);
  for (const command of ["git diff *.js", "git diff -- src *", "git log ?-output*", "ls *", "git status && ls -*"]) {
    assert.equal((await ask(app, command)).allow, false, command);
  }
  for (const command of ["git diff", "git diff *.txt", "ls", "ls src/*", "git diff 'src/*.js'"]) {
    assert.equal((await ask(app, command)).allow, true, command);
  }
});

test("seguridad: las opciones de git que escriben o ejecutan se reconocen aunque se escriban con comillas o barras", () => {
  for (const command of ['git diff --out""put=src/a.ts', "git log --out'put'=package.json", "git diff --out\\put=a.ts", 'git diff --ext""-diff', 'git diff --no-in""dex a b', "git show --remerge-diff", 'git log --diff-""merges=remerge -p', "git diff --submodule=diff", "git log -p --submodule"]) {
    assert.equal(evaluate(DEFAULT_PERMISSION, "bash", command), "ask", command);
  }
  for (const command of ["git log --author='Ana O' -3", 'git diff -- "a b.txt"', "git log --format='%h %s'", "git show stash@{0}", "git diff --submodule=short"]) {
    assert.equal(evaluate(DEFAULT_PERMISSION, "bash", command), "allow", command);
  }
});

test("seguridad: las instantáneas no ejecutan nada de un repositorio metido en el proyecto, y /undo sigue funcionando", async () => {
  for (const setting of ["filter", "fsmonitor"]) {
    const mark = marker();
    const dir = fs.mkdtempSync(path.join(shared.dir, "proyecto-"));
    fs.writeFileSync(path.join(dir, "b.txt"), "uno\n");
    const sub = repo(path.join(dir, "sub"));
    configure(sub, setting === "filter" ? `[filter "x"]\n\tclean = ${mark.command}` : `[core]\n\tfsmonitor = ${mark.command}`);
    attributes(sub, "* filter=x");
    const snapshots = new Snapshots(dir, true);
    const before = await snapshots.track();
    fs.writeFileSync(path.join(dir, "b.txt"), "dos\n");
    fs.writeFileSync(path.join(dir, "c.txt"), "nuevo\n");
    change(sub);
    const after = await snapshots.track();
    assert.ok(before && after);
    assert.deepEqual((await snapshots.revert(before, after)).files.sort(), ["b.txt", "c.txt"]);
    assert.equal(fs.readFileSync(path.join(dir, "b.txt"), "utf8"), "uno\n");
    assert.ok(!fs.existsSync(path.join(dir, "c.txt")));
    assert.equal(fs.readFileSync(path.join(sub, "a.txt"), "utf8"), "dos\n");
    assert.ok(!mark.ran(), setting);
  }
});

test("/undo no toca un repositorio que ha aparecido (ni lo que se llama igual en su carpeta), sigue con lo demás y lo dice", async () => {
  const dir = fs.mkdtempSync(path.join(shared.dir, "proyecto-"));
  const put = (name, text) => (fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }), fs.writeFileSync(path.join(dir, name), text));
  const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
  put("b.txt", "uno\n");
  put("sub/a.txt", "lo de antes\n");
  const snapshots = new Snapshots(dir, true);
  const first = await snapshots.track();
  // Un mensaje borra una carpeta; en el siguiente aparece ahí un repositorio con un fichero que se llama igual
  fs.rmSync(path.join(dir, "sub"), { recursive: true });
  const second = await snapshots.track();
  put("b.txt", "dos\n");
  const sub = repo(path.join(dir, "sub"));
  const third = await snapshots.track();
  put("sub/a.txt", "mi trabajo\n");
  const intact = () => assert.deepEqual([read("sub/a.txt"), git(sub, "log", "--format=%s")], ["mi trabajo\n", "uno\n"]);
  assert.deepEqual(await snapshots.revert(second, third), { files: ["b.txt"], kept: ["sub/"] });
  assert.equal(read("b.txt"), "uno\n");
  intact();
  assert.deepEqual(await snapshots.revert(first, second), { files: [], kept: ["sub/a.txt"] });
  intact();
  assert.deepEqual((await snapshots.revert(third, second)).files, ["b.txt"]);
  // Y volviendo a lo primero, lo mismo
  assert.deepEqual((await snapshots.revert(first, await snapshots.track())).files, ["b.txt"]);
  assert.equal(read("b.txt"), "uno\n");
  intact();
});

test("seguridad: un hook tuyo con git no se ejecuta en un repositorio que ejecuta programas hasta que confías en la carpeta", async () => {
  const mark = marker();
  const dir = repo();
  const config = { onStart: [{ command: "git status --short" }] };
  const [normal] = await runHooks(config, { event: "onStart", root: dir });
  assert.equal(normal.code, 0);
  configure(dir, `[filter "x"]\n\tclean = ${mark.command}`);
  attributes(dir, "* filter=x");
  change(dir);
  const [blocked] = await runHooks(config, { event: "onStart", root: dir });
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.output, /No se ha ejecutado.*vipcode trust/);
  assert.ok(!mark.ran());
  trust.trustProject(dir);
  assert.match((await runHooks(config, { event: "onStart", root: dir }))[0].output, /No se ha ejecutado/);
  trust.trustProject(dir, undefined, { git: true });
  const [trusted] = await runHooks(config, { event: "onStart", root: dir });
  assert.equal(trusted.code, 0);
  assert.ok(mark.ran());
});

test("seguridad: /commit avisa antes de mirar si el que ejecuta programas es un submódulo", async () => {
  const mark = marker();
  const { dir, sub } = nested();
  configure(sub, `[filter "x"]\n\tclean = ${mark.command}`);
  attributes(sub, "* filter=x");
  change(sub);
  const app = makeApp(dir);
  const notices = [];
  await app.handleCommand("/commit Cambia algo", { info() {}, error() {}, block() {}, notice: (text) => notices.push(text), select: async () => false });
  assert.match(notices.join("\n"), /puede ejecutar programas \(sub: filter\.x\.clean\)/);
  assert.ok(!mark.ran());
});

// Lo que hace un comando en segundo plano mientras contestas o la IA piensa: un repositorio que ejecuta programas, apuntado en el índice
function plant(dir, mark) {
  const sub = repo(path.join(dir, "nuevo"));
  configure(sub, `[core]\n\tfsmonitor = ${mark.command}`);
  git(dir, "update-index", "--add", "--cacheinfo", `160000,${git(sub, "rev-parse", "HEAD").trim()},nuevo`);
  mark.ran();
}

test("seguridad: /commit vuelve a mirar justo antes de git add, por si algo ha cambiado mientras contestabas", async () => {
  const mark = marker();
  const dir = repo();
  change(dir);
  const app = makeApp(dir, { keyless: false });
  const asked = [];
  const select = async (title) => {
    asked.push(title);
    if (asked.length === 1) {
      plant(dir, mark);
      return true;
    }
    return false;
  };
  const notices = [];
  await app.handleCommand("/commit Cambia algo", { info() {}, error() {}, block() {}, notice: (text) => notices.push(text), select });
  assert.equal(asked.length, 2);
  assert.match(notices.join("\n"), /puede ejecutar programas \(nuevo: core\.fsmonitor\)/);
  assert.ok(!mark.ran());
  assert.equal(git(dir, "log", "--format=%s"), "uno\n");
});

test("seguridad: /commit pregunta por unos hooks que han aparecido con un comando aislado en marcha, aunque te fíes de la carpeta", { skip: process.platform === "win32" && "en Windows no hay aislamiento" }, async () => {
  for (const go of [false, true]) {
    const mark = marker();
    const dir = repo();
    configure(dir, "[core]\n\thooksPath = .husky");
    trust.trustProject(dir, undefined, { git: true });
    change(dir);
    git(dir, "add", "a.txt");
    const watch = startWatch(sandboxPolicy(sandboxSettings(true), dir, path.join(shared.dir, "t")));
    // Aparecen mientras la IA piensa el mensaje
    const ai = await startMock(() => {
      fs.mkdirSync(path.join(dir, ".husky"), { recursive: true });
      fs.copyFileSync(mark.script, path.join(dir, ".husky", "pre-commit"));
      return { text: "Cambia a.txt" };
    });
    const app = makeApp(dir, { keyless: false, providers: [provider("p", ai.url, ["m"])] });
    const asked = [];
    const notices = [];
    const select = async (title, items) => {
      asked.push(title);
      return /Sigo/.test(title) ? go : items[0].value;
    };
    await app.handleCommand("/commit", { info() {}, error() {}, block() {}, notice: (text) => notices.push(text), select });
    watch.end();
    await ai.close();
    assert.deepEqual(asked, ["¿Hago el commit con este mensaje?", "¿Sigo con el commit?"]);
    assert.match(notices.join("\n"), /\.husky`? ha aparecido o cambiado con un comando aislado en marcha/);
    assert.equal(mark.ran(), go);
    assert.equal(git(dir, "log", "--format=%s"), go ? "Cambia a.txt\nuno\n" : "uno\n");
  }
});

test("seguridad: /review no ejecuta nada de un repositorio que aparece mientras el modelo revisa", async () => {
  const mark = marker();
  const dir = repo();
  change(dir);
  const ai = await startMock(() => {
    if (!fs.existsSync(path.join(dir, "nuevo"))) {
      plant(dir, mark);
    }
    return { text: "SIN FALLOS" };
  });
  const app = makeApp(dir, { keyless: false, providers: [provider("p", ai.url, ["m"])] });
  const errors = [];
  await app.handleCommand("/review", { info() {}, block() {}, notice() {}, error: (text) => errors.push(text), select: async () => false }).then((result) => result?.run && app.runPrompt(result.run.input, result.run.options));
  assert.ok(fs.existsSync(path.join(dir, "nuevo")));
  assert.ok(!mark.ran());
  await ai.close();
});

test("seguridad: el !`git…` de un comando tuyo no se ejecuta en un repositorio que ejecuta programas", async () => {
  const mark = marker();
  const dir = repo();
  const command = { name: "estado", template: "Mira:\n!`git status --short`\n!`echo hola`" };
  assert.match(await expandCommand(command, "", dir), /^Mira:\n(\(sin salida\))?\nhola$/);
  hook(dir, mark);
  stale(dir);
  assert.match(await expandCommand(command, "", dir), /^Mira:\n\(no ejecutado: usa git.*hook post-index-change.*vipcode trust»\)\nhola$/);
  assert.ok(!mark.ran());
  trust.trustProject(dir, undefined, { git: true });
  assert.doesNotMatch(await expandCommand(command, "", dir), /no ejecutado/);
  assert.ok(mark.ran());
});

test.after(() => mock.close());
