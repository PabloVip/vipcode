// vipcode en inglés: que no falte ninguna traducción, que se elija el idioma que toca y que funcione igual en los dos. Las
// demás pruebas van en español (helpers/mock-llm.mjs lo fija)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, test } from "node:test";
import { CLI, ROOT, contentText, lastMessage, provider, runVip, startMock, systemEnv, systemText, tempWorkspace } from "./helpers/mock-llm.mjs";
import { scan } from "./helpers/textos.mjs";

// Carpeta de datos temporal para no tocar ~/.vipcode (los módulos la leen al cargarse)
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-idiomas-"));
process.env.VIPCODE_HOME = HOME;
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const load = (file) => import(`../dist/${file}.js`);
const { afterText, isText, language, msg, setLanguage, t } = await load("i18n");
const { EN } = await load("i18n/en");
const { languageSetting, pickLanguage, systemLocale } = await load("language");
const { PERMISSION_KEYS, permissionAnswer, saysYes } = await load("permission-keys");
const { DEFAULT_CONFIG, loadConfig } = await load("config");
const { BUILTIN_COMMANDS, canonicalName, commandName } = await load("builtin-commands");
const { agentLabel, findAgent, loadAgents } = await load("agents");

const hasExpect = spawnSync("expect", ["-v"], { stdio: "ignore" }).status === 0;
const texts = scan();
const english = { VIPCODE_LANG: "en" };

afterEach(() => setLanguage("es"));

// Lo que hace fn con vipcode en ese idioma
function speaking(lang, fn) {
  setLanguage(lang);
  try {
    return fn();
  } finally {
    setLanguage("es");
  }
}

const holes = (text) => (text.match(/\{\w+\}/g) || []).sort().join(" ");

test("idiomas: cada texto que pasa por la traducción está en el diccionario inglés, y no sobra ninguno", () => {
  assert.deepEqual(texts.wrong, []);
  assert.ok(texts.used.size > 1000, `solo encuentro ${texts.used.size} textos: ¿se ha roto el que los busca?`);
  const missing = [...texts.used].filter(([key]) => !Object.hasOwn(EN, key)).map(([key, sites]) => `${sites[0]}: ${key}`);
  assert.deepEqual(missing, [], "faltan en src/i18n/en-*.ts");
  const extra = Object.keys(EN).filter((key) => !texts.used.has(key));
  assert.deepEqual(extra, [], "sobran en src/i18n/en-*.ts: ya no los usa nadie");
});

test("idiomas: ninguna clave está repetida en dos ficheros del diccionario", async () => {
  const seen = new Map();
  for (const file of fs.readdirSync(path.join(ROOT, "src", "i18n")).filter((name) => /^en-.*\.ts$/.test(name))) {
    for (const table of Object.values(await load(`i18n/${path.basename(file, ".ts")}`))) {
      for (const key of Object.keys(table)) {
        assert.equal(seen.get(key), undefined, `«${key}» está en ${seen.get(key)} y en ${file}`);
        seen.set(key, file);
      }
    }
  }
  assert.equal(seen.size, Object.keys(EN).length, "algún fichero de src/i18n no está en en.ts");
});

test("idiomas: las traducciones llevan los mismos huecos y espacios que el original, y no se han quedado en español", () => {
  for (const [key, text] of Object.entries(EN)) {
    assert.equal(holes(text), holes(key), key);
    assert.notEqual(text.trim(), "", key);
    // Al principio puede cambiar cuántos hay (para que cuadre una columna), pero no que los haya
    const edges = (value) => [/^\n*/.exec(value)[0], /^\s/.test(value), /\s*$/.exec(value)[0]];
    assert.deepEqual(edges(text), edges(key), `espacios de los bordes: ${key}`);
    assert.doesNotMatch(text, /[áéíóú¿¡«»]/i, key);
  }
});

test("idiomas: lo que vipcode reconoce por cómo empieza se reconoce igual traducido", () => {
  // Los errores de las herramientas se distinguen porque empiezan por «Error» (tools.ts)
  for (const [key, text] of Object.entries(EN)) {
    assert.equal(text.startsWith("Error"), key.startsWith("Error"), `solo los errores empiezan por «Error»: ${key} → ${text}`);
  }
  for (const prefix of texts.prefixes) {
    for (const [key, text] of Object.entries(EN)) {
      assert.equal(isText(text, prefix), isText(key, prefix), `«${prefix}» y «${key}» → «${text}»`);
    }
  }
});

// Textos con pinta de español que se quedan sin traducir, y por qué
const UNTRANSLATED = [
  ["src/acp-session.ts", /^(favoritos|todos|tareas)$/, "nombres por dentro de comandos y de campos"],
  ["src/auth.ts", /^sin clave$/, "de dónde sale la clave, por dentro"],
  ["src/builtin-commands.ts", /^(favoritos|todos|\[auto\|es\|en\])$/, "nombres por dentro de los comandos"],
  ["src/images.ts", /«class PNGf»/, "AppleScript"],
  ["src/language.ts", /^(Español|es|en)$/, "los idiomas se llaman siempre en el suyo"],
  ["src/mcp.ts", /^mcp streamable falló/, "registro de depuración"],
  ["src/permission-keys.ts", /^y$/, "una tecla"],
  ["src/prompt.ts", /^For tasks with 3 or more steps/, "ya está en inglés"],
  ["src/remote-catalog.ts", /./, "registro de depuración"],
  ["src/review.ts", /^Answer in Spanish/, "lo que se le pide al modelo en español (en inglés hay otro)"],
  ["src/router.ts", /^ninguna$/, "registro de depuración"],
  ["src/runjson.ts", /^todos$/, "un campo del JSON"],
  ["src/seatbelt.ts", /./, "perfil de sandbox-exec, con comentarios"],
  ["src/tools-search.ts", /parentPort/, "código que se ejecuta en otro hilo"],
  ["src/tools-web.ts", /^[áéíóúñü¡¿«»]$/i, "tabla de letras de HTML"],
  ["src/tools.ts", /^todos$/, "un campo de los argumentos"],
  ["src/tui/creatures.tsx", /^[\p{L}]+$/u, "sílabas de los nombres de las criaturas y sus rasgos por dentro"],
];

test("idiomas: no hay textos en español sin traducción (nuevos: ponlos con t`…` o, si no se ven, en UNTRANSLATED)", () => {
  const loose = texts.loose.filter(({ file, text }) => !UNTRANSLATED.some(([where, what]) => where === file && what.test(text)));
  assert.deepEqual(loose.map(({ file, line, text }) => `${file}:${line}: ${text}`), []);
  for (const [file, what] of UNTRANSLATED) {
    assert.ok(texts.loose.some((item) => item.file === file && what.test(item.text)), `ya no hace falta en UNTRANSLATED: ${file} ${what}`);
  }
});

// Constantes de textos que se usan sin t(…) porque se traducen después, y dónde
const TRANSLATED_LATER = {
  BUILD: "checkPart (long-running.ts), como las demás alternativas",
  FILES: "prepareTutorial (tutorial.ts)",
  INIT_TEMPLATE: "expandCommand (commands.ts)",
  PERIOD: "quota y fromHeaders (limits.ts)",
  RETIRED_INTERFACES: "loadConfig (config.ts)",
  RETIRED_PROVIDERS: "aquí solo se mira si está; el texto pasa por t(…) en la línea siguiente (discovery.ts)",
  REVIEWER: "quien enseña la descripción de un agente",
  TOO_BIG: "notReviewed (review.ts)",
  TOO_LONG: "grep (tools-search.ts); en las instantáneas solo se compara",
  TOO_MANY: "notReviewed (review.ts)",
  UNTITLED: "sessionTitle (session.ts): se guarda en español",
  WORK_NAMES: "statsReport (session.ts)",
};

test("idiomas: las constantes marcadas con msg(…) pasan por t(…) al enseñarlas", () => {
  const bare = texts.bare.filter(({ name }) => !Object.hasOwn(TRANSLATED_LATER, name));
  assert.deepEqual(bare.map(({ file, line, name }) => `${file}:${line}: ${name}`), []);
  assert.deepEqual(Object.keys(TRANSLATED_LATER).filter((name) => !texts.bare.some((item) => item.name === name)), []);
});

test("idiomas: t() da el español tal cual o el inglés, y un valor con llaves dentro no se toca", () => {
  assert.equal(language(), "es");
  assert.equal(t("Sí"), "Sí");
  assert.equal(t`Crear ${"a.txt"}`, "Crear a.txt");
  speaking("en", () => {
    assert.equal(t("Sí"), "Yes");
    assert.equal(t(msg("Sí")), "Yes");
    assert.equal(t`Crear ${"{0}.txt"}`, "Create {0}.txt");
    // Los valores, en el sitio que toque en inglés aunque el orden sea otro
    assert.equal(t`Dentro de ${"x"} no hay nada`, "Dentro de x no hay nada");
    assert.equal(t("Esto no tiene traducción"), "Esto no tiene traducción");
  });
  assert.equal(afterText("Código de salida: 3\nhola", "Código de salida: {0}"), "3\nhola");
  assert.equal(afterText("Exit code: 3\nhola", "Código de salida: {0}"), "3\nhola");
  assert.equal(afterText("Otra cosa", "Código de salida: {0}"), null);
});

test("idiomas: «auto» es español con el sistema en español, catalán, gallego o euskera, o si no se sabe; si no, inglés", () => {
  const from = (env, platform = "linux", asked = null) => pickLanguage("auto", () => systemLocale(env, platform, () => asked));
  for (const locale of ["es_ES.UTF-8", "es_MX", "es", "ca_ES.UTF-8", "gl_ES", "eu_ES@euro"]) {
    assert.equal(from({ LANG: locale }), "es", locale);
  }
  for (const locale of ["en_US.UTF-8", "en", "fr_FR", "de_DE", "pt_BR", "est", "zh_CN.UTF-8"]) {
    assert.equal(from({ LANG: locale }), "en", locale);
  }
  assert.equal(from({}), "es");
  assert.equal(from({ LANG: "C" }), "es");
  assert.equal(from({ LANG: "C.UTF-8" }), "es");
  assert.equal(from({ LC_ALL: "POSIX" }), "es");
  // LC_ALL manda sobre LC_MESSAGES, y este sobre LANG
  assert.equal(from({ LANG: "es_ES.UTF-8", LC_ALL: "en_US.UTF-8" }), "en");
  assert.equal(from({ LANG: "en_US.UTF-8", LC_MESSAGES: "es_ES.UTF-8" }), "es");
  // Sin nada en el entorno (un editor abierto desde el escritorio), en Mac y en Windows lo dice el sistema
  assert.equal(from({}, "darwin", "en-US"), "en");
  assert.equal(from({}, "darwin", "es-ES"), "es");
  assert.equal(from({}, "win32", "fr-FR"), "en");
  assert.equal(from({}, "darwin", null), "es");
  assert.equal(from({ LANG: "es_ES.UTF-8" }, "darwin", "en-US"), "es");
  // Y lo que elijas tú va por delante
  assert.equal(pickLanguage("en", () => "es_ES"), "en");
  assert.equal(pickLanguage("es", () => "en_US"), "es");
  assert.deepEqual(["es", "Español", "english", "EN", "auto", "", undefined, "klingon", 3].map(languageSetting), ["es", "es", "en", "en", "auto", "auto", "auto", "auto", "auto"]);
});

test("idiomas: un proyecto no puede cambiar tu idioma, aunque confíes en él", () => {
  const ws = tempWorkspace({ "vipcode.json": JSON.stringify({ language: "en", maxSteps: 7 }) });
  const file = path.join(HOME, "config.json");
  fs.writeFileSync(file, JSON.stringify({ language: "es" }));
  const config = loadConfig(ws.proj, { trusted: true });
  assert.deepEqual([config.language, config.maxSteps], ["es", 7]);
  fs.writeFileSync(file, "{}");
  assert.equal(loadConfig(ws.proj, { trusted: true }).language, DEFAULT_CONFIG.language);
  assert.equal(DEFAULT_CONFIG.language, "auto");
  ws.cleanup();
});

test("idiomas: ninguna tecla da permiso en un idioma y lo quita en el otro, y la letra que se enseña es la que funciona", async () => {
  const gives = (answer) => (answer === null ? null : answer !== "no" && answer !== "explain");
  for (const key of [..."abcdefghijklmnopqrstuvwxyzñ", "", " ", "yes", "no", "si", "sí", "ok", "\r"]) {
    const [es, en] = ["es", "en"].map((lang) => gives(permissionAnswer(key, lang)));
    assert.ok(es === null || en === null || es === en, `«${key}»: ${es} en español y ${en} en inglés`);
  }
  assert.deepEqual(["s", "t", "y", "a", "n"].map((key) => permissionAnswer(key, "en")), [null, null, "once", "kind", "no"]);
  assert.deepEqual(["s", "t", "y", "a", "n"].map((key) => permissionAnswer(key, "es")), ["once", "kind", "once", null, "no"]);
  // En el modo de texto, las letras entre corchetes de cada idioma
  const keys = ["[s]í / [n]o / [t]odo{0} / [e] no y explicar", " / [p] siempre «{0}»{1}", "[s]í / [n]o / [t]odo en esta sesión / [e] no y explicar"];
  const whole = ([options, always, session]) => [options.replace("{0}", () => always), session];
  const lines = { es: whole(keys), en: whole(keys.map((key) => EN[key])) };
  for (const lang of ["es", "en"]) {
    const { once, kind, pattern, no, explain } = PERMISSION_KEYS[lang];
    assert.deepEqual([...lines[lang][0].matchAll(/\[(\w)\]/g)].map((match) => match[1]), [once, no, kind, pattern, explain]);
    assert.deepEqual([...lines[lang][1].matchAll(/\[(\w)\]/g)].map((match) => match[1]), [once, no, kind, explain]);
  }
  // «(s/N)» y «(y/N)»: con otra cosa, no
  assert.match(EN["¿Usar la configuración de esta carpeta? (s/N) "], /\(y\/N\) $/);
  assert.deepEqual(["s", "", "n", "x"].map(saysYes), [true, false, false, false]);
  speaking("en", () => assert.deepEqual(["y", "yes", "s", "", "n"].map(saysYes), [true, true, false, false, false]));
});

test("idiomas: los comandos y los agentes valen por sus dos nombres en los dos idiomas, y lo tuyo manda", () => {
  const nothing = () => false;
  for (const command of BUILTIN_COMMANDS.filter((item) => item.english)) {
    assert.equal(canonicalName(command.english, nothing), command.name);
    assert.equal(canonicalName(command.name, nothing), command.name);
    assert.equal(commandName(command), command.name);
    speaking("en", () => {
      assert.equal(commandName(command), command.english);
      // Si tienes un comando o una skill que se llama así, ese nombre es suyo
      const mine = (name) => name === command.english;
      assert.equal(commandName(command, mine), command.name);
      assert.equal(canonicalName(command.english, mine), command.english);
    });
    assert.ok(!BUILTIN_COMMANDS.some((other) => other.name === command.english), `/${command.english} ya es otro comando`);
  }
  const ws = tempWorkspace();
  const agents = loadAgents(ws.proj, DEFAULT_CONFIG, true);
  for (const [spanish, name] of [["programar", "code"], ["planear", "plan"], ["profe", "teacher"]]) {
    assert.equal(findAgent(agents, spanish).name, spanish);
    assert.equal(findAgent(agents, name).name, spanish);
    assert.equal(agentLabel(findAgent(agents, name)), spanish);
    assert.equal(speaking("en", () => agentLabel(findAgent(agents, name))), name);
  }
  const own = loadAgents(ws.proj, { ...DEFAULT_CONFIG, agents: { teacher: { description: "mío", prompt: "x" } } }, true);
  assert.equal(findAgent(own, "teacher").name, "teacher");
  assert.equal(speaking("en", () => agentLabel(findAgent(own, "profe"))), "profe");
  ws.cleanup();
});

test("idiomas: en inglés, el prompt y las herramientas no gastan más que en español", async () => {
  const { systemPrompt } = await load("prompt");
  const { CORE_TOOLS, taskTool, toolDefinitions } = await load("tools");
  const ws = tempWorkspace({ "AGENTS.md": "Usa tabuladores.\n" });
  const agents = loadAgents(ws.proj, DEFAULT_CONFIG, true);
  const sent = (lang, agent) =>
    speaking(lang, () => {
      const tools = toolDefinitions([...CORE_TOOLS, taskTool(agents.filter((item) => item.mode !== "primary"))]);
      return { tools, text: systemPrompt(ws.proj, { agent, toolNames: tools.map((tool) => tool.function.name), instructions: [], agentNames: agents.map((item) => item.name) }) + JSON.stringify(tools) };
    });
  assert.match(sent("en", agents[0]).text, /\/language \[auto/);
  assert.doesNotMatch(sent("es", agents[0]).text, /\/idioma/, "en español el prompt es el de siempre");
  for (const agent of agents) {
    const [es, en] = ["es", "en"].map((lang) => sent(lang, agent));
    assert.ok(en.text.length <= es.text.length, `${agent.name}: ${en.text.length} letras en inglés y ${es.text.length} en español`);
    // Las mismas herramientas con los mismos argumentos: solo cambian las descripciones
    // (y los nombres de los subagentes, que valen los dos)
    const shape = (tools) => JSON.stringify(tools, (key, value) => (key === "description" ? undefined : key === "enum" ? value.map((name) => findAgent(agents, name)?.name ?? name) : value));
    assert.equal(shape(en.tools), shape(es.tools));
    en.tools.forEach((tool, i) => assert.notEqual(tool.function.description, es.tools[i].function.description));
  }
  ws.cleanup();
});

test("idiomas: los fallos de los proveedores se clasifican igual en los dos idiomas", async () => {
  const { classify } = await load("router-replies");
  const failures = [
    () => t`no ha empezado a contestar en ${"40 s"}`,
    () => t("el proveedor dejó de responder (timeout)"),
    () => t("respuesta vacía del modelo"),
    () => t("se ha quedado sin tokens de salida antes de contestar"),
    () => t("error en el stream"),
  ];
  for (const failure of failures) {
    const [es, en] = ["es", "en"].map((lang) => speaking(lang, () => classify(new Error(failure()))));
    assert.deepEqual([en.kind, en.stall, en.retryAfterMs], [es.kind, es.stall, es.retryAfterMs], failure());
  }
});

test("idiomas: /review entiende la respuesta del modelo en los dos formatos que pide", async () => {
  const { REVIEWER, formatFindings, parseFindings, reviewPrompt } = await load("review");
  const answers = {
    es: "### GRAVE a.js:3\nCódigo: `x()`\nQué pasa: no existe\nFalla con: cualquier entrada",
    en: "### HIGH a.js:3\nCode: `x()`\nProblem: no existe\nFails with: cualquier entrada",
  };
  const parsed = ["es", "en"].map((lang) => parseFindings(answers[lang]));
  assert.equal(parsed[0].findings.length, 1);
  assert.deepEqual(parsed[1], parsed[0]);
  assert.equal(parsed[0].findings[0].severity, "grave");
  assert.deepEqual([parseFindings("SIN FALLOS"), parseFindings("NO BUGS")], [{ findings: [], vague: 0 }, { findings: [], vague: 0 }]);
  const part = { files: ["a.js"], text: "+ x()" };
  const prompt = (lang) => speaking(lang, () => reviewPrompt(part, [], { index: 0, total: 1 }));
  assert.match(prompt("es"), /Answer in Spanish[\s\S]*GRAVE path\/file/);
  assert.match(prompt("en"), /HIGH path\/file/);
  assert.doesNotMatch(prompt("en"), /Spanish|GRAVE/);
  assert.match(speaking("en", () => formatFindings(parsed[0].findings)), /High[\s\S]*\*\*Fails with:\*\*/);
  assert.deepEqual(["es", "en"].map((lang) => speaking(lang, () => agentLabel(REVIEWER))), ["revisor", "reviewer"]);
});

test("idiomas: lo que se pone en el sitio de una clave también se traduce, y se sigue ocultando igual", async () => {
  const { redactKeys, redactSecrets } = await load("debug");
  const hidden = (lang) => speaking(lang, () => [redactKeys("sk-abcdefghijkl"), redactSecrets("Authorization: Bearer zzzzzzzzzzzz")]);
  assert.deepEqual(hidden("es"), ["[clave oculta]", "Authorization: Bearer [clave oculta]"]);
  assert.deepEqual(hidden("en"), ["[hidden key]", "Authorization: Bearer [hidden key]"]);
});

// Lo que sale por la terminal, sin nada en español
function assertEnglish(output, ignore = /$^/) {
  for (const line of output.split("\n")) {
    if (!ignore.test(line)) {
      assert.doesNotMatch(line, /[áéíóúñ¿¡«»]|\b(modelos?|ficheros?|carpeta|claves?|usa|para|sesión|hoy|con|sin|los|las|del|una)\b/i, line);
    }
  }
}

test("idiomas: vipcode run en inglés, con las herramientas, los límites y los errores", async () => {
  const seen = [];
  const mock = await startMock(({ path: url, body }) => {
    if (url.startsWith("/a/")) {
      return { status: 429, json: { error: { message: "Rate limit reached for model on requests per day (RPD)" } } };
    }
    seen.push(body);
    if (lastMessage(body).role === "user") {
      return {
        text: "Reading it. ",
        tools: [
          { name: "read_file", args: { path: "hello.txt" } },
          { name: "edit_file", args: { path: "hello.txt", old_string: "world", new_string: "Murcia" } },
          { name: "bash", args: { command: "node -e \"process.exit(3)\"" } },
          { name: "read_file", args: { path: "missing.txt" } },
        ],
      };
    }
    return { text: "Done." };
  });
  const ws = tempWorkspace({ "hello.txt": "hello world\n" });
  ws.writeConfig({ providers: [provider("a", mock.url, ["ma"]), provider("b", mock.url, ["mb"])], enabledProviders: ["a", "b"], verifyCode: false });
  const result = await runVip(["run", "change world to Murcia", "--yolo"], { cwd: ws.proj, home: ws.home, env: english });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /a\/ma: daily limit used up → paused until/);
  assert.match(result.output, /● edit_file hello\.txt/);
  assert.match(result.output, /Session \S+ · to continue: vipcode run --resume/);
  assertEnglish(result.output);
  assert.equal(ws.read("hello.txt"), "hello Murcia\n");
  // Lo que ve el modelo también va en inglés, y los errores siguen contando como errores
  const results = seen.at(-1).messages.filter((message) => message.role === "tool").map((message) => contentText(message.content));
  assert.match(results[1], /^Edited hello\.txt/);
  assert.match(results[2], /^Exit code: 3/);
  assert.match(results[3], /^Error/);
  assert.doesNotMatch(systemText(seen[0]), /español|Spanish/);
  assertEnglish(results.join("\n"));
  // Sin nadie para aprobarlo no se hace nada
  fs.writeFileSync(path.join(ws.proj, "hello.txt"), "hello world\n");
  await runVip(["run", "change it again"], { cwd: ws.proj, home: ws.home, env: english });
  assert.match(seen.at(-1).messages.map((message) => contentText(message.content)).join("\n"), /The user rejected the edit\. Reason: there's nobody to approve it \(use --yolo or adjust the permissions\)/);
  assert.equal(ws.read("hello.txt"), "hello world\n");
  await mock.close();
  ws.cleanup();
});

test("idiomas: la ayuda, doctor, los modelos, los límites, las sesiones y la confianza, en inglés", async () => {
  const ws = tempWorkspace({ "vipcode.json": JSON.stringify({ permission: { bash: "allow" }, hooks: { onFinish: [{ command: "npm test" }] } }) });
  const mock = await startMock(() => ({ text: "ok" }));
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, checkUpdates: false });
  const run = async (...args) => (await runVip(args, { cwd: ws.proj, home: ws.home, env: english })).output;
  const help = await run("--help");
  assert.match(help, /^Usage:/m);
  assert.match(help, /\/favorites \[add\|remove \[model\]\]/);
  assert.match(help, /\/language \[auto\|es\|en\]/);
  assert.match(help, /AGPL-3\.0-or-later/);
  // Las columnas de la ayuda, en su sitio
  for (const line of help.split("\n").filter((text) => /^ {2}(vipcode|-)/.test(text))) {
    assert.match(line, /^ {2}\S.*? {2,}\S|^ {2}vipcode auth logout <provider> {2,}\S/, line);
  }
  assertEnglish(help);
  const doctor = await run("doctor");
  assert.match(doctor, /Models: 1 from 1 provider/);
  assert.match(doctor, /This folder/);
  assertEnglish(doctor);
  assertEnglish(await run("models"));
  assertEnglish(await run("limits"));
  assertEnglish(await run("sessions"));
  assertEnglish(await run("skills"));
  assertEnglish(await run("auth", "list"), /llm-stats/);
  assert.match(await run("--resume"), /Which session to resume is missing/);
  const trust = await run("trust");
  // Lo que hace la configuración del proyecto se cuenta entero, igual que en español
  assert.match(trust, /will run any command without asking you/);
  assert.match(trust, /will run by itself, without asking you, every time the agent finishes: npm test/);
  assertEnglish(trust);
  // Los ajustes sin riesgo, por su nombre
  const settings = { order: ["x"], favorites: ["p/m"], bashTimeoutMs: 5, stickyWaitMs: 1, verifyCode: false, showReasoning: false, notify: "off", ranking: { enabled: false } };
  fs.writeFileSync(path.join(ws.proj, "vipcode.json"), JSON.stringify({ ...settings, language: "es" }));
  const harmless = await run("trust");
  assert.match(harmless, /It only changes harmless settings: the order of the models, which models are used, how long commands can take/);
  assert.doesNotMatch(harmless, /language\b(?! servers)/);
  assertEnglish(harmless);
  await mock.close();
  ws.cleanup();
});

test("idiomas: el del sistema, el de la configuración y VIPCODE_LANG, y la primera vez en inglés se dice cómo cambiarlo", async () => {
  const mock = await startMock(() => ({ text: "ok" }));
  const ws = tempWorkspace();
  const config = { providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false };
  ws.writeConfig(config);
  const run = async (env, ...args) => (await runVip(args, { cwd: ws.proj, home: ws.home, env: { VIPCODE_LANG: "", ...env } })).output;
  const notice = /in English because your system isn't in Spanish\. To change it: \/language es/;
  assert.match(await run({ LANG: "es_ES.UTF-8" }, "run", "hola"), /Sesión \S+/);
  assert.match(await run({ LANG: "fr_FR.UTF-8" }, "--help"), /^Usage:/m);
  // Ni la ayuda ni nada en español lo gastan: sale la primera vez que se usa en inglés, y solo esa
  const first = await run({ LANG: "en_US.UTF-8" }, "run", "hello");
  assert.match(first, notice);
  assert.match(first, /Session \S+/);
  const second = await run({ LANG: "en_US.UTF-8" }, "run", "hello");
  assert.doesNotMatch(second, notice);
  assert.match(second, /Session \S+/);
  ws.writeConfig({ ...config, language: "es" });
  assert.match(await run({ LANG: "en_US.UTF-8" }, "--help"), /^Uso:/m);
  assert.match(await run({ LANG: "es_ES.UTF-8", VIPCODE_LANG: "en" }, "--help"), /^Usage:/m);
  // Con una configuración rota también: se dice en el idioma que toca
  fs.writeFileSync(path.join(ws.home, "config.json"), "{ roto");
  assert.match(await run({ LANG: "en_US.UTF-8" }, "run", "hello"), /Couldn't read .*not valid JSON/);
  await mock.close();
  ws.cleanup();
});

test("idiomas: /idioma cambia en el momento, se guarda y explica lo que no entiende", async () => {
  const { chooseLanguage } = await load("app-language");
  const file = path.join(HOME, "config.json");
  fs.writeFileSync(file, "{}");
  const app = { config: { language: "auto" } };
  const said = [];
  const ui = { info: (text) => said.push(text), notice: (text) => said.push(text), error: (text) => said.push(`✖ ${text}`) };
  const saved = () => JSON.parse(fs.readFileSync(file, "utf8")).language;
  const before = process.env.VIPCODE_LANG;
  delete process.env.VIPCODE_LANG;
  try {
    await chooseLanguage(app, ui, "en");
    assert.deepEqual([language(), saved(), app.config.language], ["en", "en", "en"]);
    assert.match(said.at(-1), /^Language: English\./);
    await chooseLanguage(app, ui, "klingon");
    assert.match(said.at(-1), /^✖ I don't know the language "klingon"/);
    assert.equal(saved(), "en");
    await chooseLanguage(app, ui, "español");
    assert.deepEqual([language(), saved()], ["es", "es"]);
    // Con el menú: los nombres de los idiomas, en el suyo
    await chooseLanguage(app, { ...ui, select: async (_title, items) => (said.push(items.map((item) => item.label).join("|")), "en") }, "");
    assert.equal(said.at(-2), "Automático|Español (el de ahora)|English");
    assert.equal(language(), "en");
    process.env.VIPCODE_LANG = "en";
    await chooseLanguage(app, ui, "es");
    assert.match(said.at(-1), /VIPCODE_LANG=en/);
  } finally {
    process.env.VIPCODE_LANG = before;
  }
});

test("idiomas: la interfaz en inglés pregunta con «y», «s» no aprueba nada, y /language la pasa a español en el momento", { skip: !hasExpect && "falta el programa expect" }, async () => {
  const mock = await startMock(({ body }) => {
    if (lastMessage(body).role === "tool") {
      return { text: "FIN-INGLES" };
    }
    return { text: "", tools: [{ name: "write_file", args: { path: "one.txt", content: "1\n" } }] };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, checkUpdates: false, language: "en" });
  const output = await new Promise((resolve) => {
    const child = spawn("expect", [path.join(ROOT, "test", "fixtures", "tui-ingles.exp"), CLI], {
      cwd: ws.proj,
      env: { ...systemEnv(ws.home), VIPCODE_LANG: "", VIPCODE_HOME: ws.home, TERM: "xterm-256color" },
    });
    const chunks = [];
    child.stdout.on("data", (data) => chunks.push(data));
    child.stderr.on("data", (data) => chunks.push(data));
    const timer = setTimeout(() => child.kill("SIGKILL"), 90000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, plain: Buffer.concat(chunks).toString("utf8").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "") });
    });
  });
  assert.equal(output.code, 0, output.plain.slice(-3000));
  assert.match(output.plain, /TUI-INGLES-OK/);
  assert.equal(ws.read("one.txt"), "1\n");
  assert.equal(JSON.parse(fs.readFileSync(path.join(ws.home, "config.json"), "utf8")).language, "es");
  await mock.close();
  ws.cleanup();
});

test("interfaz: lo que has rechazado no sale como hecho, en ningún idioma", async () => {
  const { toolDetail } = await import("../dist/tui/items.js");
  const { rejected } = await import("../dist/tools-base.js");
  const { setLanguage } = await import("../dist/i18n.js");
  try {
    for (const [next, expected] of [["es", /El usuario ha rechazado/], ["en", /rejected|declined|denied/i]]) {
      setLanguage(next);
      for (const name of ["read_file", "webfetch", "websearch", "bash"]) {
        const detail = toolDetail({ name, output: rejected({ allow: false }, "x"), summary: "", isError: false }).join("\n");
        assert.match(detail, expected);
      }
    }
  } finally {
    setLanguage("es");
  }
});
