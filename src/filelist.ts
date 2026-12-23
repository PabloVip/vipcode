// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRegular } from "./gitignore.js";

// Lista de ficheros para autocompletar @rutas. Si abres vipcode en una carpeta enorme (tu carpeta personal, la raíz del
// disco), recorrerla entera de golpe dejaba la pantalla colgada. Ahora se recorre en segundo plano, primero lo de arriba
// (a lo ancho), saltando las carpetas pesadas, y con límites de ficheros, profundidad y tiempo. Lo encontrado se guarda un
// rato y se renueva solo cuando se vuelve a pedir, sin esperar

// Carpetas que no se recorren nunca: dependencias, cachés, papeleras y carpetas del sistema (se comparan en minúsculas,
// porque en Windows y en macOS da igual cómo se escriban)
const HEAVY_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".tox",
  ".gradle",
  ".m2",
  ".cargo",
  ".rustup",
  ".npm",
  ".pnpm-store",
  ".yarn",
  ".nvm",
  ".cache",
  ".trash",
  ".trashes",
  ".docker",
  ".local",
  "appdata",
  "application data",
  "local settings",
  "$recycle.bin",
  "system volume information",
]);

// Estas solo cuando están en la carpeta personal (en un proyecto pueden ser carpetas normales): en macOS, Library tiene
// cientos de miles de ficheros y muchas carpetas sin permiso
const HEAVY_HOME_DIRS = new Set(["library", "applications"]);

export interface ScanLimits {
  // Entradas (ficheros y carpetas) como mucho
  maxEntries: number;
  // Niveles de carpetas por debajo de la raíz
  maxDepth: number;
  // Tiempo máximo recorriendo, en milisegundos
  maxMs: number;
  // Cuánto vale lo encontrado antes de volver a mirar, en milisegundos
  freshMs: number;
}

const DEFAULT_LIMITS: ScanLimits = { maxEntries: 20000, maxDepth: 8, maxMs: 3000, freshMs: 15000 };

interface Scan {
  root: string;
  // Lo que se enseña: lo último completo, o lo que va saliendo la primera vez
  files: string[];
  // Cuándo terminó el último recorrido (0 si aún no ha terminado ninguno)
  at: number;
  running: Promise<void> | null;
  // Si el último recorrido se paró por algún límite
  partial: boolean;
}

let current: Scan | null = null;
const listeners = new Set<() => void>();

// Avisa cuando hay ficheros nuevos en la lista (para volver a pintar las sugerencias). Devuelve cómo dejar de escuchar
export function onFileListChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // un fallo al pintar no para el recorrido
    }
  }
}

// Nombres de carpeta que el .gitignore de la raíz ignora tal cual («out/», «/tmp», «target»). Lo demás (comodines,
// rutas, excepciones con !) no se mira: esto solo sirve para ir más rápido, no tiene que ser exacto
function gitignoredNames(root: string): { anywhere: Set<string>; atRoot: Set<string> } {
  const anywhere = new Set<string>();
  const atRoot = new Set<string>();
  // Solo si es un fichero normal: uno que sea un enlace a /dev/zero dejaría vipcode leyendo para siempre
  const text = readRegular(path.join(root, ".gitignore")) || "";
  for (const raw of text.split(/\r?\n/).slice(0, 1000)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!") || /[*?[\]\\]/.test(line)) {
      continue;
    }
    const rooted = line.startsWith("/");
    const name = line.replace(/^\/+/, "").replace(/\/+$/, "");
    if (name === "" || name.includes("/")) {
      continue;
    }
    (rooted ? atRoot : anywhere).add(name.toLowerCase());
  }
  return { anywhere, atRoot };
}

// Recorre «root» a lo ancho y va dejando las rutas (relativas, con /; las carpetas acaban en /) en «out»
async function walk(root: string, out: string[], limits: ScanLimits, skip: Set<string>, progress: () => void): Promise<boolean> {
  const started = Date.now();
  // En Windows y en macOS da igual cómo se escriban las mayúsculas
  const home = path.resolve(os.homedir()).toLowerCase();
  const ignored = gitignoredNames(root);
  let partial = false;
  // Carpetas por mirar en este nivel, con su ruta relativa («» es la raíz)
  let level: string[] = [""];
  for (let depth = 0; level.length > 0 && depth <= limits.maxDepth; depth++) {
    const next: string[] = [];
    // Unas pocas carpetas a la vez: más rápido que de una en una, sin agotar los descriptores de fichero
    let index = 0;
    const worker = async () => {
      while (index < level.length) {
        if (out.length >= limits.maxEntries || Date.now() - started > limits.maxMs) {
          partial = true;
          return;
        }
        const relDir = level[index++];
        const absDir = relDir === "" ? root : path.join(root, ...relDir.split("/"));
        let dir: fs.Dir;
        try {
          dir = await fs.promises.opendir(absDir, { bufferSize: 128 });
        } catch {
          // sin permiso o ya no existe: se salta
          continue;
        }
        try {
          for await (const entry of dir) {
            if (out.length >= limits.maxEntries || Date.now() - started > limits.maxMs) {
              partial = true;
              break;
            }
            const relPath = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
            // Los enlaces no se siguen: pueden llevar fuera de la carpeta o dar vueltas
            if (entry.isDirectory()) {
              const lower = entry.name.toLowerCase();
              if (
                HEAVY_DIRS.has(lower) ||
                ignored.anywhere.has(lower) ||
                (relDir === "" && ignored.atRoot.has(lower)) ||
                (HEAVY_HOME_DIRS.has(lower) && path.resolve(absDir).toLowerCase() === home) ||
                skip.has(relPath)
              ) {
                continue;
              }
              out.push(`${relPath}/`);
              next.push(relPath);
            } else {
              out.push(relPath);
            }
          }
        } catch {
          // la carpeta ha desaparecido a medias: lo que haya salido vale
        } finally {
          await dir.close().catch(() => {});
        }
        progress();
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    if (partial) {
      break;
    }
    level = next;
    if (depth === limits.maxDepth && level.length > 0) {
      partial = true;
    }
  }
  return partial;
}

// Los ficheros que hay ahora en la lista de «root». Si no hay lista o es vieja, empieza a recorrer en segundo plano (sin
// esperar) y avisa con onFileListChange cuando haya más. «skip» son rutas relativas que no se recorren (las carpetas de vipcode)
export function listFiles(root: string, skip: string[] = [], limits: Partial<ScanLimits> = {}): string[] {
  const scan = refresh(root, skip, { ...DEFAULT_LIMITS, ...limits });
  return scan.files;
}

// Igual, pero esperando a que termine el recorrido (para las pruebas y para quien necesita la lista entera)
export async function scanFiles(root: string, skip: string[] = [], limits: Partial<ScanLimits> = {}): Promise<{ files: string[]; partial: boolean }> {
  const scan = refresh(root, skip, { ...DEFAULT_LIMITS, ...limits });
  if (scan.running) {
    await scan.running;
  }
  return { files: scan.files, partial: scan.partial };
}

// Un recorrido suelto de una carpeta, con los mismos límites, sin tocar la lista de las @rutas (para el mapa del proyecto)
export async function walkFiles(dir: string, skip: string[] = [], limits: Partial<ScanLimits> = {}): Promise<{ files: string[]; partial: boolean }> {
  const files: string[] = [];
  const partial = await walk(dir, files, { ...DEFAULT_LIMITS, ...limits }, new Set(skip), () => {});
  return { files, partial };
}

function refresh(root: string, skip: string[], limits: ScanLimits): Scan {
  if (!current || current.root !== root) {
    current = { root, files: [], at: 0, running: null, partial: false };
  }
  const scan = current;
  if (scan.running || (scan.at > 0 && Date.now() - scan.at < limits.freshMs)) {
    return scan;
  }
  // La primera vez se enseña lo que va saliendo; al renovar, lo anterior hasta tener lo nuevo completo
  const first = scan.at === 0;
  const found: string[] = first ? scan.files : [];
  let lastNotice = Date.now();
  const progress = () => {
    if (first && Date.now() - lastNotice > 150) {
      lastNotice = Date.now();
      notify();
    }
  };
  scan.running = walk(root, found, limits, new Set(skip), progress)
    .catch(() => true)
    .then((partial) => {
      scan.files = found;
      scan.partial = partial;
      scan.at = Date.now();
      scan.running = null;
      if (current === scan) {
        notify();
      }
    });
  return scan;
}
