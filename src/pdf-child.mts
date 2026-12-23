// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// El programa que lee un PDF. Va en un proceso aparte (lo arranca pdf.ts) porque un PDF viene de fuera y es complicado: aquí
// no hay claves en el entorno, no se puede escribir, ni leer otros ficheros, ni lanzar programas (modelo de permisos de Node),
// ni convertir texto en código, y si se pasa de tiempo o de memoria se cierra sin llevarse a vipcode por delante. No usa hilos
// a propósito: habría que permitirlos, y un hilo nuevo se salta el modelo de permisos.
// Recibe el PDF por la entrada y escribe una línea JSON por cada cosa: { pages }, { page, text }, { error } y { done }.
// No importa nada de vipcode, y es .mts para que Node no tenga que buscar el package.json: así solo hay que dejarle leer
// este fichero y la biblioteca

export interface ChildOptions {
  // La dirección (file://) del PDF.js que trae unpdf
  library: string;
  from: number;
  maxPages: number;
  maxChars: number;
  memoryMb: number;
}

export interface ChildMessage {
  pages?: number;
  page?: number;
  text?: string;
  // La página está dañada y no se ha podido leer
  failed?: boolean;
  error?: "password" | "broken";
  detail?: string;
  done?: boolean;
}

interface TextItem {
  str?: string;
  hasEOL?: boolean;
  width?: number;
  height?: number;
}

// Con lo que se cierra si se pasa de memoria (pdf.ts lo reconoce)
const EXIT_MEMORY = 21;
// Cada cuántos bytes pedidos se mira la memoria
const MEMORY_CHECK_BYTES = 8 * 1024 * 1024;
// Una página con más texto que esto no es un documento normal
const MAX_PAGE_CHARS = 500_000;
// La altura de una letra normal, si el PDF no dice la suya
const USUAL_HEIGHT = 10;

// Un PDF de 1 kB puede ocupar varios GB al descomprimirlo, y el límite de V8 no cuenta esa memoria (va fuera de la suya). Aquí
// se mira antes de dársela: si lo que PDF.js pide no cabe, el proceso se cierra sin llegar a pedirlo. Tiene que ser así y no
// con un temporizador, porque mientras descomprime no suelta el hilo. pdf.ts la mide además desde fuera
function limitMemory(maxBytes: number) {
  let asked = 0;
  for (const name of ["ArrayBuffer", "Uint8Array", "Uint8ClampedArray", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array", "Float32Array", "Float64Array"]) {
    const original = (globalThis as any)[name];
    const counted = new Proxy(original, {
      construct(target, args, newTarget) {
        const size = (typeof args[0] === "number" ? args[0] : (args[0]?.length ?? 0)) * (original.BYTES_PER_ELEMENT ?? 1);
        asked += size;
        if (asked > MEMORY_CHECK_BYTES) {
          asked = 0;
          if (process.memoryUsage.rss() + size > maxBytes) {
            process.exit(EXIT_MEMORY);
          }
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, name, { value: counted, writable: true, configurable: true });
    // Las copias (slice) se crean con el constructor que dice aquí
    Object.defineProperty(original.prototype, "constructor", { value: counted, writable: true, configurable: true });
  }
}

// Se espera a que salga por la tubería: así, si una página lo atasca, las anteriores ya han llegado
function send(message: ChildMessage): Promise<void> {
  return new Promise((resolve) => process.stdout.write(`${JSON.stringify(message)}\n`, () => resolve()));
}

// El texto de una página en el orden del documento (en dos columnas, primero una y después la otra). PDF.js pone como un
// espacio el hueco entre dos trozos de la misma línea: si es ancho, es otra columna de una tabla y se separa con un tabulador
function pageText(items: TextItem[]): string {
  let text = "";
  let height = USUAL_HEIGHT;
  for (const item of items) {
    if (typeof item.str !== "string") {
      continue;
    }
    if (item.str === " " && !item.height && (item.width || 0) > height * 1.5) {
      text += "\t";
    } else {
      text += item.str;
      // Las letras dibujadas a mano (Type 3, en PDF antiguos de LaTeX) dan una altura en su propia medida, casi cero
      if (item.height) {
        height = item.height > 2 ? item.height : USUAL_HEIGHT;
      }
    }
    if (item.hasEOL) {
      text += "\n";
    }
    if (text.length > MAX_PAGE_CHARS) {
      return text.slice(0, MAX_PAGE_CHARS);
    }
  }
  return text;
}

async function main() {
  const options = JSON.parse(process.argv[2]) as ChildOptions;
  // Si vipcode se ha cerrado no hay a quién contárselo (con el hilo ocupado no se entera, y lo para el límite de procesador)
  process.stdout.on("error", () => process.exit(1));
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) {
      process.exit(1);
    }
  }, 500);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const data = new Uint8Array(Buffer.concat(chunks));
  // Nada de esto hace falta para sacar el texto. Sin lo primero, PDF.js no puede bajar fuentes, tablas ni nada de internet; sin
  // DecompressionStream descomprime él mismo, y así toda la memoria pasa por limitMemory
  for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "DecompressionStream"]) {
    Object.defineProperty(globalThis, name, { value: undefined });
  }
  limitMemory(options.memoryMb * 1024 * 1024);
  const pdfjs = await import(options.library);
  let doc: any;
  try {
    doc = await pdfjs.getDocument({
      data,
      verbosity: 0,
      useWorkerFetch: false,
      useWasm: false,
      useSystemFonts: false,
      disableFontFace: true,
      enableXfa: false,
      // Solo existe en versiones antiguas de PDF.js, que compilaban las fuentes con eval
      isEvalSupported: false,
    }).promise;
  } catch (err) {
    const { name, message } = err as Error;
    await send({ error: name === "PasswordException" ? "password" : "broken", detail: String(message) });
    process.exit(0);
  }
  await send({ pages: doc.numPages });
  let chars = 0;
  const last = Math.min(doc.numPages, options.from + options.maxPages - 1);
  for (let number = options.from; number <= last && chars < options.maxChars; number++) {
    let text = "";
    let failed = false;
    try {
      const page = await doc.getPage(number);
      text = pageText((await page.getTextContent()).items);
      page.cleanup();
    } catch {
      failed = true;
    }
    chars += text.length;
    await send({ page: number, text, failed });
  }
  await send({ done: true });
  process.exit(0);
}

await main();
