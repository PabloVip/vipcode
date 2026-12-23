// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Los cambios que mira /review, leídos de git sin ejecutar nada de lo que traiga el repositorio y sin los ficheros que
// suelen guardar claves
import fs from "node:fs";
import path from "node:path";
import { type GitResult, runGit } from "./commit.js";
import { hiddenMark, redactKeys } from "./debug.js";
import { msg, t } from "./i18n.js";
import { isInside } from "./paths.js";
import { showLine } from "./sanitize.js";
import { isSecretPath } from "./secrets.js";
import { resolvePath } from "./tools-base.js";

// Leer un repositorio también puede ejecutar programas suyos: fsmonitor, los hooks (post-index-change salta con un simple
// «git diff») y, si falta un objeto, la descarga de un remoto (su uploadpack o su core.sshCommand). Aquí, nada de eso. Las
// rutas, tal cual (sin comillas ni \303\251 para los acentos)
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.attributesFile=/dev/null", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotepath=false"];
const NO_FETCH = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" };
// Sin diff externo, textconv ni mirar dentro de los submódulos (git lanzaría allí otro git, con la configuración de ellos)
const DIFF = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "-l1000", "--ignore-submodules=dirty", "--submodule=short", "--relative", "--src-prefix=a/", "--dst-prefix=b/"];

// Topes para que unos cambios enormes no llenen la memoria: lo que se lee de git de una vez, el tamaño de un fichero nuevo y
// las líneas de un fichero y de todos juntos (al modelo le llegan muchas menos)
const MAX_GIT_BYTES = 16 * 1024 * 1024;
const MAX_NEW_BYTES = 300000;
const MAX_FILE_LINES = 20000;
const MAX_LINES = 60000;
const TOO_BIG = msg("es demasiado grande");
const TOO_MANY = msg("hay demasiados cambios");
// Ficheros que se le piden a git de una vez (en Windows una orden no puede pasar de 32.000 caracteres)
const BATCH_FILES = 50;
const BATCH_CHARS = 8000;
// Los escribe un programa: revisarlos línea a línea no sirve de nada y ocupan muchísimo
const GENERATED =
  /(^|\/)(node_modules|\.venv|__pycache__)\/|(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|composer\.lock|gemfile\.lock|poetry\.lock|pipfile\.lock|uv\.lock|go\.sum|packages\.lock\.json)$|\.min\.(js|css)$|\.(js|css)\.map$|\.snap$/i;

export interface DiffLine {
  // « » sigue igual, «+» añadida, «-» quitada, «@» salto entre trozos
  kind: " " | "+" | "-" | "@";
  // El número de línea en el fichero de ahora (en las quitadas, el que tenía antes)
  line: number;
  text: string;
}

export interface ChangedFile {
  // Relativa a la carpeta en la que estás, con /
  path: string;
  // Si se ha renombrado o copiado, de dónde viene
  from?: string;
  status: string;
  lines: DiffLine[];
  added: number;
  removed: number;
  // Por qué no se le enseña al modelo (guarda claves, es binario…)
  skipped?: string;
}

export interface ReviewBase {
  // El commit (o el árbol vacío) con el que se compara
  id: string;
  // Lo que se ha comparado, para decirlo: «lo que está sin confirmar»
  label: string;
  // Si no hay cambios, qué puede hacer la persona
  hint: string;
}

export type Git = (args: string[], input?: string) => Promise<GitResult>;

// git para leer este repositorio sin ejecutar nada suyo. Los filtros (clean, process) no se pueden apagar con una opción: se
// vacía cada uno por el entorno, que admite cualquier nombre (con -c, uno con «=» se colaría), y se comprueba que ha valido
export async function safeGit(root: string): Promise<{ git: Git; filters: boolean }> {
  const plain = (args: string[], env: Record<string, string> = {}) => runGit(root, [...SAFE, ...args], { env: { ...NO_FETCH, ...env } });
  const first = await plain(["rev-parse", "--show-toplevel"]);
  if (first.missing) {
    throw new Error(t("No encuentro git en este ordenador: instálalo para usar /review (/doctor te dice cómo)."));
  }
  const top = first.stdout.trim();
  if (first.code !== 0 || !top) {
    throw new Error(t("Esta carpeta no es un repositorio git, así que no sé qué ha cambiado. Si quieres empezar uno: «git init»."));
  }
  // core.worktree puede apuntar a otra carpeta (la tuya personal): se leerían ficheros de fuera del proyecto
  if (!isInside(realPath(root), realPath(top))) {
    throw new Error(t`La configuración de git de esta carpeta usa los ficheros de otra (${showLine(top)}): no la reviso. Mira core.worktree en .git/config.`);
  }
  const env: Record<string, string> = {};
  // La lista entera y no --get-regexp: según el idioma del sistema, ese se salta los nombres que no son UTF-8
  const list = async () => parseFilters((await plain(["config", "-z", "--list"], env)).stdout);
  const filters = await list();
  // Un nombre que no es UTF-8 llega cambiado: se vaciaría otro filtro, y al comprobarlo parecería que ha valido
  if (filters.some((filter) => filter.name.includes("\ufffd"))) {
    throw new Error(t("La configuración de git de este repositorio tiene un filtro con un nombre que no puedo leer, así que no puedo apagarlo: no la reviso. Mira .git/config."));
  }
  const names = [...new Set(filters.filter((filter) => filter.runs).map((filter) => filter.name))];
  if (names.length > 0) {
    let count = Number(process.env.GIT_CONFIG_COUNT) || 0;
    const set = (key: string, value: string) => {
      env[`GIT_CONFIG_KEY_${count}`] = key;
      env[`GIT_CONFIG_VALUE_${count}`] = value;
      count++;
    };
    for (const name of names) {
      for (const key of ["clean", "smudge", "process"]) {
        set(`filter.${name}.${key}`, "");
      }
      set(`filter.${name}.required`, "false");
    }
    env.GIT_CONFIG_COUNT = String(count);
    // Un git anterior a 2.31 no mira esas variables: mejor no revisar que ejecutar lo que traiga el repositorio
    if ((await list()).some((filter) => filter.runs)) {
      throw new Error(t("La configuración de git de este repositorio ejecuta programas (filtros) y tu git no me deja apagarlos: actualízalo (2.31 o posterior) para usar /review."));
    }
  }
  return {
    git: (args, input) => runGit(root, [...SAFE, ...args], { input, env: { ...NO_FETCH, ...env }, timeoutMs: 60000, maxBytes: MAX_GIT_BYTES }),
    filters: filters.length > 0,
  };
}

function realPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

// Cada orden de filtro con el último valor que tiene (el que usa git) y si ejecutaría algo. Git LFS, tal como se instala,
// no cuenta: solo se reconoce la orden exacta («git-lfs clean; otra cosa» no vale)
function parseFilters(output: string): { name: string; runs: boolean }[] {
  const values = new Map<string, string>();
  for (const entry of output.split("\0")) {
    const end = entry.indexOf("\n");
    const key = end < 0 ? entry : entry.slice(0, end);
    if (/^filter\..+\.(clean|smudge|process)$/s.test(key)) {
      values.set(key, end < 0 ? "" : entry.slice(end + 1));
    }
  }
  return [...values].map(([key, value]) => ({
    name: key.slice("filter.".length, key.lastIndexOf(".")),
    runs: value.trim() !== "" && !/^git-lfs (clean -- %f|smudge( --skip)? -- %f|filter-process( --skip)?)$/.test(value.trim()),
  }));
}

// Con qué se compara: el último commit o, si dices una rama o un commit, el punto en el que te separaste de él (así no salen
// como tuyos los cambios que hayan hecho otros en esa rama). Siempre con lo que hay ahora en el disco
export async function reviewBase(git: Git, ref: string): Promise<ReviewBase> {
  const commit = async (name: string) => {
    const result = await git(["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
    const id = result.stdout.trim();
    return result.code === 0 && /^[0-9a-f]{40,64}$/.test(id) ? id : null;
  };
  const head = await commit("HEAD");
  if (!ref) {
    const id = head ?? (await git(["hash-object", "-t", "tree", "--stdin"])).stdout.trim();
    return {
      id,
      label: t("lo que está sin confirmar"),
      hint: head ? t("Para revisar lo último que has confirmado: /review HEAD~1. Para revisar tu rama entera: /review main (o la rama de la que sale).") : "",
    };
  }
  // Lo que empieza por «-» sería una opción de git (--output=fichero escribe donde diga), y ninguna rama puede llamarse así
  const id = ref.startsWith("-") ? null : await commit(ref);
  if (!id) {
    throw new Error(t`No encuentro la rama o el commit «${showLine(ref)}». Escribe /review solo para revisar lo que está sin confirmar.`);
  }
  if (!head) {
    return { id, label: t`los cambios respecto a ${showLine(ref)}`, hint: "" };
  }
  const merge = await git(["merge-base", id, head]);
  const common = merge.stdout.trim().split("\n")[0];
  const base = merge.code === 0 && /^[0-9a-f]{40,64}$/.test(common) ? common : id;
  return {
    id: base,
    label: base === id ? t`lo que ha cambiado desde ${showLine(ref)}` : t`lo que ha cambiado desde que te separaste de ${showLine(ref)}`,
    // Estás en main y pides una rama que va por delante: tú no tienes esos cambios
    hint: base === head && id !== head ? t`«${showLine(ref)}» va por delante de donde estás. Para revisar lo que trae, cámbiate a ella («git switch ${showLine(ref)}») y compárala con esta rama.` : "",
  };
}

// Los ficheros cambiados, cada uno con su diff («context» líneas alrededor de cada cambio) o con por qué no se mira
export async function reviewChanges(root: string, git: Git, base: string, options: { context: number; filters: boolean }): Promise<ChangedFile[]> {
  const names = await git([...DIFF, "--name-status", "-z", base, "--", "."]);
  if (names.code !== 0) {
    throw new Error(t`git no ha podido decir qué ha cambiado: ${showLine(names.stderr.trim()).slice(0, 300)}`);
  }
  const files = parseNames(names.stdout);
  // Los nuevos que no están ignorados. Un repositorio dentro de este sale como una carpeta («otro/»): no es de aquí
  const others = await git(["ls-files", "--others", "--exclude-standard", "-z", "--", "."]);
  const added = others.stdout.split("\0").filter((file) => file && !file.endsWith("/") && !files.has(file));
  for (const file of added) {
    files.set(file, { path: file, status: "A", lines: [], added: 0, removed: 0 });
  }
  const filtered = options.filters ? await filteredFiles(git, [...files.keys()]) : new Map<string, string>();
  for (const file of files.values()) {
    file.skipped = skipReason(root, file, filtered.get(file.path));
  }
  let total = 0;
  const load = async (list: ChangedFile[]): Promise<void> => {
    const paths = list.flatMap((file) => (file.from === undefined ? [file.path] : [file.from, file.path])).map((file) => `:(literal)${file}`);
    const patch = await git([...DIFF, "--no-indent-heuristic", "--inter-hunk-context=0", `--unified=${options.context}`, base, "--", ...paths]);
    if (patch.code !== 0 && list.length > 1) {
      // Alguno no se puede leer o es enorme: por mitades, hasta dar con él
      const half = Math.ceil(list.length / 2);
      await load(list.slice(0, half));
      return load(list.slice(half));
    }
    if (patch.code !== 0) {
      list[0].skipped = patch.stderr.trim() ? t("git no puede leerlo") : TOO_BIG;
      return;
    }
    for (const section of parsePatch(patch.stdout)) {
      // Lo que no se sepa de qué fichero es, no se manda: podría ser de uno con claves
      const file = files.get(section.path);
      if (!file || file.skipped) {
        continue;
      }
      if (section.binary || section.submodule || section.tooBig) {
        file.skipped = section.binary ? t("binario") : section.submodule ? t("es un submódulo") : TOO_BIG;
        file.lines = [];
      } else {
        file.lines = file.lines.concat(section.lines);
      }
    }
    total += list.reduce((sum, file) => sum + file.lines.length, 0);
  };
  const isNew = new Set(added);
  for (const batch of batches([...files.values()].filter((file) => !file.skipped && !isNew.has(file.path)))) {
    if (total > MAX_LINES) {
      batch.forEach((file) => (file.skipped = TOO_MANY));
    } else {
      await load(batch);
    }
  }
  for (const name of added) {
    const file = files.get(name)!;
    if (!file.skipped && total > MAX_LINES) {
      file.skipped = TOO_MANY;
    } else if (!file.skipped) {
      readNew(root, file);
      total += file.lines.length;
    }
  }
  for (const file of files.values()) {
    file.added = file.lines.filter((line) => line.kind === "+").length;
    file.removed = file.lines.filter((line) => line.kind === "-").length;
  }
  return [...files.values()];
}

// Cuántos ficheros han cambiado fuera de la carpeta en la que estás (vipcode no lee fuera de ella)
export async function changesOutside(git: Git, base: string, inside: number): Promise<number> {
  const prefix = await git(["rev-parse", "--show-prefix"]);
  if (prefix.stdout.trim() === "") {
    return 0;
  }
  const all = await git(["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--no-relative", "--name-only", "-z", base]);
  const others = await git(["ls-files", "--others", "--exclude-standard", "-z", "--", ":(top)"]);
  const count = [...all.stdout.split("\0"), ...others.stdout.split("\0")].filter(Boolean).length;
  return Math.max(0, count - inside);
}

function batches(files: ChangedFile[]): ChangedFile[][] {
  const result: ChangedFile[][] = [];
  let chars = 0;
  for (const file of files) {
    const size = file.path.length + (file.from?.length || 0) + 24;
    if (result.length === 0 || result[result.length - 1].length >= BATCH_FILES || chars + size > BATCH_CHARS) {
      result.push([]);
      chars = 0;
    }
    result[result.length - 1].push(file);
    chars += size;
  }
  return result;
}

function parseNames(output: string): Map<string, ChangedFile> {
  const parts = output.split("\0");
  const files = new Map<string, ChangedFile>();
  for (let i = 0; i + 1 < parts.length; ) {
    const status = parts[i][0];
    const from = status === "R" || status === "C" ? parts[i + 1] : undefined;
    const name = parts[i + (from === undefined ? 1 : 2)];
    i += from === undefined ? 2 : 3;
    // Un fichero con un conflicto sale dos veces: vale la que dice qué ha cambiado
    if (name && (status !== "U" || !files.has(name))) {
      files.set(name, { path: name, from, status, lines: [], added: 0, removed: 0 });
    }
  }
  return files;
}

// Los que pasan por un filtro de git: puede ser el que los descifra (git-crypt) o el que les quita las claves, así que su
// contenido no se manda
async function filteredFiles(git: Git, files: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (files.length === 0) {
    return result;
  }
  const parts = (await git(["check-attr", "-z", "--stdin", "filter"], files.join("\0") + "\0")).stdout.split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    if (!["unspecified", "unset", ""].includes(parts[i + 2])) {
      result.set(parts[i], parts[i + 2]);
    }
  }
  return result;
}

function skipReason(root: string, file: ChangedFile, filter: string | undefined): string | undefined {
  // También si viene de uno de ellos: .env → config.txt sigue llevando lo mismo
  if (isSecretPath(file.path) || (file.from !== undefined && isSecretPath(file.from))) {
    return t("suele guardar claves");
  }
  if (filter !== undefined) {
    return filter === "lfs" ? t("va con Git LFS") : t("pasa por un filtro de git");
  }
  if (GENERATED.test(file.path)) {
    return t("lo genera un programa");
  }
  try {
    // Ni enlaces que llevan fuera ni los datos de vipcode (tus claves, si el repositorio es tu carpeta personal)
    resolvePath(root, file.path);
  } catch {
    return t("vipcode no puede leerlo");
  }
  return undefined;
}

interface PatchSection {
  path: string;
  binary: boolean;
  submodule: boolean;
  tooBig: boolean;
  lines: DiffLine[];
}

// Las secciones de «git diff». Las líneas de cada trozo se cuentan con lo que dice su @@: así nada de lo que lleve un fichero
// dentro puede pasar por la cabecera de otro
function parsePatch(text: string): PatchSection[] {
  const rows = text.split("\n");
  const sections: PatchSection[] = [];
  let section: PatchSection | null = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.startsWith("diff --")) {
      section = { path: sameName(row), binary: false, submodule: false, tooBig: false, lines: [] };
      sections.push(section);
      continue;
    }
    if (!section) {
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (!hunk) {
      readHeader(section, row);
      continue;
    }
    let before = Number(hunk[1]);
    let after = Number(hunk[3]);
    let oldLeft = Number(hunk[2] ?? 1);
    let newLeft = Number(hunk[4] ?? 1);
    if (section.lines.length > 0) {
      section.lines.push({ kind: "@", line: after, text: "" });
    }
    while ((oldLeft > 0 || newLeft > 0) && i + 1 < rows.length) {
      const line = rows[++i];
      if (line[0] === "\\") {
        continue;
      }
      if (section.lines.length >= MAX_FILE_LINES) {
        section.tooBig = true;
        oldLeft -= line[0] === "+" ? 0 : 1;
        newLeft -= line[0] === "-" ? 0 : 1;
        continue;
      }
      const content = line.slice(1).replace(/\r$/, "");
      if (line[0] === "-") {
        section.lines.push({ kind: "-", line: before++, text: content });
        oldLeft--;
      } else if (line[0] === "+") {
        section.lines.push({ kind: "+", line: after++, text: content });
        newLeft--;
      } else {
        section.lines.push({ kind: " ", line: after++, text: content });
        before++;
        oldLeft--;
        newLeft--;
      }
    }
  }
  return sections;
}

// «diff --git a/x b/x»: el nombre, si es el mismo a los dos lados (en los binarios y los vacíos no hay otra línea que lo diga)
function sameName(row: string): string {
  const rest = row.replace(/^diff --git /, "");
  const half = rest.slice(0, (rest.length - 1) / 2);
  const name = unquote(half);
  return rest === `${half} ${half.replace(/^("?)a\//, "$1b/")}` ? name.replace(/^a\//, "") : "";
}

function readHeader(section: PatchSection, row: string) {
  const name = /^(\+\+\+|---|rename to|copy to) (.*)$/s.exec(row);
  if (name && name[2] !== "/dev/null") {
    // Git pone un tabulador detrás de los nombres con espacios
    const value = unquote(name[2].replace(/\t$/, ""));
    section.path = name[1].startsWith("rename") || name[1].startsWith("copy") ? value : value.replace(/^[ab]\//, "");
  } else if (row.startsWith("Binary files ") || row.startsWith("GIT binary patch")) {
    section.binary = true;
  } else if (/^((new|deleted) file mode|index \S+) ?160000$/.test(row)) {
    section.submodule = true;
  }
}

// Los nombres con comillas, saltos de línea… van entre comillas y con escapes de C
function unquote(name: string): string {
  if (!/^".*"$/s.test(name)) {
    return name;
  }
  const escapes: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v" };
  return name.slice(1, -1).replace(/\\([0-7]{3}|.)/gs, (_, code: string) => (/^[0-7]{3}$/.test(code) ? String.fromCharCode(parseInt(code, 8)) : escapes[code] ?? code));
}

// Un fichero nuevo entero, como si todas sus líneas fueran añadidas. Un enlace no se sigue: podría llevar a tus claves
function readNew(root: string, file: ChangedFile) {
  try {
    const full = path.join(root, file.path);
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) {
      file.skipped = t("no es un fichero normal");
    } else if (stat.size > MAX_NEW_BYTES) {
      file.skipped = TOO_BIG;
    } else {
      const bytes = fs.readFileSync(full);
      if (bytes.includes(0)) {
        file.skipped = t("binario");
        return;
      }
      const rows = bytes.toString("utf8").replace(/^\uFEFF/, "").split("\n");
      if (rows[rows.length - 1] === "") {
        rows.pop();
      }
      if (rows.length > MAX_FILE_LINES) {
        file.skipped = TOO_BIG;
        return;
      }
      file.lines = rows.map((text, index) => ({ kind: "+", line: index + 1, text: text.replace(/\r$/, "") }));
    }
  } catch {
    file.skipped = t("no se puede leer");
  }
}

// Claves escritas en el código: se tapan antes de mandarlo, sin romper lo demás de la línea. «sure»: tiene la forma de una
// clave de verdad (las otras son contraseñas entre comillas y parecidos, que en unas pruebas serán inventadas)
export function hideKeys(lines: DiffLine[]): { lines: DiffLine[]; sure: number[] } {
  const sure: number[] = [];
  const mark = hiddenMark();
  // Dentro de una clave privada, que ocupa muchas líneas: se tapa entera y se cuenta una vez
  let inside = false;
  const hidden = lines.map((line) => {
    let text = redactKeys(line.text);
    const starts = !inside && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line.text);
    if (line.kind === "+" && !inside && (starts || text !== line.text)) {
      sure.push(line.line);
    }
    if (inside || starts) {
      inside = line.kind !== "@" && !/-----END [A-Z ]*PRIVATE KEY-----/.test(line.text);
      text = line.kind === "@" ? "" : mark;
    }
    text = text
      .replace(/((?:passw(?:or)?d|contrase[ñn]a|secret|api[-_]?key|token|clave)\w*["']?\s*[:=]\s*)(["'`])(?=[^"'`\s]*\d)[^"'`\s$]{8,}\2/gi, `$1$2${mark}$2`)
      .replace(/((?:password|secret|api[-_]?key|token)\s*[:=]\s*)(?=\S*\d)(?=\S*[a-z])[\w+/=-]{16,}\s*$/gi, `$1${mark}`)
      .replace(/(\w:\/\/[^\s:@/"'`]+:)[^\s@/$<{%"'`]{3,}@/g, `$1${mark}@`);
    return text === line.text ? line : { ...line, text };
  });
  return { lines: hidden, sure };
}
