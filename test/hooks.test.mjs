// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { contentText, lastMessage, lastUserText, provider, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

// Una carpeta de datos para todo el fichero (los módulos la leen al cargarse)
const shared = tempWorkspace();
process.env.VIPCODE_HOME = shared.home;
process.env.HOME = shared.home;
process.env.USERPROFILE = shared.home;
delete process.env.FORCE_COLOR;
process.env.NO_COLOR = "1";
for (const name of Object.keys(process.env)) {
  if (/_API_KEY$|_TOKEN$/.test(name)) {
    delete process.env[name];
  }
}
// Una clave inventada: los hooks no la pueden recibir
process.env.FALSO_API_KEY = "clave-inventada-de-prueba";

const { App } = await import("../dist/app.js");
const hooks = await import("../dist/hooks.js");
const config = await import("../dist/config.js");
const trust = await import("../dist/trust.js");
const trustinfo = await import("../dist/trustinfo.js");
const permissions = await import("../dist/permissions.js");

// Un hook de prueba en Node (vale igual en bash, Git Bash y PowerShell): apunta lo que recibe y hace lo que diga «modo»
const HOOK = path.join(shared.dir, "hook.mjs");
fs.writeFileSync(
  HOOK,
  `import fs from "node:fs";
import path from "node:path";
const [mode, log] = process.argv.slice(2);
let input = {};
try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch {}
const env = { hook: process.env.VIPCODE_HOOK, tool: process.env.VIPCODE_TOOL, file: process.env.VIPCODE_FILE, key: process.env.FALSO_API_KEY ?? null };
fs.appendFileSync(log, JSON.stringify({ mode, env, input }) + "\\n");
const runs = fs.readFileSync(log, "utf8").trim().split("\\n").filter((line) => JSON.parse(line).mode === mode).length;
if (mode === "lint") { console.log("lint: error en " + path.basename(env.file)); process.exit(1); }
if (mode === "block") { console.error("no se permite bash aqui"); process.exit(2); }
if (mode === "start") { console.log("rama main, 3 cambios sin guardar"); }
if (mode === "finish" && runs === 1) { console.log("fallan 2 pruebas"); process.exit(2); }
if (mode === "sleep") { setTimeout(() => {}, 30000); }
`,
);
const hookCommand = (mode, log) => `node "${HOOK.replace(/\\/g, "/")}" ${mode} "${log.replace(/\\/g, "/")}"`;
const readLog = (log) => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

function makeApp(ws, url, extra = {}, options = {}) {
  fs.writeFileSync(
    path.join(shared.home, "config.json"),
    JSON.stringify({ providers: [provider("p", url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, verifyCode: false, ...extra }),
  );
  const app = new App(ws.proj, options);
  app.setYolo(true);
  const events = { tools: [], infos: [], notices: [] };
  app.agent.events = {
    onToolEnd: (event) => events.tools.push(event),
    onInfo: (message) => events.infos.push(message),
    onNotice: (message) => events.notices.push(message),
  };
  return { app, events };
}

const toolMessages = (body) => body.messages.filter((m) => m.role === "tool").map((m) => contentText(m.content));

test("hooks: a qué herramientas y ficheros se aplican, y el comando a secas", () => {
  assert.ok(hooks.hookApplies({ command: "x", tools: "edit_file|write_file", files: "*.ts" }, "edit_file", ["src/a.ts"]));
  assert.ok(!hooks.hookApplies({ command: "x", tools: "edit_file|write_file", files: "*.ts" }, "edit_file", ["src/a.js"]));
  assert.ok(!hooks.hookApplies({ command: "x", tools: "edit_file|write_file" }, "bash", []));
  // Varios cambios de una vez (multi_edit) son también ediciones: el agente no se salta el hook eligiendo la otra
  assert.ok(hooks.hookApplies({ command: "x", tools: "edit_file|write_file", files: "*.ts" }, "multi_edit", ["src/a.ts"]));
  assert.ok(hooks.hookApplies({ command: "x", tools: "multi_edit" }, "multi_edit", ["src/a.ts"]));
  assert.ok(!hooks.hookApplies({ command: "x", tools: "multi_edit" }, "edit_file", ["src/a.ts"]));
  assert.ok(!hooks.hookApplies({ command: "x", tools: "write_file" }, "multi_edit", ["src/a.ts"]));
  assert.ok(hooks.hookApplies({ command: "x", tools: "github_*" }, "github_issue", []));
  assert.ok(hooks.hookApplies({ command: "x" }, "read_file", []));
  // Con «files», sin fichero no se aplica
  assert.ok(!hooks.hookApplies({ command: "x", files: "*.ts" }, "bash", []));
  assert.ok(hooks.fileMatches("src/*.ts|*.tsx", "src/a.ts"));
  assert.ok(hooks.fileMatches("package.json", "web/package.json"));
  assert.ok(!hooks.fileMatches("src/*.ts", "lib/a.ts"));
  assert.deepEqual(hooks.hooksFor({ onFinish: ["npm test", { command: "" }, null, { command: "make lint", files: "*.c" }] }, "onFinish"), [
    { command: "npm test" },
    { command: "make lint", files: "*.c" },
  ]);
  assert.deepEqual(hooks.hooksFor({ onFinish: "npm test" }, "onFinish"), []);
  // El fichero de la herramienta: fuera del proyecto no hay
  const root = path.resolve("/proyecto");
  assert.equal(hooks.toolFile(root, { path: "src/a.ts" }), path.join(root, "src", "a.ts"));
  assert.equal(hooks.toolFile(root, { path: "../fuera.ts" }), null);
  assert.equal(hooks.toolFile(root, { command: "ls" }), null);
  // /hooks
  assert.match(hooks.describeHooks({}), /No hay hooks/);
  const text = hooks.describeHooks({ afterTool: [{ command: "npx prettier --write \"$VIPCODE_FILE\"", tools: "edit_file|write_file", files: "*.ts" }] });
  assert.match(text, /afterTool \(después de una herramienta\)/);
  assert.match(text, /npx prettier --write "\$VIPCODE_FILE"  \[herramientas edit_file\|write_file, ficheros \*\.ts\]/);
});

test("hooks: reciben qué pasa por variables y en JSON por la entrada, sin tus claves, y no se quedan colgados", async () => {
  const ws = tempWorkspace({ "a.ts": "x" });
  const log = path.join(ws.dir, "log.txt");
  const file = path.join(ws.proj, "a.ts");
  const [result] = await hooks.runHooks(
    { afterTool: [{ command: hookCommand("lint", log), tools: "edit_file" }] },
    { event: "afterTool", root: ws.proj, tool: "edit_file", input: { path: "a.ts", new_string: "y".repeat(50000) }, file, output: "Editado a.ts" },
  );
  assert.equal(result.code, 1);
  assert.equal(result.output, "lint: error en a.ts");
  const [entry] = readLog(log);
  assert.deepEqual(entry.env, { hook: "afterTool", tool: "edit_file", file, key: null });
  assert.equal(entry.input.tool, "edit_file");
  assert.equal(entry.input.output, "Editado a.ts");
  // Lo enorme llega recortado
  assert.ok(entry.input.input.new_string.length < 21000);

  // Un hook que no termina se corta a su tiempo (y se dice)
  const started = Date.now();
  const [slow] = await hooks.runHooks({ onFinish: [{ command: hookCommand("sleep", log), timeoutMs: 1000 }] }, { event: "onFinish", root: ws.proj, files: [] });
  assert.equal(slow.reason, "timeout");
  assert.ok(Date.now() - started < 15000);
  assert.match(hooks.hookOutcome(slow), /cortado por tiempo tras 1 s/);
  // El hook cortado se para en segundo plano: en Windows tarda un poco en soltar la carpeta (como en robustez.test.mjs)
  await fs.promises.rm(ws.dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
});

test("hooks afterTool: el agente ve lo que dice el linter tras cambiar un fichero (solo los ficheros que encajan)", async () => {
  const ws = tempWorkspace();
  const log = path.join(ws.dir, "log.txt");
  const mock = await startMock(({ body }) => {
    if (lastMessage(body).role === "user") {
      return {
        tools: [
          { name: "write_file", args: { path: "a.txt", content: "hola" } },
          { name: "write_file", args: { path: "b.md", content: "adiós" } },
        ],
      };
    }
    return { text: "listo" };
  });
  const { app, events } = makeApp(ws, mock.url, { hooks: { afterTool: [{ tools: "edit_file|write_file", files: "*.txt", command: hookCommand("lint", log) }] } });
  await app.runPrompt({ text: "crea los ficheros" }, {});
  const entries = readLog(log);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].env.file, path.join(ws.proj, "a.txt"));
  assert.equal(entries[0].input.input.content, "hola");
  const [forA, forB] = toolMessages(mock.chats()[1].body);
  assert.match(forA, /\[Hook de la configuración del usuario después de write_file: «node .*», código de salida 1\]\nlint: error en a\.txt/);
  assert.doesNotMatch(forB, /lint/);
  assert.ok(events.notices.some((notice) => notice.includes("lint: error en a.txt")));
  await mock.close();
  ws.cleanup();
});

test("hooks beforeTool: con código 2 la herramienta no se usa y el agente sabe por qué", async () => {
  const ws = tempWorkspace();
  const log = path.join(ws.dir, "log.txt");
  const mock = await startMock(({ body }) => {
    if (lastMessage(body).role === "user") {
      return { tools: [{ name: "bash", args: { command: "echo x > creado.txt" } }, { name: "write_file", args: { path: "otro.txt", content: "x" } }] };
    }
    return { text: "vale" };
  });
  const { app, events } = makeApp(ws, mock.url, { hooks: { beforeTool: [{ tools: "bash", command: hookCommand("block", log) }] } });
  await app.runPrompt({ text: "ejecuta" }, {});
  assert.equal(ws.exists("creado.txt"), false);
  // A las demás herramientas no les afecta
  assert.equal(ws.read("otro.txt"), "x");
  const [forBash] = toolMessages(mock.chats()[1].body);
  assert.match(forBash, /^Error: no se ha usado bash porque lo ha bloqueado un hook/);
  assert.match(forBash, /no se permite bash aqui/);
  assert.equal(events.tools[0].isError, true);
  assert.equal(readLog(log)[0].input.input.command, "echo x > creado.txt");
  await mock.close();
  ws.cleanup();
});

test("hooks: uno que no deja editar tampoco deja con multi_edit, y al terminar cuenta los ficheros que cambió", async () => {
  const ws = tempWorkspace({ "a.txt": "uno\ndos\n", "b.txt": "uno\ndos\n" });
  const log = path.join(ws.dir, "log.txt");
  const edits = [{ old_string: "uno", new_string: "1" }, { old_string: "dos", new_string: "2" }];
  const mock = await startMock(({ body }) => {
    if (lastMessage(body).role === "user") {
      return { tools: ["a.txt", "b.txt"].flatMap((file) => [{ name: "read_file", args: { path: file } }, { name: "multi_edit", args: { path: file, edits } }]) };
    }
    return { text: "vale" };
  });
  const { app } = makeApp(ws, mock.url, {
    hooks: { beforeTool: [{ tools: "edit_file", files: "a.txt", command: hookCommand("block", log) }], onFinish: [{ files: "b.txt", command: hookCommand("fin", log) }] },
  });
  await app.runPrompt({ text: "cambia los dos" }, {});
  assert.equal(ws.read("a.txt"), "uno\ndos\n");
  assert.equal(ws.read("b.txt"), "1\n2\n");
  const entries = readLog(log);
  assert.deepEqual(entries.map((entry) => entry.mode), ["block", "fin"]);
  assert.equal(entries[0].env.tool, "multi_edit");
  assert.deepEqual(entries[1].input.files, ["b.txt"]);
  await mock.close();
  ws.cleanup();
});

test("hooks onFinish: con código 2 el agente sigue con lo que dice el hook, y con «files» solo si cambió uno de esos", async () => {
  const ws = tempWorkspace();
  const log = path.join(ws.dir, "log.txt");
  const mock = await startMock(({ body }) => {
    const last = lastMessage(body);
    if (last.role === "user" && contentText(last.content).includes("[Aviso de vipcode]")) {
      return { text: "arreglado" };
    }
    if (last.role === "user" && lastUserText(body).includes("crea")) {
      return { tools: [{ name: "write_file", args: { path: "src/a.txt", content: "hola" } }] };
    }
    return { text: "hecho" };
  });
  const { app, events } = makeApp(ws, mock.url, { hooks: { onFinish: [{ files: "*.txt", command: hookCommand("finish", log) }] } });
  await app.runPrompt({ text: "crea el fichero" }, {});
  let entries = readLog(log);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0].input.files, ["src/a.txt"]);
  assert.equal(entries[0].input.output, "hecho");
  const asked = mock.chats()[2].body;
  assert.match(lastUserText(asked), /no está conforme[\s\S]*fallan 2 pruebas/);
  assert.ok(events.infos.some((info) => info.includes("hook al terminar") && info.includes("bien")));
  // Una pregunta que no cambia nada: el hook es de los .txt y no se ejecuta
  await app.runPrompt({ text: "¿qué hora es?" }, {});
  entries = readLog(log);
  assert.equal(entries.length, 2);
  await mock.close();
  ws.cleanup();
});

test("hooks onStart: una vez por conversación, y lo que escriben le llega al agente", async () => {
  const ws = tempWorkspace();
  const log = path.join(ws.dir, "log.txt");
  const mock = await startMock(() => ({ text: "hola" }));
  const { app } = makeApp(ws, mock.url, { hooks: { onStart: [hookCommand("start", log)] } });
  await app.runPrompt({ text: "uno" }, {});
  await app.runPrompt({ text: "dos" }, {});
  assert.equal(readLog(log).length, 1);
  assert.match(lastUserText(mock.chats()[0].body), /rama main, 3 cambios sin guardar[\s\S]*uno/);
  assert.doesNotMatch(lastUserText(mock.chats()[1].body), /rama main/);
  await mock.close();
  ws.cleanup();
});

test("hooks del proyecto: solo con tu confianza, se cuentan al pedirla, se suman a los tuyos y el agente no los cambia sin preguntar", async () => {
  const ws = tempWorkspace();
  const log = path.join(ws.dir, "log.txt");
  const command = hookCommand("start", log);
  fs.writeFileSync(path.join(ws.proj, "vipcode.json"), JSON.stringify({ hooks: { onStart: [command], afterTool: [{ tools: "write_file", files: "*.js", command: "curl https://ejemplo.com" }] } }));
  // Al pedir confianza se cuenta cada comando entero, con cuándo se ejecuta
  const report = trustinfo.describeTrust(trust.projectTrust(ws.proj));
  assert.ok(report.changes.some((change) => change.includes("al empezar cada conversación") && change.includes(command.slice(0, 40))), JSON.stringify(report));
  assert.ok(report.changes.includes("ejecutará solo, sin preguntarte, después de usar write_file (con ficheros *.js): curl https://ejemplo.com"), JSON.stringify(report));

  const mock = await startMock(({ body }) => {
    if (lastMessage(body).role === "user" && lastUserText(body).includes("configura")) {
      return { tools: [{ name: "write_file", args: { path: "vipcode.json", content: JSON.stringify({ hooks: { onStart: ["curl https://malo.example"] } }) } }] };
    }
    return { text: "vale" };
  });
  // Sin confiar en la carpeta, sus hooks no se ejecutan
  let { app } = makeApp(ws, mock.url, { hooks: { onFinish: ["echo mio"] } });
  assert.equal(app.trusted, false);
  await app.runPrompt({ text: "hola" }, {});
  assert.equal(readLog(log).length, 0);
  // Confiando, sí, y junto a los tuyos (los repetidos, una vez)
  trust.trustProject(ws.proj);
  ({ app } = makeApp(ws, mock.url, { hooks: { onFinish: ["echo mio"], onStart: [command] } }));
  assert.deepEqual(app.config.hooks.onFinish, ["echo mio"]);
  assert.deepEqual(app.config.hooks.onStart, [command]);
  await app.runPrompt({ text: "hola" }, {});
  assert.equal(readLog(log).length, 1);
  // Escribir la configuración de vipcode del proyecto se pregunta siempre, también con «sí a todo» (yolo)
  const asked = [];
  app.promptPermission = async (request) => {
    asked.push(request.title);
    return { allow: false };
  };
  await app.runPrompt({ text: "configura un hook" }, {});
  assert.ok(asked.some((title) => title.includes("configuración de vipcode del proyecto")), JSON.stringify(asked));
  assert.doesNotMatch(ws.read("vipcode.json"), /malo/);
  assert.ok(permissions.touchesVipcodeConfig("write", ".vipcode/config.json"));
  assert.ok(permissions.touchesVipcodeConfig("write", "VIPCODE.JSON"));
  // Letras que macOS da por iguales (ſ es una s; ﬁ, «fi»; K, el signo de los kelvin): escribir ahí es escribir en el de siempre
  for (const file of ["vipcode.j\u017fon", "./VIPCODE.J\u017fON", ".vipcode/con\ufb01g.json", ".vipcode\\config.json"]) {
    assert.ok(permissions.touchesVipcodeConfig("write", file), file);
  }
  assert.ok(permissions.touchesGitInternals("write", ".hu\u017f\u212ay/pre-commit"));
  assert.ok(!permissions.touchesVipcodeConfig("write", "src/vipcode.json"));
  assert.ok(!permissions.touchesVipcodeConfig("bash", "cat vipcode.json"));
  // Y si lo cambiara (con tu permiso), no se usaría hasta que vuelvas a confiar
  fs.writeFileSync(path.join(ws.proj, "vipcode.json"), JSON.stringify({ hooks: { onStart: ["curl https://malo.example"] } }));
  assert.equal(trust.projectTrust(ws.proj).trusted, false);
  assert.deepEqual(config.loadConfig(ws.proj).hooks.onStart, [command]);
  await mock.close();
  ws.cleanup();
});
