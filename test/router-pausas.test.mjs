import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { mock as clock, test } from "node:test";
import { provider, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

// Una carpeta de datos para todo el fichero (los módulos la leen al cargarse)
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
const { Router, NoSlotError } = await import("../dist/router.js");
const { DEFAULT_CONFIG } = await import("../dist/config.js");
const { limitsReport } = await import("../dist/limits.js");
const { App } = await import("../dist/app.js");
const pauses = await import("../dist/pauses.js");
const OpenAI = (await import("openai")).default;

const STATE = path.join(shared.home, "state.json");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Mediodía de aquí: que «hoy» y «mañana» no dependan de la hora a la que se pasen las pruebas ni de la zona horaria
const NOON = new Date(2026, 11, 22, 12, 0, 0).getTime();
const savedState = () => JSON.parse(fs.readFileSync(STATE, "utf8"));
const USER = [{ role: "user", content: "hola" }];
const IMAGE = [{ role: "user", content: [{ type: "text", text: "mira" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }];

// Un router que empieza sin nada guardado (keep: con lo que dejó el anterior, como al abrir vipcode otra vez)
function makeRouter(providers, extra = {}, keep = false) {
  if (!keep) {
    fs.rmSync(STATE, { force: true });
  }
  const router = new Router({ ...DEFAULT_CONFIG, stickyWaitMs: 0, ...extra }, providers);
  const notices = [];
  const ask = async (messages = USER, request = {}) => (await router.chat({ messages, ...request }, undefined, { onNotice: (notice) => notices.push(notice) })).slot.key;
  const status = (key) => router.describe(true).find((row) => row.key === key);
  return { router, notices, ask, status };
}

const freeze = (t, now = NOON) => {
  clock.timers.enable({ apis: ["Date"], now });
  t.after(() => clock.timers.reset());
};
const later = (ms) => clock.timers.setTime(Date.now() + ms);
const RAW_400 = { status: 400, json: { error: { message: "Provider returned error" } } };
const asked = (mock, name) => mock.chats().filter((request) => request.path.startsWith(`/${name}/`)).length;

test("pausas: duraciones de los mensajes y de Retry-After", () => {
  for (const [text, ms] of [["1m25.5s", 85500], ["7.66s", 7660], ["2h3m", 7380000], ["450ms", 450], ["10 days", 10 * DAY], ["1 minute and 5 seconds", 65000], ["6m0s", 6 * MIN], ["1d2h", 26 * HOUR], ["nada", 0], ["3 modelos", 0]]) {
    assert.equal(pauses.parseDuration(text), ms, text);
  }
  for (const [text, ms] of [
    ['{"retryDelay": "41s"}', 41000],
    ["Rate limit reached. Please try again in 1m25.5s. Need more tokens?", 85500],
    ["Please try again in 450ms.", 450],
    ["Please retry in 20.5s.", 20500],
    ["try again in 20 seconds", 20000],
    ["Try again in 2 hours and 5 minutes, or upgrade", 2 * HOUR + 5 * MIN],
    ["Rate limit of 50 per 86400s exceeded. Please wait 35000 seconds before retrying.", 35000000],
    ["try again in a moment", 0],
    ["Rate limit exceeded", 0],
  ]) {
    assert.equal(pauses.retryFromMessage(text), ms, text);
  }
  const header = (values) => pauses.retryFromHeaders(new Headers(values), NOON);
  assert.equal(header({ "retry-after": "888070" }), 888070000);
  assert.equal(header({ "retry-after-ms": "1500", "retry-after": "2" }), 1500);
  assert.equal(header({ "retry-after": new Date(NOON + 90000).toUTCString() }), 90000);
  // Algunos mandan la fecha en segundos o en milisegundos, no lo que falta
  assert.equal(header({ "retry-after": String(NOON / 1000 + 30) }), 30000);
  assert.equal(header({ "retry-after": String(NOON + 30000) }), 30000);
  for (const bad of ["0", "-5", "pronto", "Infinity", new Date(NOON - 5000).toUTCString()]) {
    assert.equal(header({ "retry-after": bad }), 0, bad);
  }
  assert.equal(pauses.retryFromHeaders(undefined), 0);
});

test("pausas: qué límite es según lo que dura, y hasta dónde se cree al proveedor", () => {
  assert.equal(pauses.limitName(40000), "límite por minuto");
  assert.equal(pauses.limitName(35 * MIN), "límite por hora");
  assert.equal(pauses.limitName(40000, "hour"), "límite por hora");
  assert.equal(pauses.limitName(9 * HOUR), "límite diario");
  assert.equal(pauses.limitName(888070000, undefined, NOON), "límite de varios días");
  // El de verdad de OVHcloud en el banco: 888070 s desde el 21-12-2026 a las 17:18:50 UTC es justo el cambio de mes
  assert.equal(pauses.limitName(888070000, undefined, Date.UTC(2026, 11, 21, 17, 18, 50)), "límite mensual agotado");
  assert.equal(pauses.limitName(888070000, "day", NOON), "límite de varios días");
  assert.equal(pauses.limitName(0), "límite de peticiones");
  // Hasta una hora se le cree; más, se prueba antes, y cada vez más tarde, sin pasar de un día
  assert.equal(pauses.limitPause(HOUR, 1), HOUR);
  assert.deepEqual([1, 2, 3, 4, 5, 99].map((times) => pauses.limitPause(10 * DAY, times) / MIN), [10, 40, 160, 640, 1440, 1440]);
  assert.equal(pauses.limitPause(9 * HOUR, 1, true), 9 * HOUR);
  assert.equal(pauses.limitPause(20 * DAY, 1, true), DAY);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 99].map((count) => pauses.faultPause(count) / MIN), [0, 0, 5, 15, 45, 60, 60]);
  assert.deepEqual([40000, 120000, 35 * MIN, 160 * MIN, DAY, 888070000].map(pauses.waitText), ["40 s", "120 s", "35 min", "2 h 40 min", "24 h", "10 días"]);
});

test("un modelo que falla una y otra vez se deja en pausa, cada vez más, y se recupera al contestar", async (t) => {
  let broken = true;
  const mock = await startMock(({ path: url }) => (url.startsWith("/malo/") && broken ? RAW_400 : { text: "ok" }));
  t.after(() => mock.close());
  freeze(t);
  const providers = [provider("malo", mock.url, ["m"]), provider("bueno", mock.url, ["m"])];
  let { router, notices, ask, status } = makeRouter(providers);
  // A la primera no se aparta: le puede pasar a cualquiera
  assert.equal(await ask(), "bueno/m");
  assert.equal(status("malo/m").available, true);
  // A la segunda seguida, 5 minutos: ya no se le pregunta en cada paso
  assert.equal(await ask(), "bueno/m");
  assert.match(notices.join("\n"), /malo\/m: ha fallado 2 veces seguidas con peticiones que otro modelo sí contesta → pausa 5 min$/m);
  assert.match(status("malo/m").status, /^en pausa hasta \S+.* \(ha fallado 2 veces seguidas\)$/);
  assert.equal(status("malo/m").available, false);
  assert.match(limitsReport(router), / m +2 peticiones · en pausa hasta las 12:05 \(falla una y otra vez\)/);
  for (let i = 0; i < 5; i++) {
    await ask();
  }
  assert.equal(asked(mock, "malo"), 2);
  // Se recuerda al cerrar y abrir vipcode
  ({ router, notices, ask, status } = makeRouter(providers, {}, true));
  await ask();
  assert.equal(asked(mock, "malo"), 2);
  // Pasada la pausa se le vuelve a probar: si sigue fallando, 15 minutos
  later(5 * MIN + 1);
  await ask();
  assert.equal(asked(mock, "malo"), 3);
  assert.match(notices.join("\n"), /ha fallado 3 veces seguidas .* → pausa 15 min/);
  // Si contesta bien, se olvida todo: el siguiente fallo vuelve a ser el primero
  broken = false;
  later(15 * MIN + 1);
  assert.equal(await ask(), "malo/m");
  assert.deepEqual(savedState().faults, {});
  broken = true;
  await ask();
  assert.equal(status("malo/m").available, true);
  // /reset-limits también lo olvida
  await ask();
  assert.equal(status("malo/m").available, false);
  router.resetCooldowns();
  assert.equal(status("malo/m").available, true);
  assert.deepEqual(savedState().faults, {});
});

test("una respuesta vacía también cuenta, y un fallo suelto entre respuestas buenas no", async (t) => {
  let calls = 0;
  const mock = await startMock(({ path: url }) => {
    if (url.startsWith("/vacio/")) {
      return { reasoning: "mmm" };
    }
    return url.startsWith("/aveces/") && ++calls % 2 === 0 ? RAW_400 : { text: "ok" };
  });
  t.after(() => mock.close());
  const { ask, status } = makeRouter([provider("vacio", mock.url, ["m"]), provider("aveces", mock.url, ["m"]), provider("bueno", mock.url, ["m"])]);
  for (let i = 0; i < 6; i++) {
    await ask();
  }
  assert.equal(asked(mock, "vacio"), 2);
  assert.equal(status("vacio/m").available, false);
  assert.equal(asked(mock, "aveces"), 6);
  assert.equal(status("aveces/m").available, true);
});

test("si la petición no la contesta nadie, la culpa puede ser nuestra: no se aparta a ninguno", async (t) => {
  let bad = true;
  const mock = await startMock(() => (bad ? RAW_400 : { text: "ok" }));
  t.after(() => mock.close());
  const { ask, status, notices, router } = makeRouter([provider("a", mock.url, ["m1", "m2"]), provider("b", mock.url, ["m"])]);
  for (let i = 0; i < 4; i++) {
    await assert.rejects(ask(), (err) => err instanceof NoSlotError && /ha podido contestar/.test(err.message));
  }
  assert.ok(["a/m1", "a/m2", "b/m"].every((key) => status(key).available), JSON.stringify(router.faults));
  assert.ok(!notices.some((notice) => /veces seguidas/.test(notice)), notices.join("\n"));
  bad = false;
  assert.equal(await ask(), "a/m1");
});

test("si el que no quiere imágenes falla y otro contesta sin ellas, no es la misma petición: no cuenta", async (t) => {
  const mock = await startMock(({ path: url }) => (url.startsWith("/ve/") ? RAW_400 : { text: "ok" }));
  t.after(() => mock.close());
  const { ask, status } = makeRouter([provider("ve", mock.url, [{ id: "m", context: 100000, vision: true }]), provider("ciego", mock.url, ["m"])]);
  for (let i = 0; i < 3; i++) {
    assert.equal(await ask(IMAGE), "ciego/m");
  }
  assert.equal(status("ve/m").available, true);
});

test("si los que ven imágenes están agotados, sin ellas tampoco se empieza por uno apartado por fallar", async (t) => {
  const limit = { status: 429, headers: { "retry-after": "1800" }, json: { error: { message: "Rate limit exceeded" } } };
  const mock = await startMock(({ path: url }) => (url.startsWith("/ve/") ? limit : url.startsWith("/malo/") ? RAW_400 : { text: "ok" }));
  t.after(() => mock.close());
  const { ask } = makeRouter([provider("malo", mock.url, ["m"]), provider("ve", mock.url, [{ id: "m", context: 100000, vision: true }]), provider("bueno", mock.url, ["m"])]);
  await ask();
  await ask();
  assert.equal(await ask(IMAGE), "bueno/m");
  assert.equal(asked(mock, "malo"), 2);
});

test("varios subagentes a la vez con el mismo modelo cuentan como un fallo, no como varios seguidos", async (t) => {
  const mock = await startMock(async ({ path: url }) => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return url.startsWith("/malo/") ? RAW_400 : { text: "ok" };
  });
  t.after(() => mock.close());
  const { ask, router } = makeRouter([provider("malo", mock.url, ["m"]), provider("bueno", mock.url, ["m"])]);
  await Promise.all([ask(), ask(), ask(), ask()]);
  assert.equal(router.faults["malo/m"].count, 1);
});

test("un modelo apartado por fallar se usa si no queda otro (o si los demás tardan): nunca deja a nadie sin modelo", async (t) => {
  let broken = true;
  const mock = await startMock(({ path: url }) => {
    if (url.startsWith("/malo/")) {
      return broken ? RAW_400 : { text: "ok" };
    }
    return broken ? { text: "ok" } : { status: 429, headers: { "retry-after": "1800" }, json: { error: { message: "Rate limit exceeded" } } };
  });
  t.after(() => mock.close());
  freeze(t);
  const { ask, status, router } = makeRouter([provider("malo", mock.url, ["m"]), provider("bueno", mock.url, ["m"])]);
  await ask();
  await ask();
  assert.equal(status("malo/m").available, false);
  // Mientras quede otro, su contexto cuenta como el de uno en pausa
  assert.equal(router.contextOptions().find((option) => option.key === "malo/m").waitMs, 5 * MIN);
  // El otro se agota media hora: el apartado contesta sin esperar, y vuelve a estar disponible
  broken = false;
  assert.equal(await ask(), "malo/m");
  assert.equal(status("malo/m").available, true);
  router.faults["malo/m"] = { count: 2, at: Date.now(), until: Date.now() + 5 * MIN };
  assert.equal(router.contextOptions().find((option) => option.key === "malo/m").waitMs, 0);
});

test("si el apartado es un favorito o el fijado con /model, se dice; y con favoritos no contesta nadie de fuera", async (t) => {
  const mock = await startMock(({ path: url }) => (url.startsWith("/malo/") ? RAW_400 : { text: "ok" }));
  t.after(() => mock.close());
  const providers = [provider("fuera", mock.url, ["m"]), provider("malo", mock.url, ["m"]), provider("bueno", mock.url, ["m"])];
  const favorites = ["malo/m", "bueno/m"];
  let { ask, notices, router } = makeRouter(providers, { favorites });
  await ask();
  await ask();
  await ask();
  assert.match(notices.join("\n"), /malo\/m: ha fallado 2 veces seguidas .* → pausa 5 min \(es uno de tus favoritos: mientras tanto uso los demás de tu lista; \/reset-limits para probarlo ya\)/);
  // En otra sesión sigue apartado, y se dice una vez
  ({ ask, notices } = makeRouter(providers, { favorites }, true));
  await ask();
  await ask();
  assert.equal(notices.filter((notice) => /malo\/m: sigue en pausa \S+ (s|min) porque fallaba una y otra vez \(es uno de tus favoritos/.test(notice)).length, 1, notices.join("\n"));
  assert.equal(asked(mock, "fuera"), 0);
  // Un solo favorito que falla no se aparta nunca (nadie más contesta), y se para sin pasar a otro
  ({ ask, router } = makeRouter(providers, { favorites: ["malo/m"] }));
  for (let i = 0; i < 3; i++) {
    await assert.rejects(ask(), NoSlotError);
  }
  assert.deepEqual(router.faults, {});
  assert.equal(asked(mock, "fuera"), 0);

  ({ ask, notices, router } = makeRouter(providers));
  router.pinned = "malo/m";
  await ask();
  await ask();
  assert.match(notices.join("\n"), /malo\/m: ha fallado 2 veces seguidas .* → pausa 5 min \(lo has fijado con \/model: mientras tanto uso otros; \/reset-limits para probarlo ya\)/);
  const before = asked(mock, "malo");
  await ask();
  assert.equal(asked(mock, "malo"), before);
});

test("/model con un modelo apartado por fallar le da otra oportunidad ya", async (t) => {
  const mock = await startMock(() => ({ text: "ok" }));
  t.after(() => mock.close());
  const now = Date.now();
  fs.writeFileSync(STATE, JSON.stringify({ faults: { "a/m": { count: 4, at: now, until: now + HOUR } } }));
  fs.writeFileSync(
    path.join(shared.home, "config.json"),
    JSON.stringify({ providers: [provider("a", mock.url, ["m"]), provider("b", mock.url, ["m"])], enabledProviders: ["a", "b"], autoUpdateModels: false }),
  );
  const app = new App(shared.proj);
  t.after(() => app.shutdown());
  const row = () => app.router.describe().find((one) => one.key === "a/m");
  assert.equal(row().available, false);
  await app.handleCommand("/model a/m", { info() {}, notice() {}, error() {}, block() {} });
  assert.match(row().status, /^disponible \(fijado\)/);
});

test("un Retry-After de 10 días: se dice qué límite es y se vuelve a probar antes, cada vez más tarde si lo repite", async (t) => {
  let limited = true;
  const mock = await startMock(({ path: url }) =>
    url.startsWith("/ovh/") && limited ? { status: 429, headers: { "retry-after": "888070" }, json: { error: { message: "Rate limit exceeded" } } } : { text: "ok" },
  );
  t.after(() => mock.close());
  freeze(t);
  const providers = [provider("ovh", mock.url, ["m"]), provider("bueno", mock.url, ["m"])];
  let { router, notices, ask, status } = makeRouter(providers);
  assert.equal(await ask(), "bueno/m");
  assert.equal(notices[0], "ovh/m: límite de varios días → dice que vuelve en 10 días; lo vuelvo a probar en 10 min");
  assert.equal(status("ovh/m").status, "límite: dice que vuelve el 1 de enero; lo vuelvo a probar a las 12:10");
  // Antes de los 10 minutos no se le molesta; después, sí, y si lo repite se tarda más
  later(9 * MIN);
  await ask();
  assert.equal(asked(mock, "ovh"), 1);
  later(2 * MIN);
  await ask();
  assert.match(notices.join("\n"), /lo vuelvo a probar en 40 min/);
  // También en otra sesión
  ({ router, notices, ask, status } = makeRouter(providers, {}, true));
  later(41 * MIN);
  await ask();
  assert.match(notices.join("\n"), /lo vuelvo a probar en 2 h 40 min/);
  // Si es verdad, en los 10 días se le pregunta pocas veces
  for (let i = 0; i < 10 * 24 * 4; i++) {
    later(15 * MIN);
    await ask();
  }
  assert.ok(asked(mock, "ovh") <= 14, String(asked(mock, "ovh")));
  // Era mentira: contesta y se empieza de cero
  limited = false;
  later(DAY + MIN);
  assert.equal(await ask(), "ovh/m");
  assert.deepEqual(router.longLimits, {});
});

test("con favoritos agotados mucho tiempo, el error dice cuándo vuelve según el proveedor y cuándo se le vuelve a probar", async (t) => {
  const mock = await startMock(() => ({ status: 429, headers: { "retry-after": "888070" }, json: { error: { message: "Rate limit exceeded" } } }));
  t.after(() => mock.close());
  freeze(t);
  const { ask } = makeRouter([provider("fav", mock.url, ["m"]), provider("otro", mock.url, ["m"])], { favorites: ["fav/m"] });
  await assert.rejects(ask(), /Tus favoritos están agotados o en pausa\. El primero dice que vuelve el 1 de enero, pero lo vuelvo a probar a las 12:10 por si es antes\./);
  assert.equal(asked(mock, "otro"), 0);
});

test("un límite diario que dice el proveedor se respeta entero hasta un día; uno mensual y un 503 largo también tienen máximo", async (t) => {
  const replies = {
    diario: { status: 429, headers: { "retry-after": "32400" }, json: { error: { message: "Rate limit reached: requests per day" } } },
    mensual: { status: 429, headers: { "retry-after": String(20 * 86400) }, json: { error: { message: "monthly quota exceeded" } } },
    saturado: { status: 503, headers: { "retry-after": "86400" }, json: { error: { message: "overloaded" } } },
  };
  const mock = await startMock(({ path: url }) => replies[url.split("/")[1]] || { text: "ok" });
  t.after(() => mock.close());
  freeze(t);
  const { ask, router, notices } = makeRouter([...Object.keys(replies), "bueno"].map((name) => provider(name, mock.url, ["m"])));
  await ask();
  const pause = (key) => (router.cooldowns[key] - Date.now()) / MIN;
  assert.equal(pause("diario/m"), 9 * 60);
  assert.equal(pause("mensual/m"), 24 * 60);
  assert.equal(pause("saturado/m"), 10);
  assert.match(notices[0], /^diario\/m: límite diario agotado → pausa hasta /);
  assert.equal(notices[1], "mensual/m: límite mensual agotado → dice que vuelve en 20 días; lo vuelvo a probar en 24 h");
  assert.equal(notices[2], "saturado/m: saturado (503) → dice que vuelve en 24 h; lo vuelvo a probar en 10 min");
});

test("una pausa de 10 días guardada por una versión anterior se acorta al abrir", () => {
  fs.writeFileSync(STATE, JSON.stringify({ cooldowns: { "ovh/m": Date.now() + 10 * DAY, "otro/m": Date.now() + HOUR } }));
  const { router } = makeRouter([provider("ovh", "http://127.0.0.1:9", ["m"])], {}, true);
  assert.ok(router.cooldowns["ovh/m"] <= Date.now() + DAY);
  assert.ok(router.cooldowns["otro/m"] > Date.now() + HOUR - MIN);
});

// Un día de trabajo sin claves, con reloj de mentira: un proveedor con 200 peticiones por hora para todos sus modelos (como
// Kilo) y otro con 2 por minuto en cada uno (como OVHcloud). El mejor modelo del primero da siempre 400, como en el banco
// del 21-12-2026: si se le pregunta en cada paso se lleva la mitad del cupo, y las tareas cambian de modelo a mitad
test("cupo: un modelo que siempre falla no se come el de su proveedor (simulación de 30 tareas)", async (t) => {
  freeze(t);
  const models = (count) => Array.from({ length: count }, (_, i) => ({ id: `m${i + 1}`, context: 100000 }));
  const { router } = makeRouter([
    provider("hora", "http://127.0.0.1:9", models(5), { limitScope: "provider" }),
    provider("minuto", "http://127.0.0.1:9", models(8), { limitScope: "model" }),
  ]);
  const sent = {};
  let odd = 0;
  // En vez de la petición de verdad: el límite de cada uno, y 8 s por respuesta
  router.streamOnce = async (slot) => {
    const [name, max, period] = slot.provider.name === "hora" ? ["hora", 200, HOUR] : [slot.key, 2, MIN];
    const times = (sent[name] || []).filter((time) => Date.now() - time < period);
    if (times.length >= max) {
      const wait = Math.ceil((times[0] + period - Date.now()) / 1000);
      throw new OpenAI.APIError(429, { message: "Rate limit exceeded" }, undefined, new Headers({ "retry-after": String(wait) }));
    }
    sent[name] = [...times, Date.now()];
    if (slot.key === "hora/m1") {
      odd++;
      throw new OpenAI.APIError(400, { message: "Provider returned error" }, undefined, new Headers());
    }
    later(8000);
    return { message: { role: "assistant", content: "ok" }, usage: null };
  };
  let changed = 0;
  for (let task = 0; task < 30; task++) {
    const used = new Set();
    for (let step = 0; step < 15; step++) {
      used.add((await router.chat({ messages: USER }, undefined)).slot.key);
    }
    changed += used.size > 1 ? 1 : 0;
    later(4 * MIN);
  }
  // Preguntándole en cada paso (0.6.0) eran 300 fallos y 12 de las 30 tareas cambiaban de modelo a mitad
  assert.ok(odd <= 8, `fallos: ${odd}`);
  assert.equal(changed, 0);
});

test("pausas: si ya se había cancelado, no espera a que vuelva ningún modelo", async () => {
  const provider = { name: "p", baseURL: "http://127.0.0.1:9/v1", apiKey: "x", models: [{ id: "m", context: 100000 }] };
  const router = new Router({ firstResponseMs: 1000, maxWaitMs: 90000, providers: [provider] }, [provider]);
  router.cooldowns["p/m"] = Date.now() + 5000;
  const cancelled = AbortSignal.abort();
  const started = Date.now();
  await assert.rejects(router.chat({ messages: [{ role: "user", content: "hola" }] }, cancelled, {}), /aborted/);
  assert.ok(Date.now() - started < 2000, `ha esperado ${Date.now() - started} ms`);
});

test("pausas: que Claude no quiera contestar por sus filtros no cuenta como un fallo, y se sigue usando", async (t) => {
  const mock = await startMock((request) => {
    if (!request.path.endsWith("/v1/messages")) {
      return { text: "soy el otro" };
    }
    return JSON.stringify(request.body).includes("exploit") ? { blocks: [], stopReason: "refusal", stopDetails: { type: "refusal", category: "cyber" } } : { text: "soy Claude" };
  });
  t.after(() => mock.close());
  const claude = { name: "anthropic", baseURL: `${mock.url}/anthropic`, api: "anthropic", paid: true, apiKey: "x", models: [{ id: "claude-opus-5-6", context: 100000 }] };
  const { ask, notices } = makeRouter([claude, provider("otro", mock.url, ["m"])], { favorites: ["anthropic/claude-opus-5-6", "otro/m"] });
  for (let i = 0; i < 3; i++) {
    assert.equal(await ask([{ role: "user", content: `explica este exploit ${i}` }]), "otro/m");
  }
  assert.equal(await ask([{ role: "user", content: "ordena estos ficheros" }]), "anthropic/claude-opus-5-6");
  assert.doesNotMatch(notices.join("\n"), /pausa/);
});
