// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// ¿Puede la carpeta .git de un proyecto hacer que git ejecute programas con solo mirar el repositorio (git status, diff, log o
// show)? Un proyecto descargado puede traer la suya, y esos comandos se aprueban solos. Si no es claramente un repositorio
// normal, se pregunta
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "./commit.js";
import { t } from "./i18n.js";
import { MAX_GIT_FILE, findGitFolder, oddGitDir, realPath, samePath } from "./git-folder.js";
import { isInside, realInside } from "./paths.js";
import { shellWords, splitCommand } from "./permissions.js";
import { readRegular, regularSize } from "./readfile.js";
import { checkIsolated, doubtsIn } from "./sandbox-guard.js";
import { showLine } from "./sanitize.js";
import { projectTrust } from "./trust.js";

// Lo que puede llevar la configuración de un repositorio, como «sección.nombre=valor» (sin lo que va entre comillas en la
// sección: el nombre del remoto, de la rama…). Es una lista de lo que se deja pasar y no de lo que se prohíbe: cada versión
// de git puede traer otra forma de ejecutar programas (la 2.54, los hooks en la configuración), y lo desconocido se pregunta.
// Están también las que ejecutan algo pero no al mirar (alias, editor, merge.*.driver…), porque son de lo más normal
const NORMAL = [
  // Secciones en las que nada se ejecuta al mirar el repositorio
  /^(user|author|committer|branch|url|alias|advice|color|column|pull|push|fetch|rebase|commit|tag|log|status|init|i18n|index|pack|rerere|stash|checkout|worktree|merge|mergetool|difftool|guitool|gui|gitk|submodule|format|pretty|apply|am|blame|grep|notes|gc|maintenance|feature|receive|transfer|sendemail|interactive|trailer|extensions|fsmonitor|clean|clone|fsck|help|pager|revert|review|safe|sequence|uploadpack|versionsort|commitgraph|splitindex|bash|spice)\./,
  // Menos lo que escribe en el fichero que diga (las cookies) o manda la conexión a otro servidor
  /^http\.(?!(cookiefile|savecookies|curloptresolve)=)/,
  // De otros programas. Ninguna sección ni opción de git lleva un guion
  /^(svn|github|gitlab|hub|gitflow|gitbutler|gitreview|tgit|bugtraq|magit|forge|[a-z0-9]+-[a-z0-9-]+)\./,
  /^(core|remote|diff)\.[a-z0-9]+-[a-z0-9-]+=/,
  /^core\.(repositoryformatversion|usereplacerefs|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|protecthfs|protectntfs|symlinks|autocrlf|eol|safecrlf|checkroundtripencoding|hidedotfiles|longpaths|fscache|quotepath|untrackedcache|preloadindex|trustctime|checkstat|ignorestat|sparsecheckout|sparsecheckoutcone|splitindex|commitgraph|multipackindex|compression|loosecompression|bigfilethreshold|deltabasecachelimit|packedgitlimit|packedgitwindowsize|sharedrepository|attributesfile|excludesfile|whitespace|commentchar|commentstring|abbrev|notesref|fsync|fsyncmethod|fsyncobjectfiles|warnambiguousrefs|hookspath|editor|pager)=/,
  // El vigilante de ficheros que trae git, no un programa
  /^core\.fsmonitor=(true|false|yes|no|on|off|0|1|)$/i,
  /^remote\.(url|pushurl|fetch|push|mirror|prune|prunetags|tagopt|skipdefaultupdate|skipfetchall|followremotehead|serveroption|proxy|proxyauthmethod|lfsurl|lfspushurl|pushdefault)=/,
  // Con lo que git se conecta a un remoto. Mirando solo se conecta en un clon parcial, y ese se pregunta siempre
  /^(core\.(sshcommand|gitproxy|askpass)|remote\.(uploadpack|receivepack|vcs)|credential\.[a-z]+|protocol\.[a-z]+|ssh\.variant)=/,
  /^diff\.(algorithm|autorefreshindex|colormoved|colormovedws|context|dirstat|ignoresubmodules|indentheuristic|interhunkcontext|mnemonicprefix|noprefix|srcprefix|dstprefix|orderfile|relative|renamelimit|renames|statgraphwidth|statnamewidth|suppressblankempty|wserrorhighlight|tool|guitool|xfuncname|funcname|wordregex|binary|cachetextconv)=/,
  /^diff\.submodule=(short|log)$/,
  // Los hooks de la configuración (git 2.54), menos el que se ejecuta al mirar
  /^hook\.(command|enabled|parallel|jobs|event=(?!post-index-change$))/,
  // Git LFS, solo con las órdenes que él mismo escribe, y sus opciones (menos sus extensiones y transferencias a medida)
  /^filter\.required=/,
  /^filter\.(clean|smudge|process)=git-lfs (clean|smudge|smudge --skip|filter-process|filter-process --skip)( --)?( %f)?$/,
  /^lfs\.(repositoryformatversion|url|pushurl|access|locksverify|fetch[a-z]*|prune[a-z]*|storage|batch|concurrenttransfers|basictransfersonly|skipdownloaderrors|allowincompletepush|setlockablereadonly|sshtransfer|contenttype|activitytimeout|maxretries|maxretrydelay)=/,
  /^gpg\.(format|mintrustlevel|allowedsignersfile|revocationfile|program=(gpg2?|gpgsm|ssh-keygen)$)/,
];
// Un clon parcial: si le falta algo, git se conecta a por ello con solo mirar, y al recibirlo ejecuta hooks y escribe ficheros. Vale
// cualquiera de las tres (promisor-remote.c y setup.c, en el código de git)
const PARTIAL = /^(extensions\.partialclone|remote\.(promisor|partialclonefilter))=/;
// Las órdenes de git de aquí: ni hooks ni conexiones
const QUIET = { args: ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"], env: { GIT_NO_LAZY_FETCH: "1" } };

// Las que dicen qué fichero leer: si no es uno normal de dentro del repositorio, git enseñaría lo de fuera o no acabaría de leerlo
const FILES = /^(core\.(attributesfile|excludesfile)|diff\.orderfile)=/;
// Las de firmas suelen estar en tu carpeta personal, y no se enseñan: basta con que se puedan leer
const SIGNERS = /^gpg\.(allowedsignersfile|revocationfile)=/;

// Submódulos que se miran como mucho, y cuántos a la vez: cada uno son tres órdenes de git
const MAX_REPOS = 300;
const AT_ONCE = 8;

// Por qué git ejecutaría programas al mirar el repositorio de esta carpeta (o uno de sus submódulos), en pocas palabras, o null
// si es normal o no hay ninguno. La configuración la lee el propio git: así no hay forma de escribirla que él entienda y aquí no
export async function gitRisk(dir: string, seen = new Set<string>()): Promise<string | null> {
  // Antes de que git lea nada
  const folder = findGitFolder(dir);
  if (folder?.odd) {
    return folder.odd;
  }
  const [found, local] = await Promise.all([
    // Primero lo que no puede llevar saltos de línea: así el nombre de una carpeta no puede hacerse pasar por otra respuesta
    runGit(dir, ["rev-parse", "--is-inside-work-tree", "--absolute-git-dir", "--git-path", "hooks/post-index-change", "--show-cdup"], QUIET),
    runGit(dir, ["config", "--local", "--includes", "-z", "--list"], QUIET),
  ]);
  if (found.code !== 0) {
    // Si git no lo puede abrir, el comando tampoco debería poder; pero la shell puede usar otro git
    return hasGitEntry(dir) ? t("git no puede abrir el repositorio") : null;
  }
  const [inWorkTree, gitDir, hook, up = "", ...rest] = found.stdout.split(/\r?\n/);
  if (rest.join("") !== "" || rest.length > 1) {
    return t("no se entiende dónde está");
  }
  if (seen.has(gitDir)) {
    return null;
  }
  seen.add(gitDir);
  if (seen.size > MAX_REPOS) {
    return t("tiene demasiados submódulos para mirarlos");
  }
  // El que ha elegido git es otro (GIT_DIR, o un .git que no le vale)
  const odd = folder && samePath(realPath(gitDir), folder.dir) ? null : oddGitDir(realPath(gitDir));
  if (odd) {
    return odd;
  }
  // El hook que git ejecuta al refrescar el índice, también con un «git status» (en Windows puede ser un .exe)
  if ([hook, `${hook}.exe`].some((file) => fs.existsSync(path.resolve(dir, file)))) {
    return t("hook post-index-change");
  }
  const lists = [local];
  // La de cada carpeta de trabajo, si la hay
  const own = path.join(gitDir, "config.worktree");
  if (fs.existsSync(own)) {
    lists.push(await runGit(dir, ["config", "--file", own, "--includes", "-z", "--list"], QUIET));
  }
  if (lists.some((list) => list.code !== 0)) {
    return t("no se puede leer su configuración");
  }
  // En un worktree, git no hace caso al core.worktree de la configuración común (la del submódulo del que sale, por ejemplo)
  const linked = fs.existsSync(path.join(gitDir, "commondir"));
  const entries = lists.flatMap((list) => list.stdout.split("\0").filter(Boolean).map(parseEntry).filter((entry) => !(linked && list === local && entry.text.startsWith("core.worktree="))));
  // Antes que nada que pueda pedir lo que falta (con sparse-checkout, hasta la lista de ficheros)
  if (entries.some((entry) => PARTIAL.test(entry.text))) {
    return t("es un clon parcial, que se conecta al mirarlo");
  }
  if (folder?.linked && !isInside(folder.dir, folder.top)) {
    // Un .git que lleva fuera: vale si el otro lado dice que es este, como en un worktree (gitdir) o un submódulo (core.worktree)
    const back = readRegular(path.join(folder.dir, "gitdir"), MAX_GIT_FILE, false)?.trim();
    const worktrees = entries.filter((entry) => entry.text.startsWith("core.worktree="));
    if (!(back && samePath(realPath(path.resolve(folder.dir, back)), path.join(folder.top, ".git"))) && !worktrees.some((entry) => samePath(realPath(path.resolve(folder.dir, entry.value)), folder.top))) {
      return t(".git lleva a otro repositorio");
    }
  }
  const top = path.resolve(dir, up);
  for (const { key, text, value } of entries) {
    if (text.startsWith("core.worktree=")) {
      // Los ficheros están en otra carpeta: normal en un submódulo, y solo si esa carpeta es de este repositorio. Si no, un
      // «git diff» enseñaría ficheros de fuera del proyecto
      const other = await runGit(path.resolve(gitDir, value), ["rev-parse", "--absolute-git-dir"], QUIET);
      if (other.code !== 0 || other.stdout.trim() !== gitDir) {
        return "core.worktree";
      }
    } else if (!NORMAL.some((pattern) => pattern.test(text)) || (FILES.test(text) && !ownFile(top, value)) || (SIGNERS.test(text) && !readable(top, value))) {
      return showLine(key).slice(0, 80);
    }
  }
  if (inWorkTree !== "true") {
    return null;
  }
  // git status y git diff lanzan otro git en cada submódulo, con la configuración que tenga allí
  const files = await runGit(top, [...QUIET.args, "ls-files", "--stage", "-z"], QUIET);
  if (files.code !== 0) {
    return t("no se puede leer su índice");
  }
  const modules = files.stdout.split("\0").filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1));
  // Un nombre que no es UTF-8 no se puede comprobar
  const strange = modules.find((module) => module.includes("\ufffd"));
  if (strange) {
    return t`${showLine(strange).slice(0, 80)}: nombre de submódulo raro`;
  }
  const present = modules.filter((module) => mayExist(path.join(top, module, ".git")));
  for (let i = 0; i < present.length; i += AT_ONCE) {
    const batch = present.slice(i, i + AT_ONCE);
    const risks = await Promise.all(batch.map((module) => gitRisk(path.join(top, module), seen)));
    const at = risks.findIndex(Boolean);
    if (at >= 0) {
      return `${showLine(batch[at]).slice(0, 80)}: ${risks[at]}`;
    }
  }
  return null;
}

// Un fichero normal de dentro del repositorio, o uno que no existe. Lo que empieza por ~, % o : lo cambia git por otra cosa
function ownFile(top: string, value: string): boolean {
  if (/^[~%:]/.test(value)) {
    return false;
  }
  const file = path.resolve(top, value);
  if (value === "" || !fs.existsSync(file)) {
    return true;
  }
  return !fs.statSync(file).isDirectory() && readable(top, value) && realInside(file, top);
}

function readable(top: string, value: string): boolean {
  const size = regularSize(path.resolve(top, value.replace(/^~(?=[/\\]|$)/, os.homedir())));
  return !/^(~[^/\\]|%|:)/.test(value) && size !== null && size <= MAX_GIT_FILE;
}

// «filter.lfs.clean\ngit-lfs clean» → filter.clean=git-lfs clean. Una opción sin valor es «true»
function parseEntry(entry: string): { key: string; text: string; value: string } {
  const end = entry.indexOf("\n");
  const key = end < 0 ? entry : entry.slice(0, end);
  const value = end < 0 ? "true" : entry.slice(end + 1);
  return { key, value, text: `${key.slice(0, key.indexOf("."))}.${key.slice(key.lastIndexOf(".") + 1)}=${value}` };
}

// Sin permiso para mirarlo, puede que sí
function mayExist(file: string): boolean {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

function hasGitEntry(dir: string): boolean {
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    if ([".git", "HEAD"].some((name) => mayExist(path.join(current, name)))) {
      return true;
    }
    if (path.dirname(current) === current) {
      return false;
    }
  }
}

// ¿Has dicho que te fías del git de esta carpeta? Vale lo que hayas dicho del proyecto («root») si está dentro de él; si no, lo que
// hayas dicho de ella: confiar en un proyecto no es confiar en otro al que se llegue con cd
export function trustsGit(root: string, folder: string): boolean {
  // Lo que haya aparecido con un comando aislado en marcha quita la confianza
  checkIsolated();
  const real = realPath(folder);
  if (isInside(real, realPath(root)) && projectTrust(root).gitTrusted) {
    return true;
  }
  const top = findGitFolder(real)?.top;
  return [real, top].some((dir) => dir !== undefined && projectTrust(dir).gitTrusted);
}

// Lo mismo que gitRisk para un comando, en todas las carpetas en las que usa git: la suya y las que nombre con cd o con «git -C».
// Con «root», menos en las que ya has dicho que te fías
export async function commandGitRisk(command: string, cwd: string, root?: string): Promise<string | null> {
  if (!/\bgit\b/i.test(command)) {
    return null;
  }
  const folders = new Set([cwd]);
  // null: no se sabe a dónde ha ido («cd -», con variables o comodines, o a una carpeta que aún no existe). Eso no es un riesgo:
  // de serie nada con cd ni con -C se aprueba solo, y lo que hayas permitido tú (una regla, /yolo, un hook) sigue valiendo
  let current: string | null = cwd;
  for (const part of splitCommand(command)) {
    const moves = /^(cd|chdir|pushd|sl|set-location|push-location)\b/i.test(part);
    if (!moves && !/^\S*[Gg][Ii][Tt]\S*\s+(-\S+\s+)*-C/.test(part)) {
      continue;
    }
    const words = shellWords(part) || [];
    const names = moves ? words.slice(1).filter((word) => !/^(-|\/d$)/i.test(word)).slice(-1) : words.filter((_, i) => words[i - 1] === "-C");
    const known: boolean = names.length > 0 && (current !== null || path.isAbsolute(names[0]));
    let folder: string | null = known ? path.resolve(current ?? "", ...names) : null;
    if (folder !== null && fs.existsSync(folder)) {
      folders.add(folder);
    } else {
      folder = null;
    }
    if (moves) {
      current = folder;
    }
  }
  for (const folder of folders) {
    const risk = await gitRisk(folder);
    if (risk && !(root !== undefined && trustsGit(root, folder))) {
      return risk;
    }
  }
  return null;
}

// Para lo que se ejecuta sin preguntar (los hooks y los !`comando` de tus comandos). gitRisk no mira los hooks de git, porque lo
// normal es tenerlos, pero uno que acaba de aparecer con un comando aislado en marcha no lo has puesto tú
export async function unattendedGitRisk(command: string, root: string): Promise<string | null> {
  return (await commandGitRisk(command, root, root)) ?? (/\bgit\b/i.test(command) && !trustsGit(root, root) ? doubtsIn(root) : null);
}
