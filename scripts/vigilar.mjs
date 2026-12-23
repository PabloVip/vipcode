#!/usr/bin/env node
// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Vigila los proveedores del catálogo: pide a cada uno su lista de modelos y, si se puede usar (con clave o sin ella),
// le hace a cada modelo una pregunta mínima con una herramienta, como las hace vipcode. Dice qué modelos del catálogo ya
// no existen o no contestan, para quitarlos o cambiarlos en src/catalog.ts antes de que les pase a los usuarios.
//
//   npm run vigilar                      compila y enseña el informe
//   node scripts/vigilar.mjs --github    además abre, actualiza o cierra el aviso en GitHub (lo hace la tarea diaria)
//   node scripts/vigilar.mjs --retirados modelos-retirados.json --ausentes modelos-ausentes.json
//                                        además escribe la lista de modelos retirados que descarga vipcode y la de los
//                                        que faltan hoy (la tarea diaria sube las dos a la release «vigilancia»; ver
//                                        src/remote-catalog.ts)
//   node scripts/vigilar.mjs --problemas modelos-con-problemas.json --banco banco.json
//                                        además escribe la lista de los que siguen existiendo pero fallan, que vipcode deja
//                                        detrás de los demás. Con un resultado reciente del banco de tareas, a los que
//                                        fallaban allí les pregunta con más cuidado
//
// Las claves salen del entorno (en GitHub, de los secretos del repositorio). Un proveedor sin clave solo se comprueba si
// funciona sin ella o si su lista de modelos es pública. Las claves nunca salen en el informe: el aviso es público.
import crypto from "node:crypto";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { failingModels } from "./modelos-que-fallan.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (file) => import(pathToFileURL(path.join(root, "dist", file)).href);
const { CATALOG } = await load("catalog.js");
const { parseModels } = await load("discovery.js");
const { redactSecrets } = await load("debug.js");
const { REPO_URL } = await load("meta.js");
const { validateRetired, applicableRetired, validateProblems, applicableProblems } = await load("remote-catalog.js");

// La herramienta de la pregunta: un modelo que no acepta herramientas no le sirve a vipcode
const PROBE_TOOL = {
  type: "function",
  function: {
    name: "leer_fichero",
    description: "Lee un fichero del proyecto",
    parameters: { type: "object", properties: { ruta: { type: "string" } }, required: ["ruta"] },
  },
};

export const LABEL = "vigilancia";
export const TITLE = "Vigilancia: hay modelos del catálogo que no funcionan";

// Lo que falla puede ser la cuenta de quien vigila (su clave, su saldo, su país), no el modelo: con clave, eso no se publica
const YOUR_ACCOUNT = /api[ _-]?key|credit|balance|billing|payment|quota|account|permission|region|location/i;
// Entre las dos preguntas a un modelo que falla: un fallo suelto no es un modelo roto
const CONFIRM_MS = 20000;
// Lo que vale un resultado del banco de tareas si hoy no se puede comprobar el modelo
const BENCH_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

function envNames(provider) {
  if (!provider.apiKeyEnv) {
    return [];
  }
  return Array.isArray(provider.apiKeyEnv) ? provider.apiKeyEnv : [provider.apiKeyEnv];
}

// Lo que no puede salir en el informe: las claves y las variables de la URL (por ejemplo el id de tu cuenta de Cloudflare)
function secretNames(provider) {
  return [...envNames(provider), ...(provider.requiredVars || [])];
}

// La clave (la primera variable que tenga valor; «no-key» si funciona sin ella) y la URL con sus variables puestas
export function credentialsFor(provider, env = process.env) {
  const name = envNames(provider).find((item) => env[item]);
  let key = name ? env[name] : null;
  if (!key && provider.noKey) {
    key = "no-key";
  }
  let missing = null;
  const baseURL = provider.baseURL.replace(/\$\{(\w+)\}/g, (_match, variable) => {
    if (!env[variable]) {
      missing = variable;
      return "";
    }
    return env[variable];
  });
  return { key, baseURL: missing ? null : baseURL.replace(/\/+$/, ""), missing, keyName: envNames(provider)[0] || null };
}

// Lo que se puede enseñar de un error: sin claves (ni las del entorno ni nada con pinta de clave), sin caracteres de
// control, corto y entre comillas de código (lo escribe el proveedor: en el aviso no puede convertirse en enlaces o
// imágenes)
export function redact(text, env = process.env) {
  let clean = String(text || "");
  for (const provider of CATALOG) {
    for (const name of secretNames(provider)) {
      if (env[name] && env[name].length >= 6) {
        clean = clean.split(env[name]).join("[clave]");
      }
    }
  }
  clean = redactSecrets(clean).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").replace(/`/g, "'").trim();
  return `\`${clean.length > 140 ? `${clean.slice(0, 139)}…` : clean}\``;
}

// El error que cuenta de verdad: las pasarelas (Kilo, OpenRouter) contestan «Provider returned error» y meten dentro el del
// proveedor de detrás, que es el que dice qué pasa
function innerError(text) {
  try {
    const raw = JSON.parse(text)?.error?.metadata?.raw;
    return typeof raw === "string" && raw.trim() !== "" ? raw : text;
  } catch {
    return text;
  }
}

// Qué ha pasado al preguntar a un modelo: «ok», «problema» (hay que mirarlo) o «pasajero» (límites, errores del servidor:
// no se avisa solo por eso). «broken»: el que falla es el modelo, no la clave ni el plan; si se confirma, se publica para
// que vipcode lo deje detrás
export function classifyProbe(status, text) {
  const lower = String(text || "").toLowerCase();
  if (status >= 200 && status < 300) {
    return { kind: "ok" };
  }
  if (status === 404 || /not found|does not exist|no longer available|decommissioned|deprecated|unknown model|invalid model|model_not_found/.test(lower)) {
    return { kind: "problema", detail: "no existe o ya no está disponible", broken: true };
  }
  if (status === 401) {
    return { kind: "problema", detail: "la clave no vale" };
  }
  if (status === 402 || status === 403) {
    return { kind: "problema", detail: "sin acceso (de pago o sin permiso)" };
  }
  if (status === 429) {
    if (/limit:\s*0\b|"limit":\s*0\b|not included|free tier|no free/.test(lower)) {
      return { kind: "problema", detail: "fuera del plan gratis" };
    }
    return { kind: "pasajero", detail: "límite de peticiones" };
  }
  // (NVIDIA llama «function» a cada modelo desplegado: «Function …: DEGRADED…» no habla de herramientas)
  if (status === 400 && /tool|function.?call|support.{0,20}function/.test(lower)) {
    return { kind: "problema", detail: "no acepta herramientas", broken: true };
  }
  if (status >= 500 || status === 408) {
    return { kind: "pasajero", detail: status === 503 ? "saturado (503)" : `error del servidor (${status})` };
  }
  return { kind: "problema", detail: `error ${status}`, broken: true };
}

function headersFor(provider, key) {
  const headers = { accept: "application/json", "content-type": "application/json", ...(provider.headers || {}) };
  if (key && key !== "no-key") {
    headers.authorization = `Bearer ${key}`;
  }
  return headers;
}

async function readBody(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

// Comprueba un proveedor: su lista de modelos y, si se puede usar, una pregunta a cada modelo del catálogo. suspects: los que
// fallaban casi siempre en el último banco de tareas («proveedor/modelo» → sus cuentas)
export async function checkProvider(provider, { env = process.env, fetchImpl = fetch, pauseMs = 1500, timeoutMs = 60000, confirmMs = CONFIRM_MS, suspects = new Map() } = {}) {
  const result = { name: provider.name, how: "", problems: [], warnings: [] };
  const { key, baseURL, missing, keyName } = credentialsFor(provider, env);
  if (!baseURL) {
    result.how = `sin comprobar: falta el secreto ${missing}`;
    return result;
  }
  const headers = headersFor(provider, key);

  // 1. La lista de modelos: los del catálogo que ya no están
  let listed = null;
  try {
    const response = await fetchImpl(`${baseURL}/models`, { headers, signal: AbortSignal.timeout(30000) });
    const text = await readBody(response);
    if (response.ok) {
      const json = JSON.parse(text);
      const items = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
      listed = new Set(items.map((item) => String(item?.id || item?.name || "").replace(/^models\//, "")));
      const useful = new Set(parseModels(json, provider).map((model) => model.id));
      for (const model of provider.models) {
        if (!listed.has(model.id)) {
          // «gone»: lo único que se publica como retirado (lo demás puede ser cosa de la clave o del momento)
          result.problems.push({ model: model.id, detail: "ya no está en su lista de modelos", gone: true });
        } else if (provider.freeOnly && !useful.has(model.id)) {
          result.problems.push({ model: model.id, detail: "ya no es gratis o no acepta herramientas" });
        }
      }
    } else if (key && key !== "no-key" && response.status === 401) {
      result.problems.push({ model: "(todos)", detail: `la clave del secreto ${keyName} no vale: ${redact(text, env)}` });
      result.how = "con clave";
      return result;
    }
  } catch (err) {
    result.warnings.push({ model: "(lista de modelos)", detail: `no se ha podido leer: ${redact(err.message, env)}` });
  }

  // 2. Una pregunta a cada modelo (uno detrás de otro: los límites suelen ser por minuto)
  if (!key) {
    result.how = listed ? `lista pública de modelos (con el secreto ${keyName}, también se le pregunta a cada uno)` : `sin comprobar: añade el secreto ${keyName}`;
    return result;
  }
  result.how = key === "no-key" ? "sin clave: lista de modelos y una pregunta a cada uno" : "con clave: lista de modelos y una pregunta a cada uno";
  const ask = async (model) => {
    const body = { model: model.id, messages: [{ role: "user", content: "Contesta solo «ok»." }], tools: [PROBE_TOOL], tool_choice: "auto" };
    if (model.reasoningEffort) {
      body.reasoning_effort = model.reasoningEffort;
    }
    try {
      const response = await fetchImpl(`${baseURL}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      const text = await readBody(response);
      const verdict = classifyProbe(response.status, text);
      if (verdict.kind !== "problema") {
        return verdict;
      }
      const broken = Boolean(verdict.broken) && (key === "no-key" || !YOUR_ACCOUNT.test(text));
      return { ...verdict, broken, detail: `${verdict.detail}: ${redact(innerError(text), env)}` };
    } catch (err) {
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
      return { kind: "pasajero", detail: timedOut ? `no ha contestado en ${Math.round(timeoutMs / 1000)} s` : `sin conexión: ${redact(err.message, env)}` };
    }
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const gone = new Set(result.problems.map((problem) => problem.model));
  for (const [index, model] of provider.models.entries()) {
    if (gone.has(model.id)) {
      continue;
    }
    if (index > 0 && pauseMs > 0) {
      await wait(pauseMs);
    }
    const suspect = suspects.get(`${provider.name}/${model.id}`);
    const answers = [await ask(model)];
    // Se le vuelve a preguntar si falla (por si ha sido un momento) y, si fallaba en el banco, también si contesta
    if (answers[0].broken || (suspect && answers[0].kind === "ok")) {
      await wait(confirmMs);
      answers.push(await ask(model));
    }
    const bad = answers.find((answer) => answer.kind !== "ok");
    const seen = suspect ? `en el banco de tareas del ${suspect.date} falló ${suspect.failed} de ${suspect.asked} veces` : "";
    if (!bad) {
      if (suspect) {
        result.warnings.push({ model: model.id, detail: `${seen}, pero ya contesta` });
      }
    } else if (suspect && (bad.broken || bad.kind === "pasajero")) {
      // Lo último que se sabe de él es que no funcionaba, y hoy no ha demostrado lo contrario
      result.problems.push({ model: model.id, detail: `${bad.detail} (${seen})`, broken: true });
    } else if (bad.broken && answers[1].kind === "ok") {
      result.warnings.push({ model: model.id, detail: `falla a veces: ${bad.detail}` });
    } else if (bad.kind === "problema") {
      result.problems.push({ model: model.id, detail: bad.detail, ...(bad.broken && answers[1].broken ? { broken: true } : {}) });
    } else {
      result.warnings.push({ model: model.id, detail: bad.detail });
    }
  }
  return result;
}

// La huella de lo que falla: si no cambia de un día a otro, el aviso se actualiza sin volver a notificar
export function fingerprint(results) {
  const keys = results.flatMap((result) => result.problems.map((problem) => `${result.name}/${problem.model}`)).sort();
  return keys.length === 0 ? "" : crypto.createHash("sha256").update(keys.join("\n")).digest("hex").slice(0, 16);
}

const cell = (text) => String(text).replace(/\|/g, "\\|");

export function renderReport(results, when = new Date()) {
  const problems = results.flatMap((result) => result.problems.map((problem) => ({ ...problem, provider: result.name })));
  const warnings = results.flatMap((result) => result.warnings.map((warning) => ({ ...warning, provider: result.name })));
  const lines = ["# Vigilancia de los proveedores de vipcode", "", `Comprobado el ${when.toISOString().slice(0, 16).replace("T", " a las ")} (UTC).`, ""];
  if (problems.length > 0) {
    lines.push(`## ✖ ${problems.length} ${problems.length === 1 ? "modelo del catálogo no funciona" : "modelos del catálogo no funcionan"}`, "");
    lines.push("| Proveedor | Modelo | Qué pasa |", "|---|---|---|");
    for (const problem of problems) {
      lines.push(`| ${cell(problem.provider)} | \`${cell(problem.model)}\` | ${cell(problem.detail)}${problem.broken ? " ⏳" : ""} |`);
    }
    if (problems.some((problem) => !problem.broken)) {
      lines.push("", "Hay que quitarlos o cambiarlos en `src/catalog.ts` (los proveedores que buscan sus modelos solos los quitan en el vipcode de cada usuario, pero hasta entonces se prueban).");
    }
    if (problems.some((problem) => problem.broken)) {
      lines.push("", "Los marcados con ⏳ siguen en la lista de su proveedor, pero fallan. Suele arreglarse en unos días: mientras, vipcode los deja detrás de los demás (`modelos-con-problemas.json`; si fallan todos los de un proveedor, no se publica ninguno). Quítalos del catálogo solo si no vuelven.");
    }
    lines.push("");
  } else {
    lines.push("## ✓ Todos los modelos del catálogo que se han podido comprobar funcionan", "");
  }
  if (warnings.length > 0) {
    lines.push("## Avisos que pueden ser pasajeros", "");
    for (const warning of warnings) {
      lines.push(`- ${warning.provider} · \`${warning.model}\`: ${warning.detail}`);
    }
    lines.push("");
  }
  lines.push("## Cómo se ha comprobado cada proveedor", "", "| Proveedor | Cómo |", "|---|---|");
  for (const result of results) {
    lines.push(`| ${cell(result.name)} | ${cell(result.how)} |`);
  }
  lines.push("", `<!-- huella: ${fingerprint(results)} -->`);
  return lines.join("\n");
}

// La lista de modelos retirados que descarga vipcode: solo los que ya no están en la lista de su proveedor (no los
// límites ni los errores, que pueden ser pasajeros, ni lo que depende de la clave). Si de un proveedor faltan todos, lo
// raro es su lista (vacía, con otro formato): no se retira ninguno. Un modelo solo se retira cuando ya faltaba en una
// vigilancia de un día anterior y sigue faltando hoy: un día en que un proveedor publique su lista a medias no deja a
// nadie sin esos modelos. Para eso se guarda aparte la lista de los que faltan (modelos-ausentes.json, que vipcode no
// descarga), con el día en que faltaron por primera vez. «desde» es ese día. Si la lista no la aceptaría vipcode (quitaría
// demasiados), se deja la anterior tal cual
export function buildRetired(results, previous = null, now = new Date(), absentBefore = null) {
  const today = now.toISOString().slice(0, 10);
  const before = new Map();
  const old = previous ? validateRetired(previous, now.getTime()) : { ok: false };
  if (old.ok) {
    for (const entry of old.list.retirados) {
      before.set(`${entry.proveedor}/${entry.modelo}`, entry.desde);
    }
  }
  // Los que faltaban en la vigilancia anterior, con el día en que empezaron a faltar
  const missing = new Map();
  if (absentBefore && absentBefore.formato === 1 && Array.isArray(absentBefore.ausentes)) {
    for (const entry of absentBefore.ausentes) {
      if (entry && typeof entry.proveedor === "string" && typeof entry.modelo === "string" && /^\d{4}-\d{2}-\d{2}$/.test(String(entry.desde))) {
        missing.set(`${entry.proveedor}/${entry.modelo}`, entry.desde);
      }
    }
  }
  const retirados = [];
  const ausentes = [];
  for (const result of results) {
    const provider = CATALOG.find((one) => one.name === result.name);
    const gone = result.problems.filter((problem) => problem.gone);
    if (!provider || gone.length === 0 || gone.length >= provider.models.length) {
      continue;
    }
    for (const problem of gone) {
      const key = `${result.name}/${problem.model}`;
      const since = before.get(key) || missing.get(key) || today;
      ausentes.push({ proveedor: result.name, modelo: problem.model, desde: since });
      if (before.has(key) || since < today) {
        retirados.push({ proveedor: result.name, modelo: problem.model, desde: since });
      }
    }
  }
  const generado = `${now.toISOString().slice(0, 19)}Z`;
  const absent = { formato: 1, generado, ausentes };
  const list = { formato: 1, generado, retirados };
  const check = validateRetired(list, now.getTime());
  const applied = check.ok ? applicableRetired(check.list) : check;
  if (!applied.ok) {
    return { list: old.ok ? old.list : { ...list, retirados: [] }, absent, warning: `no publico la lista nueva de modelos retirados: ${applied.reason}` };
  }
  return { list, absent, warning: null };
}

// La lista de los que siguen existiendo pero fallan, que vipcode deja detrás de los demás: solo los confirmados («broken»),
// no los límites, los saturados ni lo que depende de la clave. Se rehace entera cada día: el que vuelve a contestar sale de
// ella. Si fallan todos los de un proveedor, el que falla es el proveedor (y de eso ya se da cuenta vipcode): no se publica
// ninguno. «desde» es el primer día seguido que falla. Si vipcode no la aceptaría, va vacía
export function buildProblems(results, previous = null, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const old = previous ? validateProblems(previous, now.getTime()) : { ok: false };
  const before = new Map((old.ok ? old.list.conProblemas : []).map((entry) => [`${entry.proveedor}/${entry.modelo}`, entry.desde]));
  const conProblemas = [];
  for (const result of results) {
    const provider = CATALOG.find((one) => one.name === result.name);
    const broken = result.problems.filter((problem) => problem.broken);
    if (!provider || broken.length >= provider.models.length) {
      continue;
    }
    for (const { model } of broken) {
      conProblemas.push({ proveedor: result.name, modelo: model, desde: before.get(`${result.name}/${model}`) || today });
    }
  }
  const list = { formato: 1, generado: `${now.toISOString().slice(0, 19)}Z`, conProblemas };
  const check = validateProblems(list, now.getTime());
  const applied = check.ok ? applicableProblems(check.list) : check;
  if (!applied.ok) {
    return { list: { ...list, conProblemas: [] }, warning: `publico vacía la lista de modelos con problemas: ${applied.reason}` };
  }
  return { list, warning: null };
}

// Los que fallaban casi siempre en el último resultado del banco, si es reciente. previous: la lista de la vigilancia
// anterior; si es posterior al banco y no está en ella, es que desde entonces ya ha contestado, y lo del banco no cuenta
export function benchSuspects(result, previous = null, now = new Date()) {
  const at = Date.parse(result?.date);
  if (!Number.isFinite(at) || at > now.getTime() || now.getTime() - at > BENCH_MAX_AGE_MS) {
    return new Map();
  }
  const old = previous ? validateProblems(previous, now.getTime()) : { ok: false };
  const checked = old.ok && Date.parse(old.list.generado) > at;
  const failing = new Set(old.ok ? old.list.conProblemas.map((entry) => `${entry.proveedor}/${entry.modelo}`) : []);
  const date = new Date(at).toISOString().slice(0, 10);
  return new Map(
    failingModels(result)
      .filter(({ model }) => !checked || failing.has(model))
      .map(({ model, failed, asked }) => [model, { failed, asked, date }]),
  );
}

// El resultado del banco que se ha descargado, o null si no hay (la vigilancia no depende de él)
function readBench(file) {
  try {
    return file ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
}

// Un fichero publicado en la release «vigilancia» (la lista de retirados, para mantener «desde», o la de los que faltan);
// null si no hay o no se puede leer
async function published(name) {
  try {
    const response = await fetch(`${REPO_URL}/releases/download/vigilancia/${name}`, { signal: AbortSignal.timeout(15000) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

// --github: abre el aviso si algo falla, lo actualiza si sigue fallando (y lo comenta si ha cambiado lo que falla) y lo
// cierra cuando todo vuelve a funcionar. Con gh y el GH_TOKEN de la tarea
function gh(args, input) {
  const run = spawnSync("gh", args, { encoding: "utf8", input });
  if (run.status !== 0) {
    throw new Error(`gh ${args[0]} ${args[1] || ""}: ${(run.stderr || run.stdout || "").trim()}`);
  }
  return run.stdout;
}

function updateIssue(report, results) {
  const failing = results.some((result) => result.problems.length > 0);
  gh(["label", "create", LABEL, "--color", "FBCA04", "--description", "Aviso de la vigilancia diaria de los proveedores", "--force"]);
  const [open] = JSON.parse(gh(["issue", "list", "--label", LABEL, "--state", "open", "--limit", "1", "--json", "number,body"]) || "[]");
  if (failing && !open) {
    console.log(gh(["issue", "create", "--title", TITLE, "--label", LABEL, "--body-file", "-"], report).trim());
  } else if (failing) {
    const before = /<!-- huella: (\w*) -->/.exec(open.body || "")?.[1] || "";
    gh(["issue", "edit", String(open.number), "--body-file", "-"], report);
    if (before !== fingerprint(results)) {
      gh(["issue", "comment", String(open.number), "--body", "Ha cambiado lo que falla: el informe de arriba está actualizado."]);
    }
    console.log(`Aviso #${open.number} actualizado.`);
  } else if (open) {
    gh(["issue", "close", String(open.number), "--comment", "✓ Todo lo que se puede comprobar vuelve a funcionar."]);
    console.log(`Aviso #${open.number} cerrado.`);
  }
}

async function main() {
  // Todos a la vez (cada uno pregunta a sus modelos de uno en uno)
  const providers = CATALOG.filter((provider) => !provider.local);
  const valueOf = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined);
  const problemsBefore = valueOf("--problemas") ? await published("modelos-con-problemas.json") : null;
  const suspects = benchSuspects(readBench(valueOf("--banco")), problemsBefore);
  const results = await Promise.all(providers.map((provider) => checkProvider(provider, { suspects })));
  const report = renderReport(results);
  console.log(report);
  const retiredAt = process.argv.indexOf("--retirados");
  if (retiredAt > 0 && process.argv[retiredAt + 1]) {
    const { list, absent, warning } = buildRetired(results, await published("modelos-retirados.json"), new Date(), await published("modelos-ausentes.json"));
    if (warning) {
      console.log(`\n⚠ ${warning}`);
    }
    fs.writeFileSync(process.argv[retiredAt + 1], `${JSON.stringify(list, null, 2)}\n`);
    console.log(`\nModelos retirados: ${list.retirados.length} (en ${process.argv[retiredAt + 1]}).`);
    const absentAt = process.argv.indexOf("--ausentes");
    if (absentAt > 0 && process.argv[absentAt + 1]) {
      fs.writeFileSync(process.argv[absentAt + 1], `${JSON.stringify(absent, null, 2)}\n`);
      console.log(`Modelos que faltan hoy: ${absent.ausentes.length} (en ${process.argv[absentAt + 1]}); se retiran si siguen faltando otro día.`);
    }
  }
  const problemsFile = valueOf("--problemas");
  if (problemsFile) {
    const { list, warning } = buildProblems(results, problemsBefore);
    if (warning) {
      console.log(`\n⚠ ${warning}`);
    }
    fs.writeFileSync(problemsFile, `${JSON.stringify(list, null, 2)}\n`);
    console.log(`\nModelos que fallan y van detrás de los demás: ${list.conProblemas.length} (en ${problemsFile}).`);
  }
  if (process.argv.includes("--github")) {
    updateIssue(report, results);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
