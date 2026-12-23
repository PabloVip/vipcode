// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later

// Las funciones, clases y exportaciones de un fichero de código, y lo que importa, para el mapa del proyecto. No es un
// compilador: mira línea a línea cómo se escriben normalmente las declaraciones en cada lenguaje, sin nada nativo.
// Los ficheros los trae el proyecto, que puede venir con sorpresas (una línea de un mega, un texto pensado para que una
// expresión regular tarde años): todo lo de aquí tarda en proporción a lo que ocupa el fichero. Las expresiones regulares
// van ancladas al principio, solo ven los primeros MAX_LINE caracteres de cada línea y lo que tiene varias partes que
// pueden repetirse se trocea a mano

export interface CodeSymbol {
  name: string;
  line: number;
  // Cuánto interesa: 0 funciones y clases públicas, 1 métodos y constantes públicas, 2 tipos, 3 lo interno y 4 los objetos
  // y tipos internos, que solo salen al pedir ese fichero
  rank: number;
  // La clase (o el tipo) a la que pertenece un método
  parent?: string;
}

export interface CodeFile {
  symbols: CodeSymbol[];
  // Lo que importa, como rutas con / («./otro», «paquete/modulo»)
  imports: string[];
  // Los nombres que coge de otros ficheros
  names: string[];
  lines: number;
  // Minificado o generado por otro programa: no lo escribe nadie a mano
  generated: boolean;
}

type Language = "js" | "python" | "java" | "csharp" | "kotlin" | "go" | "rust" | "php" | "c" | "ruby" | "swift";

const EXTENSIONS: Record<string, Language | null> = {
  ts: "js", tsx: "js", mts: "js", cts: "js", js: "js", jsx: "js", mjs: "js", cjs: "js", vue: "js", svelte: "js", astro: "js",
  py: "python", pyi: "python",
  java: "java", cs: "csharp", kt: "kotlin", kts: "kotlin", scala: "kotlin",
  go: "go", rs: "rust", php: "php", rb: "ruby", swift: "swift",
  c: "c", h: "c", cc: "c", cpp: "c", cxx: "c", hpp: "c", hh: "c", m: "c", ino: "c",
  // De estos solo sale el nombre del fichero
  dart: null, lua: null, ex: null, exs: null, erl: null, clj: null, hs: null, ml: null, fs: null, r: null, jl: null, zig: null,
  pl: null, sh: null, bash: null, ps1: null, sql: null, proto: null, graphql: null, prisma: null,
};

function extension(file: string): string {
  const name = file.slice(file.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

// Si el mapa cuenta este fichero como código
export function isCodeFile(file: string): boolean {
  return Object.hasOwn(EXTENSIONS, extension(file));
}

const MAX_LINE = 300;
// Un fichero con más líneas con texto que estas no lo ha escrito nadie a mano: con el principio basta
const MAX_LINES = 50000;
// Más que esto en un fichero no cabe en ningún mapa
const MAX_SYMBOLS = 500;
const MAX_IMPORTS = 300;
const MAX_NAME = 60;
// Un import repartido en más líneas que estas no se sigue
const MAX_JOIN = 80;

// Un nombre en cualquier idioma (función «año»), pero nada que no sean letras y números
const ID = "[\\p{L}_$][\\p{L}\\p{N}\\p{M}_$]*";
// Caracteres que no se ven y que \p{L} y \p{M} dejan pasar (relleno coreano, selectores de variación): con ellos se puede
// esconder un mensaje para el modelo dentro de un nombre
const HIDDEN = /\p{Default_Ignorable_Code_Point}/u;

// Las expresiones con nombres dentro, compiladas una vez (se usan en cada línea)
const compiled = new Map<string, RegExp>();
function re(source: string): RegExp {
  let regex = compiled.get(source);
  if (!regex) {
    regex = new RegExp(source, "u");
    compiled.set(source, regex);
  }
  return regex;
}

interface MaskOptions {
  // Comentarios // y /* */
  slashes: boolean;
  // Comentarios #
  hash: boolean;
  // Textos de varias líneas con tres comillas
  triple: boolean;
  // `…`: plantillas de JavaScript (con ${…} dentro) o textos tal cual de Go
  backtick: "template" | "raw" | null;
  // '…' es un texto (JavaScript, Python, PHP) o una sola letra (C, Java, Go; en Rust, 'a es otra cosa)
  single: "string" | "char";
  // /…/ puede ser una expresión regular
  regex: boolean;
}

const MASKS: Record<Language, MaskOptions> = {
  js: { slashes: true, hash: false, triple: false, backtick: "template", single: "string", regex: true },
  python: { slashes: false, hash: true, triple: true, backtick: null, single: "string", regex: false },
  ruby: { slashes: false, hash: true, triple: false, backtick: null, single: "string", regex: false },
  php: { slashes: true, hash: true, triple: false, backtick: null, single: "string", regex: false },
  go: { slashes: true, hash: false, triple: false, backtick: "raw", single: "char", regex: false },
  java: { slashes: true, hash: false, triple: true, backtick: null, single: "char", regex: false },
  csharp: { slashes: true, hash: false, triple: true, backtick: null, single: "char", regex: false },
  kotlin: { slashes: true, hash: false, triple: true, backtick: null, single: "char", regex: false },
  swift: { slashes: true, hash: false, triple: true, backtick: null, single: "char", regex: false },
  rust: { slashes: true, hash: false, triple: false, backtick: null, single: "char", regex: false },
  c: { slashes: true, hash: false, triple: false, backtick: null, single: "char", regex: false },
};

// Lo que puede ir justo antes de una expresión regular de JavaScript (si no, la / es una división)
const BEFORE_REGEX = /(^|[(,=:[!&|?{};+\-*%~^<>\n]|\b(return|typeof|case|of|do|else|throw|await|yield))$/;

// Quita los comentarios y los textos de varias líneas (los cambia por espacios, sin mover nada de sitio): un
// «export function» dentro de una plantilla o de un comentario no es una función del fichero. Si al final queda algo sin
// cerrar es que se ha perdido por el camino, y devuelve el texto como estaba
export function maskText(text: string, options: MaskOptions): string {
  const out: string[] = [];
  let kept = 0;
  const blank = (from: number, to: number) => {
    out.push(text.slice(kept, from), text.slice(from, to).replace(/[^\n]+/g, " "));
    kept = to;
  };
  // Si unas comillas (o una /) no se cierran en su línea, las siguientes de esa línea tampoco: no se vuelve a mirar
  const openUntil: Record<string, number> = {};
  // Dónde acaba un texto de una línea que empieza en «start», o -1
  const closing = (start: number, quote: string): number => {
    if (start < (openUntil[quote] || 0)) {
      return -1;
    }
    let inClass = false;
    let i = start + 1;
    for (; i < text.length && text[i] !== "\n"; i++) {
      const char = text[i];
      if (char === "\\") {
        i++;
      } else if (quote === "/" && char === "[") {
        inClass = true;
      } else if (quote === "/" && char === "]") {
        inClass = false;
      } else if (char === quote && !inClass) {
        return i;
      }
    }
    openUntil[quote] = i;
    return -1;
  };
  // Plantillas abiertas: dónde empezó la primera, y las llaves abiertas dentro de cada ${…}
  let templateStart = 0;
  const braces: number[] = [];
  let inTemplate = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inTemplate) {
      if (char === "\\") {
        i++;
      } else if (char === "`") {
        inTemplate = false;
        if (braces.length === 0) {
          blank(templateStart, i + 1);
        }
      } else if (char === "$" && text[i + 1] === "{") {
        braces.push(0);
        inTemplate = false;
        i++;
      }
      continue;
    }
    if (braces.length > 0 && (char === "{" || char === "}")) {
      if (char === "{") {
        braces[braces.length - 1]++;
      } else if (braces[braces.length - 1]-- === 0) {
        braces.pop();
        inTemplate = true;
      }
      continue;
    }
    if (options.triple && (char === '"' || char === "'") && text[i + 1] === char && text[i + 2] === char) {
      const end = text.indexOf(char.repeat(3), i + 3);
      if (end < 0) {
        return text;
      }
      blank(i, end + 3);
      i = end + 2;
    } else if (char === '"' || (char === "'" && options.single === "string")) {
      const end = closing(i, char);
      i = end < 0 ? i : end;
    } else if (char === "'") {
      if (text[i + 1] === "\\") {
        i += 3;
      } else if (text[i + 2] === "'") {
        i += 2;
      }
    } else if (char === "`" && options.backtick === "raw") {
      const end = text.indexOf("`", i + 1);
      if (end < 0) {
        return text;
      }
      blank(i, end + 1);
      i = end;
    } else if (char === "`" && options.backtick === "template") {
      inTemplate = true;
      if (braces.length === 0) {
        templateStart = i;
      }
    } else if ((options.slashes && char === "/" && text[i + 1] === "/") || (options.hash && char === "#" && text[i + 1] !== "[")) {
      let end = text.indexOf("\n", i);
      end = end < 0 ? text.length : end;
      if (braces.length === 0) {
        blank(i, end);
      }
      i = end - 1;
    } else if (options.slashes && char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) {
        return text;
      }
      if (braces.length === 0) {
        blank(i, end + 2);
      }
      i = end + 1;
    } else if (options.regex && char === "/" && BEFORE_REGEX.test(text.slice(Math.max(0, i - 12), i).replace(/[ \t]+$/, ""))) {
      const end = closing(i, "/");
      i = end < 0 ? i : end;
    }
  }
  if (inTemplate || braces.length > 0) {
    return text;
  }
  out.push(text.slice(kept));
  return out.join("");
}

interface Line {
  // Sin la sangría y recortada
  text: string;
  indent: number;
  number: number;
}

class Collector {
  symbols: CodeSymbol[] = [];
  imports = new Set<string>();
  names = new Set<string>();
  // Lo que se exporta aparte (export { a }, module.exports = { a })
  exported = new Set<string>();

  add(name: string | undefined, line: number, rank: number, parent?: string) {
    if (!name || name.length > MAX_NAME || HIDDEN.test(name) || this.symbols.length >= MAX_SYMBOLS) {
      return;
    }
    this.symbols.push(parent ? { name, line, rank, parent } : { name, line, rank });
  }

  addImport(spec: string | undefined) {
    if (spec && spec.length <= 200 && this.imports.size < MAX_IMPORTS) {
      this.imports.add(spec);
    }
  }

  addNames(list: string) {
    for (const part of list.split(",")) {
      const name = re(`^(?:type\\s+)?(${ID})`).exec(part.trim())?.[1];
      if (name && this.names.size < MAX_IMPORTS) {
        this.names.add(name);
      }
    }
  }
}

// Quita del principio las palabras de «words» y dice cuáles había
function takeWords(text: string, words: ReadonlySet<string>): { rest: string; taken: string[] } {
  const taken: string[] = [];
  let rest = text;
  for (;;) {
    const word = /^[a-z]+(?=\s)/.exec(rest)?.[0];
    if (!word || !words.has(word)) {
      return { rest, taken };
    }
    taken.push(word);
    rest = rest.slice(word.length).trimStart();
  }
}

// Lo que hay desde la línea «at» hasta la que lleva «end», junto en una (para los import de varias líneas)
function joinUntil(lines: Line[], at: number, end: RegExp): string {
  let joined = "";
  for (let i = at; i < lines.length && i < at + MAX_JOIN; i++) {
    joined += `${lines[i].text} `;
    if (end.test(lines[i].text)) {
      return joined;
    }
  }
  return lines[at].text;
}

// La clase en la que está cada línea, por la sangría: empieza en su declaración y acaba en la primera línea que vuelve a
// estar a su altura. «member» es la sangría de lo que tiene directamente dentro
interface Scope {
  name: string;
  indent: number;
  member: number | null;
  // Un trait: lo de dentro es público aunque no lo diga
  open?: boolean;
}

// ¿Esta línea está directamente dentro de la clase abierta? Cierra la que ya haya terminado
function inScope(scopes: Scope[], line: Line): Scope | null {
  while (scopes.length > 0 && line.indent <= scopes[scopes.length - 1].indent && !/^[{)]/.test(line.text)) {
    scopes.pop();
  }
  const scope = scopes[scopes.length - 1];
  if (!scope || line.indent <= scope.indent) {
    return null;
  }
  scope.member ??= line.indent;
  return line.indent === scope.member ? scope : null;
}

const JS_WORDS = new Set(["export", "default", "declare", "abstract", "async"]);
const JS_MEMBER_WORDS = new Set(["public", "protected", "private", "static", "async", "override", "readonly", "abstract", "get", "set", "declare"]);
const NOT_METHODS = new Set(["if", "for", "while", "switch", "return", "catch", "constructor", "super", "function", "new", "await", "throw", "else", "do", "try", "typeof", "import"]);
const JS_DECLARATION = re(`^(function\\s*\\*?|class|interface|type|const\\s+enum|enum|namespace|module|const|let|var)\\s*(?<=[\\s*])(${ID})`);
const JS_MEMBER = re(`^\\*?\\s*(${ID})\\s*(?:\\(|<|=\\s*(?:async\\s*)?(?:\\(|function\\b|${ID}\\s*=>))`);
const JS_ASSIGNED = re(`^(${ID})\\.(?:prototype\\.)?(${ID})\\s*=\\s*(async\\s+)?(function\\b|\\([^()]*\\)\\s*=>)?`);
const JS_SPEC = /\bfrom\s*["']([^"']+)["']/;

function readJs(lines: Line[], out: Collector, markup: boolean) {
  // En .vue y .svelte el código suele ir con sangría dentro de <script>
  const top = markup ? 2 : 0;
  const scopes: Scope[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const { text } = line;
    const requires = /\brequire\s*\(\s*["']([^"']+)["']/.exec(text) || /\bimport\s*\(\s*["']([^"']+)["']/.exec(text);
    out.addImport(requires?.[1]);
    const scope = inScope(scopes, line);
    if (scope) {
      const { rest, taken } = takeWords(text, JS_MEMBER_WORDS);
      const name = JS_MEMBER.exec(rest)?.[1];
      if (name && !taken.includes("private") && !name.startsWith("_") && !NOT_METHODS.has(name)) {
        out.add(name, line.number, 1, scope.name);
      }
      continue;
    }
    if (line.indent > top) {
      continue;
    }
    if (requires) {
      const names = /^(?:const|let|var)\s*\{([^}]*)\}/.exec(text);
      if (names) {
        out.addNames(names[1]);
      }
    }
    if (/^import\b(?!\s*\()/.test(text)) {
      const whole = joinUntil(lines, i, /["']/);
      out.addImport(JS_SPEC.exec(whole)?.[1] ?? /^import\s*["']([^"']+)["']/.exec(whole)?.[1]);
      const open = whole.indexOf("{");
      if (open >= 0) {
        out.addNames(whole.slice(open + 1).split("}")[0]);
      }
      continue;
    }
    if (/^export\s*(type\s*)?[{*]/.test(text)) {
      // export { a, b as c }, y lo que se vuelve a exportar de otro fichero
      const whole = joinUntil(lines, i, text.includes("*") ? /["']/ : /\}/);
      const spec = JS_SPEC.exec(whole)?.[1];
      out.addImport(spec);
      for (const part of (whole.split("{")[1] || "").split("}")[0].split(",")) {
        const words = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
        if (spec) {
          out.add(re(`^${ID}$`).exec(words[words.length - 1])?.[0], line.number, 1);
          out.addNames(words[0]);
        } else {
          out.exported.add(words[0]);
        }
      }
      continue;
    }
    const common = /^(?:module\.exports|exports\.default)\s*=\s*(.*)$/.exec(text);
    if (common) {
      if (common[1].startsWith("{")) {
        for (const part of joinUntil(lines, i, /\}/).split("{")[1].split("}")[0].split(",")) {
          out.exported.add(part.split(":").pop()!.trim());
        }
      } else {
        out.exported.add(re(`^${ID}`).exec(common[1])?.[0] || "");
      }
      continue;
    }
    const assigned = JS_ASSIGNED.exec(text.replace(/^module\.exports\./, "exports."));
    if (assigned) {
      if (assigned[1] === "exports") {
        out.add(assigned[2], line.number, assigned[4] ? 0 : 1);
      } else if (assigned[4]) {
        out.add(assigned[2], line.number, 1, assigned[1]);
      }
      continue;
    }
    const { rest, taken } = takeWords(text, JS_WORDS);
    const isExported = taken.includes("export");
    const declaration = JS_DECLARATION.exec(rest);
    if (!declaration) {
      if (taken.includes("default")) {
        out.exported.add(re(`^${ID}`).exec(rest)?.[0] || "");
      }
      continue;
    }
    const [whole, kind, name] = declaration;
    if (kind === "class") {
      scopes.push({ name, indent: line.indent, member: null });
      out.add(name, line.number, isExported ? 0 : 3);
    } else if (kind.startsWith("function")) {
      out.add(name, line.number, isExported ? 0 : 3);
    } else if (/^(const|let|var)$/.test(kind)) {
      const value = rest.slice(whole.length);
      const callable = value.includes("=>") || /=\s*(async\s+)?(function|class)\b/.test(value);
      if (callable || isExported) {
        out.add(name, line.number, isExported ? (callable ? 0 : 1) : 3);
      } else if (!requires) {
        // Un valor suelto solo cuenta si después se exporta; uno de varias líneas es algo más (la definición de una herramienta…)
        out.add(name, line.number, /[{[(]$/.test(value) ? 4 : 5);
      }
    } else {
      out.add(name, line.number, isExported ? 2 : 4);
    }
  }
}

function readPython(lines: Line[], out: Collector) {
  const scopes: Scope[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const { text } = line;
    const from = /^from\s+(\.*)([\w.]*)\s+import\b/.exec(text);
    if (from) {
      const whole = text.includes("(") ? joinUntil(lines, i, /\)/) : text;
      const names = whole.slice(whole.indexOf("import") + 6).replace(/[()]/g, "");
      // «from . import x» está en esta carpeta, y cada punto más es una por encima
      const base = `${from[1] ? (from[1].length > 1 ? "../".repeat(from[1].length - 1) : "./") : ""}${from[2].replace(/\./g, "/")}`;
      out.addImport(base);
      out.addNames(names);
      for (const name of names.split(",").slice(0, 50)) {
        const module = /^\s*(\w+)/.exec(name)?.[1];
        if (module) {
          out.addImport(`${base}${base === "" || base.endsWith("/") ? "" : "/"}${module}`);
        }
      }
      continue;
    }
    if (/^import\s/.test(text)) {
      for (const name of text.slice(7).split(",")) {
        out.addImport(/^\s*([\w.]+)/.exec(name)?.[1].replace(/\./g, "/"));
      }
      continue;
    }
    const scope = inScope(scopes, line);
    const found = re(`^(?:async\\s+)?(def|class)\\s+(${ID})`).exec(text);
    if (found && (scope || line.indent === 0)) {
      const [, kind, name] = found;
      const hidden = name.startsWith("_");
      if (scope && kind === "def") {
        if (!hidden) {
          out.add(name, line.number, 1, scope.name);
        }
      } else if (!scope) {
        out.add(name, line.number, hidden ? 3 : 0);
        if (kind === "class") {
          scopes.push({ name, indent: line.indent, member: null });
        }
      }
    } else if (line.indent === 0) {
      out.add(/^([A-Z][A-Z0-9_]{2,})\s*(?::[^=]{0,80})?=[^=]/.exec(text)?.[1], line.number, 2);
    }
  }
}

const TYPE_WORDS = new Set([
  "public", "protected", "private", "internal", "static", "final", "abstract", "sealed", "partial", "readonly", "open", "data", "inner", "override",
  "virtual", "async", "synchronized", "native", "default", "strictfp", "suspend", "inline", "operator", "infix", "tailrec", "external", "extern", "unsafe",
  "new", "implicit", "lazy", "case", "fileprivate", "mutating", "nonmutating", "class", "convenience", "required", "companion", "value", "annotation",
]);
const TYPE_DECLARATION = re(`^(@?interface|class|enum(?:\\s+class)?|record(?:\\s+(?:class|struct))?|struct|object|trait|protocol|extension|actor)\\s+(${ID})`);

// El nombre de lo que hay antes del primer paréntesis («public List<String> nombres(» → nombres), si parece una declaración
function nameBeforeParen(text: string): { name: string; words: number } | null {
  const open = text.indexOf("(");
  if (open <= 0) {
    return null;
  }
  let before = text.slice(0, open).trimEnd();
  if (/[="';{}]/.test(before)) {
    return null;
  }
  // Get<T>(
  if (before.endsWith(">")) {
    before = before.slice(0, before.lastIndexOf("<")).trimEnd();
  }
  const parts = before.split(/[\s*&]+/).filter(Boolean);
  const name = parts[parts.length - 1];
  return name ? { name, words: parts.length } : null;
}

// Java, C#, Kotlin y Swift: las clases, con lo que tengan de público
function readClasses(lines: Line[], out: Collector, language: "java" | "csharp" | "kotlin" | "swift") {
  const scopes: Scope[] = [];
  const functions = language === "kotlin" || language === "swift";
  for (const line of lines) {
    const { text } = line;
    if (/^(import|using)\s/.test(text)) {
      const spec = /^(?:import|using)\s+(?:static\s+)?([\w.]+)\s*;?/.exec(text)?.[1];
      if (spec) {
        out.addImport(spec.replace(/\./g, "/"));
        out.addNames(spec.slice(spec.lastIndexOf(".") + 1));
      }
      continue;
    }
    // Las anotaciones en la misma línea: @Override public void…
    const clean = text.replace(/^(?:@\w+\s+)+/, "");
    const scope = inScope(scopes, line);
    let { rest, taken } = takeWords(clean, TYPE_WORDS);
    // «class» está en la lista por los «class func» de Swift y los «data class» de Kotlin
    if (taken[taken.length - 1] === "class" && !/^(func|var|let)\b/.test(rest)) {
      rest = `class ${rest}`;
    }
    const hidden = taken.includes("private") || taken.includes("fileprivate");
    const type = TYPE_DECLARATION.exec(rest);
    if (type) {
      out.add(type[2], line.number, hidden ? 3 : scopes.length > 0 ? 2 : 0, scope ? scope.name : undefined);
      scopes.push({ name: type[2], indent: line.indent, member: null });
      continue;
    }
    if (hidden || (!scope && line.indent > 0)) {
      continue;
    }
    if (functions) {
      const name = re(`^(?:fun|func|def)\\s+(?:<[^<>]*>\\s*)?(?:${ID}\\.)?(${ID})`).exec(rest)?.[1];
      out.add(name, line.number, scope ? 1 : 0, scope?.name);
    } else if (scope) {
      const found = nameBeforeParen(rest);
      // Con una sola palabra es el constructor
      if (found && found.words > 1 && !NOT_METHODS.has(found.name) && re(`^${ID}$`).test(found.name)) {
        out.add(found.name, line.number, 1, scope.name);
      }
    }
  }
}

function readGo(lines: Line[], out: Collector) {
  let importing = false;
  for (const line of lines) {
    const { text } = line;
    if (importing || text.startsWith("import")) {
      out.addImport(/"([^"]+)"/.exec(text)?.[1]);
      importing = importing ? !text.startsWith(")") : /^import\s*\(\s*$/.test(text);
      continue;
    }
    if (line.indent > 0) {
      continue;
    }
    const open = (name: string) => /^\p{Lu}/u.test(name);
    const func = re(`^func\\s+(?:\\(\\s*(?:${ID}\\s+)?\\*?(${ID})[^)]*\\)\\s*)?(${ID})`).exec(text);
    if (func) {
      out.add(func[2], line.number, open(func[2]) ? (func[1] ? 1 : 0) : 3, func[1]);
      continue;
    }
    const type = re(`^type\\s+(${ID})`).exec(text)?.[1];
    out.add(type, line.number, type && open(type) ? 0 : 3);
  }
}

const RUST_WORDS = new Set(["async", "unsafe", "const", "extern", "default"]);

function readRust(lines: Line[], out: Collector) {
  const scopes: Scope[] = [];
  for (const line of lines) {
    const { text } = line;
    const scope = inScope(scopes, line);
    const pub = /^pub(\s*\([^)]*\))?\s+/.exec(text)?.[0] || "";
    const rest = text.slice(pub.length);
    const used = /^use\s+([\w:]+)/.exec(rest)?.[1];
    if (used) {
      out.addImport(used.replace(/^(crate|self|super)::/, "").replace(/:+/g, "/").replace(/\/$/, ""));
      continue;
    }
    if (line.indent === 0 && rest.startsWith("impl")) {
      // impl<T> Rasgo<T> for Tipo<T> {: lo que cuenta es el tipo
      const target = rest.includes(" for ") ? rest.slice(rest.indexOf(" for ") + 5) : rest.replace(/^impl\s*(<[^{]*?>\s+)?/, "");
      const name = re(`^(?:&|dyn\\s+)*(?:\\w+::)*(${ID})`).exec(target.trim())?.[1];
      if (name) {
        scopes.push({ name, indent: 0, member: null });
      }
      continue;
    }
    if (line.indent > 0 && !scope) {
      continue;
    }
    // const X: … es una constante; const fn, una función
    const { rest: item } = takeWords(rest, RUST_WORDS);
    const found = re(`^(fn|struct|enum|trait|type|mod|union|macro_rules!)\\s+(${ID})`).exec(item);
    if (!found) {
      continue;
    }
    const [, kind, name] = found;
    if (kind === "mod" && item.includes(";")) {
      out.addImport(`./${name}`);
    } else if (scope) {
      if ((pub || scope.open) && kind === "fn") {
        out.add(name, line.number, 1, scope.name);
      }
    } else {
      out.add(name, line.number, pub || kind === "macro_rules!" ? (kind === "type" ? 2 : 0) : 3);
      if (kind === "trait") {
        scopes.push({ name, indent: 0, member: null, open: true });
      }
    }
  }
}

const PHP_WORDS = new Set(["public", "protected", "private", "static", "final", "abstract", "readonly"]);

function readPhp(lines: Line[], out: Collector) {
  const scopes: Scope[] = [];
  for (const line of lines) {
    const { text } = line;
    const scope = inScope(scopes, line);
    const used = /^use\s+(?:function\s+|const\s+)?([\w\\]+)/.exec(text)?.[1];
    if (used && !scope) {
      out.addImport(used.replace(/^\\+/, "").replace(/\\+/g, "/"));
      out.addNames(used.slice(used.lastIndexOf("\\") + 1));
      continue;
    }
    if (/^(require|include)/.test(text)) {
      const file = /["']([^"']+)["']/.exec(text)?.[1];
      out.addImport(file ? `./${file.replace(/^[./]+/, "")}` : undefined);
      continue;
    }
    const { rest, taken } = takeWords(text, PHP_WORDS);
    const type = re(`^(class|interface|trait|enum)\\s+(${ID})`).exec(rest);
    if (type) {
      out.add(type[2], line.number, 0);
      scopes.push({ name: type[2], indent: line.indent, member: null });
      continue;
    }
    const name = re(`^function\\s+&?\\s*(${ID})`).exec(rest)?.[1];
    if (name && (scope || line.indent === 0) && !name.startsWith("__") && !taken.includes("private") && !taken.includes("protected")) {
      out.add(name, line.number, scope ? 1 : 0, scope?.name);
    }
  }
}

const NOT_C_FUNCTIONS = /^(if|for|while|switch|return|else|do|case|typedef|using|goto|sizeof|template|extern\s+"C"|#|@|[)}\]])/;

function readC(lines: Line[], out: Collector, header: boolean) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const { text } = line;
    if (text.startsWith("#")) {
      const spec = /^#\s*(?:include|import)\s*"([^"]+)"/.exec(text)?.[1];
      out.addImport(spec ? `./${spec.replace(/^\.\//, "")}` : undefined);
      continue;
    }
    if (line.indent > 0) {
      continue;
    }
    // typedef struct { … } Nombre;
    const typedef = re(`^\\}\\s*(${ID})\\s*;`).exec(text)?.[1];
    if (typedef) {
      out.add(typedef, line.number, 2);
      continue;
    }
    const type = re(`^(?:typedef\\s+)?(?:class|struct|enum(?:\\s+class)?|union|namespace|@interface|@implementation|@protocol)\\s+(${ID})`).exec(text)?.[1];
    if (type && !text.includes("(") && !text.includes(";")) {
      out.add(type, line.number, 2);
      continue;
    }
    if (NOT_C_FUNCTIONS.test(text) || (text.endsWith(";") && !header)) {
      continue;
    }
    const found = nameBeforeParen(text);
    // Al estilo de GNU, el tipo va solo en la línea de arriba
    const typeAbove = i > 0 && lines[i - 1].number === line.number - 1 && lines[i - 1].indent === 0 && /^[\w\s*]+$/.test(lines[i - 1].text);
    const parts = found ? found.name.split("::") : [];
    const name = parts[parts.length - 1];
    // Con una palabra en mayúsculas suele ser una macro
    if (!found || !re(`^~?${ID}$`).test(name) || (found.words < 2 && parts.length < 2 && (!typeAbove || /^[A-Z0-9_]+$/.test(name)))) {
      continue;
    }
    const parent = parts.length > 1 && re(`^${ID}$`).test(parts[parts.length - 2]) ? parts[parts.length - 2] : undefined;
    if (!name.startsWith("~") && name !== parent) {
      out.add(name, line.number, text.startsWith("static") ? 3 : parent ? 1 : 0, parent);
    }
  }
}

function readRuby(lines: Line[], out: Collector) {
  const scopes: Scope[] = [];
  for (const line of lines) {
    const { text } = line;
    const spec = /^require(_relative)?\s*\(?\s*["']([^"']+)["']/.exec(text);
    if (spec) {
      out.addImport(spec[1] ? `./${spec[2].replace(/^\.\//, "")}` : spec[2]);
      continue;
    }
    const scope = inScope(scopes, line);
    const type = re(`^(class|module)\\s+(?:${ID}::)*(${ID})`).exec(text);
    if (type) {
      out.add(type[2], line.number, 0);
      scopes.push({ name: type[2], indent: line.indent, member: null });
      continue;
    }
    const name = re(`^def\\s+(?:\\w+\\.)?(${ID})`).exec(text)?.[1];
    if (name && name !== "initialize" && (scope || line.indent === 0)) {
      out.add(name, line.number, scope ? 1 : 0, scope?.name);
    }
  }
}

// Un trozo de un texto largo, para V8, sigue sujetando el texto entero en memoria: guardar los nombres de un fichero sería
// guardar el fichero. Así se queda solo el trozo
function detach(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

const GENERATED = /@generated|\bdo not edit\b|\bautogenerated\b|\bauto-generated\b|generated by\b/i;

// Lo que hay en un fichero de código. «file» es su ruta (cuenta la extensión)
export function readSymbols(file: string, text: string): CodeFile {
  const ext = extension(file);
  const language = Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext] : null;
  let count = text === "" ? 0 : 1;
  for (let at = text.indexOf("\n"); at >= 0 && at < text.length - 1; at = text.indexOf("\n", at + 1)) {
    count++;
  }
  const generated = (text.length > 5000 && text.length / count > 200) || GENERATED.test(text.slice(0, 600));
  if (!language || (generated && text.length / count > 200)) {
    return { symbols: [], imports: [], names: [], lines: count, generated };
  }

  const masked = maskText(text, MASKS[language]);
  const lines: Line[] = [];
  let number = 0;
  for (let start = 0; start < masked.length && lines.length < MAX_LINES; ) {
    let end = masked.indexOf("\n", start);
    end = end < 0 ? masked.length : end;
    number++;
    // Solo el principio de la línea: lo que declara algo está ahí
    const raw = masked.slice(start, Math.min(end, start + MAX_LINE));
    start = end + 1;
    const clean = raw.trim();
    if (clean !== "") {
      const space = raw.slice(0, raw.length - raw.trimStart().length);
      lines.push({ text: clean, indent: space.replace(/\t/g, "    ").length, number });
    }
  }

  const out = new Collector();
  if (language === "js") {
    readJs(lines, out, ext === "vue" || ext === "svelte" || ext === "astro");
  } else if (language === "python") {
    readPython(lines, out);
  } else if (language === "go") {
    readGo(lines, out);
  } else if (language === "rust") {
    readRust(lines, out);
  } else if (language === "php") {
    readPhp(lines, out);
  } else if (language === "c") {
    readC(lines, out, /^h/.test(ext));
  } else if (language === "ruby") {
    readRuby(lines, out);
  } else {
    readClasses(lines, out, language);
  }

  // Lo que se exporta aparte sube a público, y lo que solo contaba si se exportaba (5) se quita. Los nombres repetidos (las
  // versiones de una función con distintos parámetros), una vez
  const seen = new Set<string>();
  const symbols: CodeSymbol[] = [];
  for (const symbol of out.symbols) {
    const key = `${symbol.parent || ""}.${symbol.name}`;
    if (!symbol.parent && out.exported.has(symbol.name)) {
      symbol.rank = symbol.rank >= 4 ? 1 : 0;
    }
    if (symbol.rank < 5 && !seen.has(key)) {
      seen.add(key);
      if (symbol.parent) {
        symbol.parent = detach(symbol.parent);
      }
      symbols.push(symbol);
    }
  }
  return { symbols: symbols.map((symbol) => ({ ...symbol, name: detach(symbol.name) })), imports: [...out.imports].map(detach), names: [...out.names].map(detach), lines: count, generated };
}
