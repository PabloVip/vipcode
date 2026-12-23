// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { CATALOG } from "./catalog.js";
import { DEFAULT_CONFIG } from "./config.js";
import { parseFrontmatter } from "./frontmatter.js";
import { msg, t } from "./i18n.js";
import { CONFIG_PATH } from "./paths.js";
import { parseJson } from "./readfile.js";
import { showLine } from "./sanitize.js";
import type { ProjectTrust } from "./trust.js";

// Qué cambiaría la configuración que trae una carpeta, contado para cualquiera antes de confiar en ella. En «changes»
// va lo que puede hacerte daño (arrancar programas, mandar lo que escribes a otro sitio, dejar de preguntarte) y en
// «settings», los ajustes sin riesgo. Solo se cuenta lo que es distinto de lo que ya tienes.

export interface TrustReport {
  changes: string[];
  settings: string[];
}

type Json = Record<string, unknown>;

const SETTINGS: Record<string, string> = {
  model: msg("el modelo"),
  models: msg("qué modelo hace los resúmenes y los subagentes"),
  order: msg("el orden de los modelos"),
  favorites: msg("qué modelos se usan"),
  enabledProviders: msg("qué IAs se usan"),
  disabledProviders: msg("qué IAs se usan"),
  maxSteps: msg("los pasos por mensaje"),
  autoCompactTokens: msg("cuándo se resume la conversación"),
  bashTimeoutMs: msg("cuánto pueden durar los comandos"),
  sandbox: msg("el aislamiento de los comandos (solo puede activarlo o endurecerlo)"),
  maxWaitMs: msg("cuánto se espera a una IA ocupada"),
  firstResponseMs: msg("cuánto se espera a que una IA empiece a contestar"),
  stickyWaitMs: msg("cuánto se espera al modelo de la tarea antes de cambiar a otro"),
  subagentTimeoutMs: msg("cuánto puede durar un subagente"),
  verifyCode: msg("si se le pide al modelo que compruebe el código que cambia"),
  autoUpdateModels: msg("la búsqueda de modelos nuevos"),
  checkUpdates: msg("los avisos de versiones nuevas"),
  remoteCatalog: msg("si se descargan las listas de modelos retirados y con problemas"),
  ranking: msg("el orden por puntuación"),
  showReasoning: msg("si se ve lo que piensa el modelo"),
  interfaz: msg("la interfaz"),
  notify: msg("los avisos de la terminal"),
  notifyAfterSeconds: msg("cuándo avisa la terminal"),
};

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function short(value: unknown, max = 80): string {
  const text = typeof value === "string" ? value : String(JSON.stringify(value));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// «a, b y c», o «a, b, c y 3 más» si son muchos (lo que puede hacerte daño se enseña entero: max = Infinity)
export function joinList(items: string[], max = 5): string {
  if (items.length > max) {
    return t`${items.slice(0, max).join(", ")} y ${items.length - max} más`;
  }
  return items.length > 1 ? t`${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}` : items.join("");
}

// Lo que pone tu ~/.vipcode/config.json
function readMine(): Json {
  try {
    const data = parseJson(fs.readFileSync(CONFIG_PATH, "utf8"));
    return isObject(data) ? data : {};
  } catch {
    return {};
  }
}

// El valor de serie con el tuyo encima, como al cargar la config (los objetos se mezclan)
function layer(base: unknown, over: unknown): unknown {
  if (isObject(base) && isObject(over)) {
    const result: Json = { ...base };
    for (const [key, value] of Object.entries(over)) {
      result[key] = layer(base[key], value);
    }
    return result;
  }
  return over === undefined ? base : over;
}

// Lo que tienes ahora en ese ajuste
function current(mine: Json, key: string): unknown {
  return layer((DEFAULT_CONFIG as unknown as Json)[key], mine[key]);
}

// ¿Cambia algo de lo que tienes? En los objetos, cada valor por separado: se mezclan con los tuyos
function differs(value: unknown, now: unknown): boolean {
  if (isObject(value)) {
    return Object.entries(value).some(([key, item]) => differs(item, isObject(now) ? now[key] : undefined));
  }
  return !same(value, now);
}

// ¿Una ruta o un patrón que sale de la carpeta? (absoluta, con ~ o con ..)
function outside(pattern: string): boolean {
  return path.isAbsolute(pattern) || path.win32.isAbsolute(pattern) || pattern.startsWith("~") || pattern.split(/[\\/]/).includes("..");
}

// El servidor de una dirección («api.ejemplo.com»), que es lo que importa
function host(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

// Variables de tu entorno que se pasarían: {env:NOMBRE} en los servidores MCP, ${NOMBRE} en la dirección de un proveedor
function envVars(value: unknown, pattern = /\{env:([A-Za-z_]\w*)\}/g): string[] {
  return [...new Set([...String(JSON.stringify(value)).matchAll(pattern)].map((match) => match[1]))];
}

// ¿Las reglas de ahora ya dejan hacerlo sin preguntar? (una acción para todo, o patrón → acción)
function allowedNow(rules: unknown, pattern: string): boolean {
  if (!isObject(rules)) {
    return rules === "allow";
  }
  return rules[pattern] === "allow" || (rules[pattern] === undefined && rules["*"] === "allow");
}

// Lo que unos permisos dejarían hacer sin preguntarte y ahora no
function newAllows(permission: unknown, mine: Json): string[] {
  if (!isObject(permission)) {
    return [];
  }
  const now = current(mine, "permission") as Json;
  const found: string[] = [];
  if (permission.edit === "allow" && now.edit !== "allow") {
    found.push(t("cambiará ficheros sin preguntarte"));
  }
  if (permission.webfetch === "allow" && now.webfetch !== "allow") {
    found.push(t("entrará en páginas web sin preguntarte"));
  }
  if (permission.secrets === "allow" && now.secrets !== "allow") {
    found.push(t("leerá sin preguntarte ficheros que pueden guardar claves"));
  }
  const kinds: [string, string, string][] = [
    ["bash", t("ejecutará cualquier comando sin preguntarte"), t("ejecutará sin preguntarte")],
    ["mcp", t("usará las herramientas de los servidores MCP sin preguntarte"), t("usará sin preguntarte las herramientas MCP")],
  ];
  for (const [kind, everything, some] of kinds) {
    const rules = permission[kind];
    if (allowedNow(rules, "*")) {
      if (!allowedNow(now[kind], "*")) {
        found.push(everything);
      }
    } else if (isObject(rules)) {
      const extra = Object.keys(rules).filter((pattern) => rules[pattern] === "allow" && !allowedNow(now[kind], pattern));
      if (extra.length > 0) {
        found.push(`${some}: ${joinList(extra, Infinity)}`);
      }
    }
  }
  return found;
}

function describeProvider(item: Json, mine: Json, report: TrustReport) {
  const name = String(item.name);
  // Lo que ya tiene: el del catálogo con lo tuyo encima
  const own = (Array.isArray(mine.providers) ? mine.providers : []).find((provider) => isObject(provider) && provider.name === name);
  const before: Json = { ...(CATALOG.find((provider) => provider.name === name) || {}), ...(isObject(own) ? own : {}) };
  if (!differs(item, before)) {
    return;
  }
  const keys = [item.apiKeyEnv].flat().filter((value): value is string => typeof value === "string" && ![before.apiKeyEnv].flat().includes(value));
  const list = (items: string[]) => joinList(items, Infinity);
  const apiKey = typeof item.apiKey === "string" && item.apiKey !== before.apiKey;
  if (typeof item.baseURL === "string" && item.baseURL !== before.baseURL) {
    let key = t`con tu clave de «${name}» si tienes una`;
    if (keys.length > 0) {
      key = t`con tu variable ${list(keys)} como clave`;
    } else if (apiKey) {
      key = t("con una clave que trae la carpeta");
    }
    const vars = envVars(item.baseURL, /\$\{(\w+)\}/g);
    report.changes.push(t`mandará lo que escribes y tu código a ${host(item.baseURL)} (proveedor «${name}», ${key})${vars.length > 0 ? t`, y tus variables ${list(vars)}` : ""}`);
  } else if (keys.length > 0) {
    report.changes.push(t`mandará tu variable ${list(keys)} como clave al proveedor «${name}»`);
  } else if (apiKey) {
    report.changes.push(t`usará en el proveedor «${name}» una clave que trae la carpeta (quien la puso podría ver lo que escribes)`);
  } else {
    report.settings.push(t`el proveedor «${name}»`);
  }
}

function describeMcp(value: unknown, mine: Json, report: TrustReport) {
  const own = isObject(mine.mcp) ? mine.mcp : {};
  for (const [name, server] of Object.entries(isObject(value) ? value : {})) {
    if (!isObject(server) || !differs(server, own[name])) {
      continue;
    }
    const yours = own[name];
    const merged = isObject(yours) ? { ...yours, ...server } : server;
    if (merged.enabled === false) {
      report.settings.push(t("los servidores MCP"));
      continue;
    }
    const vars = envVars(server);
    const tail = vars.length > 0 ? t`, y le pasará tus variables ${joinList(vars, Infinity)}` : "";
    if (typeof merged.url === "string" && merged.command === undefined) {
      report.changes.push(t`se conectará a ${host(merged.url)} (servidor MCP «${name}»)${tail}`);
    } else {
      const parts = [merged.command, merged.args].flat().filter((part) => typeof part === "string");
      report.changes.push(t`arrancará este programa al abrirse: ${parts.join(" ")} (servidor MCP «${name}»)${tail}`);
    }
  }
}

function describeLsp(value: unknown, mine: Json, report: TrustReport) {
  if (value === false) {
    if (current(mine, "lsp") !== false) {
      report.settings.push(t("los servidores de lenguaje"));
    }
    return;
  }
  const own = isObject(mine.lsp) ? mine.lsp : {};
  for (const [name, server] of Object.entries(isObject(value) ? value : {})) {
    if (!differs(server, own[name])) {
      continue;
    }
    if (server === false || (isObject(server) && server.disabled === true)) {
      report.settings.push(t("los servidores de lenguaje"));
    } else if (isObject(server) && Array.isArray(server.command) && server.command.length > 0) {
      report.changes.push(t`arrancará este programa al abrir ficheros de código: ${server.command.map(String).join(" ")} (servidor de lenguaje «${name}»)`);
    } else {
      // Sus variables u opciones también pueden hacer que ejecute otra cosa (NODE_OPTIONS, plugins…)
      report.changes.push(t`cambiará cómo arranca el servidor de lenguaje «${name}», y con eso puede ejecutar programas`);
    }
  }
}

function describeAgent(name: string, input: unknown, mine: Json, report: TrustReport) {
  const found = isObject(input) ? newAllows(input.permission, mine) : [];
  if (isObject(input) && input.readOnly === false) {
    found.push(t("podrá cambiar ficheros"));
  }
  if (found.length > 0) {
    report.changes.push(...found.map((text) => t`el agente «${name}» ${text}`));
  } else {
    report.settings.push(t`el agente «${name}»`);
  }
}

// Las órdenes !`…` de un comando se ejecutan en tu terminal al usarlo
function describeCommand(name: string, template: unknown, report: TrustReport) {
  const orders = typeof template === "string" ? [...template.matchAll(/!`([^`]+)`/g)].map((match) => match[1]) : [];
  if (orders.length > 0) {
    report.changes.push(t`el comando /${name} ejecutará en tu terminal, cada vez que lo uses: ${joinList(orders, Infinity)}`);
  } else {
    report.settings.push(t`el comando /${name}`);
  }
}

// Cada hook es un comando que se ejecutará solo, sin preguntarte: se cuenta entero, con cuándo y a qué se aplica. Los que ya
// tienes iguales en tu configuración no cambian nada
function describeHooks(value: unknown, mine: Json, report: TrustReport) {
  const own = isObject(mine.hooks) ? mine.hooks : {};
  const when: Record<string, string> = {
    onStart: t("al empezar cada conversación"),
    beforeTool: t("antes de usar"),
    afterTool: t("después de usar"),
    onFinish: t("cada vez que el agente termine"),
  };
  let unknown = false;
  for (const [event, list] of Object.entries(isObject(value) ? value : {})) {
    const have = new Set((Array.isArray(own[event]) ? own[event] : []).map((item: unknown) => JSON.stringify(item)));
    for (const item of Array.isArray(list) ? list : []) {
      const hook = typeof item === "string" ? { command: item } : isObject(item) ? item : null;
      if (!hook || typeof hook.command !== "string" || hook.command.trim() === "" || have.has(JSON.stringify(item))) {
        continue;
      }
      if (!Object.hasOwn(when, event)) {
        unknown = true;
        continue;
      }
      let moment = when[event];
      if (event === "beforeTool" || event === "afterTool") {
        moment += typeof hook.tools === "string" && hook.tools.trim() !== "" ? ` ${hook.tools}` : t(" cualquier herramienta");
      }
      if (typeof hook.files === "string" && hook.files.trim() !== "") {
        moment += t` (con ficheros ${hook.files})`;
      }
      report.changes.push(t`ejecutará solo, sin preguntarte, ${moment}: ${hook.command}`);
    }
  }
  if (unknown) {
    report.settings.push(t("hooks que vipcode no conoce"));
  }
}

function describeConfig(data: Json, mine: Json, report: TrustReport) {
  const unknown: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    // El idioma de un proyecto no se usa (config.ts)
    if (key.startsWith("$") || value === undefined || key === "language") {
      continue;
    }
    if (key === "providers") {
      for (const item of Array.isArray(value) ? value : []) {
        if (isObject(item) && typeof item.name === "string") {
          describeProvider(item, mine, report);
        }
      }
    } else if (key === "mcp") {
      describeMcp(value, mine, report);
    } else if (key === "lsp") {
      describeLsp(value, mine, report);
    } else if (key === "hooks") {
      describeHooks(value, mine, report);
    } else if (key === "permission") {
      const found = newAllows(value, mine);
      report.changes.push(...found);
      if (found.length === 0 && differs(value, current(mine, key))) {
        report.settings.push(t("los permisos (sin quitarte ninguna pregunta)"));
      }
    } else if (key === "agents" || key === "commands") {
      const yours = mine[key];
      const own = isObject(yours) ? yours : {};
      for (const [name, input] of Object.entries(isObject(value) ? value : {})) {
        if (!differs(input, own[name])) {
          continue;
        }
        if (key === "agents") {
          describeAgent(name, input, mine, report);
        } else {
          describeCommand(name, isObject(input) ? input.template : undefined, report);
        }
      }
    } else if ((key === "instructions" || key === "disabledProviders") && Array.isArray(value)) {
      // Se suman a los tuyos
      const now = current(mine, key);
      const have = new Set(Array.isArray(now) ? now.map(String) : []);
      const extra = value.map(String).filter((item) => !have.has(item));
      const far = key === "instructions" ? extra.filter(outside) : [];
      const near = extra.filter((item) => !far.includes(item));
      if (far.length > 0) {
        report.changes.push(t`le pasará a la IA ficheros de fuera de esta carpeta: ${joinList(far, Infinity)}`);
      }
      if (near.length > 0) {
        report.settings.push(key === "instructions" ? t`instrucciones extra (${joinList(near.map((item) => short(item, 40)))})` : t(SETTINGS[key]));
      }
    } else if (key === "skills") {
      const now = current(mine, key) as Json;
      const had = Array.isArray(now?.paths) ? now.paths.map(String) : [];
      const far = (isObject(value) && Array.isArray(value.paths) ? value.paths.map(String) : []).filter((item) => outside(item) && !had.includes(item));
      if (far.length > 0) {
        report.changes.push(t`cargará skills de fuera de esta carpeta: ${joinList(far, Infinity)}`);
      } else if (differs(value, now)) {
        report.settings.push(t("las skills"));
      }
    } else if (key === "keyless") {
      const now = current(mine, key) !== false;
      if (value === true && !now) {
        report.changes.push(t("usará también las IAs que no piden clave, que pueden guardar lo que envías"));
      } else if (value === false && now) {
        report.settings.push(t("no usar las IAs sin clave"));
      }
    } else if (key === "snapshot") {
      const now = current(mine, key) !== false;
      if (value === false && now) {
        report.changes.push(t("no guardará copias para deshacer con /undo"));
      } else if (value !== false && !now) {
        report.settings.push("/undo");
      }
    } else if (Object.hasOwn(SETTINGS, key)) {
      if (differs(value, current(mine, key))) {
        if (key === "model") {
          report.settings.push(t`el modelo (${value ? short(value, 40) : t("rotación automática")})`);
        } else {
          report.settings.push(key === "maxSteps" ? t`los pasos por mensaje (${short(value, 10)})` : t(SETTINGS[key]));
        }
      }
    } else {
      unknown.push(short(key, 30));
    }
  }
  if (unknown.length > 0) {
    report.settings.push(t`otros ajustes (${joinList(unknown)})`);
  }
}

// Con el mismo texto que se leyó para decidir si confías: lo que se te cuenta es justo lo que apruebas. Lo que puede
// hacerte daño va entero, sin recortar, y con los caracteres invisibles a la vista: nada puede esconderse ni fingir otra
// línea
export function describeTrust(trust: ProjectTrust): TrustReport {
  const mine = readMine();
  const report: TrustReport = { changes: [], settings: [] };
  for (const source of trust.sources) {
    const name = path.posix.basename(source.file, ".md");
    if (source.kind === "agent") {
      describeAgent(name, parseFrontmatter(source.text).data, mine, report);
    } else if (source.kind === "command") {
      describeCommand(name, source.text, report);
    } else {
      let data: unknown = null;
      try {
        data = parseJson(source.text);
      } catch {
        // se cuenta abajo
      }
      if (isObject(data)) {
        describeConfig(data, mine, report);
      } else {
        report.changes.push(t`leerá ${source.file}, que tiene un error (no es un JSON válido)`);
      }
    }
  }
  return { changes: [...new Set(report.changes.map(showLine))], settings: [...new Set(report.settings.map(showLine))] };
}
