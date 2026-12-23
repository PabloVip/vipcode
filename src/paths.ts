// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Carpeta de datos de vipcode (VIPCODE_HOME permite usar otra, por ejemplo en pruebas)
export const HOME_DIR = process.env.VIPCODE_HOME || path.join(os.homedir(), ".vipcode");
export const CONFIG_PATH = path.join(HOME_DIR, "config.json");
export const STATE_PATH = path.join(HOME_DIR, "state.json");
// Lo gastado hoy en los modelos de pago (para el tope diario, maxCostPerDay)
export const SPEND_PATH = path.join(HOME_DIR, "spend.json");
// Claves añadidas con "vipcode auth login" o /connect (solo legible por tu usuario)
export const AUTH_PATH = path.join(HOME_DIR, "auth.json");
// Modelos descubiertos automáticamente en cada proveedor
export const MODELS_CACHE_PATH = path.join(HOME_DIR, "models.json");
// Puntuaciones de LLM Stats descargadas con la API (si tienes clave)
export const RANKING_PATH = path.join(HOME_DIR, "ranking.json");
export const HISTORY_PATH = path.join(HOME_DIR, "history.jsonl");
// Avisos que ya has visto (por ejemplo el de privacidad de los proveedores sin clave)
export const NOTICES_PATH = path.join(HOME_DIR, "notices.json");
// Última comprobación de versiones nuevas en GitHub
export const UPDATE_PATH = path.join(HOME_DIR, "update.json");
// Modelos del catálogo que la vigilancia diaria de vipcode ha visto desaparecer (se descarga una vez al día)
export const RETIRED_PATH = path.join(HOME_DIR, "retired.json");
// Los que siguen existiendo pero fallan estos días, según la misma vigilancia (igual)
export const PROBLEMS_PATH = path.join(HOME_DIR, "problems.json");
// Carpetas en las que confías para usar la configuración que traen
export const TRUST_PATH = path.join(HOME_DIR, "trusted.json");
export const SESSIONS_DIR = path.join(HOME_DIR, "sessions");
export const SNAPSHOTS_DIR = path.join(HOME_DIR, "snapshots");
export const EXPORTS_DIR = path.join(HOME_DIR, "exports");
export const GLOBAL_AGENTS_DIR = path.join(HOME_DIR, "agents");
export const GLOBAL_COMMANDS_DIR = path.join(HOME_DIR, "commands");
// Skills instaladas con "vipcode skills add" o creadas con "vipcode skills new"
export const GLOBAL_SKILLS_DIR = path.join(HOME_DIR, "skills");
// Instrucciones que se aplican a todos tus proyectos
export const GLOBAL_INSTRUCTIONS_PATH = path.join(HOME_DIR, "AGENTS.md");
export const DEBUG_LOG_PATH = path.join(HOME_DIR, "debug.log");

// La carpeta de datos guarda claves y conversaciones: solo la puede abrir tu usuario
export function ensureHomeDir() {
  fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(HOME_DIR, 0o700);
  } catch {
    // en Windows o en carpetas que no son tuyas no se puede: no pasa nada
  }
}

// Escribe un fichero de datos de golpe: primero en uno temporal al lado y después lo cambia por el bueno. Si vipcode se
// cierra a mitad (o se llena el disco), el de antes sigue entero: una conversación, tus claves o tu configuración no se
// quedan cortadas. Si es un enlace (por ejemplo a tu repositorio de configuración), se escribe en el fichero de verdad
export function writeFileAtomic(file: string, data: string, options: { mode?: number } = {}) {
  let target = file;
  try {
    target = fs.realpathSync.native(file);
  } catch {
    // todavía no existe
  }
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, data, options);
    fs.renameSync(temp, target);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    // En Windows no se puede cambiar un fichero que otro programa tiene abierto (un antivirus, por ejemplo): entonces
    // se escribe directamente, como antes
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY")) {
      fs.writeFileSync(target, data, options);
      return;
    }
    throw err;
  }
}

// Carpeta donde está instalado vipcode (la que contiene dist/)
export const INSTALL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Lo que el agente no puede tocar: los datos de vipcode (claves, configuración, carpetas de confianza) ni leerlos,
// y su propio código no modificarlo. Quien desarrolle vipcode con vipcode puede permitir lo segundo con
// VIPCODE_ALLOW_SELF_EDIT=1.
// macOS y Windows no distinguen mayúsculas en las rutas: ~/.VIPCODE es la misma carpeta que ~/.vipcode
const FOLD_CASE = process.platform === "darwin" || process.platform === "win32";

// true si file es dir o está dentro de dir
export function isInside(file: string, dir: string): boolean {
  const a = FOLD_CASE ? file.toLowerCase() : file;
  const b = FOLD_CASE ? dir.toLowerCase() : dir;
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}

// true si el fichero, siguiendo los enlaces simbólicos, está de verdad dentro de la carpeta. Lo que trae un proyecto
// (AGENTS.md, agentes, comandos, skills) puede ser un enlace a ~/.ssh/id_rsa o a /proc/self/environ: no se lee
export function realInside(file: string, dir: string): boolean {
  try {
    return isInside(fs.realpathSync.native(file), fs.realpathSync.native(dir));
  } catch {
    return false;
  }
}

// true si la carpeta es la de datos de vipcode: al abrir vipcode en tu carpeta personal, su .vipcode es tu
// configuración, no la que trae un proyecto
export function isDataDir(dir: string): boolean {
  try {
    const a = fs.realpathSync.native(dir);
    const b = fs.realpathSync.native(HOME_DIR);
    return FOLD_CASE ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

export function protectedDirs(): { dir: string; read: boolean }[] {
  const dirs = [{ dir: HOME_DIR, read: true }];
  if (process.env.VIPCODE_ALLOW_SELF_EDIT !== "1") {
    dirs.push({ dir: INSTALL_DIR, read: false });
  }
  return dirs;
}

