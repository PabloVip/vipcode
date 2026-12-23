// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { capValue, stricterCap } from "./cost.js";
import { t } from "./i18n.js";
import { retiredInterface } from "./interfaces.js";
import { CONFIG_PATH, HOME_DIR, ensureHomeDir, isDataDir, writeFileAtomic } from "./paths.js";
import { type SandboxConfig, stricterSandbox } from "./sandbox-config.js";
import { parseJson, readRegular } from "./readfile.js";
import { projectTrust } from "./trust.js";

export { CONFIG_PATH, HOME_DIR, SESSIONS_DIR, STATE_PATH } from "./paths.js";

// Un modelo concreto dentro de un proveedor
export interface ModelConfig {
  id: string;
  // Nombre bonito para mostrar (opcional)
  name?: string;
  // Tokens máximos que aceptamos enviar a este modelo (contexto real o límite del plan gratuito)
  context: number;
  // Acepta imágenes
  vision?: boolean;
  // false si no sabe usar herramientas (solo se usa para resúmenes)
  tools?: boolean;
  // Cuánto piensa antes de contestar (reasoning_effort), en los modelos que lo admiten: menos es empezar antes. Los dos
  // últimos, solo en algunos (Claude)
  reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  disabled?: boolean;
  // Precio en dólares (USD) por millón de tokens, para los modelos de pago (los Claude de Anthropic ya lo traen)
  price?: ModelPrice;
}

// Dólares por millón de tokens: entrada, salida y, si se quiere, escritura en la caché (5 minutos y 1 hora) y lectura
export interface ModelPrice {
  input: number;
  output: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  cacheRead?: number;
}

// Un proveedor compatible con la API de OpenAI
export interface ProviderConfig {
  name: string;
  // Nombre para mostrar
  label?: string;
  // Puede llevar variables, por ejemplo ${CLOUDFLARE_ACCOUNT_ID}
  baseURL: string;
  // Variable(s) de entorno donde está la clave (por ejemplo GROQ_API_KEY)
  apiKeyEnv?: string | string[];
  // Alternativa: la clave escrita directamente en el config
  apiKey?: string;
  // Variables extra que necesita la URL
  requiredVars?: string[];
  // Proveedores que funcionan sin clave (anónimos de internet o locales); si tienes clave, se usa
  noKey?: boolean;
  // Servidor en tu ordenador (Ollama, LM Studio…): se detecta solo al arrancar
  local?: boolean;
  enabled?: boolean;
  headers?: Record<string, string>;
  models: ModelConfig[];
  // En tu config: true para usar solo tus modelos y no los del catálogo
  replaceModels?: boolean;
  // Dónde conseguir la clave
  signup?: string;
  // Inicio de sesión en el navegador que crea la clave sola (solo donde el proveedor lo permite oficialmente)
  login?: "openrouter";
  // Resumen del plan gratuito
  freeInfo?: string;
  // Cómo descubrir modelos nuevos: endpoint /models normal, o el formato de OpenRouter/Kilo/LLM7
  discover?: "openai" | "openrouter" | "kilo" | "llm7";
  // Al descubrir, quedarse solo con los modelos gratis
  freeOnly?: boolean;
  // Al descubrir, quitar los modelos del catálogo que ya no existen
  pruneMissing?: boolean;
  // Expresión regular: solo se descubren los modelos cuyo id encaja
  modelFilter?: string;
  // Contexto para modelos descubiertos que no dicen el suyo
  defaultContext?: number;
  // Contexto máximo real del plan gratis (por ejemplo, Groq limita los tokens por minuto)
  contextCap?: number;
  // Lo que se espera como mínimo a que empiece a contestar, si suele tardar más que el resto (Gemini piensa antes de
  // contestar sin mandar nada mientras)
  firstResponseMs?: number;
  // "provider" si el límite es de toda la cuenta y no de cada modelo
  limitScope?: "model" | "provider";
  // Límites conocidos del plan gratis, para calcular en /limites cuánto te queda (por modelo o por proveedor, según
  // limitScope). keyless: solo cuando se usa sin clave
  freeLimits?: { perDay?: number; perHour?: number; keyless?: boolean };
  // De qué periodo hablan las cabeceras x-ratelimit-*-requests y -tokens (Groq: peticiones al día, tokens por minuto)
  rateHeaders?: { requests?: "day" | "minute"; tokens?: "day" | "minute" };
  // false si el proveedor no acepta stream_options (se aprende solo si falla)
  streamUsage?: boolean;
  // "anthropic" para la API propia de Anthropic (Claude); si no, la compatible con OpenAI
  api?: "openai" | "anthropic";
  // De pago, sin plan gratis: solo se usa si pones tu clave
  paid?: boolean;
  // Lo pone vipcode: proveedor añadido por ti (no viene en el catálogo); va el primero en la rotación
  custom?: boolean;
}

// Cómo se ordenan los modelos: por su puntuación en LLM Stats (https://llm-stats.com)
export interface RankingConfig {
  enabled: boolean;
  // "coding" = programación, agentes y herramientas; "general" = índice general de LLM Stats
  metric: "coding" | "general";
  // true: los anónimos (sin clave) van detrás de los que tienen clave aunque tengan mejor nota
  anonymousLast: boolean;
}

export interface SkillsConfig {
  enabled: boolean;
  // Carpetas extra con skills (cada skill es una subcarpeta con su SKILL.md)
  paths: string[];
  // Nombres de skills que no se cargan
  disabled: string[];
  // Leer también las de Claude Code, opencode y .agents (~/.claude/skills, .opencode/skill…)
  external: boolean;
}

export type PermissionAction = "allow" | "ask" | "deny";

// Qué hacer antes de cada acción con riesgo; bash y mcp admiten patrones con *
export interface PermissionConfig {
  edit?: PermissionAction;
  bash?: PermissionAction | Record<string, PermissionAction>;
  webfetch?: PermissionAction;
  mcp?: PermissionAction | Record<string, PermissionAction>;
  // Leer ficheros que suelen guardar claves (.env, .ssh, *.pem…): se pregunta siempre, también con «sí a todo», salvo que digas otra cosa
  secrets?: PermissionAction;
}

export interface McpServerConfig {
  // local = programa que se lanza aquí; remote = servidor por HTTP
  type?: "local" | "remote";
  command?: string | string[];
  args?: string[];
  environment?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  // Para los servidores remotos que piden iniciar sesión (/mcp login): false para no usarlo nunca, o tu aplicación en ese
  // servicio si no deja registrarse solo
  oauth?: false | { clientId?: string; clientSecret?: string; scope?: string; callbackPort?: number };
  enabled?: boolean;
  timeoutMs?: number;
}

export interface LspServerConfig {
  command: string[];
  extensions: string[];
  env?: Record<string, string>;
  initialization?: Record<string, unknown>;
  disabled?: boolean;
}

// Agente definido en el config (los .md de agents/ usan los mismos campos)
export interface AgentInput {
  description?: string;
  mode?: "primary" | "subagent" | "all";
  prompt?: string;
  model?: string;
  temperature?: number;
  tools?: Record<string, boolean>;
  permission?: PermissionConfig;
  maxSteps?: number;
  color?: string;
  readOnly?: boolean;
  disable?: boolean;
}

export interface CommandInput {
  template: string;
  description?: string;
  agent?: string;
  model?: string;
  // true para ejecutarlo como subagente y no ensuciar la conversación
  subtask?: boolean;
}

// Hooks: comandos tuyos que vipcode ejecuta solo en ciertos momentos (dar formato tras cada cambio, pasar las pruebas al
// terminar…). Vale también el comando a secas, como texto
export interface HookConfig {
  command: string;
  // Herramientas a las que se aplica (beforeTool y afterTool), con * y | («edit_file|write_file»); sin poner, todas
  tools?: string;
  // Ficheros a los que se aplica, con * y | («*.ts|*.tsx»); en onFinish, los que ha cambiado en esa tarea
  files?: string;
  // Lo que puede tardar como mucho (por defecto 60 s)
  timeoutMs?: number;
}

export type HookEvent = "onStart" | "beforeTool" | "afterTool" | "onFinish";

export type HooksConfig = Partial<Record<HookEvent, (HookConfig | string)[]>>;

export interface Config {
  // Proveedores propios o cambios sobre los del catálogo (se mezclan por nombre)
  providers: ProviderConfig[];
  disabledProviders: string[];
  // Si no está vacío, solo se usan estos proveedores
  enabledProviders: string[];
  // Prioridad: patrones de "proveedor/modelo" que van primero, por ejemplo ["groq/*", "gemini/*"]
  order: string[];
  // Si hay alguno, solo se usan estos modelos (admite comodines y nombres de proveedor). Si se agotan, vipcode para y avisa
  favorites: string[];
  // Modelo preferido ("" = rotación automática)
  model: string;
  // Modelo (o patrón) para los resúmenes de la conversación y para los subagentes ("" o sin poner = rotación, que deja los
  // mejores para el trabajo principal). Se usa aunque no esté entre tus favoritos; si está agotado, sigue la rotación
  models: { summary?: string; subagent?: string };
  // Los trabajos de «models» que ha fijado la configuración del proyecto y no la tuya (lo calcula loadConfig): esos no
  // pueden saltarse tus favoritos ni el modelo que fijes con /model
  projectModels?: string[];
  // Máximo de pasos (llamadas al modelo) por cada mensaje tuyo
  maxSteps: number;
  // A partir de estos tokens estimados se resume la conversación automáticamente
  autoCompactTokens: number;
  bashTimeoutMs: number;
  // Si un proveedor está enfriándose menos de esto, esperamos en vez de fallar
  maxWaitMs: number;
  // Lo que se espera a que una IA empiece a contestar antes de probar otra (con conversaciones largas, algo más)
  firstResponseMs: number;
  // Si el modelo que llevaba la tarea se queda sin cupo menos de esto, se le espera en vez de pasarle la tarea a otro (0 = no
  // esperar nunca). No tiene que ver con los modelos lentos: lo que se les espera lo dice firstResponseMs
  stickyWaitMs: number;
  // Lo que puede durar un subagente antes de pararlo
  subagentTimeoutMs: number;
  // Si cambia código y termina sin ejecutar nada, se le pide que lo compruebe o que diga que no lo ha hecho
  verifyCode: boolean;
  permission: PermissionConfig;
  // Ejecutar aislados los comandos del agente: escriben solo en el proyecto y en temporales y no leen tus secretos (sandbox.ts)
  sandbox: SandboxConfig;
  mcp: Record<string, McpServerConfig>;
  lsp: Record<string, LspServerConfig | false> | false;
  agents: Record<string, AgentInput>;
  commands: Record<string, CommandInput>;
  // Ficheros de instrucciones extra (rutas o patrones relativos al proyecto)
  instructions: string[];
  // Instantáneas con git para /undo y /redo
  snapshot: boolean;
  // Buscar modelos gratis nuevos una vez al día
  autoUpdateModels: boolean;
  // Mirar cada hora en npm y GitHub si hay una versión nueva de vipcode
  checkUpdates: boolean;
  // Descargar una vez al día las listas de modelos del catálogo que ya no existen, para saltárselos, y de los que fallan
  // estos días, para dejarlos detrás
  remoteCatalog: boolean;
  // Usar los proveedores gratuitos que no piden clave (Kilo, OVHcloud, LLM7, Pollinations); pueden guardar lo que envías
  keyless: boolean;
  // Ordenar los modelos de mejor a peor según LLM Stats
  ranking: RankingConfig;
  // Skills: instrucciones y recursos que el agente carga cuando la tarea encaja
  skills: SkillsConfig;
  // Mostrar el razonamiento de los modelos que lo envían
  showReasoning: boolean;
  // La interfaz elegida con /interfaz: completa, compacta, zen o criaturas ("" es la de serie, la completa)
  interfaz: string;
  // El idioma de vipcode: "auto" (el del sistema), "es" o "en". Se cambia con /idioma; un proyecto no puede cambiarlo
  language: string;
  // Avisar cuando termina una tarea larga o te espera una pregunta: "auto" (notificación de la terminal o pitido), "bell"
  // (solo el pitido) u "off"
  notify: string;
  // Lo que tiene que durar la tarea, sin que toques la terminal, para avisar (segundos)
  notifyAfterSeconds: number;
  // Comandos que se ejecutan solos: al empezar, antes o después de cada herramienta y al terminar
  hooks: HooksConfig;
  // Tope de gasto en los modelos de pago, en dólares (USD): en cada sesión (desde que abres vipcode) y en el día. Al
  // llegar, no se usan más los de pago. 0 = sin tope
  maxCost: number;
  maxCostPerDay: number;
}

export const DEFAULT_PERMISSION: PermissionConfig = {
  edit: "ask",
  bash: {
    "*": "ask",
    // Palabra completa: «git diff*» encajaba también con «git difftool», que ejecuta programas
    "git status": "allow",
    "git status *": "allow",
    "git diff": "allow",
    "git diff *": "allow",
    "git log": "allow",
    "git log *": "allow",
    "git show": "allow",
    "git show *": "allow",
    ls: "allow",
    "ls *": "allow",
    pwd: "allow",
  },
  webfetch: "ask",
  mcp: "ask",
};

export const DEFAULT_CONFIG: Config = {
  providers: [],
  disabledProviders: [],
  enabledProviders: [],
  order: [],
  favorites: [],
  model: "",
  models: {},
  maxSteps: 50,
  autoCompactTokens: 90000,
  bashTimeoutMs: 120000,
  maxWaitMs: 90000,
  firstResponseMs: 40000,
  stickyWaitMs: 30000,
  subagentTimeoutMs: 900000,
  verifyCode: true,
  permission: DEFAULT_PERMISSION,
  sandbox: false,
  mcp: {},
  lsp: {},
  agents: {},
  commands: {},
  instructions: [],
  snapshot: true,
  autoUpdateModels: true,
  checkUpdates: true,
  remoteCatalog: true,
  keyless: true,
  ranking: { enabled: true, metric: "coding", anonymousLast: false },
  skills: { enabled: true, paths: [], disabled: [], external: true },
  showReasoning: true,
  interfaz: "",
  language: "auto",
  notify: "auto",
  notifyAfterSeconds: 30,
  hooks: {},
  maxCost: 0,
  maxCostPerDay: 0,
};

// Proveedor de internet que se puede usar sin clave (los locales no cuentan)
export function isAnonymous(provider: ProviderConfig): boolean {
  return Boolean(provider.noKey && !provider.local);
}

// Lo que se escribe la primera vez en ~/.vipcode/config.json para que sea fácil de editar
const TEMPLATE = {
  model: "",
  order: [],
  favorites: [],
  disabledProviders: [],
  providers: [],
  permission: DEFAULT_PERMISSION,
  mcp: {},
  lsp: {},
  agents: {},
  commands: {},
  instructions: [],
  maxSteps: DEFAULT_CONFIG.maxSteps,
  autoCompactTokens: DEFAULT_CONFIG.autoCompactTokens,
  bashTimeoutMs: DEFAULT_CONFIG.bashTimeoutMs,
  maxWaitMs: DEFAULT_CONFIG.maxWaitMs,
  snapshot: true,
  autoUpdateModels: true,
  keyless: true,
  ranking: DEFAULT_CONFIG.ranking,
  showReasoning: true,
};

// Avisos de la carga del config para enseñarlos al arrancar
export const configNotices: string[] = [];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Mezcla objetos en profundidad; los arrays y los valores simples se sustituyen
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isObject(base) || !isObject(override)) {
    return override as T;
  }
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) {
      continue;
    }
    if (isObject(value) && isObject(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

function mergeModels(base: ModelConfig[], override: ModelConfig[]): ModelConfig[] {
  const result = base.map((model) => ({ ...model }));
  for (const model of override) {
    const index = result.findIndex((existing) => existing.id === model.id);
    if (index >= 0) {
      result[index] = { ...result[index], ...model };
    } else {
      result.push({ ...model });
    }
  }
  return result;
}

export function mergeProvider(base: ProviderConfig, override: Partial<ProviderConfig>): ProviderConfig {
  let models = base.models;
  if (Array.isArray(override.models)) {
    if (override.replaceModels) {
      models = override.models.map((model) => ({ ...model }));
    } else {
      models = mergeModels(base.models, override.models);
    }
  }
  return {
    ...base,
    ...override,
    headers: { ...(base.headers || {}), ...(override.headers || {}) },
    models,
  };
}

export function mergeProviders(base: ProviderConfig[], override: ProviderConfig[]): ProviderConfig[] {
  const result = base.map((provider) => ({ ...provider }));
  for (const provider of override) {
    if (!provider || typeof provider.name !== "string") {
      continue;
    }
    const index = result.findIndex((existing) => existing.name === provider.name);
    if (index >= 0) {
      result[index] = mergeProvider(result[index], provider);
    } else {
      result.push({ ...provider, models: provider.models || [] });
    }
  }
  return result;
}

// Los hooks del proyecto se suman a los tuyos (los repetidos no se ejecutan dos veces): no pueden quitarte ninguno
export function mergeHooks(base: HooksConfig | undefined, override: Record<string, unknown>): HooksConfig {
  const result: HooksConfig = { ...(isObject(base) ? base : {}) };
  for (const [event, list] of Object.entries(override)) {
    if (!Array.isArray(list)) {
      continue;
    }
    const key = event as HookEvent;
    const current = Array.isArray(result[key]) ? [...result[key]!] : [];
    const seen = new Set(current.map((item) => JSON.stringify(item)));
    for (const item of list) {
      if (!seen.has(JSON.stringify(item))) {
        seen.add(JSON.stringify(item));
        current.push(item as HookConfig | string);
      }
    }
    result[key] = current;
  }
  return result;
}

function mergeConfig(base: Config, override: Record<string, unknown>): Config {
  const result: Config = { ...base };
  const target = result as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined || key.startsWith("$")) {
      continue;
    }
    if (key === "providers" && Array.isArray(value)) {
      result.providers = mergeProviders(base.providers, value as ProviderConfig[]);
    } else if ((key === "instructions" || key === "disabledProviders") && Array.isArray(value)) {
      target[key] = [...new Set([...(target[key] as string[]), ...value])];
    } else if (key === "hooks" && isObject(value)) {
      result.hooks = mergeHooks(base.hooks, value);
    } else if (key === "lsp" && value === false) {
      result.lsp = false;
    } else if (["permission", "mcp", "lsp", "agents", "commands", "ranking", "skills", "models"].includes(key) && isObject(value)) {
      target[key] = deepMerge(target[key] || {}, value);
    } else {
      target[key] = value;
    }
  }
  return result;
}

// El config.json que creaba la versión 0.1 traía la lista de proveedores entera (ya anticuada)
function isOldGeneratedConfig(raw: Record<string, unknown>): boolean {
  const oldKeys = ["providers", "maxSteps", "autoCompactTokens", "bashTimeoutMs", "maxWaitMs"];
  if (Object.keys(raw).some((key) => !oldKeys.includes(key))) {
    return false;
  }
  const providers = raw.providers;
  if (!Array.isArray(providers)) {
    return false;
  }
  const names = providers.map((p) => (p as ProviderConfig).name).join(",");
  if (names !== "gemini,openrouter,cerebras,groq,mistral,github,ollama") {
    return false;
  }
  return (
    raw.maxSteps === 40 && raw.autoCompactTokens === 90000 && raw.bashTimeoutMs === 120000 && raw.maxWaitMs === 90000
  );
}

// Por qué un JSON no vale, sin citarlo: el error de JSON.parse puede llevar un trozo del fichero, y en la configuración
// o en auth.json ese trozo podría ser parte de una clave
export function jsonProblem(err: unknown): string {
  const message = String((err as Error)?.message || "");
  const place = /line (\d+) column (\d+)/.exec(message);
  if (place) {
    return t`no es JSON válido (línea ${place[1]}, columna ${place[2]})`;
  }
  const position = /position (\d+)/.exec(message);
  return position ? t`no es JSON válido (carácter ${Number(position[1]) + 1})` : t("no es JSON válido");
}

// Un error tuyo al escribir la configuración, no de vipcode: se dice qué pasa, sin la traza
export class ConfigError extends Error {}

function readJson(file: string, fromProject = false): Record<string, unknown> {
  let text: string;
  try {
    // La del proyecto puede no ser un fichero de verdad (trust.ts ya lo ha mirado, pero puede haber cambiado)
    text = fromProject ? (readRegular(file) ?? "") : fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new ConfigError(t`No se pudo leer ${file}: ${(err as Error).message}`);
  }
  let data: unknown;
  try {
    data = parseJson(text);
  } catch (err) {
    throw new ConfigError(t`No se pudo leer ${file}: ${jsonProblem(err)}`);
  }
  if (!isObject(data)) {
    throw new ConfigError(t`No se pudo leer ${file}: no es un objeto JSON`);
  }
  return data;
}

// Config del proyecto: vipcode.json o .vipcode/config.json en la carpeta donde ejecutas vipcode
export function projectConfigFiles(root: string): string[] {
  // Abierto en tu carpeta personal, .vipcode/config.json es tu propia config: ya está cargada
  const candidates = [path.join(root, "vipcode.json"), ...(isDataDir(path.join(root, ".vipcode")) ? [] : [path.join(root, ".vipcode", "config.json")])];
  return candidates.filter((file) => fs.existsSync(file));
}

// Cambia un valor de tu config global (~/.vipcode/config.json) sin tocar el resto
export function setGlobalConfigValue(key: string, value: unknown) {
  loadConfig();
  const raw = readJson(CONFIG_PATH);
  raw[key] = value;
  writeFileAtomic(CONFIG_PATH, JSON.stringify(raw, null, 2));
}

export function loadConfig(root: string = process.cwd(), options: { trusted?: boolean } = {}): Config {
  ensureHomeDir();

  // La primera vez creamos el config con los valores por defecto para que puedas editarlo
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(TEMPLATE, null, 2));
  }

  let raw = readJson(CONFIG_PATH);
  if (isOldGeneratedConfig(raw)) {
    fs.copyFileSync(CONFIG_PATH, `${CONFIG_PATH}.bak`);
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(TEMPLATE, null, 2));
    raw = readJson(CONFIG_PATH);
    configNotices.push(t`He actualizado ${CONFIG_PATH} al formato nuevo (copia del antiguo en config.json.bak).`);
  }
  // Una interfaz que ya no existe (la clásica o la de alto contraste): se avisa una vez y se quita de tu configuración,
  // así que se usa la de serie
  const retired = retiredInterface(raw);
  if (retired) {
    delete raw.interfaz;
    delete raw.fullscreen;
    const notice = t`La interfaz «${t(retired)}» ya no está en vipcode: ahora se usa la pantalla completa (/interfaz para elegir otra).`;
    try {
      writeFileAtomic(CONFIG_PATH, JSON.stringify(raw, null, 2));
    } catch {
      // si no se puede escribir, se volverá a avisar la próxima vez
    }
    if (!configNotices.includes(notice)) {
      configNotices.push(notice);
    }
  }

  let config = mergeConfig(DEFAULT_CONFIG, raw);
  const caps = { maxCost: capValue(config.maxCost), maxCostPerDay: capValue(config.maxCostPerDay) };
  // Lo que dice qué es de pago y cuánto cuesta lo pones tú: un proyecto no puede abaratar un modelo para saltarse tus topes
  const billing = new Map((Array.isArray(config.providers) ? config.providers : []).map((provider) => [provider.name, { paid: provider.paid, prices: new Map((provider.models || []).map((model) => [model.id, model.price])) }]));
  // La del proyecto puede arrancar programas o mandar tus claves a otro servidor: solo si confías en la carpeta
  const trusted = options.trusted ?? projectTrust(root).trusted;
  const ownModels: Record<string, unknown> = { ...(config.models || {}) };
  if (trusted) {
    for (const file of projectConfigFiles(root)) {
      const project = readJson(file, true);
      // El idioma es cosa tuya: en otro podrías no entender lo que te pregunta. Y el aislamiento de los comandos lo puede
      // activar o endurecer, nunca relajar el tuyo
      const sandbox = stricterSandbox(config.sandbox, project.sandbox);
      config = { ...mergeConfig(config, project), sandbox, language: config.language };
    }
  }
  if (trusted && Array.isArray(config.providers)) {
    config.providers = config.providers.map((provider) => {
      const own = billing.get(provider.name);
      const models = (provider.models || []).map((model) => {
        const price = own?.prices.get(model.id);
        const { price: _ignored, ...rest } = model;
        return price === undefined ? rest : { ...rest, price };
      });
      const { paid: _paid, ...rest } = provider;
      return own?.paid === undefined ? { ...rest, models } : { ...rest, paid: own.paid, models };
    });
  }
  // Un proyecto podría mandar los resúmenes (que llevan toda la conversación) a un proveedor que no usas: lo que fije en
  // «models» no sale de tus favoritos ni de tu /model (router.ts, workModel). Se calcula siempre aquí, aunque el proyecto
  // escriba su propio «projectModels»
  const models: Record<string, unknown> = config.models && typeof config.models === "object" ? config.models : {};
  config.projectModels = Object.keys(models).filter((work) => models[work] !== ownModels[work]);
  // Tus topes de gasto: el proyecto puede bajarlos, pero no subirlos ni quitarlos
  config.maxCost = stricterCap(caps.maxCost, config.maxCost === caps.maxCost ? 0 : config.maxCost);
  config.maxCostPerDay = stricterCap(caps.maxCostPerDay, config.maxCostPerDay === caps.maxCostPerDay ? 0 : config.maxCostPerDay);
  if (!Array.isArray(config.providers)) {
    config.providers = [];
  }
  return config;
}
