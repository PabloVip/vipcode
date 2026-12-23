// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Claude Opus 5.6 y Sonnet 5.6 contra el servidor de mentira: qué se les pide, el razonamiento que hay que devolverles sin tocar,
// el relevo a otro Claude a mitad de una respuesta, y los errores que dan ellos y no los anteriores, explicados
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { provider, runVip, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

// Antes de cargar nada de vipcode: lo que se prueba sin arrancarlo tampoco puede tocar tu ~/.vipcode
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-claude56-"));
process.env.VIPCODE_HOME = HOME;
after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const { askClaude, claudeClient, claudeParams, claudeProblem } = await import("../dist/anthropic.js");
const { CATALOG } = await import("../dist/catalog.js");
const { DEFAULT_CONFIG } = await import("../dist/config.js");
const cost = await import("../dist/cost.js");
const { Ranking } = await import("../dist/ranking.js");
const { Router } = await import("../dist/router.js");

const claude = (url, models, extra = {}) => provider("claude", url, models, { api: "anthropic", apiKey: "sk-ant-prueba", ...extra });
const oficial = (url, ids) => ({ name: "anthropic", baseURL: `${url}/`, apiKey: "sk-ant-prueba", replaceModels: true, models: ids.map((id) => ({ id, context: 200000 })) });
const hola = { messages: [{ role: "user", content: "hola" }] };
const blocksOf = (body) => body.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : []));
const invalid = (message) => ({ status: 400, json: { type: "error", error: { type: "invalid_request_error", message } } });

// Una llamada directa, sin arrancar vipcode
async function ask(url, model, request, memory = {}) {
  const seen = { text: "", spent: null };
  let n = 0;
  const handlers = { onText: (text) => (seen.text += text), alive: () => {}, spent: (usage) => (seen.spent = usage) };
  const reply = await askClaude(claudeClient("sk-ant-prueba", url), { id: model, context: 200000 }, request, memory, new AbortController().signal, handlers, () => `vip${n++}`).catch((error) => ({ error }));
  return { ...seen, ...reply };
}

test("claude 5.6: lo que se le pide a cada modelo", () => {
  for (const id of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
    const params = claudeParams({ id, context: 1000000, reasoningEffort: "medium" }, { ...hola, tools: [{ type: "function", function: { name: "t", description: "d" } }] });
    // Siempre razonan: apagarlo o ponerle un tope de tokens es un error, y obligar a usar una herramienta o fijar la temperatura, también
    assert.deepEqual(params.thinking, { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } });
    assert.deepEqual(params.output_config, { effort: "medium" });
    assert.deepEqual(params.tool_choice, { type: "auto" });
    assert.ok(!["temperature", "top_p", "top_k"].some((name) => name in params));
    assert.equal(params.messages.at(-1).role, "user");
    assert.equal(params.max_tokens, 128000);
    assert.equal(params.fallbacks, "default");
    assert.deepEqual(params.betas, ["thinking-binding-controls-2026-08-01", "server-side-fallback-2026-07-01"]);
  }
  // El relevo del servidor solo lo admiten estos; pedirlo con otro es un error
  const relay = (id) => "fallbacks" in claudeParams({ id, context: 1 }, hola);
  for (const id of ["fable-5-2", "fable-5-1", "fable-5", "mythos-5-2", "mythos-5-1", "opus-5-6", "opus-5-5", "opus-5", "sonnet-5-6", "sonnet-5-5"]) {
    assert.equal(relay(`claude-${id}`), true, id);
  }
  for (const id of ["haiku-5-5", "sonnet-5", "opus-4-8", "sonnet-4-6", "haiku-4-5", "mythos-5"]) {
    assert.equal(relay(`claude-${id}`), false, id);
  }
  // Los anteriores a 4.6 no llegan a 128.000 tokens de salida
  assert.equal(claudeParams({ id: "claude-haiku-4-5", context: 1 }, hola).max_tokens, 64000);
});

test("claude 5.6: el esfuerzo del catálogo, y el que pongas tú con solo el id del modelo", async () => {
  const mock = await startMock(() => ({ text: "hola" }));
  const ws = tempWorkspace();
  const run = async (models) => {
    ws.writeConfig({ providers: [{ name: "anthropic", baseURL: `${mock.url}/`, apiKey: "sk-ant-prueba", ...models }], enabledProviders: ["anthropic"] });
    await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
    const { model, output_config } = mock.claude().at(-1).body;
    return [model, output_config.effort];
  };
  assert.deepEqual(await run({}), ["claude-opus-5-6", "medium"]);
  assert.deepEqual(await run({ models: [{ id: "claude-opus-5-6", reasoningEffort: "xhigh" }] }), ["claude-opus-5-6", "xhigh"]);
  await mock.close();
  ws.cleanup();
});

test("claude 5.6: catálogo, precios y qué modelo se usa para cada trabajo", () => {
  const entry = CATALOG.find((one) => one.name === "anthropic");
  const ids = entry.models.map((model) => model.id);
  // Los 5.5 siguen: hay quien los tiene en sus favoritos, y Opus 5.5 no exige retención de datos
  assert.deepEqual(ids, ["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  const prices = (id) => {
    const price = cost.priceFor(entry, { id, context: 1 });
    return [price.input, price.cacheWrite, price.cacheWrite1h, price.cacheRead, price.output];
  };
  assert.deepEqual(prices("claude-opus-5-6"), [4, 5, 8, 0.2, 20]);
  assert.deepEqual(prices("claude-sonnet-5-6"), [2, 2.5, 4, 0.1, 10]);
  assert.deepEqual(prices("claude-haiku-4-5-20251001"), [1, 1.25, 2, 0.1, 5]);
  for (const id of ids) {
    assert.ok(cost.priceFor(entry, { id, context: 1 }), `${id} está en el catálogo sin precio`);
  }

  // Solo con Claude: el principal, con el mejor; los subagentes no gastan en otro Opus que cuesta lo mismo, van a Sonnet
  const first = (ranking, work) => new Router({ ...DEFAULT_CONFIG }, [{ ...entry, apiKey: "k" }], ranking).contextOptions(true, work)[0].key;
  const stats = (id, value) => ({ id, name: id, general: value, code: value, agents: value, tools: value, released: null });
  // LLM Stats todavía sin los 5.6: heredan la nota del 5.5, no la del 5 (el nombre de Opus 5 es el principio del de Opus 5.6)
  const old = new Ranking({ updated: "", source: "", models: [stats("claude-opus-5-5", 90), stats("claude-opus-5", 70), stats("claude-sonnet-5.5", 60), stats("claude-sonnet-5", 50), stats("claude-haiku-5-5", 40), stats("claude-haiku-4-5-20251001", 10)] });
  assert.equal(old.find("claude-opus-5-6").id, "claude-opus-5-5");
  assert.equal(old.find("anthropic/claude-sonnet-5.6").id, "claude-sonnet-5.5");
  assert.equal(old.find("claude-opus-5").id, "claude-opus-5");
  // Y cuando estén, la suya
  const fresh = new Ranking({ updated: "", source: "", models: [...old.data.models, stats("claude-opus-5-6", 95), stats("claude-sonnet-5-6", 80)] });
  assert.equal(fresh.find("claude-opus-5-6").id, "claude-opus-5-6");
  for (const ranking of [null, old, fresh]) {
    assert.equal(first(ranking, "main"), "anthropic/claude-opus-5-6");
    assert.equal(first(ranking, "subagent"), "anthropic/claude-sonnet-5-6");
    assert.equal(first(ranking, "summary"), "anthropic/claude-sonnet-5-6");
  }
});

test("claude 5.6: lo que contestó vuelve idéntico, con sus ids, y a los demás no les llega nada suyo", async () => {
  // Razona, llama, y vuelve a razonar antes de la segunda llamada: si se le cambia el id de la primera, el segundo razonamiento
  // ya no le vale (y sin permiso para descartarlo, es un error)
  const answer = [
    { type: "thinking", thinking: "", signature: "FIRMA-1" },
    { type: "tool_use", id: "toolu_AAA", name: "read_file", input: { path: "hola.txt" } },
    { type: "thinking", thinking: "ahora el otro", signature: "FIRMA-2" },
    { type: "tool_use", id: "toolu_BBB", name: "read_file", input: { path: "adios.txt" } },
  ];
  let calls = 0;
  const mock = await startMock(({ path: url }) => {
    if (!url.endsWith("/v1/messages")) {
      return { text: "sigo yo" };
    }
    calls++;
    if (calls === 1) {
      return { blocks: answer };
    }
    return calls === 2 ? { tools: [{ name: "read_file", args: { path: "hola.txt" } }] } : { status: 529, json: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } };
  });
  const ws = tempWorkspace({ "hola.txt": "hola\n", "adios.txt": "adiós\n" });
  ws.writeConfig({ providers: [claude(mock.url, ["claude-opus-5-6"]), provider("otro", mock.url, ["m"])], enabledProviders: ["claude", "otro"], order: ["claude/*"] });
  const result = await runVip(["run", "lee los dos", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /sigo yo/);
  const messages = mock.claude()[1].body.messages;
  const at = messages.findIndex((message) => message.role === "assistant");
  assert.deepEqual(messages[at].content, answer);
  assert.deepEqual(messages[at + 1].content.slice(0, 2).map((block) => [block.type, block.tool_use_id]), [["tool_result", "toolu_AAA"], ["tool_result", "toolu_BBB"]]);
  assert.match(JSON.stringify(messages[at + 1].content[0]), /hola/);
  assert.match(JSON.stringify(messages[at + 1].content[1]), /adiós/);
  assert.equal(messages[at + 1].content.length, 2, "los resultados han vuelto sueltos, como texto");
  // El otro proveedor, con los ids de vipcode (emparejados) y sin nada de Claude
  const other = mock.chats()[0].body.messages;
  assert.ok(!/toolu_|FIRMA|extra_content|anthropic/.test(JSON.stringify(other.slice(1))), JSON.stringify(other.slice(1)));
  const used = other.flatMap((message) => (message.tool_calls || []).map((call) => call.id));
  assert.equal(used.length, 3);
  assert.deepEqual(other.filter((message) => message.role === "tool").map((message) => message.tool_call_id), used);
  await mock.close();
  ws.cleanup();
});

test("claude 5.6: si no le vale su razonamiento anterior, se repite sin él y se recuerda", async () => {
  // Una pasarela que no admite las betas: vipcode no puede pedir que se descarte, así que Claude 5.6 da error
  const mock = await startMock(({ body }) => {
    if (body.fallbacks || body.thinking?.block_binding) {
      return invalid("thinking.block_binding: Extra inputs are not permitted");
    }
    if (blocksOf(body).some((block) => block.type === "thinking")) {
      return invalid('messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block".');
    }
    return { text: "sigo" };
  });
  const request = {
    messages: [
      { role: "user", content: "lee" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } }], anthropic_content: [{ type: "thinking", thinking: "", signature: "S" }, { type: "tool_use", id: "c1", name: "read_file", input: {} }] },
      { role: "tool", tool_call_id: "c1", content: "y" },
    ],
  };
  const memory = {};
  assert.equal((await ask(mock.url, "claude-opus-5-6", request, memory)).text, "sigo");
  // Con todo, sin las betas y sin el razonamiento; la llamada y su resultado siguen
  assert.equal(mock.claude().length, 3);
  assert.deepEqual(blocksOf(mock.claude()[2].body).map((block) => block.type), ["text", "tool_use", "tool_result"]);
  assert.equal((await ask(mock.url, "claude-opus-5-6", request, memory)).text, "sigo");
  assert.equal(mock.claude().length, 4, "la segunda vez va directa");
  // Dos a la vez (el principal y un subagente): que una lo apunte no deja a la otra sin repetir
  const both = {};
  const replies = await Promise.all([ask(mock.url, "claude-opus-5-6", request, both), ask(mock.url, "claude-sonnet-5-6", request, both)]);
  assert.deepEqual(replies.map((reply) => reply.text), ["sigo", "sigo"]);
  await mock.close();
});

test("claude 5.6: si otro Claude coge el relevo a mitad, no se ejecuta lo del primero y se cobra cada uno a su precio", async () => {
  const relevo = { type: "fallback", from: { model: "claude-opus-5-6" }, to: { model: "claude-opus-4-8" }, trigger: { type: "refusal", category: "cyber" } };
  const mock = await startMock(({ body }) => {
    if (blocksOf(body).some((block) => block.type === "tool_result")) {
      return { text: "Hecho." };
    }
    return {
      model: "claude-opus-5-6",
      blocks: [
        { type: "thinking", thinking: "", signature: "DEL-PRIMERO" },
        { type: "text", text: "Voy a " },
        { type: "tool_use", id: "toolu_1", name: "write_file", input: { path: "primero.txt", content: "no" } },
        relevo,
        { type: "text", text: "crearlo." },
        { type: "tool_use", id: "toolu_2", name: "write_file", input: { path: "segundo.txt", content: "sí" } },
      ],
      usage: {
        input_tokens: 2000,
        output_tokens: 1000,
        iterations: [
          { type: "message", model: "claude-opus-5-6", input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 2000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        ],
      },
    };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [oficial(mock.url, ["claude-opus-5-6"])], enabledProviders: ["anthropic"] });
  const result = await runVip(["run", "crea el fichero", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /Hecho\./);
  assert.ok(!ws.exists("primero.txt"), "se ha ejecutado la llamada del Claude que rechazó la petición");
  assert.equal(ws.read("segundo.txt").trim(), "sí");
  // Vuelve lo que la API acepta: el texto de los dos, la marca del relevo y lo que hizo el segundo
  const [, second] = mock.claude();
  const assistant = second.body.messages.find((message) => message.role === "assistant");
  assert.deepEqual(assistant.content.map((block) => block.type), ["text", "fallback", "text", "tool_use"]);
  assert.deepEqual(assistant.content[1], relevo);
  assert.equal(blocksOf(second.body).filter((block) => block.type === "tool_result").length, 1);
  // 1.000×4 + 100×20 del que rechazó, 2.000×5 + 1.000×25 del que contestó, y 10×4 + 5×20 de la última
  const spent = JSON.parse(fs.readFileSync(path.join(ws.home, "spend.json"), "utf8")).total;
  assert.ok(Math.abs(spent - (6000 + 35000 + 140) / 1e6) < 1e-9, String(spent));
  await mock.close();
  ws.cleanup();

  // La marca del relevo solo se acepta con su beta, también en un modelo que no tiene relevo; sin betas, se quita
  const saved = { messages: [{ role: "user", content: "x" }, { role: "assistant", content: "a", anthropic_content: [{ type: "text", text: "a" }, relevo, { type: "text", text: "b" }] }, { role: "user", content: "y" }] };
  const haiku = claudeParams({ id: "claude-haiku-5-5", context: 1 }, saved);
  assert.ok(!haiku.fallbacks);
  assert.ok(haiku.betas.includes("server-side-fallback-2026-07-01"));
  const plain = claudeParams({ id: "claude-haiku-5-5", context: 1 }, saved, { plain: true });
  assert.ok(!plain.betas);
  assert.ok(!blocksOf(plain).some((block) => block.type === "fallback"));
});

test("claude 5.6: un rechazo dice por qué, y solo cuenta en el gasto si Anthropic lo cobra", async () => {
  let details;
  let output = 0;
  const mock = await startMock(() => ({ blocks: output > 0 ? [{ type: "text", text: "Empiezo" }] : [], stopReason: "refusal", stopDetails: details, usage: { input_tokens: 1000, output_tokens: output } }));
  const cases = [
    [{ type: "refusal", category: "cyber" }, 0, /filtros de seguridad \(ciberseguridad\)/, 0],
    [{ type: "refusal", category: "bio" }, 0, /\(biología\)/, 1000],
    [{ type: "refusal", category: "cyber" }, 7, /\(ciberseguridad\)/, 1000],
    [{ type: "refusal", category: null }, 0, /filtros de seguridad\. /, 0],
    [{ type: "refusal", category: "algo_nuevo" }, 0, /\(algo_nuevo\)/, 0],
  ];
  for (const [stop, tokens, message, prompt] of cases) {
    details = stop;
    output = tokens;
    const { error, spent } = await ask(mock.url, "claude-opus-5-6", hola);
    const problem = claudeProblem(error);
    assert.equal(problem.kind, "other");
    assert.match(problem.detail, message);
    assert.equal(spent.prompt, prompt, JSON.stringify(stop));
  }
  await mock.close();
});

test("claude 5.6: sin retención de datos se explica, se aparta solo ese modelo y sigue Opus 5.5", async () => {
  const mock = await startMock(({ body }) => (body.model === "claude-opus-5-6" ? invalid("In order to access this model, your organization or workspace must have data retention enabled.") : { text: `contesta ${body.model}` }));
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [oficial(mock.url, ["claude-opus-5-6", "claude-opus-5-5"])], enabledProviders: ["anthropic"] });
  const result = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /contesta claude-opus-5-5/);
  const output = result.output.replace(/\s+/g, " ");
  assert.match(output, /guarda 30 días lo que envías.*data-controls\/retention.*\/reset-limits.*claude-opus-5-5.*modelo descartado/);
  // La siguiente vez ya no se le pregunta
  await runVip(["run", "otra"], { cwd: ws.proj, home: ws.home });
  assert.deepEqual(mock.claude().map((call) => call.body.model), ["claude-opus-5-6", "claude-opus-5-5", "claude-opus-5-5"]);
  await mock.close();
  ws.cleanup();
});

test("claude: el tope de gasto de la cuenta de Anthropic para hasta que dice, sin insistir", async () => {
  const back = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let reply;
  const mock = await startMock(() => reply);
  for (const [status, message] of [
    [400, `You have reached your specified API usage limits. You will regain access on ${back} at 00:00 UTC.`],
    [400, `You have reached your specified workspace API usage limits. You will regain access on ${back} at 00:00 UTC.`],
    [429, `You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API tier. You will regain access on ${back} at 00:00 UTC.`],
  ]) {
    reply = { ...invalid(message), status };
    const problem = claudeProblem((await ask(mock.url, "claude-opus-5-6", hola)).error);
    assert.equal(problem.kind, "daily");
    assert.match(problem.detail, /tope de gasto del mes/);
    assert.ok(Math.abs(Date.now() + problem.retryAfterMs - Date.parse(`${back}T00:00:00Z`)) < 60000);
  }
  // Un límite por minuto o un error cualquiera los trata el router como siempre
  reply = { ...invalid("Number of request tokens has exceeded your per-minute rate limit"), status: 429 };
  assert.equal(claudeProblem((await ask(mock.url, "claude-opus-5-6", hola)).error), null);
  await mock.close();
});

test("claude 5.6: si no le cabe más en el contexto, la respuesta está cortada y sus llamadas no valen", async () => {
  const mock = await startMock(() => ({ text: "Lo cambio.", tools: [{ name: "edit_file", rawArgs: '{"path": "hola.txt", "new_string": "Mur' }], stopReason: "model_context_window_exceeded" }));
  assert.equal((await ask(mock.url, "claude-opus-5-6", hola)).truncated, true);
  await mock.close();
});

test("claude 5.6: mientras piensa solo manda trozos vacíos, y eso cuenta como que contesta", async () => {
  // Más rato pensando que lo que se espera a que empiece a contestar
  const mock = await startMock(() => ({ blocks: [{ type: "thinking", thinking: "resumen al final", signature: "S", silentMs: 1600 }, { type: "text", text: "ya está pensado" }] }));
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [claude(mock.url, ["claude-opus-5-6"])], enabledProviders: ["claude"], firstResponseMs: 600 });
  const result = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.match(result.output, /ya está pensado/);
  assert.equal(mock.claude().length, 1);
  await mock.close();
  ws.cleanup();
});
