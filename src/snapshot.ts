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
import { checkIsolated } from "./sandbox-guard.js";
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

  private git(args: string[], timeoutMs = 30000, input?: string): Promise<GitResult> {
    checkIsolated();
    return new Promise((resolve) => {
      const child = execFile(
        findProgram("git") || "git",
        ["--git-dir", this.gitDir, "--work-tree", this.root, "-c", "core.autocrlf=false", "-c", "core.quotepath=false", "-c", "core.hooksPath=/dev/null", ...args],
        {
          cwd: this.root,
          timeout: timeoutMs,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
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
    const add = odd ? null : await this.git(["add", "--all", "--", "."], this.maxMs);
    if (!add || add.timedOut) {
      this.ready = Promise.resolve(false);
      return this.disable(t("el proyecto es demasiado grande para hacerlas rápido"));
    }
    if (add.code !== 0) {
      debugLog("snapshot add", add.stderr);
      return null;
    }
    const tree = await this.git(["write-tree"]);
    if (tree.code !== 0) {
      debugLog("snapshot write-tree", tree.stderr);
      return null;
    }
    return tree.stdout.trim();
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
      return [];
    }
    const parts = result.stdout.split("\0").filter((part) => part.length > 0);
    const changes: Change[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      // «:100644 160000 <hash> <hash> M» y el nombre
      changes.push({ status: parts[i].slice(parts[i].lastIndexOf(" ") + 1), file: parts[i + 1], repo: /^:(160000 |\d+ 160000 )/.test(parts[i]) });
    }
    return changes;
  }

  // Deja los ficheros como estaban en la instantánea; devuelve los que han cambiado
  async restore(tree: string): Promise<string[]> {
    const current = await this.track();
    if (!current) {
      throw new Error(t`No se pueden restaurar las instantáneas: ${this.disabledReason || t("error de git")}`);
    }
    const all = await this.changes(tree, current);
    const nested = inRepo(all);
    const changes = all.filter((change) => !nested(change));
    if (changes.length === 0) {
      return [];
    }
    await this.apply(tree, changes);
    // Lo ignorado no se queda en las instantáneas siguientes
    await this.git(["read-tree", tree]);
    return changes.map((change) => change.file).filter((file) => !this.lastIgnored.has(file));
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
    const apply = changes.filter(untouched);
    await this.apply(target, apply);
    // Lo que vuelve a estar ignorado (tu .env, si el modelo había tocado el .gitignore) no se queda en las instantáneas siguientes
    const ignoredNow = [...this.lastIgnored];
    for (let i = 0; i < ignoredNow.length; i += 200) {
      await this.git(["rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...ignoredNow.slice(i, i + 200)]);
    }
    return {
      files: apply.map((change) => change.file).filter((file) => !this.lastIgnored.has(file)),
      kept: changes.filter((change) => !untouched(change)).map((change) => (change.repo ? `${change.file}/` : change.file)),
    };
  }

  // Los ficheros nuevos que la última vuelta atrás no ha borrado porque las reglas de ahora los ignoran (tu .env, tus datos)
  private lastIgnored = new Set<string>();

  // Pone estos ficheros como están en «tree»: los que no existen allí (A) se borran y los demás se sacan de ella
  private async apply(tree: string, changes: Change[]) {
    this.lastIgnored = new Set();
    if (changes.length === 0) {
      return;
    }
    const remove = (file: string) => {
      const abs = path.join(this.root, file);
      fs.rmSync(abs, { force: true });
      this.removeEmptyParents(path.dirname(abs));
    };
    const added = changes.filter((change) => change.status === "A").map((change) => change.file);
    // Primero el .gitignore tal como estaba: lo que aparece como nuevo puede ser solo lo que ignoraba, si el modelo lo ha
    // reescrito. Eso no es de esta tarea (tu .env, tus datos) y no está en la instantánea: borrarlo sería perderlo
    for (const file of added.filter((name) => path.basename(name) === ".gitignore")) {
      remove(file);
    }
    const toCheckout = changes.filter((change) => change.status !== "A").map((change) => change.file);
    // De 200 en 200 para no pasarnos del límite de argumentos
    for (let i = 0; i < toCheckout.length; i += 200) {
      const result = await this.git(["checkout", tree, "--", ...toCheckout.slice(i, i + 200)]);
      if (result.code !== 0) {
        throw new Error(t`git checkout falló: ${result.stderr.trim()}`);
      }
    }
    const ignored = await this.ignored(added.filter((name) => path.basename(name) !== ".gitignore"));
    for (const file of added) {
      if (path.basename(file) !== ".gitignore" && !ignored.has(file)) {
        remove(file);
      }
    }
    this.lastIgnored = ignored;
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
