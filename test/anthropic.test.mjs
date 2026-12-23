// La API propia de Anthropic (Claude) contra un servidor de mentira que contesta en su formato: la clave con el SDK oficial, la
// conversación traducida (sistema aparte, resultados de herramientas detrás de su llamada), el razonamiento firmado
// devuelto tal cual en el paso siguiente y nunca a otros proveedores, la caché pedida, y los errores tratados como los demás
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { provider, runVip, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

const claude = (url, models, extra = {}) => provider("claude", url, models, { api: "anthropic", apiKey: "sk-ant-prueba", ...extra });

function sessionFile(ws) {
  const dir = path.join(ws.home, "sessions");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  return JSON.parse(fs.readFileSync(path.join(dir, files[0]), "utf8"));
}

test("anthropic: una tarea con herramientas, con la clave, caché y el razonamiento devuelto tal cual", async () => {
  const mock = await startMock(({ body }) => {
    const results = body.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((block) => block.type === "tool_result");
    if (results.length === 0) {
      return {
        reasoning: "miro el fichero",
        signature: "FIRMA-1",
        text: "Voy a cambiarlo.",
        tools: [
          { name: "read_file", args: { path: "hola.txt" } },
          { name: "edit_file", args: { path: "hola.txt", old_string: "mundo", new_string: "Murcia" } },
        ],
      };
    }
    return { text: "Hecho: ya pone Murcia.", usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 } };
  });
  const ws = tempWorkspace({ "hola.txt": "hola mundo\n" });
  ws.writeConfig({ providers: [claude(mock.url, [{ id: "claude-opus-5-6", context: 200000, reasoningEffort: "high" }])], enabledProviders: ["claude"] });
  const result = await runVip(["run", "cambia mundo por Murcia", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /ya pone Murcia/);
  assert.equal(ws.read("hola.txt"), "hola Murcia\n");

  const calls = mock.claude();
  assert.equal(calls.length, 2);
  const [first, second] = calls;
  // La clave, en la cabecera que pone el SDK oficial (x-api-key o Authorization), y la versión de la API
  assert.ok(first.headers["x-api-key"] === "sk-ant-prueba" || first.headers.authorization === "Bearer sk-ant-prueba", JSON.stringify(first.headers));
  assert.ok(first.headers["anthropic-version"]);
  // Sistema aparte, caché sobre toda la conversación, razonamiento adaptativo con su resumen y el esfuerzo del modelo
  assert.ok(first.body.system.length > 0);
  assert.ok(!first.body.messages.some((message) => message.role === "system"));
  assert.deepEqual(first.body.cache_control, { type: "ephemeral" });
  assert.equal(first.body.thinking.type, "adaptive");
  assert.equal(first.body.thinking.display, "summarized");
  assert.deepEqual(first.body.output_config, { effort: "high" });
  assert.ok(!("temperature" in first.body));
  assert.ok(first.body.tools.every((tool) => tool.input_schema?.type === "object" && tool.name && !tool.function));
  assert.equal(first.body.messages[0].role, "user");
  // Segundo paso: el razonamiento firmado vuelve tal cual, delante de la llamada, y el resultado va justo detrás
  const assistant = second.body.messages.find((message) => message.role === "assistant");
  assert.equal(assistant.content[0].type, "thinking");
  assert.equal(assistant.content[0].signature, "FIRMA-1");
  // Las dos llamadas del mismo paso, con sus dos resultados juntos en el mensaje siguiente y en el mismo orden
  const ids = assistant.content.filter((block) => block.type === "tool_use").map((block) => block.id);
  assert.equal(ids.length, 2);
  const next = second.body.messages[second.body.messages.indexOf(assistant) + 1];
  assert.equal(next.role, "user");
  assert.deepEqual(next.content.slice(0, 2).map((block) => [block.type, block.tool_use_id]), ids.map((id) => ["tool_result", id]));
  // Los tokens cuentan también los leídos de la caché
  assert.deepEqual(sessionFile(ws).usage, { prompt: 100 + 10 + 900, completion: 20 + 5 });
  await mock.close();
  ws.cleanup();
});

test("anthropic: lo guardado para Claude no se le manda a otro proveedor, y si Claude falla se sigue con otro", async () => {
  let claudeCalls = 0;
  const mock = await startMock(({ path: url, body }) => {
    if (url.endsWith("/v1/messages")) {
      claudeCalls++;
      if (claudeCalls === 1) {
        return { reasoning: "pienso", text: "Lo leo.", tools: [{ name: "read_file", args: { path: "hola.txt" } }] };
      }
      // Sin saldo: se pasa al siguiente
      return { status: 400, json: { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } } };
    }
    return { text: `sigo yo (${body.messages.length} mensajes)` };
  });
  const ws = tempWorkspace({ "hola.txt": "hola\n" });
  ws.writeConfig({ providers: [claude(mock.url, ["claude-sonnet-5-5"]), provider("otro", mock.url, ["m"])], enabledProviders: ["claude", "otro"], order: ["claude/*"] });
  const result = await runVip(["run", "lee hola.txt", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /sigo yo/);
  const other = mock.chats();
  assert.ok(other.length >= 1);
  for (const request of other) {
    assert.ok(!JSON.stringify(request.body).includes("anthropic_content"), "lo de Claude ha llegado a otro proveedor");
    assert.ok(!JSON.stringify(request.body).includes("signature"));
  }
  assert.match(result.output, /sin créditos|credit balance/i);
  await mock.close();
  ws.cleanup();
});

test("anthropic: una respuesta cortada por max_tokens no ejecuta sus llamadas, y se le pide que lo haga en partes", async () => {
  const mock = await startMock(({ body }) => {
    const texts = body.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]));
    if (texts.some((block) => block.type === "tool_result")) {
      return { text: "Hecho." };
    }
    if (!texts.some((block) => block.type === "text" && /límite de tokens de salida/.test(block.text))) {
      // El SDK completa el JSON a medias, así que la llamada parece válida
      return { reasoning: "escribo", text: "Lo cambio.", tools: [{ name: "edit_file", rawArgs: '{"path": "hola.txt", "old_string": "mundo", "new_string": "Mur' }], stopReason: "max_tokens" };
    }
    return {
      tools: [
        { name: "read_file", args: { path: "hola.txt" } },
        { name: "edit_file", args: { path: "hola.txt", old_string: "mundo", new_string: "Murcia" } },
      ],
    };
  });
  const ws = tempWorkspace({ "hola.txt": "hola mundo\n" });
  ws.writeConfig({ providers: [claude(mock.url, ["claude-sonnet-5-5"])], enabledProviders: ["claude"] });
  const result = await runVip(["run", "cambia mundo por Murcia", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /a mitad de la llamada a edit_file: no la ejecuto/);
  assert.equal(ws.read("hola.txt"), "hola Murcia\n");
  const calls = mock.claude();
  assert.equal(calls.length, 3);
  // Lo cortado vuelve como texto con la nota, sin la llamada a medias ni su razonamiento
  const cut = calls[1].body.messages.find((message) => message.role === "assistant");
  assert.ok(cut.content.every((block) => block.type === "text"), JSON.stringify(cut.content));
  assert.match(cut.content.map((block) => block.text).join(""), /Lo cambio\.[\s\S]*no se ha ejecutado/);
  await mock.close();
  ws.cleanup();
});

test("anthropic: si la API no acepta lo nuevo (betas, relevo), se repite sin ello y se recuerda", async () => {
  const mock = await startMock(({ body }) => {
    if (body.betas || body.fallbacks || body.thinking?.block_binding) {
      return { status: 400, json: { type: "error", error: { type: "invalid_request_error", message: "fallbacks: Extra inputs are not permitted" } } };
    }
    return { text: "contesto sin extras" };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [claude(mock.url, ["claude-opus-5-5"])], enabledProviders: ["claude"] });
  const result = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /contesto sin extras/);
  const calls = mock.claude();
  assert.equal(calls.length, 2);
  // El primero pedía relevo a otro Claude y descartar el razonamiento que ya no valga; el segundo, no
  assert.equal(calls[0].body.fallbacks, "default");
  assert.equal(calls[0].body.thinking.block_binding.prefix_mismatch_behavior, "drop_block");
  assert.ok(!calls[1].body.fallbacks && !calls[1].body.thinking.block_binding);
  await mock.close();
  ws.cleanup();
});

test("anthropic: la conversación se traduce bien aunque esté cortada o venga de otro modelo", async () => {
  const { toClaude, toClaudeTools, claudeBaseURL } = await import("../dist/anthropic.js");
  const call = (id, name = "read_file") => ({ id, type: "function", function: { name, arguments: '{"path":"a"}' } });
  const { system, messages } = toClaude([
    { role: "system", content: "eres vipcode" },
    // Empieza por el asistente (tras un resumen): se pone un mensaje del usuario delante
    { role: "assistant", content: "resumen" },
    { role: "user", content: [{ type: "text", text: "mira" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
    // Dos llamadas: una con resultado y otra sin él (se canceló), y un resultado suelto de otra llamada
    { role: "assistant", content: "", tool_calls: [call("a1"), call("a2")] },
    { role: "tool", tool_call_id: "a1", content: "contenido" },
    { role: "tool", tool_call_id: "zz", content: "suelto" },
    { role: "system", content: "aviso a mitad" },
    // Una llamada de otro modelo con argumentos rotos
    { role: "assistant", content: null, tool_calls: [{ id: "b1", type: "function", function: { name: "bash", arguments: "{roto" } }] },
    { role: "tool", tool_call_id: "b1", content: [{ type: "text", text: "salida" }] },
    { role: "user", content: "   " },
    // Acaba en el asistente: se añade «Continúa.»
    { role: "assistant", content: "fin" },
  ]);
  assert.equal(system, "eres vipcode");
  assert.deepEqual(
    messages.map((message) => message.role),
    ["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant", "user"],
  );
  assert.equal(messages[2].content[1].type, "image");
  assert.deepEqual(messages[2].content[1].source, { type: "base64", media_type: "image/png", data: "AAAA" });
  // Sin texto vacío en el asistente; las dos llamadas con su resultado (la cancelada, como error) y lo suelto como texto detrás
  assert.deepEqual(messages[3].content.map((block) => block.type), ["tool_use", "tool_use"]);
  assert.deepEqual(messages[4].content.map((block) => block.type), ["tool_result", "tool_result", "text", "text"]);
  assert.equal(messages[4].content[1].is_error, true);
  assert.match(messages[4].content[2].text, /suelto/);
  assert.match(messages[4].content[3].text, /aviso-del-sistema/);
  assert.deepEqual(messages[5].content[0].input, { argumentos_no_validos: "{roto" });
  assert.equal(messages[6].content.length, 1, "el texto en blanco no se manda");
  assert.equal(messages[8].content[0].text, "Continúa.");
  // Lo guardado de Claude se usa tal cual solo si las llamadas siguen siendo las mismas
  const saved = [{ type: "thinking", thinking: "", signature: "S" }, { type: "tool_use", id: "c1", name: "read_file", input: { path: "a" } }];
  const same = toClaude([{ role: "user", content: "x" }, { role: "assistant", content: null, tool_calls: [call("c1")], anthropic_content: saved }, { role: "tool", tool_call_id: "c1", content: "y" }]);
  assert.equal(same.messages[1].content[0].signature, "S");
  const changed = toClaude([{ role: "user", content: "x" }, { role: "assistant", content: null, tool_calls: [call("c9")], anthropic_content: saved }, { role: "tool", tool_call_id: "c9", content: "y" }]);
  assert.deepEqual(changed.messages[1].content.map((block) => block.type), ["tool_use"]);
  assert.equal(changed.messages[1].content[0].id, "c9");
  // Herramientas y URL
  const tools = toClaudeTools([{ type: "function", function: { name: "t", description: "d" } }]);
  assert.deepEqual(tools, [{ name: "t", description: "d", input_schema: { type: "object", properties: {} } }]);
  assert.equal(claudeBaseURL("https://api.anthropic.com/v1/"), "https://api.anthropic.com");
  assert.equal(claudeBaseURL("https://api.anthropic.com"), "https://api.anthropic.com");
});

test("anthropic: a los Claude anteriores no se les pide razonamiento adaptativo ni esfuerzo", async () => {
  const { claudeParams } = await import("../dist/anthropic.js");
  const old = claudeParams({ id: "claude-haiku-4-5", context: 200000, reasoningEffort: "low" }, { messages: [{ role: "user", content: "hola" }] });
  assert.ok(!old.thinking && !old.output_config && !old.betas && !old.fallbacks);
  const haiku = claudeParams({ id: "claude-haiku-5-5", context: 200000 }, { messages: [{ role: "user", content: "hola" }] });
  assert.equal(haiku.thinking.type, "adaptive");
  assert.ok(!haiku.fallbacks, "Haiku 5.5 no tiene relevo en el servidor");
  assert.deepEqual(haiku.betas, ["thinking-binding-controls-2026-08-01"]);
});

test("anthropic: está en el catálogo como de pago y /connect comprueba la clave con x-api-key", async () => {
  const { CATALOG } = await import("../dist/catalog.js");
  const entry = CATALOG.find((one) => one.name === "anthropic");
  assert.equal(entry.api, "anthropic");
  assert.equal(entry.paid, true);
  assert.ok(entry.models.some((model) => model.id === "claude-opus-5-6"));
  const mock = await startMock(({ path: url, headers }) => {
    if (url.endsWith("/v1/models")) {
      return headers["x-api-key"] === "sk-ant-buena" && headers["anthropic-version"] ? { json: { data: [] } } : { status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } };
    }
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [{ name: "anthropic", baseURL: `${mock.url}/` }] });
  const good = await runVip(["auth", "login", "anthropic"], { cwd: ws.proj, home: ws.home, input: ["sk-ant-buena\n"] });
  assert.match(good.output, /clave comprobada/);
  assert.match(good.output, /cobra por uso/);
  const bad = await runVip(["auth", "login", "anthropic"], { cwd: ws.proj, home: ws.home, input: ["sk-ant-mala\n"] });
  assert.match(bad.output, /no es válida/);
  await mock.close();
  ws.cleanup();
});

// Lo que cuesta cada llamada de las pruebas de gasto en Claude Opus 5.5 (4 $ la entrada, 5 $ escribir en caché, 0,20 $
// leerla y 20 $ la salida, por millón): 1.000×4 + 2.000×5 + 10.000×0,2 + 500×20 = 26.000 millonésimas = 0,026 $
const CARA = { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 10000, output_tokens: 500 };
// La API oficial de Anthropic (la del catálogo), pero contra el servidor de mentira y solo con Opus
const oficial = (url) => ({ name: "anthropic", baseURL: `${url}/`, apiKey: "sk-ant-prueba", replaceModels: true, models: [{ id: "claude-opus-5-5", context: 200000 }] });

function gastoDeHoy(ws) {
  return JSON.parse(fs.readFileSync(path.join(ws.home, "spend.json"), "utf8"));
}

test("coste: precios reales de Claude, caché aparte, tramo largo de Haiku y precios de tu configuración", async () => {
  const cost = await import("../dist/cost.js");
  const anthropic = { name: "anthropic", baseURL: "https://api.anthropic.com", api: "anthropic", paid: true, models: [] };
  const opus = cost.priceFor(anthropic, { id: "claude-opus-5-5", context: 1 });
  assert.deepEqual(
    [opus.input, opus.cacheWrite, opus.cacheWrite1h, opus.cacheRead, opus.output],
    [4, 5, 8, 0.2, 20],
  );
  const sonnet = cost.priceFor(anthropic, { id: "claude-sonnet-5-5", context: 1 });
  assert.deepEqual([sonnet.input, sonnet.cacheWrite, sonnet.cacheRead, sonnet.output], [2, 2.5, 0.1, 10]);
  const haiku = cost.priceFor(anthropic, { id: "claude-haiku-5-5", context: 1 });
  assert.deepEqual([haiku.input, haiku.cacheWrite, haiku.cacheRead, haiku.output], [0.1, 0.125, 0.01, 0.5]);
  // Entrada, escritura y lectura de caché y salida, cada una a su precio
  const usage = { prompt: 13000, completion: 500, input: 1000, cacheWrite: 2000, cacheWrite1h: 0, cacheRead: 10000 };
  assert.ok(Math.abs(cost.costOf(opus, usage) - 0.026) < 1e-12);
  // La caché de 1 hora cuesta el doble de la entrada
  assert.ok(Math.abs(cost.costOf(opus, { prompt: 1000, completion: 0, input: 0, cacheWrite1h: 1000 }) - 0.008) < 1e-12);
  // Haiku 5.5: hasta 100.000 tokens de entrada (con la caché) a un precio; por encima, toda la petición al otro
  assert.ok(Math.abs(cost.costOf(haiku, { prompt: 100000, completion: 1000, input: 50000, cacheRead: 50000 }) - (50000 * 0.1 + 50000 * 0.01 + 1000 * 0.5) / 1e6) < 1e-12);
  assert.ok(Math.abs(cost.costOf(haiku, { prompt: 100001, completion: 1000, input: 50001, cacheRead: 50000 }) - (50001 * 0.5 + 50000 * 0.05 + 1000 * 2.5) / 1e6) < 1e-12);
  // Con el relevo del servidor contesta otro Claude: se cobra al precio del que contestó
  assert.equal(cost.priceFor(anthropic, { id: "claude-opus-5-5", context: 1 }, "claude-opus-5").input, 5);
  // Un servidor propio que habla como Anthropic: sin precio en la configuración, coste desconocido (no 0)
  const propio = { name: "empresa", baseURL: "https://pasarela.example", api: "anthropic", custom: true, models: [] };
  assert.equal(cost.priceFor(propio, { id: "claude-opus-5-5", context: 1 }), null);
  assert.equal(cost.isPaid(propio, { id: "x", context: 1 }), true);
  // Con precio: lo de la caché que no se diga, como cobra Anthropic
  const own = cost.priceFor(propio, { id: "x", context: 1, price: { input: 3, output: 15 } });
  assert.deepEqual([own.input, own.cacheWrite, own.output], [3, 3.75, 15]);
  assert.ok(Math.abs(own.cacheRead - 0.3) < 1e-12);
  assert.ok(Math.abs(cost.costOf(own, { prompt: 1000, completion: 1000 }) - 0.018) < 1e-12);
  // Un precio mal escrito no vale como 0
  assert.equal(cost.priceFor(propio, { id: "x", context: 1, price: { input: "3", output: 15 } }), null);
  assert.equal(cost.priceFor(propio, { id: "x", context: 1, price: { input: -1, output: 15 } }), null);
  // «paid: false» vale para un servidor tuyo, pero la API oficial de Anthropic es siempre de pago
  assert.equal(cost.isPaid({ ...propio, paid: false }, { id: "x", context: 1 }), false);
  assert.equal(cost.isPaid({ ...anthropic, paid: false }, { id: "claude-opus-5-5", context: 1 }), true);
  assert.equal(cost.isPaid({ name: "groq", baseURL: "https://api.groq.com/openai/v1", models: [] }, { id: "m", context: 1 }), false);
  // Topes: el del proyecto puede bajar el tuyo, pero no subirlo ni quitarlo
  assert.equal(cost.stricterCap(5, 20), 5);
  assert.equal(cost.stricterCap(5, 2), 2);
  assert.equal(cost.stricterCap(5, 0), 5);
  assert.equal(cost.stricterCap(0, 3), 3);
  assert.equal(cost.capValue(-4), 0);
  assert.equal(cost.capValue("2,5"), 2.5);
  assert.equal(cost.formatUSD(0.026), "0,03 $");
  assert.equal(cost.formatUSD(0.0012), "0,0012 $");
  assert.equal(cost.formatUSD(0), "0,00 $");
});

test("coste: /usage y el resumen dicen lo gastado en Claude, con los subagentes", async () => {
  const mock = await startMock(({ body }) => {
    if (String(body.system || "").includes("You are a subagent")) {
      return { text: "informe del subagente", usage: CARA };
    }
    const results = body.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((block) => block.type === "tool_result");
    if (results.length === 0) {
      return { tools: [{ name: "task", args: { description: "mirar", prompt: "mira algo", subagent_type: "general" } }], usage: CARA };
    }
    return { text: "Terminado.", usage: CARA };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [oficial(mock.url)], enabledProviders: ["anthropic"] });
  const result = await runVip(["run", "haz la tarea"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /Terminado/);
  // Tres llamadas: la del agente que lanza el subagente, la del subagente y la última
  assert.equal(mock.claude().length, 3);
  assert.ok(Math.abs(gastoDeHoy(ws).total - 0.078) < 1e-9, JSON.stringify(gastoDeHoy(ws)));
  assert.match(result.output, /Gasto en modelos de pago: 0,08 \$ en esta sesión, 0,08 \$ hoy/);
  // Otra vez, con topes: /usage enseña lo de hoy (también lo de la vez anterior) y los topes
  ws.writeConfig({ providers: [oficial(mock.url)], enabledProviders: ["anthropic"], maxCost: 1, maxCostPerDay: 5 });
  const usage = await runVip(["run", "/usage"], { cwd: ws.proj, home: ws.home });
  assert.match(usage.output, /En esta sesión: 0,00 \$ \(tope: 1,00 \$, maxCost\) · incluye subagentes y resúmenes/);
  assert.match(usage.output, /Hoy: 0,08 \$ \(tope: 5,00 \$, maxCostPerDay\)/);
  await mock.close();
  ws.cleanup();
});

test("coste: al acercarse al tope avisa y al llegar deja Claude y sigue con los gratis", async () => {
  let claudeCalls = 0;
  const mock = await startMock(({ path: url }) => {
    if (url.endsWith("/v1/messages")) {
      claudeCalls++;
      return { tools: [{ name: "read_file", args: { path: "hola.txt" } }], usage: CARA };
    }
    return { text: "sigo yo, que soy gratis" };
  });
  const ws = tempWorkspace({ "hola.txt": "hola\n" });
  ws.writeConfig({ providers: [oficial(mock.url), provider("otro", mock.url, ["m"])], enabledProviders: ["anthropic", "otro"], order: ["anthropic/*"], maxCost: 0.06 });
  const result = await runVip(["run", "lee hola.txt", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /sigo yo, que soy gratis/);
  // 0,026 $ (43 %), 0,052 $ (86 %: aviso) y 0,078 $ (tope): la cuarta ya va al gratis
  assert.equal(claudeCalls, 3);
  assert.match(result.output, /Aviso de gasto: llevas 0,05 \$ de 0,06 \$ en esta sesión \(86 % de maxCost\)/);
  assert.match(result.output, /Tope de gasto alcanzado: 0,08 \$ de 0,06 \$ en esta sesión \(maxCost\)\. Ya no uso los modelos de pago: sigo con los modelos gratis/);
  assert.equal(result.code, 0);
  await mock.close();
  ws.cleanup();
});

test("coste: con solo Claude, al llegar al tope del día se para y lo dice, también en la siguiente vez", async () => {
  const mock = await startMock(() => ({ tools: [{ name: "read_file", args: { path: "hola.txt" } }], usage: CARA }));
  const ws = tempWorkspace({ "hola.txt": "hola\n" });
  ws.writeConfig({ providers: [oficial(mock.url)], enabledProviders: ["anthropic"], favorites: ["anthropic/*"], maxCostPerDay: 0.03 });
  const first = await runVip(["run", "lee hola.txt", "--yolo"], { cwd: ws.proj, home: ws.home });
  // 0,026 $ (87 % del día: aviso) y 0,052 $ (tope): no hay una tercera
  assert.equal(mock.claude().length, 2);
  assert.match(first.output, /Aviso de gasto: llevas 0,03 \$ de 0,03 \$ hoy/);
  assert.match(first.output, /Tope de gasto alcanzado: 0,05 \$ de 0,03 \$ hoy \(maxCostPerDay\)\. Ya no uso los modelos de pago: tus favoritos son de pago/);
  assert.match(first.output, /Has llegado a tu tope de gasto de hoy/);
  assert.equal(first.code, 1);
  // Otra vez el mismo día: ni una llamada más
  const second = await runVip(["run", "otra cosa"], { cwd: ws.proj, home: ws.home });
  assert.equal(mock.claude().length, 2);
  assert.match(second.output, /Has llegado a tu tope de gasto de hoy \(0,05 \$ de 0,03 \$, maxCostPerDay\)/);
  assert.equal(second.code, 1);
  await mock.close();
  ws.cleanup();
});

test("coste: un servidor propio con la API de Anthropic sin precio es «coste desconocido», y con tope no se usa", async () => {
  const mock = await startMock(({ path: url }) => (url.endsWith("/v1/messages") ? { text: "soy Claude por una pasarela", usage: CARA } : { text: "soy el gratis" }));
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [claude(mock.url, ["claude-opus-5-5"]), provider("otro", mock.url, ["m"])], enabledProviders: ["claude", "otro"], order: ["claude/*"] });
  const free = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.match(free.output, /soy Claude por una pasarela/);
  assert.match(free.output, /claude\/claude-opus-5-5 es de pago y no sé su precio: su coste no se cuenta/);
  assert.match(free.output, /Gasto en modelos de pago: 0,00 \$ en esta sesión \(más lo de algún modelo sin precio conocido\)/);
  // Con un tope, no hay forma de respetarlo sin saber el precio: va al gratis
  ws.writeConfig({ providers: [claude(mock.url, ["claude-opus-5-5"]), provider("otro", mock.url, ["m"])], enabledProviders: ["claude", "otro"], order: ["claude/*"], maxCost: 1 });
  const capped = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.match(capped.output, /soy el gratis/);
  assert.equal(mock.claude().length, 1);
  // Con su precio en la configuración, sí se usa y se cuenta: 1.000×1 + 2.000×1,25 + 10.000×0,1 + 500×2 = 0,0055 $
  ws.writeConfig({ providers: [claude(mock.url, [{ id: "claude-opus-5-5", context: 200000, price: { input: 1, output: 2 } }]), provider("otro", mock.url, ["m"])], enabledProviders: ["claude", "otro"], order: ["claude/*"], maxCost: 1 });
  const priced = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.match(priced.output, /soy Claude por una pasarela/);
  assert.match(priced.output, /Gasto en modelos de pago: 0,0055 \$ en esta sesión/);
  await mock.close();
  ws.cleanup();
});
