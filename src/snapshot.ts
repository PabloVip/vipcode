// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { debugLog } from "./debug.js";
import { t } from "./i18n.js";
import { TOO_LONG, oddForGit } from "./odd-files.js";
import { SNAPSHOTS_DIR } from "./paths.js";
import { findProgram } from "./shell.js";

// Carpetas que no se guardan en las instantáneas (además de lo que diga el .gitignore del proyecto)
const DEFAULT_EXCLUDES = [
  "node_modules/",
  ".venv/",
  "venv/",
  "__pycache__/",
  ".next/",
  ".nuxt/",
  ".turbo/",
  ".cache/",
  "target/",
  "dist/",
  "build/",
  "coverage/",
  ".DS_Store",
  "*.log",
];

// Las que son carpetas
const HEAVY = DEFAULT_EXCLUDES.filter((name) => name.endsWith("/")).map((name) => name.slice(0, -1));

// Atributos que mandan sobre los del proyecto (info/attributes): que git no toque los ficheros al guardarlos ni al sacarlos
const RAW_ATTRIBUTES = "* -text -working-tree-encoding -ident -filter";

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
  // Se ha parado porque tardaba demasiado
  timedOut: boolean;
}

interface Change {
  status: string;
  file: string;
  repo: boolean;
}

// Lo que se guarda de un repositorio que aún no tiene commits: solo que está ahí
const NO_COMMIT = `${"0".repeat(39)}1`;

// Más repositorios sin commits que estos no caben en una orden
const MAX_BARE = 200;

// Qué hay en una ruta, sin seguir enlaces; undefined si no hay nada (tampoco si lo que tendría que ser su carpeta es un fichero)
function statOf(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOTDIR") {
      return undefined;
    }
    throw err;
  }
}

// ¿No hay nada dentro, salvo carpetas vacías?
function onlyFolders(dir: string): boolean {
  return fs.readdirSync(dir, { withFileTypes: true }).every((entry) => entry.isDirectory() && onlyFolders(path.join(dir, entry.name)));
}

// Borra carpetas vacías. Si entretanto ha aparecido algo dentro, rmdir falla y no se pierde
function removeFolders(dir: string) {
  for (const name of fs.readdirSync(dir)) {
    removeFolders(path.join(dir, name));
  }
  fs.rmdirSync(dir);
}

// ¿Es uno de los repositorios de estos cambios, o algo que estaba en su carpeta? No se deshace: lo que tenga dentro (su historial, lo
// que hayas hecho en él) no está en las instantáneas y se perdería
function inRepo(changes: Change[]): (change: Change) => boolean {
  const repos = changes.filter((change) => change.repo).map((change) => change.file);
  return ({ file }) => repos.some((repo) => file === repo || file.startsWith(`${repo}/`));
}

// Instantáneas del proyecto en un repositorio git aparte (~/.vipcode/snapshots), sin tocar tu .git
export class Snapshots {
  private gitDir: string;
  private ready: Promise<boolean> | null = null;
  disabledReason = "";
  // Lo que tarda como mucho en guardar los ficheros
  maxMs = 60000;
  // Avisa, una sola vez, de que en esta carpeta no se pueden hacer
  onDisabled: (reason: string) => void = () => {};
  private told = false;

  constructor(
    private root: string,
    private enabled: boolean,
  ) {
    const hash = crypto.createHash("sha1").update(root).digest("hex").slice(0, 16);
    this.gitDir = path.join(SNAPSHOTS_DIR, hash);
  }

  private git(args: string[], timeoutMs = 30000, input?: string, env: Record<string, string> = {}): Promise<GitResult> {
    return new Promise((resolve) => {
      const child = execFile(
        findProgram("git") || "git",
        ["--git-dir", this.gitDir, "--work-tree", this.root, "-c", "core.autocrlf=false", "-c", "core.quotepath=false", "-c", "core.hooksPath=/dev/null", ...args],
        {
          cwd: this.root,
          timeout: timeoutMs,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", ...env },
        },
        (err, stdout, stderr) => {
          let code = 0;
          if (err) {
            code = typeof (err as any).code === "number" ? (err as any).code : 1;
          }
          resolve({ code, stdout: String(stdout), stderr: String(stderr), timedOut: err?.killed === true && typeof err.code !== "string" });
        },
      );
      if (input !== undefined) {
        child.stdin?.end(input);
      }
    });
  }

  available(): Promise<boolean> {
    if (!this.ready) {
      this.ready = this.init();
    }
    return this.ready;
  }

  private async init(): Promise<boolean> {
    if (!this.enabled) {
      this.disabledReason = t("desactivadas en la configuración (snapshot: false)");
      return false;
    }
    const resolved = path.resolve(this.root);
    if (resolved === path.resolve(os.homedir()) || resolved === path.parse(resolved).root) {
      this.disabledReason = t("la carpeta es demasiado grande (tu carpeta personal o la raíz)");
      return false;
    }
    const git = findProgram("git");
    const version = git !== null && (await new Promise<boolean>((resolve) => execFile(git, ["--version"], (err) => resolve(!err))));
    if (!version) {
      this.disabledReason = t("git no está instalado");
      return false;
    }
    if (!fs.existsSync(path.join(this.gitDir, "HEAD"))) {
      fs.mkdirSync(this.gitDir, { recursive: true });
      const result = await this.git(["init", "--quiet"]);
      if (result.code !== 0) {
        this.disabledReason = t`no se pudo crear el repositorio de instantáneas: ${result.stderr.trim()}`;
        return false;
      }
      fs.mkdirSync(path.join(this.gitDir, "info"), { recursive: true });
      fs.writeFileSync(path.join(this.gitDir, "info", "exclude"), `${DEFAULT_EXCLUDES.join("\n")}\n`);
      fs.writeFileSync(path.join(this.gitDir, "vipcode-root"), this.root);
    }
    // Los bytes tal cual: sin esto, un .gitattributes del proyecto (* text eol=crlf, working-tree-encoding…) haría que git
    // convirtiera los saltos de línea o la codificación al guardar o al restaurar, y estropearía, por ejemplo, un fichero UTF-16
    const attributes = path.join(this.gitDir, "info", "attributes");
    if (!fs.existsSync(attributes)) {
      fs.mkdirSync(path.dirname(attributes), { recursive: true });
      fs.writeFileSync(attributes, `${RAW_ATTRIBUTES}\n`);
    }
    return true;
  }

  // Guarda el estado actual de los ficheros; devuelve el id del árbol
  async track(): Promise<string | null> {
    if (!(await this.available())) {
      return null;
    }
    // Antes de que git lea el proyecto. Se mira cada vez: puede dejar de estar, o aparecer con lo que haga el agente
    const odd = await oddForGit(this.root, HEAVY);
    if (odd && odd !== TOO_LONG) {
      return this.disable(t`${odd}, y git se quedaría esperando o sin memoria al leerlo`);
    }
    this.disabledReason = "";
    if (!(await this.forgetNested())) {
      return null;
    }
    let add = odd ? null : await this.git(["add", "--all", "--", "."], this.maxMs);
    // Con un repositorio sin commits dentro del proyecto (un «git init» recién hecho), git no guarda nada: se deja fuera
    const bare = add && add.code !== 0 && !add.timedOut ? await this.withoutCommits() : [];
    if (bare.length > 0) {
      add = await this.git(["add", "--all", "--", ".", ...bare.map((dir) => `:(exclude,literal)${dir}`)], this.maxMs);
    }
    if (!add || add.timedOut) {
      this.ready = Promise.resolve(false);
      return this.disable(t("el proyecto es demasiado grande para hacerlas rápido"));
    }
    if (add.code !== 0) {
      debugLog("snapshot add", add.stderr);
      return null;
    }
    // Y se apunta que está, para que /undo sepa que no es suyo y lo diga
    const noted = bare.length > 0 ? await this.git(["update-index", "-z", "--index-info"], 30000, bare.map((dir) => `160000 ${NO_COMMIT}\t${dir}\0`).join("")) : add;
    if (noted.code !== 0) {
      debugLog("snapshot update-index", noted.stderr);
      return null;
    }
    const tree = await this.git(["write-tree"]);
    if (tree.code !== 0) {
      debugLog("snapshot write-tree", tree.stderr);
      return null;
    }
    return tree.stdout.trim();
  }

  // Los repositorios que hay dentro del proyecto y aún no tienen commits
  private async withoutCommits(): Promise<string[]> {
    const result = await this.git(["add", "--all", "--ignore-errors", "--", "."], this.maxMs, undefined, { LC_ALL: "C" });
    const found = [...result.stderr.matchAll(/^error: '(.+)\/' does not have a commit checked out$/gm)].map((match) => match[1]);
    return found.length <= MAX_BARE ? found : [];
  }

  // ¿Siguen guardadas? Las de hace más de una semana se van borrando
  async has(...trees: string[]): Promise<boolean> {
    if (!(await this.available())) {
      return false;
    }
    for (const tree of trees) {
      if ((await this.git(["cat-file", "-e", `${tree}^{tree}`])).code !== 0) {
        return false;
      }
    }
    return true;
  }

  private disable(reason: string): null {
    this.disabledReason = reason;
    if (!this.told) {
      this.told = true;
      this.onDisabled(reason);
    }
    return null;
  }

  // Quita del índice los repositorios que haya dentro del proyecto (submódulos y otros). Si ya están, «git add» lanza otro git
  // dentro de cada uno para ver si ha cambiado, y ese ejecuta lo que diga la configuración de allí. Como si fueran nuevos, solo
  // lee en qué commit están, que es lo único que guarda la instantánea
  private async forgetNested(): Promise<boolean> {
    const list = await this.git(["ls-files", "--stage", "-z"], 60000);
    const nested = list.stdout.split("\0").filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1));
    if (nested.some((file) => file.includes("\ufffd"))) {
      // Un nombre que no es UTF-8 no se podría quitar: mejor sin instantánea
      return false;
    }
    const result = list.code === 0 && nested.length > 0 ? await this.git(["update-index", "--force-remove", "-z", "--stdin"], 60000, `${nested.join("\0")}\0`) : list;
    if (result.code !== 0) {
      debugLog("snapshot ls-files", result.stderr);
    }
    return result.code === 0;
  }

  // Ficheros que cambian entre dos instantáneas: A añadido, M modificado, D borrado. «repo»: es un repositorio que hay dentro del
  // proyecto, del que solo se guarda en qué commit está
  async changes(from: string, to: string): Promise<Change[]> {
    const result = await this.git(["diff-tree", "-r", "--raw", "--no-renames", "-z", from, to]);
    if (result.code !== 0) {
      // Sin saber qué ha cambiado no se puede deshacer nada: seguir sería pisar lo que hayas hecho tú
      throw new Error(t`No se pueden comparar las instantáneas: ${result.stderr.trim() || t("error de git")}`);
    }
    const parts = result.stdout.split("\0").filter((part) => part.length > 0);
    const changes: Change[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      // «:100644 160000 <hash> <hash> M» y el nombre
      changes.push({ status: parts[i].slice(parts[i].lastIndexOf(" ") + 1), file: parts[i + 1], repo: /^:(160000 |\d+ 160000 )/.test(parts[i]) });
    }
    return changes;
  }

  // /undo y /redo: deshace solo lo que cambió entre dos instantáneas (de «expected» a «target»), y solo en los ficheros que
  // siguen como los dejó «expected». Lo que ha cambiado después (lo has editado tú, o lo cambió algo que siguió en marcha)
  // no se toca: se devuelve en «kept» para decirlo, con los repositorios (acabados en /). Volver todo el proyecto a «target» borraría
  // tu trabajo
  async revert(target: string, expected: string): Promise<{ files: string[]; kept: string[] }> {
    const current = await this.track();
    if (!current) {
      throw new Error(t`No se pueden restaurar las instantáneas: ${this.disabledReason || t("error de git")}`);
    }
    const changes = await this.changes(target, expected);
    const later = await this.changes(expected, current);
    const since = new Set(later.map((change) => change.file));
    const nested = inRepo([...changes, ...later]);
    const untouched = (change: Change) => !since.has(change.file) && !nested(change);
    // Lo que ya está como tiene que quedar no hace falta ni decirlo
    const pending = new Set((await this.changes(target, current)).map((change) => change.file));
    const blocked = await this.apply(target, changes.filter(untouched));
    const done = (change: Change) => untouched(change) && !blocked.has(change.file);
    // Lo que vuelve a estar ignorado (tu .env, si el modelo había tocado el .gitignore) no se queda en las instantáneas siguientes
    const ignoredNow = [...this.lastIgnored];
    for (let i = 0; i < ignoredNow.length; i += 200) {
      await this.git(["--literal-pathspecs", "rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...ignoredNow.slice(i, i + 200)]);
    }
    return {
      files: changes.filter((change) => done(change) && !this.lastIgnored.has(change.file)).map((change) => change.file),
      kept: changes.filter((change) => !done(change) && pending.has(change.file)).map((change) => (change.repo ? `${change.file}/` : change.file)),
    };
  }

  // Los ficheros nuevos que la última vuelta atrás no ha borrado porque las reglas de ahora los ignoran (tu .env, tus datos)
  private lastIgnored = new Set<string>();

  // Pone estos ficheros como están en «tree»: los que no existen allí (A) se borran y los demás se sacan de ella. Devuelve los que no
  // ha tocado porque en su sitio hay otra cosa
  private async apply(tree: string, all: Change[]): Promise<Set<string>> {
    this.lastIgnored = new Set();
    const blocked = this.shared(all);
    const changes = all.filter((change) => !blocked.has(change.file));
    const isRules = (change: Change) => path.basename(change.file) === ".gitignore";
    const added = changes.filter((change) => change.status === "A");
    const rest = changes.filter((change) => change.status !== "A");
    // Primero el .gitignore tal como estaba: lo que aparece como nuevo puede ser solo lo que ignoraba, si el modelo lo ha
    // reescrito. Eso no es de esta tarea (tu .env, tus datos) y no está en la instantánea: borrarlo sería perderlo
    this.remove(added.filter(isRules));
    const rules = new Set(rest.filter((change) => isRules(change) && this.free(change)));
    await this.checkout(tree, [...rules]);
    this.lastIgnored = await this.ignored(added.filter((change) => !isRules(change)).map((change) => change.file));
    // Lo nuevo se borra antes de sacar lo de antes: puede estar en su sitio (un fichero que el agente cambió por una carpeta)
    this.remove(added.filter((change) => !isRules(change) && !this.lastIgnored.has(change.file)));
    const others = rest.filter((change) => !rules.has(change));
    for (const change of others) {
      if (!this.free(change)) {
        blocked.add(change.file);
      }
    }
    await this.checkout(tree, others.filter((change) => !blocked.has(change.file)));
    return blocked;
  }

  // Un fichero que el agente cambió por una carpeta en la que ahora hay también algo que no es suyo. Se queda entera: quitar solo lo del
  // agente te dejaría sin lo de antes (en su sitio está tu trabajo) y sin lo de ahora
  private shared(changes: Change[]): Set<string> {
    const added = new Set(changes.filter((change) => change.status === "A").map((change) => change.file));
    const foreign = (dir: string): boolean =>
      fs.readdirSync(path.join(this.root, dir), { withFileTypes: true }).some((entry) => {
        const file = `${dir}/${entry.name}`;
        return entry.isDirectory() ? foreign(file) : !added.has(file);
      });
    const found = new Set<string>();
    for (const { status, file } of changes) {
      try {
        if (status !== "D" || !statOf(path.join(this.root, file))?.isDirectory() || !foreign(file)) {
          continue;
        }
      } catch {
        // Si no se puede mirar, tampoco se toca
      }
      found.add(file);
      for (const name of added) {
        if (name.startsWith(`${file}/`)) {
          found.add(name);
        }
      }
    }
    return found;
  }

  private remove(changes: Change[]) {
    for (const { file } of changes) {
      const abs = path.join(this.root, file);
      fs.rmSync(abs, { force: true });
      this.removeEmptyParents(path.dirname(abs));
    }
  }

  private async checkout(tree: string, changes: Change[]) {
    // De 200 en 200 para no pasarnos del límite de argumentos. Los nombres, tal cual: para git, «[id].tsx» es también «i.tsx»
    for (let i = 0; i < changes.length; i += 200) {
      const result = await this.git(["--literal-pathspecs", "checkout", tree, "--", ...changes.slice(i, i + 200).map((change) => change.file)]);
      if (result.code !== 0) {
        throw new Error(t`git checkout falló: ${result.stderr.trim()}`);
      }
    }
  }

  // ¿Se puede sacar este fichero sin llevarse nada por delante? «git checkout» borra lo que haya en su sitio, sea una carpeta con todo
  // lo que tenga dentro o un fichero que git ignora, y nada de eso está en las instantáneas
  private free(change: Change): boolean {
    const parts = change.file.split("/");
    try {
      let current = this.root;
      for (const part of parts.slice(0, -1)) {
        current = path.join(current, part);
        const stat = statOf(current);
        if (!stat?.isDirectory()) {
          return !stat;
        }
      }
      const abs = path.join(this.root, change.file);
      const stat = statOf(abs);
      if (stat?.isDirectory() && onlyFolders(abs)) {
        removeFolders(abs);
        return true;
      }
      // Si el mensaje lo borró (D), lo que hay ahora no lo dejó él
      return !stat || (change.status !== "D" && !stat.isDirectory());
    } catch {
      return false;
    }
  }

  // Cuáles de estos ficheros ignoran las reglas de ahora
  private async ignored(files: string[]): Promise<Set<string>> {
    if (files.length === 0) {
      return new Set();
    }
    const result = await this.git(["check-ignore", "--no-index", "--stdin", "-z"], 30000, `${files.join("\0")}\0`);
    // 0: alguno lo está; 1: ninguno. Con cualquier otra cosa no se puede saber: mejor no borrar nada
    if (result.code !== 0 && result.code !== 1) {
      debugLog("snapshot check-ignore", result.stderr);
      return new Set(files);
    }
    return new Set(result.stdout.split("\0").filter(Boolean));
  }

  private removeEmptyParents(dir: string) {
    let current = dir;
    while (current.startsWith(this.root + path.sep)) {
      try {
        if (fs.readdirSync(current).length > 0) {
          return;
        }
        fs.rmdirSync(current);
      } catch {
        return;
      }
      current = path.dirname(current);
    }
  }

  // Diff entre una instantánea y otra (o el estado actual)
  async diff(from: string, to?: string): Promise<string> {
    let target = to;
    if (!target) {
      target = (await this.track()) || undefined;
    }
    if (!target) {
      return "";
    }
    const result = await this.git(["diff", "--no-color", "--no-ext-diff", "--stat", "--patch", from, target]);
    return result.stdout;
  }

  // Limpia objetos viejos de vez en cuando para que no crezca sin fin
  async cleanup() {
    if (!(await this.available())) {
      return;
    }
    const stamp = path.join(this.gitDir, "vipcode-gc");
    try {
      if (Date.now() - fs.statSync(stamp).mtimeMs < 24 * 60 * 60 * 1000) {
        return;
      }
    } catch {
      // primera vez
    }
    fs.writeFileSync(stamp, String(Date.now()));
    await this.git(["gc", "--quiet", "--prune=7.days.ago"], 120000);
  }
}
