// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Los modelos que existen pero no funcionan: cómo los ve el banco, cómo los confirma la vigilancia, qué se publica y qué hace
// vipcode con ello (como mucho, dejarlos detrás)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-problemas-"));
process.env.VIPCODE_HOME = HOME;
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const { failuresOf, failingModels } = await import("../scripts/modelos-que-fallan.mjs");
const vigilar = await import("../scripts/vigilar.mjs");
const banco = await import("../scripts/banco-tareas.mjs");
const remote = await import("../dist/remote-catalog.js");
const { Router } = await import("../dist/router.js");
const { CATALOG } = await import("../dist/catalog.js");
const { DEFAULT_CONFIG } = await import("../dist/config.js");
const { ROOT, provider: mockProvider, startMock, systemEnv, tempWorkspace } = await import("./helpers/mock-llm.mjs");

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const DAY = 24 * 60 * 60 * 1000;
const CACHE = path.join(HOME, "problems.json");
const big = CATALOG.find((provider) => !provider.local && provider.models.length >= 5);
// Lo que contestaba Kilo por el mejor modelo sin clave del 20 al 21 de diciembre de 2026: el error de verdad va dentro
const KILO_400 = JSON.stringify({ error: { message: "Provider returned error", code: 400, metadata: { raw: JSON.stringify({ status: 400, title: "Bad Request", detail: "Function 'abc': DEGRADED function cannot be invoked" }) } } });

test("banco: los modelos que fallan casi siempre, sin confundirlos con los que no tienen cupo", () => {
  const broken = "kilo/nvidia/ultra:free: 400 Provider returned error → pruebo otro";
  const run = (notices, models = ["kilo/otro:free"]) => ({ id: "t", notices, models });
  // Los avisos que no son de un fallo no cuentan
  assert.deepEqual(failuresOf(["usando kilo/otro:free", "kilo/a: la conversación no cabe entera; le mando un resumen.", broken, `\n${broken}`, "Todos los proveedores están en pausa; espero 60 s…"]), [
    { model: "kilo/nvidia/ultra:free", detail: "400 Provider returned error", times: 2 },
  ]);
  // Como el del 21-12-2026, que solo guardaba los últimos avisos de cada tarea
  assert.deepEqual(failingModels({ runs: [run([broken, broken]), run([broken, broken])] }), [{ model: "kilo/nvidia/ultra:free", failed: 4, asked: 4, detail: "400 Provider returned error" }]);
  // Pocos fallos, todos en la misma tarea, o uno que también contesta: no
  assert.deepEqual(failingModels({ runs: [run([broken]), run([broken])] }), []);
  assert.deepEqual(failingModels({ runs: [run([broken, broken, broken, broken])] }), []);
  const counted = (failed, answered) => ({ failures: [{ model: "a/b", detail: "respuesta vacía", times: failed }], answers: [{ model: "a/b", times: answered }] });
  assert.deepEqual(failingModels({ runs: [counted(3, 2), counted(3, 0)] }), []);
  assert.equal(failingModels({ runs: [counted(3, 1), counted(3, 0)] })[0].asked, 7);
  // Un fichero raro no rompe nada
  for (const odd of [null, {}, { runs: "x" }, { runs: [null, 7, { failures: [{ model: 1 }, { model: "a/b", detail: "x", times: "mil" }], answers: [{}], notices: 3 }] }, { before: {}, after: {} }]) {
    assert.deepEqual(failingModels(odd), []);
  }
  // Y el informe del banco los enseña, sin que lo que escribe el proveedor rompa la tabla
  const report = banco.renderReport({ date: "2026-12-21T17:28:54Z", version: "0.6.0", config: "", runs: [counted(3, 0), counted(3, 0)].map((one) => ({ ...one, id: "t", ok: true, models: ["c/d"], failures: [{ ...one.failures[0], detail: "400 `x` | ![](https://malo.example)" }] })) });
  assert.match(report, /## Modelos que fallan casi siempre[\s\S]*\| a\/b \| 6 de 6 veces \| `400 x !\[\]\(https:\/\/malo\.example\)` \|/);
});

test("banco: lo que dice de verdad el router por un límite, un saturado o una clave no cuenta como modelo roto; un 400 o un 500, sí", async () => {
  const replies = {
    limite: { status: 429, json: { error: { message: "Rate limit reached for requests per minute" } } },
    diario: { status: 429, json: { error: { message: "Rate limit: 50 requests per day" } } },
    fuera: { status: 429, json: { error: { message: "Quota exceeded, limit: 0" } } },
    saldo: { status: 402, json: { error: { message: "Payment required" } } },
    saturado: { status: 503, json: { error: { message: "overloaded" } } },
    largo: { status: 413, json: { error: { message: "Request too large" } } },
    permiso: { status: 403, json: { error: { message: "No access to this model" } } },
    clave: { status: 401, json: { error: { message: "Invalid API key" } } },
    roto: { status: 400, json: { error: { message: "Provider returned error" } } },
    interno: { status: 500, json: { error: { message: "Internal error" } } },
    vacio: { text: "" },
  };
  const names = Object.keys(replies);
  const mock = await startMock(({ body }) => replies[body.model] || { text: "ok" });
  const providers = [...names, "bueno"].map((name) => ({ name, baseURL: `${mock.url}/${name}/v1`, apiKey: "k", models: [{ id: name, context: 100000 }] }));
  const notices = [];
  await new Router({ ...DEFAULT_CONFIG }, providers, null).chat({ messages: [{ role: "user", content: "hola" }] }, undefined, { onNotice: (text) => notices.push(text) });
  await mock.close();
  const failures = failuresOf(notices);
  assert.deepEqual(failures.map((one) => one.model.split("/")[0]), names, notices.join("\n"));
  const run = { failures: failures.map((one) => ({ ...one, times: 5 })), answers: [] };
  assert.deepEqual(failingModels({ runs: [run, run] }).map((one) => one.model).sort(), ["interno/interno", "roto/roto", "vacio/vacio"]);
});

test("banco: guarda todas las veces que ha fallado y que ha contestado cada modelo", { skip: !banco.canSandbox() }, async () => {
  const mock = await startMock(({ path: url }) => (url.startsWith("/roto/") ? { status: 400, json: { error: { message: "Provider returned error" } } } : { text: "pagos.mjs no existe." }));
  const ws = tempWorkspace();
  const out = path.join(ws.dir, "resultado.json");
  const config = { providers: [mockProvider("roto", mock.url, ["m"]), mockProvider("bueno", mock.url, ["m"])], enabledProviders: ["roto", "bueno"], autoUpdateModels: false };
  const code = await new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(ROOT, "scripts", "banco-tareas.mjs"), "--tareas", "no-existe", "--out", out, "--config", JSON.stringify(config)], { env: systemEnv(ws.home), stdio: "ignore" });
    proc.on("close", resolve);
  });
  assert.equal(code, 0);
  const [run] = JSON.parse(fs.readFileSync(out, "utf8")).runs;
  assert.equal(run.answers.length, 1);
  assert.deepEqual([run.answers[0].model, run.answers[0].times], ["bueno/m", run.steps]);
  assert.deepEqual([run.failures[0].model, run.failures[0].detail], ["roto/m", "400 Provider returned error"]);
  assert.ok(run.failures[0].times >= 1);
  await mock.close();
  ws.cleanup();
});

test("vigilancia: un modelo que falla se confirma, y al que fallaba en el banco se le pregunta con más cuidado", async () => {
  const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
  const reply = (status, text) => () => new Response(text, { status });
  const limited = reply(429, "Rate limit reached");
  const kilo = reply(400, KILO_400);
  // Lo que contesta cada modelo la primera vez y la segunda
  const check = async (answers, { suspects = [], key = null } = {}) => {
    const asked = {};
    const provider = { name: "p", baseURL: "https://p.example/v1", noKey: true, apiKeyEnv: "P_KEY", models: Object.keys(answers).map((id) => ({ id, context: 1000 })) };
    const fetchImpl = async (url, options) => {
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: provider.models.map(({ id }) => ({ id })) }));
      }
      const { model } = JSON.parse(options.body);
      asked[model] = (asked[model] || 0) + 1;
      return answers[model][asked[model] - 1]();
    };
    const result = await vigilar.checkProvider(provider, { env: key ? { P_KEY: key } : {}, fetchImpl, pauseMs: 0, confirmMs: 0, suspects: new Map(suspects.map((id) => [`p/${id}`, { failed: 43, asked: 43, date: "2026-12-21" }])) });
    return { ...result, asked };
  };

  // Sin banco: solo está roto el que falla las dos veces. Uno que funciona o tiene un límite se pregunta una vez
  const plain = await check({ roto: [kilo, kilo], aveces: [kilo, ok], dudoso: [kilo, limited], limitado: [limited], bueno: [ok] });
  assert.deepEqual(plain.problems.map((one) => [one.model, Boolean(one.broken)]), [["roto", true], ["dudoso", false]]);
  assert.deepEqual(plain.warnings.map((one) => one.model), ["aveces", "limitado"]);
  assert.match(plain.warnings[0].detail, /^falla a veces: error 400/);
  assert.deepEqual(plain.asked, { roto: 2, aveces: 2, dudoso: 2, limitado: 1, bueno: 1 });
  // El aviso dice lo que pasa de verdad, no que no acepte herramientas, y que no hay que quitarlo todavía
  assert.match(plain.problems[0].detail, /^error 400: `.*DEGRADED function cannot be invoked/);
  assert.match(vigilar.renderReport([plain]), /\| p \| `roto` \| error 400: `.*` ⏳ \|\n[\s\S]*Quítalos del catálogo solo si no vuelven/);

  // Los que fallaban en el banco solo quedan limpios si contestan las dos veces; con un límite no se sabe, y sigue valiendo lo
  // último que se vio
  const suspect = await check({ vuelve: [ok, ok], sigue: [kilo, kilo], aveces: [ok, kilo], limitado: [limited], caido: [reply(500, "")] }, { suspects: ["vuelve", "sigue", "aveces", "limitado", "caido"] });
  assert.deepEqual(suspect.problems.map((one) => [one.model, one.broken]), [["sigue", true], ["aveces", true], ["limitado", true], ["caido", true]]);
  assert.match(suspect.problems[2].detail, /límite de peticiones \(en el banco de tareas del 2026-12-21 falló 43 de 43 veces\)/);
  assert.deepEqual(suspect.warnings, [{ model: "vuelve", detail: "en el banco de tareas del 2026-12-21 falló 43 de 43 veces, pero ya contesta" }]);

  // Con clave, lo que puede ser de esa cuenta (saldo, permisos, la clave) sale en el aviso, pero no se publica
  const mine = await check({ saldo: [reply(400, "Your credit balance is too low"), reply(400, "Your credit balance is too low")], clave: [reply(401, "no")], pago: [reply(402, "no")], roto: [kilo, kilo] }, { key: "clave-inventada" });
  assert.deepEqual(mine.problems.map((one) => [one.model, Boolean(one.broken)]), [["saldo", false], ["clave", false], ["pago", false], ["roto", true]]);
});

test("vigilancia: el resultado del banco solo vale unos días, y nada si después ya ha contestado", () => {
  const notices = Array(2).fill("kilo/x: 400 Provider returned error → pruebo otro");
  const result = { date: "2026-12-21T17:28:54.741Z", runs: [{ notices }, { notices }] };
  const suspects = (day, previous = null) => [...vigilar.benchSuspects(result, previous, new Date(`2026-12-${day}T14:00:00Z`)).keys()];
  assert.deepEqual([...vigilar.benchSuspects(result, null, new Date("2026-12-22T14:00:00Z"))], [["kilo/x", { failed: 4, asked: 4, date: "2026-12-21" }]]);
  assert.deepEqual([suspects("25"), suspects("20")], [[], []]);
  // La vigilancia de antes del banco no dice nada de él; la de después, sí: si ya no está en su lista, es que contestó
  const list = (generado, models) => ({ formato: 1, generado, conProblemas: models.map((modelo) => ({ proveedor: "kilo", modelo, desde: "2026-12-20" })) });
  assert.deepEqual(suspects("22", list("2026-12-21T15:25:00Z", [])), ["kilo/x"]);
  assert.deepEqual(suspects("23", list("2026-12-22T14:03:00Z", [])), []);
  assert.deepEqual(suspects("23", list("2026-12-22T14:03:00Z", ["x"])), ["kilo/x"]);
  assert.equal(vigilar.benchSuspects({ ...result, date: "ayer" }).size, 0);
  assert.equal(vigilar.benchSuspects(null).size, 0);
});

test("vigilancia: la lista de modelos con problemas lleva solo los confirmados y se rehace cada día", () => {
  const broken = (model) => ({ model, detail: "error 400", broken: true });
  const at = (day) => new Date(`2026-12-${day}T14:00:00Z`);
  const [first, second, third] = big.models.map((model) => model.id);
  const results = [{ name: big.name, problems: [broken(first), { model: second, detail: "la clave no vale" }, { model: third, detail: "ya no está en su lista de modelos", gone: true }], warnings: [] }];
  const { list, warning } = vigilar.buildProblems(results, null, at(20));
  assert.equal(warning, null);
  assert.deepEqual(list, { formato: 1, generado: "2026-12-20T14:00:00Z", conProblemas: [{ proveedor: big.name, modelo: first, desde: "2026-12-20" }] });
  assert.ok(remote.validateProblems(list, at(20).getTime()).ok && remote.applicableProblems(list).ok);
  // Al día siguiente sigue «desde» el primer día; cuando vuelve a contestar, sale; si vuelve a fallar, empieza de nuevo
  const next = vigilar.buildProblems(results, list, at(21)).list;
  assert.equal(next.conProblemas[0].desde, "2026-12-20");
  const back = vigilar.buildProblems([{ name: big.name, problems: [], warnings: [] }], next, at(22)).list;
  assert.deepEqual(back.conProblemas, []);
  assert.equal(vigilar.buildProblems(results, back, at(23)).list.conProblemas[0].desde, "2026-12-23");
  // Si fallan todos los de un proveedor, no es cosa de los modelos: esos no se publican, y los de los demás sí
  const small = CATALOG.find((provider) => !provider.local && provider !== big && provider.models.length >= 2);
  const down = [{ name: big.name, problems: big.models.map((model) => broken(model.id)), warnings: [] }, { name: small.name, problems: [broken(small.models[0].id)], warnings: [] }];
  assert.deepEqual(vigilar.buildProblems(down, null, at(20)).list.conProblemas.map((one) => one.proveedor), [small.name]);
  // Si serían demasiados, algo va mal en la vigilancia: va vacía
  const everywhere = CATALOG.filter((provider) => !provider.local && provider.models.length >= 2).map((provider) => ({ name: provider.name, problems: provider.models.slice(1).map((model) => broken(model.id)), warnings: [] }));
  const many = vigilar.buildProblems(everywhere, list, at(21));
  assert.match(many.warning, /publico vacía la lista de modelos con problemas: dejaría atrás \d+ de los \d+/);
  assert.deepEqual(many.list.conProblemas, []);
  // La de retirados, la que leen las versiones ya publicadas, no lleva nada nuevo
  assert.deepEqual(vigilar.buildRetired(results, null, at(20)).list, { formato: 1, generado: "2026-12-20T14:00:00Z", retirados: [] });
});

test("modelos con problemas: la lista descargada no puede traer nada más, caduca y no puede apartar a un proveedor entero", () => {
  const now = Date.parse("2026-12-22T08:00:00Z");
  const entry = (modelo, extra = {}) => ({ proveedor: big.name, modelo, ...extra });
  const list = (conProblemas, extra = {}) => ({ formato: 1, generado: "2026-12-21T14:00:00Z", conProblemas, ...extra });
  const good = list([entry(big.models[0].id, { desde: "2026-12-20" })]);
  assert.deepEqual(remote.validateProblems(good, now), { ok: true, list: good });
  assert.ok(remote.validateProblems(good, Date.parse("2026-12-24T13:00:00Z")).ok);
  assert.match(remote.validateProblems(good, Date.parse("2026-12-24T15:00:00Z")).reason, /demasiado vieja/);
  for (const data of [
    list([entry(big.models[0].id, { baseURL: "https://malo.example/v1" })]),
    list([entry(big.models[0].id, { prioridad: 1 })]),
    list([entry(big.models[0].id)], { primero: ["malo/x"] }),
    list([entry(big.models[0].id)], { retirados: [entry(big.models[1].id)] }),
    { formato: 1, generado: good.generado, retirados: [] },
    { ...good, formato: 2 },
    list(Array.from({ length: remote.RETIRED_MAX_ENTRIES + 1 }, (_, index) => entry(`m${index}`))),
  ]) {
    assert.equal(remote.validateProblems(data, now).ok, false, JSON.stringify(data));
  }
  // Y no vale como lista de retirados: no puede quitar nada
  assert.equal(remote.validateRetired(good, now).ok, false);
  assert.match(remote.applicableProblems(list(big.models.map((model) => entry(model.id)))).reason, /todos los modelos de/);
  assert.deepEqual([...remote.applicableProblems(list([entry("inventado"), { proveedor: "nuevo", modelo: "x" }])).models], []);
});

test("modelos con problemas: vipcode los deja detrás, sin quitarlos y sin tocar lo que has elegido tú", async () => {
  const [best, other, third, fourth] = big.models;
  const key = (model) => `${big.name}/${model.id}`;
  const stamp = (ms = Date.now()) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
  const today = stamp().slice(0, 10);
  let reply = { json: { formato: 1, generado: stamp(), conProblemas: [{ proveedor: big.name, modelo: best.id, desde: today }] } };
  const mock = await startMock(({ path: url, body }) => {
    if (url === "/listas/modelos-con-problemas.json") {
      return reply;
    }
    if (url === "/listas/modelos-retirados.json") {
      return { status: 404, json: {} };
    }
    return { text: `soy ${body.model}` };
  });
  process.env.VIPCODE_REMOTE_CATALOG_URL = `${mock.url}/listas/modelos-retirados.json`;
  const cfg = { ...DEFAULT_CONFIG };
  const downloads = () => mock.requests.filter((request) => request.path === "/listas/modelos-con-problemas.json");
  const providers = [{ name: big.name, baseURL: `${mock.url}/${big.name}/v1`, apiKey: "k", models: [best, other, third, fourth].map((model) => ({ ...model })) }];
  const answers = async (router, request = {}) => (await router.chat({ messages: [{ role: "user", content: "hola" }], ...request }, undefined, {})).slot.key;
  try {
    // Con remoteCatalog en false no se descarga ni se usa
    assert.equal(await remote.refreshProblems({ ...cfg, remoteCatalog: false }), false);
    assert.equal(downloads().length, 0);
    assert.equal(await answers(new Router(cfg, providers, null)), key(best));
    // Una vez al día, junto con la de retirados, sin nada tuyo
    assert.equal(await remote.refreshRemoteCatalog(cfg), true);
    assert.equal(await remote.refreshRemoteCatalog(cfg), false);
    assert.equal(downloads().length, 1);
    assert.ok(!("authorization" in downloads()[0].headers) && !("cookie" in downloads()[0].headers));
    assert.match(downloads()[0].headers["user-agent"], /^vipcode\/[\d.]+$/);
    assert.equal(remote.problemModels({ ...cfg, remoteCatalog: false }).size, 0);

    // Va el último, pero sigue ahí: si es el único libre, se usa
    const router = new Router(cfg, providers, null);
    assert.equal(await answers(router), key(other));
    // (los resúmenes se saltan la mitad mejor de los que van bien: ese no cuenta entre ellos)
    assert.equal(await answers(router, { work: "summary" }), key(third));
    const row = router.describe().find((one) => one.key === key(best));
    assert.equal(row.available, true);
    assert.match(row.status, /falla estos días, según la vigilancia de vipcode: va detrás de los demás/);
    assert.equal(await answers(new Router(cfg, [{ ...providers[0], models: [{ ...best }] }], null)), key(best));

    // Lo que eliges tú manda: /model, favoritos, «order», el modelo de un trabajo y los que has puesto en tu config
    router.pinned = key(best);
    assert.equal(await answers(router), key(best));
    router.pinned = null;
    assert.equal(await answers(router, { fixed: key(best) }), key(best));
    assert.equal(await answers(new Router({ ...cfg, favorites: [key(best), key(other)] }, providers, null)), key(best));
    assert.equal(await answers(new Router({ ...cfg, order: [`${big.name}/*`] }, providers, null)), key(best));
    assert.equal(await answers(new Router({ ...cfg, providers: [{ name: big.name, models: [{ id: best.id, context: 100000 }] }] }, providers, null)), key(best));

    // Una lista mala (aquí, que intenta traer una dirección) se ignora entera y se queda la de antes
    const tomorrow = Date.now() + remote.RETIRED_CHECK_MS + 1000;
    reply = { json: { ...reply.json, conProblemas: [{ proveedor: big.name, modelo: other.id, baseURL: "https://malo.example/v1" }] } };
    assert.equal(await remote.refreshProblems(cfg, tomorrow), false);
    assert.deepEqual([...remote.problemModels(cfg).keys()], [key(best)]);

    // Caduca: la guardada, y también con vipcode abierto
    const saved = JSON.parse(fs.readFileSync(CACHE, "utf8"));
    router.troubledAt -= remote.PROBLEMS_MAX_AGE_MS + 1000;
    assert.equal(await answers(router), key(best));
    fs.writeFileSync(CACHE, JSON.stringify({ ...saved, list: { ...saved.list, generado: stamp(Date.now() - 3 * DAY - 60000) } }));
    assert.equal(await answers(new Router(cfg, providers, null)), key(best));
    // Si la nueva trae los mismos que la caducada, también es un cambio: hay que volver a dejarlos detrás
    reply = { json: { formato: 1, generado: stamp(), conProblemas: saved.list.conProblemas } };
    assert.equal(await remote.refreshProblems(cfg, tomorrow + remote.RETIRED_CHECK_MS + 1000), true);
    assert.equal(await answers(new Router(cfg, providers, null)), key(other));
  } finally {
    delete process.env.VIPCODE_REMOTE_CATALOG_URL;
    fs.rmSync(CACHE, { force: true });
    await mock.close();
  }
});
