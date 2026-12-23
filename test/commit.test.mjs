// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// /commit: con un repositorio git de verdad (temporal) y el servidor de IA de mentira
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { lastUserText, provider, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

const shared = tempWorkspace();
process.env.VIPCODE_HOME = shared.home;
process.env.HOME = shared.home;
delete process.env.FORCE_COLOR;
process.env.NO_COLOR = "1";
for (const name of Object.keys(process.env)) {
  if (/_API_KEY$|_TOKEN$/.test(name)) {
    delete process.env[name];
  }
}
// Sin la configuración de git de quien ejecuta las pruebas (firmas, hooks globales…)
const emptyGitConfig = path.join(shared.dir, "gitconfig-vacio");
fs.writeFileSync(emptyGitConfig, "");
process.env.GIT_CONFIG_GLOBAL = emptyGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const { App } = await import("../dist/app.js");
const { cleanCommitMessage, commitLine } = await import("../dist/commit.js");

// git lanza tras cada commit una limpieza en segundo plano, que cambia .git mientras la prueba lo copia o lo borra: aquí no
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "maintenance.auto=false", ...args], { cwd, encoding: "utf8" });
}

// Un repositorio con un commit y quién eres configurado solo en él
function repo(files = {}) {
  const ws = tempWorkspace({ "a.txt": "uno\n", ...files });
  git(ws.proj, "init", "-q");
  git(ws.proj, "config", "user.name", "Pruebas");
  git(ws.proj, "config", "user.email", "pruebas@example.com");
  git(ws.proj, "config", "commit.gpgsign", "false");
  git(ws.proj, "add", "a.txt");
  git(ws.proj, "commit", "-q", "-m", "Primer commit del proyecto");
  return ws;
}

function makeApp(ws, url) {
  fs.writeFileSync(
    path.join(shared.home, "config.json"),
    JSON.stringify({ providers: [provider("p", url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, verifyCode: false }),
  );
  return new App(ws.proj);
}

// Una interfaz que contesta las preguntas en orden con «answers» (el valor de la opción)
function capture(answers = []) {
  const out = { info: [], notice: [], error: [], block: [], titles: [], input: null };
  return {
    out,
    adapter: {
      info: (t) => out.info.push(t),
      notice: (t) => out.notice.push(t),
      error: (t) => out.error.push(t),
      block: (t) => out.block.push(t),
      select: async (title, items) => {
        out.titles.push(title);
        const answer = answers.shift();
        return items.some((item) => item.value === answer) ? answer : null;
      },
      setInput: (text) => (out.input = text),
    },
  };
}

test("/commit fuera de un repositorio git lo dice claro", async () => {
  const mock = await startMock(() => ({ text: "no debería llamarse" }));
  const ws = tempWorkspace({ "a.txt": "x\n" });
  const app = makeApp(ws, mock.url);
  const { out, adapter } = capture();
  await app.handleCommand("/commit", adapter);
  assert.match(out.error.join("\n"), /no es un repositorio git/);
  assert.equal(mock.chats().length, 0);
  await mock.close();
});

test("/commit sin nada preparado ofrece prepararlo todo, pide el mensaje sin mandar los secretos y hace el commit", async () => {
  const mock = await startMock(() => ({
    text: "```\nAñade b.txt y cambia a.txt\n\nCo-Authored-By: Bot <bot@example.com>\nGenerado con IA por vipcode 🤖\n```",
  }));
  const ws = repo();
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  fs.writeFileSync(path.join(ws.proj, "b.txt"), "nuevo\n");
  fs.writeFileSync(path.join(ws.proj, ".env"), "CLAVE=supersecreta-12345\n");
  const app = makeApp(ws, mock.url);
  const { out, adapter } = capture([true, "commit"]);
  await app.handleCommand("/commit", adapter);
  assert.deepEqual(out.error, []);
  // Preguntó antes de preparar, y avisó del .env
  assert.match(out.titles[0], /No hay nada preparado/);
  assert.match(out.notice.join("\n"), /\.env[\s\S]*claves/);
  // Al modelo le llega el diff y el último commit, pero no el contenido del .env
  assert.equal(mock.chats().length, 1);
  const prompt = lastUserText(mock.chats()[0].body);
  assert.match(prompt, /\+dos/);
  assert.match(prompt, /b\.txt/);
  assert.match(prompt, /Primer commit del proyecto/);
  assert.match(prompt, /\.env \(content not shown/);
  assert.doesNotMatch(prompt, /supersecreta/);
  assert.equal(mock.chats()[0].body.tools, undefined);
  // El mensaje, limpio de firmas y de menciones a la IA
  const message = git(ws.proj, "log", "-1", "--format=%B").trim();
  assert.equal(message, "Añade b.txt y cambia a.txt");
  assert.match(out.info.join("\n"), /Commit hecho/);
  assert.match(out.info.join("\n"), /\/undo no deshace commits/);
  assert.equal(git(ws.proj, "status", "--porcelain"), "");
  await mock.close();
});

test("/commit <mensaje> usa tu mensaje tal cual, sin llamar al modelo y sin preparar nada más", async () => {
  const mock = await startMock(() => ({ text: "no debería llamarse" }));
  const ws = repo();
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  fs.writeFileSync(path.join(ws.proj, "c.txt"), "sin preparar\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const { out, adapter } = capture();
  // Con comillas, $() y saltos de línea: va por la entrada estándar, no por una shell
  await app.handleCommand('/commit Cambia "a" $(touch pwned)\n\nCon cuerpo', adapter);
  assert.deepEqual(out.error, []);
  assert.equal(mock.chats().length, 0);
  assert.equal(git(ws.proj, "log", "-1", "--format=%B").trim(), 'Cambia "a" $(touch pwned)\n\nCon cuerpo');
  assert.ok(!ws.exists("pwned"));
  assert.match(git(ws.proj, "status", "--porcelain"), /\?\? c\.txt/);
  await mock.close();
});

test("/commit: cancelar no confirma nada y editar pone el mensaje en la caja", async () => {
  const mock = await startMock(() => ({ text: "Cambia a.txt" }));
  const ws = repo();
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const before = git(ws.proj, "rev-parse", "HEAD");

  let { out, adapter } = capture(["cancel"]);
  await app.handleCommand("/commit", adapter);
  assert.equal(git(ws.proj, "rev-parse", "HEAD"), before);
  assert.match(out.info.join("\n"), /Cancelado/);
  assert.ok(out.block.includes("Cambia a.txt"));

  ({ out, adapter } = capture(["edit"]));
  await app.handleCommand("/commit", adapter);
  assert.equal(git(ws.proj, "rev-parse", "HEAD"), before);
  assert.equal(out.input, "/commit Cambia a.txt");

  // Sin preguntas (vipcode run): enseña el mensaje pero no hace el commit
  const plain = { info: () => {}, notice: () => {}, error: () => {}, block: () => {} };
  await app.handleCommand("/commit", plain);
  assert.equal(git(ws.proj, "rev-parse", "HEAD"), before);
  await mock.close();
});

test("/commit respeta los hooks de git y enseña su error", async () => {
  const mock = await startMock(() => ({ text: "no debería llamarse" }));
  const ws = repo();
  const hooks = path.join(ws.dir, "hooks");
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\necho 'el hook dice que no' >&2\nexit 1\n", { mode: 0o755 });
  git(ws.proj, "config", "core.hooksPath", hooks);
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const before = git(ws.proj, "rev-parse", "HEAD");
  const { out, adapter } = capture();
  await app.handleCommand("/commit Cambia a.txt", adapter);
  assert.match(out.error.join("\n"), /git commit no ha funcionado/);
  assert.match(out.block.join("\n"), /el hook dice que no/);
  assert.equal(git(ws.proj, "rev-parse", "HEAD"), before);
  await mock.close();
});

// Un hook de git que tarda mucho más que la prueba
function slowHook(ws, name) {
  const hooks = path.join(ws.dir, "hooks");
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, name), "#!/bin/sh\necho empieza\necho x > ../en-marcha\nsleep 60\n", { mode: 0o755 });
  git(ws.proj, "config", "core.hooksPath", hooks);
  return async () => {
    for (let i = 0; i < 200 && !fs.existsSync(path.join(ws.dir, "en-marcha")); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
}

test("/commit: se cancela mientras la IA piensa y mientras trabaja un hook de git, sin hacer el commit", async () => {
  const mock = await startMock(() => new Promise((resolve) => setTimeout(() => resolve({ text: "tarde" }), 5000).unref()));
  const ws = repo();
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const before = git(ws.proj, "rev-parse", "HEAD");
  let { out, adapter } = capture(["commit"]);
  let abort = new AbortController();
  setTimeout(() => abort.abort(), 300);
  let started = Date.now();
  await app.handleCommand("/commit", { ...adapter, signal: abort.signal });
  assert.ok(Date.now() - started < 4000);
  assert.deepEqual(out.error, []);
  assert.match(out.info.join("\n"), /Cancelado: no he hecho el commit/);

  const running = slowHook(ws, "pre-commit");
  ({ out, adapter } = capture());
  abort = new AbortController();
  started = Date.now();
  const done = app.handleCommand("/commit Cambia a.txt", { ...adapter, signal: abort.signal });
  await running();
  abort.abort();
  await done;
  assert.ok(Date.now() - started < 30000);
  assert.match(out.info.join("\n"), /Cancelado: no he hecho el commit/);
  assert.equal(git(ws.proj, "rev-parse", "HEAD"), before);
  assert.equal(git(ws.proj, "diff", "--cached", "--name-only").trim(), "a.txt");
  await mock.close();
});

test("/commit: si se para cuando el commit ya está hecho (un hook post-commit que tarda), no dice que no lo ha hecho", async () => {
  const mock = await startMock(() => ({ text: "no debería llamarse" }));
  const ws = repo();
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const running = slowHook(ws, "post-commit");
  const { out, adapter } = capture();
  const abort = new AbortController();
  const done = app.handleCommand("/commit Cambia a.txt", { ...adapter, signal: abort.signal });
  await running();
  abort.abort();
  await done;
  assert.equal(git(ws.proj, "log", "-1", "--format=%s").trim(), "Cambia a.txt");
  assert.match(out.info.join("\n"), /El commit ya estaba hecho/);
  assert.doesNotMatch(out.info.join("\n"), /Cancelado/);
  await mock.close();
});

test("/commit: si falla, el mensaje de la IA se puede recuperar", async () => {
  const mock = await startMock(() => ({ text: "Cambia a.txt\n\nCon cuerpo" }));
  const ws = repo();
  const hooks = path.join(ws.dir, "hooks");
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  git(ws.proj, "config", "core.hooksPath", hooks);
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const { out, adapter } = capture(["commit"]);
  const remembered = [];
  await app.handleCommand("/commit", { ...adapter, remember: (text) => remembered.push(text) });
  assert.match(out.error.join("\n"), /git commit no ha funcionado/);
  assert.deepEqual(remembered, ["/commit Cambia a.txt\n\nCon cuerpo"]);
  assert.match(out.info.join("\n"), /pulsa ↑/);
  await mock.close();
});

test("/commit cuenta el commit con la línea de git, no con lo que escriben los hooks", () => {
  assert.equal(commitLine("[STARTED] Preparando…\n[COMPLETED] lint\n[main 1a2b3c4] Arregla [algo] raro\n 1 file changed"), "[main 1a2b3c4] Arregla [algo] raro");
  assert.equal(commitLine("[main (commit-raíz) 1a2b3c4] Empieza"), "[main (commit-raíz) 1a2b3c4] Empieza");
  assert.equal(commitLine(""), "");
});

test("/commit en un repositorio cuya configuración ejecuta programas pregunta antes, también con mensaje", async () => {
  const mock = await startMock(() => ({ text: "no debería llamarse" }));
  const ws = repo();
  fs.appendFileSync(path.join(ws.proj, ".git", "config"), '[filter "x"]\n\tclean = cat\n');
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git(ws.proj, "add", "a.txt");
  const app = makeApp(ws, mock.url);
  const before = git(ws.proj, "rev-parse", "HEAD");
  let { out, adapter } = capture([false]);
  await app.handleCommand("/commit Cambia a.txt", adapter);
  assert.match(out.notice.join("\n"), /puede ejecutar programas/);
  assert.equal(git(ws.proj, "rev-parse", "HEAD"), before);
  ({ out, adapter } = capture([true]));
  await app.handleCommand("/commit Cambia a.txt", adapter);
  assert.notEqual(git(ws.proj, "rev-parse", "HEAD"), before);
  await mock.close();
});

test("/commit sin cambios lo dice", async () => {
  const mock = await startMock(() => ({ text: "x" }));
  const ws = repo();
  const app = makeApp(ws, mock.url);
  const { out, adapter } = capture();
  await app.handleCommand("/commit", adapter);
  assert.match(out.info.join("\n"), /No hay cambios que confirmar/);
  assert.equal(mock.chats().length, 0);
  await mock.close();
});

test("cleanCommitMessage quita razonamiento, bloques, etiquetas, comillas y firmas", () => {
  assert.equal(cleanCommitMessage("<think>a ver…</think>\nArregla el login"), "Arregla el login");
  assert.equal(cleanCommitMessage("Commit message:\n\n```text\nfeat: añade /commit\n```"), "feat: añade /commit");
  assert.equal(cleanCommitMessage('"Arregla el login"'), "Arregla el login");
  assert.equal(cleanCommitMessage("Arregla‮ el login\x1b[2J"), "Arregla el login");
  assert.equal(
    cleanCommitMessage("Arregla el login\n\nEl token caducaba antes de tiempo.\n\nSigned-off-by: X <x@example.com>\n🤖 Generated with AI"),
    "Arregla el login\n\nEl token caducaba antes de tiempo.",
  );
  // Lo que no es una firma se queda, aunque nombre a vipcode
  assert.equal(cleanCommitMessage("vipcode 0.5.1"), "vipcode 0.5.1");
});
