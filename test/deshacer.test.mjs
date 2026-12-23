// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// /undo y /redo no pueden llevarse por delante lo que hayas hecho tú, esté donde esté
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { lastMessage, provider, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

const shared = tempWorkspace();
process.env.VIPCODE_HOME = shared.home;
process.env.HOME = shared.home;
delete process.env.FORCE_COLOR;
process.env.NO_COLOR = "1";
for (const name of Object.keys(process.env)) {
  if (/_API_KEY$|_TOKEN$|^GIT_/.test(name)) {
    delete process.env[name];
  }
}
const { App } = await import("../dist/app.js");
const { Snapshots } = await import("../dist/snapshot.js");
const tools = await import("../dist/tools.js");

// git lanza tras cada commit una limpieza en segundo plano, que cambia .git mientras la prueba lo copia o lo borra: aquí no
const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "maintenance.auto=false", "-c", "user.name=x", "-c", "user.email=x@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

// Un proyecto temporal con lo justo para cambiarlo y mirar cómo queda
function project(files) {
  const ws = tempWorkspace(files);
  const at = (name) => path.join(ws.proj, name);
  return {
    ...ws,
    at,
    put: (name, text) => {
      fs.mkdirSync(path.dirname(at(name)), { recursive: true });
      fs.writeFileSync(at(name), text);
    },
    remove: (name) => fs.rmSync(at(name), { recursive: true }),
  };
}

// Lo que hay antes, lo que hace el agente, lo que haces tú después, qué debe decir /undo y cómo debe quedar todo
const CASES = {
  "borra un fichero y tú creas una carpeta con ese nombre": {
    files: { notas: "viejo\n" },
    agent: (p) => p.remove("notas"),
    you: (p) => p.put("notas/mio.txt", "mío\n"),
    undone: { files: [], kept: ["notas"] },
    left: { "notas/mio.txt": "mío\n" },
  },
  "borra una carpeta y tú creas un fichero con ese nombre": {
    files: { "d/a.txt": "viejo\n" },
    agent: (p) => p.remove("d"),
    you: (p) => p.put("d", "mío\n"),
    undone: { files: [], kept: ["d/a.txt"] },
    left: { d: "mío\n" },
  },
  "borra un fichero que tú vuelves a crear y que ahora ignora git": {
    files: { "clave.env": "vieja\n", "a.txt": "uno\n" },
    agent: (p) => (p.remove("clave.env"), p.put(".gitignore", "*.env\n"), p.put("a.txt", "dos\n")),
    you: (p) => p.put("clave.env", "mía\n"),
    undone: { files: [".gitignore", "a.txt"], kept: ["clave.env"] },
    left: { "clave.env": "mía\n", "a.txt": "uno\n" },
  },
  "borra un fichero y tú pones ahí una carpeta con un repositorio más adentro": {
    files: { lib: "viejo\n" },
    agent: (p) => p.remove("lib"),
    you: (p) => (p.put("lib/sub/mio.txt", "mío\n"), git(p.at("lib/sub"), "init", "-q"), git(p.at("lib/sub"), "add", "."), git(p.at("lib/sub"), "commit", "-qm", "x")),
    undone: { files: [], kept: ["lib"] },
    left: { "lib/sub/mio.txt": "mío\n" },
  },
  "cambia un fichero por una carpeta y tú añades algo dentro: se queda entera": {
    files: { config: "viejo\n", ".gitignore": "*.env\n" },
    agent: (p) => (p.remove("config"), p.put("config/base", "del agente\n")),
    you: (p) => p.put("config/mio.env", "mío\n"),
    undone: { files: [], kept: ["config", "config/base"] },
    left: { "config/base": "del agente\n", "config/mio.env": "mío\n" },
  },
  "cambia un fichero por una carpeta y tú no tocas nada": {
    files: { config: "viejo\n" },
    agent: (p) => (p.remove("config"), p.put("config/base", "del agente\n"), fs.mkdirSync(p.at("config/vacia/otra"), { recursive: true })),
    you: () => {},
    undone: { files: ["config", "config/base"], kept: [] },
    left: { config: "viejo\n" },
  },
  "cambia una carpeta por un fichero y tú no tocas nada": {
    files: { "config/base": "viejo\n" },
    agent: (p) => (p.remove("config"), p.put("config", "del agente\n")),
    you: () => {},
    undone: { files: ["config", "config/base"], kept: [] },
    left: { "config/base": "viejo\n" },
  },
  "cambia un fichero con corchetes en el nombre: para git serían también los de una letra": {
    files: { "pages/[id].tsx": "viejo\n", "pages/i.tsx": "uno\n" },
    agent: (p) => p.put("pages/[id].tsx", "del agente\n"),
    you: (p) => p.put("pages/i.tsx", "mío\n"),
    undone: { files: ["pages/[id].tsx"], kept: [] },
    left: { "pages/[id].tsx": "viejo\n", "pages/i.tsx": "mío\n" },
  },
  "ya lo has dejado tú como estaba: no hay nada que decir": {
    files: { "a.txt": "uno\n" },
    agent: (p) => p.put("a.txt", "dos\n"),
    you: (p) => p.put("a.txt", "uno\n"),
    undone: { files: [], kept: [] },
    left: { "a.txt": "uno\n" },
  },
};

for (const [name, { files, agent, you, undone, left }] of Object.entries(CASES)) {
  test(`/undo cuando el agente ${name}`, async () => {
    const p = project(files);
    const snapshots = new Snapshots(p.proj, true);
    const before = await snapshots.track();
    agent(p);
    const after = await snapshots.track();
    assert.ok(before && after, snapshots.disabledReason);
    you(p);
    const check = () => {
      for (const [file, text] of Object.entries(left)) {
        assert.equal(p.read(file), text, file);
      }
    };
    const result = await snapshots.revert(before, after);
    assert.deepEqual({ files: result.files.sort(), kept: result.kept.sort() }, undone);
    check();
    // Repetirlo (porque la primera vez se quedara a medias) no cambia nada
    assert.deepEqual((await snapshots.revert(before, after)).files, []);
    check();
    p.cleanup();
  });
}

test("/redo devuelve lo que deshizo /undo aunque un fichero hubiera pasado a ser una carpeta", async () => {
  const p = project({ config: "viejo\n" });
  const snapshots = new Snapshots(p.proj, true);
  const before = await snapshots.track();
  p.remove("config");
  p.put("config/base", "del agente\n");
  const after = await snapshots.track();
  await snapshots.revert(before, after);
  assert.equal(p.read("config"), "viejo\n");
  const redone = await snapshots.revert(after, before);
  assert.deepEqual([redone.files.sort(), redone.kept], [["config", "config/base"], []]);
  assert.equal(p.read("config/base"), "del agente\n");
  p.cleanup();
});

test("si no se pueden comparar las instantáneas, /undo no toca nada", async () => {
  const p = project({ "a.txt": "uno\n" });
  const snapshots = new Snapshots(p.proj, true);
  const before = await snapshots.track();
  p.put("a.txt", "dos\n");
  assert.ok(await snapshots.has(before));
  assert.ok(!(await snapshots.has(before, "0123456789012345678901234567890123456789")));
  await assert.rejects(snapshots.revert(before, "0123456789012345678901234567890123456789"));
  assert.equal(p.read("a.txt"), "dos\n");
  p.cleanup();
});

test("instantáneas: los repositorios sin commits que hay dentro no impiden hacerlas, y no se tocan", async () => {
  const p = project({ "a.txt": "uno\n" });
  const snapshots = new Snapshots(p.proj, true);
  const before = await snapshots.track();
  p.put("a.txt", "dos\n");
  for (const name of ["app", "raro [x]/otro"]) {
    p.put(`${name}/x.txt`, "del agente\n");
    git(p.at(name), "init", "-q");
  }
  const after = await snapshots.track();
  assert.ok(before && after);
  // Lo mismo dos veces es la misma instantánea
  assert.equal(await snapshots.track(), after);
  // Después haces en uno su primer commit
  git(p.at("app"), "add", ".");
  git(p.at("app"), "commit", "-qm", "primero");
  const undone = await snapshots.revert(before, after);
  assert.deepEqual([undone.files, undone.kept.sort()], [["a.txt"], ["app/", "raro [x]/otro/"]]);
  assert.equal(p.read("a.txt"), "uno\n");
  assert.equal(p.read("app/x.txt"), "del agente\n");
  assert.equal(p.read("raro [x]/otro/x.txt"), "del agente\n");
  p.cleanup();
});

test("sin instantáneas, /undo deshace y /redo rehace lo que escribieron las herramientas, sin pisar lo tuyo", async () => {
  const p = project({ "a.txt": "uno\n", "b.txt": "uno\n", "c.txt": "uno\n" });
  const ctx = { root: p.proj, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: true }) };
  const run = (name, args) => tools.runTool(tools.CORE_TOOLS, name, JSON.stringify(args), ctx, false);
  const edits = tools.beginTurn();
  for (const file of ["a.txt", "b.txt"]) {
    await run("read_file", { path: file });
    const result = await run("edit_file", { path: file, old_string: "uno", new_string: "dos" });
    assert.ok(!result.isError, result.output);
  }
  await run("write_file", { path: "nuevo.txt", content: "dos\n" });
  // Otro mensaje, sin cambios: deshacerlo no deshace el de antes
  assert.deepEqual(tools.undoEdits(p.proj, tools.beginTurn()), { files: [], kept: [] });
  p.put("b.txt", "mío\n");
  assert.deepEqual(tools.undoEdits(p.proj, edits), { files: ["a.txt", "nuevo.txt"], kept: ["b.txt"] });
  assert.deepEqual([p.read("a.txt"), p.read("b.txt"), p.exists("nuevo.txt")], ["uno\n", "mío\n", false]);
  // Al rehacer, lo mismo: donde ahora hay una carpeta tuya no se escribe
  p.put("nuevo.txt/mio.txt", "mío\n");
  assert.deepEqual(tools.undoEdits(p.proj, edits, true), { files: ["a.txt"], kept: ["b.txt", "nuevo.txt"] });
  assert.deepEqual([p.read("a.txt"), p.read("b.txt"), p.read("nuevo.txt/mio.txt")], ["dos\n", "mío\n", "mío\n"]);
  p.cleanup();
});

test("/undo sin instantánea del final: no toca lo que no sabe de quién es, y lo dice", async () => {
  const mock = await startMock(({ body }) =>
    lastMessage(body).role === "user"
      ? { tools: [{ name: "write_file", args: { path: "nuevo.txt", content: "del agente\n" } }, { name: "bash", args: { command: "echo del agente > a.txt" } }] }
      : { text: "listo" },
  );
  const p = project({ "a.txt": "uno\n", "mio.txt": "uno\n" });
  fs.writeFileSync(
    path.join(shared.home, "config.json"),
    JSON.stringify({ providers: [provider("p", mock.url, ["m"])], keyless: false, enabledProviders: ["p"], autoUpdateModels: false, remoteCatalog: false, verifyCode: false }),
  );
  const app = new App(p.proj);
  app.setYolo(true);
  app.agent.events = {};
  await app.runPrompt({ text: "cambia" }, {});
  // Como si vipcode se hubiera cerrado antes de guardarla
  app.agent.session.turns.at(-1).after = null;
  p.put("mio.txt", "mío\n");
  p.put("tuyo.txt", "mío\n");
  const said = [];
  const ui = { info: (text) => said.push(text), notice: (text) => said.push(text), error: (text) => said.push(`ERROR ${text}`), block: () => {} };
  const state = () => [p.exists("nuevo.txt"), p.read("a.txt"), p.read("mio.txt"), p.read("tuyo.txt")];
  await app.handleCommand("/undo", ui);
  assert.deepEqual(state(), [false, "del agente\n", "mío\n", "mío\n"]);
  assert.match(said.join("\n"), /Ficheros restaurados: nuevo\.txt[\s\S]*no hay instantáneas de antes y de después/);
  assert.equal(app.agent.session.messages.length, 0);
  await app.handleCommand("/redo", ui);
  assert.deepEqual(state(), [true, "del agente\n", "mío\n", "mío\n"]);
  assert.ok(app.agent.session.messages.length > 0);

  // Y si deshacer falla, el mensaje no se pierde: se puede repetir
  const turn = app.agent.session.turns.at(-1);
  turn.after = turn.before;
  const revert = app.snapshots.revert;
  app.snapshots.revert = async () => {
    throw new Error("sin permiso");
  };
  said.length = 0;
  await app.handleCommand("/undo", ui);
  assert.deepEqual(said, ["ERROR sin permiso"]);
  assert.equal(app.agent.session.turns.at(-1), turn);
  app.snapshots.revert = revert;
  await app.handleCommand("/undo", ui);
  assert.equal(app.agent.session.turns.length, 0);
  await app.shutdown();
  await mock.close();
  p.cleanup();
});
