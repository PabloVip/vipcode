// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import type { HookConfig, HookEvent, HooksConfig } from "./config.js";
import { commandGitRisk } from "./git-risk.js";
import { msg, t } from "./i18n.js";
import { wildcardMatch } from "./match.js";
import { spawnGroup, watchChild } from "./process.js";
import { checkIsolated } from "./sandbox-guard.js";
import { showLine, stripControl } from "./sanitize.js";
import { commandShell, decodeClixml, withoutSecrets } from "./shell.js";
import { truncate } from "./tools-base.js";
import { gitSafetyEnv } from "./tools-bash.js";
import { projectTrust } from "./trust.js";

// Hooks: comandos de tu configuración que vipcode ejecuta solo en ciertos momentos. Se lanzan como los de bash (misma
// shell, en la carpeta del proyecto, con todo lo que lancen parado si se pasan de tiempo), pero sin tus claves en el
// entorno: no las necesitan. Los de la configuración de un proyecto solo llegan aquí si confías en la carpeta (config.ts)

export const HOOK_EVENTS: HookEvent[] = ["onStart", "beforeTool", "afterTool", "onFinish"];

// Para contarlo en pantalla
export const HOOK_LABELS: Record<HookEvent, string> = {
  onStart: msg("al empezar la conversación"),
  beforeTool: msg("antes de una herramienta"),
  afterTool: msg("después de una herramienta"),
  onFinish: msg("al terminar el agente"),
};

// Código de salida con el que un hook dice que no: beforeTool no deja usar la herramienta y onFinish le pide al agente que
// siga (en los dos casos, lo que escribe el hook se le pasa al agente)
export const BLOCK_CODE = 2;
export const HOOK_TIMEOUT_MS = 60000;
const MAX_TIMEOUT_MS = 600000;
// Lo que se guarda de lo que escribe un hook: se le pasa al agente y gasta contexto
const MAX_OUTPUT = 4000;
// Cada texto de lo que se le manda por la entrada (el contenido de un write_file puede ser enorme)
const MAX_INPUT_TEXT = 20000;

// Los hooks de un momento, ya limpios: el comando a secas vale como { command }
export function hooksFor(config: HooksConfig | undefined, event: HookEvent): HookConfig[] {
  const list = config && typeof config === "object" && !Array.isArray(config) ? config[event] : undefined;
  if (!Array.isArray(list)) {
    return [];
  }
  const hooks: HookConfig[] = [];
  for (const item of list) {
    const hook = typeof item === "string" ? { command: item } : item;
    if (hook && typeof hook === "object" && typeof hook.command === "string" && hook.command.trim() !== "") {
      hooks.push(hook);
    }
  }
  return hooks;
}

export function hookCount(config: HooksConfig | undefined): number {
  return HOOK_EVENTS.reduce((total, event) => total + hooksFor(config, event).length, 0);
}

// En Windows y macOS las mayúsculas de los nombres de fichero no cuentan
function fold(text: string): string {
  return process.platform === "linux" ? text : text.toLowerCase();
}

function patterns(value: unknown): string[] {
  return typeof value === "string" ? value.split("|").map((item) => item.trim()).filter(Boolean) : [];
}

// ¿Encaja una ruta (relativa al proyecto, con /) con alguno de los patrones? «*.ts» vale para un .ts de cualquier carpeta
export function fileMatches(pattern: string, file: string): boolean {
  const name = fold(file);
  const base = path.posix.basename(name);
  return patterns(pattern).some((item) => {
    const one = fold(item.replace(/\\/g, "/").replace(/^\.\//, ""));
    return wildcardMatch(one, name) || (!one.includes("/") && wildcardMatch(one, base));
  });
}

// ¿Se aplica este hook a esta herramienta y a estos ficheros? Con «files», hace falta un fichero que encaje. multi_edit
// también cuenta como edit_file: son los mismos cambios, y es el agente quien elige cómo mandarlos
export function hookApplies(hook: HookConfig, tool: string | undefined, files: string[]): boolean {
  if (typeof hook.tools === "string" && hook.tools.trim() !== "") {
    const names = tool === "multi_edit" ? ["edit_file", "multi_edit"] : [tool || ""];
    if (!tool || !patterns(hook.tools).some((item) => names.some((name) => wildcardMatch(item, name)))) {
      return false;
    }
  }
  if (typeof hook.files === "string" && hook.files.trim() !== "") {
    return files.some((file) => fileMatches(hook.files!, file));
  }
  return true;
}

// El fichero al que se aplica una herramienta (su argumento «path»), como ruta absoluta, o null si no tiene o está fuera
// del proyecto (la herramienta no lo va a usar)
export function toolFile(root: string, args: unknown): string | null {
  const value = args && typeof args === "object" ? (args as Record<string, unknown>).path : undefined;
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const file = path.resolve(root, value);
  const relative = path.relative(root, file);
  return relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? null : file;
}

// Relativa al proyecto y con /, también en Windows: es lo que se compara con «files»
export function relativeFile(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

// Los textos largos, recortados: la entrada del hook no puede ser enorme
function clip(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length > MAX_INPUT_TEXT ? t`${value.slice(0, MAX_INPUT_TEXT)}… [recortado]` : value;
  }
  if (Array.isArray(value)) {
    return depth > 5 ? [] : value.slice(0, 200).map((item) => clip(item, depth + 1));
  }
  if (value && typeof value === "object") {
    return depth > 5 ? {} : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item, depth + 1)]));
  }
  return value;
}

export interface HookRun {
  event: HookEvent;
  root: string;
  tool?: string;
  // Los argumentos de la herramienta
  input?: unknown;
  // El fichero de la herramienta (ruta absoluta)
  file?: string | null;
  // Lo que ha devuelto la herramienta (afterTool) o la respuesta final del agente (onFinish)
  output?: string;
  // Ficheros cambiados en la tarea (onFinish), relativos al proyecto
  files?: string[];
  signal?: AbortSignal;
}

export interface HookResult {
  hook: HookConfig;
  code: number | null;
  // Lo que ha escrito, sin caracteres de control y recortado
  output: string;
  reason: "timeout" | "abort" | null;
  error?: string;
}

export function hookTimeout(hook: HookConfig): number {
  const value = Number(hook.timeoutMs);
  return value > 0 ? Math.min(value, MAX_TIMEOUT_MS) : HOOK_TIMEOUT_MS;
}

// El comando en una línea y corto, para nombrarlo en pantalla y ante el agente
export function hookName(hook: HookConfig): string {
  const line = showLine(hook.command.trim());
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

// En Windows, lo que recibe un .cmd o un .bat (los que instala npm, mvn, gradlew…) lo vuelve a leer cmd.exe, y ni PowerShell
// ni Git Bash lo protegen: con un fichero llamado «a&programa&.ts», «prettier "$VIPCODE_FILE"» ejecutaría «programa». Solo
// se mira la parte de la ruta que elige el modelo, y solo si el comando nombra el fichero
export function unsafeFileName(hook: HookConfig, root: string, file: string | null | undefined, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" && Boolean(file) && /VIPCODE_FILE/i.test(hook.command) && /[&|<>"\r\n]|%.*%/.test(relativeFile(root, file!));
}

// JSON sin ninguna letra de fuera de ASCII (\u00f1 en vez de ñ): en Windows, PowerShell, Python y otros leen su entrada en la
// página de códigos del sistema y no en UTF-8, y así les llega bien a todos
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// Ejecuta un hook. Recibe lo que pasa en variables de entorno (VIPCODE_HOOK, VIPCODE_TOOL, VIPCODE_FILE, VIPCODE_ROOT) y
// todo junto, en JSON, por la entrada. El fichero va en una variable y nunca dentro del comando: un nombre de fichero
// elegido por el modelo no puede colarse como parte de la orden
export async function runHook(hook: HookConfig, run: HookRun): Promise<HookResult> {
  if (unsafeFileName(hook, run.root, run.file)) {
    const output = t("No se ha ejecutado: el nombre del fichero lleva alguno de estos caracteres: & | < > \" o %…%. En Windows, un programa .cmd o .bat ejecutaría lo que va detrás. Usa otro nombre para el fichero.");
    // Un hook que decide si se puede usar la herramienta y no se ha podido ejecutar no puede contar como un sí
    return { hook, code: run.event === "beforeTool" ? BLOCK_CODE : 1, output, reason: null };
  }
  const shell = commandShell();
  const timeoutMs = hookTimeout(hook);
  const env: Record<string, string> = {
    ...withoutSecrets(),
    ...shell.env,
    ...gitSafetyEnv(hook.command),
    VIPCODE: "1",
    VIPCODE_HOOK: run.event,
    VIPCODE_TOOL: run.tool || "",
    VIPCODE_FILE: run.file || "",
    VIPCODE_ROOT: run.root,
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    PAGER: "cat",
  };
  const toJson = process.platform === "win32" ? asciiJson : JSON.stringify;
  const input = toJson(
    clip({
      event: run.event,
      root: run.root,
      tool: run.tool,
      input: run.input,
      file: run.file || undefined,
      output: run.output,
      files: run.files,
    }),
  );
  let child: ReturnType<typeof spawnGroup>;
  checkIsolated();
  try {
    child = spawnGroup(shell.file, shell.args(hook.command, true), { cwd: run.root, env, windowsHide: true, input });
  } catch (err) {
    return { hook, code: null, output: "", reason: null, error: (err as Error).message };
  }
  const result = await watchChild(child, { timeoutMs, signal: run.signal });
  const output = truncate(stripControl(decodeClixml(result.output)).trim(), MAX_OUTPUT);
  return { hook, code: result.code, output, reason: result.reason === "idle" ? "timeout" : result.reason, error: result.error };
}

// Un hook con git («git status» al empezar) en un proyecto cuyo .git puede ejecutar programas no se ejecuta hasta que confías
// en la carpeta: los hooks se ejecutan solos, sin que haya a quién preguntar
async function blockedByGit(hook: HookConfig, run: HookRun): Promise<HookResult | null> {
  const risk = await commandGitRisk(hook.command, run.root);
  if (!risk || projectTrust(run.root).folderTrusted) {
    return null;
  }
  const output = t`No se ha ejecutado: usa git, y el de esta carpeta puede ejecutar programas (${risk}). Si te fías de ella, cierra vipcode y escribe «vipcode trust».`;
  // Uno que decide si se puede usar la herramienta y no se ha podido ejecutar no cuenta como un sí
  return { hook, code: run.event === "beforeTool" ? BLOCK_CODE : 1, output, reason: null };
}

// Ejecuta, uno detrás de otro, los hooks de ese momento que se aplican. En beforeTool se para en el primero que dice que no
export async function runHooks(config: HooksConfig | undefined, run: HookRun): Promise<HookResult[]> {
  const files = run.files ? run.files : run.file ? [relativeFile(run.root, run.file)] : [];
  const results: HookResult[] = [];
  for (const hook of hooksFor(config, run.event)) {
    if (run.signal?.aborted) {
      break;
    }
    if (!hookApplies(hook, run.tool, files)) {
      continue;
    }
    const result = (await blockedByGit(hook, run)) || (await runHook(hook, run));
    results.push(result);
    if (run.event === "beforeTool" && result.code === BLOCK_CODE) {
      break;
    }
  }
  return results;
}

// Cómo ha ido, en pocas palabras
export function hookOutcome(result: HookResult): string {
  if (result.error) {
    return t`no se pudo ejecutar: ${stripControl(result.error)}`;
  }
  if (result.reason === "timeout") {
    return t`cortado por tiempo tras ${Math.round(hookTimeout(result.hook) / 1000)} s`;
  }
  if (result.reason === "abort") {
    return t("cancelado");
  }
  return result.code === 0 ? t("bien") : t`código de salida ${result.code ?? t("desconocido")}`;
}

// Una línea para la interfaz: qué hook, cómo ha ido y el principio de lo que ha escrito
export function hookNotice(result: HookResult, when: string): string {
  const first = result.output.split("\n").filter((line) => line.trim() !== "").slice(0, 3).join(" · ");
  return t`(hook ${when} «${hookName(result.hook)}»: ${hookOutcome(result)}${first ? ` — ${showLine(first).slice(0, 200)}` : ""})`;
}

// Para el agente: qué hook ha sido y lo que ha escrito, como datos
export function hookReport(result: HookResult, when: string): string {
  const body = result.output || t("(sin salida)");
  return t`[Hook de la configuración del usuario ${when}: «${hookName(result.hook)}», ${hookOutcome(result)}]\n${body}`;
}

// Fecha de modificación de un fichero (para saber si un hook lo ha cambiado)
export function modifiedAt(file: string | null | undefined): number | null {
  if (!file) {
    return null;
  }
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

// /hooks: los que hay y a qué se aplican
export function describeHooks(config: HooksConfig | undefined): string {
  if (hookCount(config) === 0) {
    return [
      t("No hay hooks configurados."),
      t("Son comandos que vipcode ejecuta solo: por ejemplo, dar formato a cada fichero que cambia el agente o pasar las pruebas al terminar."),
      t("Se ponen en «hooks» de tu configuración (/config dice dónde está); el README tiene ejemplos."),
    ].join("\n");
  }
  const lines: string[] = [];
  for (const event of HOOK_EVENTS) {
    const hooks = hooksFor(config, event);
    if (hooks.length === 0) {
      continue;
    }
    lines.push(`${event} (${t(HOOK_LABELS[event])}):`);
    for (const hook of hooks) {
      const filters = [hook.tools ? t`herramientas ${showLine(String(hook.tools))}` : "", hook.files ? t`ficheros ${showLine(String(hook.files))}` : ""].filter(Boolean);
      const timeout = hook.timeoutMs ? t` · máx. ${Math.round(hookTimeout(hook) / 1000)} s` : "";
      lines.push(`  ${showLine(hook.command.trim())}${filters.length > 0 ? `  [${filters.join(", ")}]` : ""}${timeout}`);
    }
  }
  lines.push("", t`Con código de salida ${BLOCK_CODE}, un hook beforeTool no deja usar la herramienta y uno onFinish le pide al agente que siga. Los de un proyecto solo se usan si confías en la carpeta.`);
  return lines.join("\n");
}
