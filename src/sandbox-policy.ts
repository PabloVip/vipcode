// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { t } from "./i18n.js";
import { HOME_DIR, isInside, protectedDirs } from "./paths.js";
import { hooksPaths, realPath } from "./permissions.js";
import { readRegular } from "./readfile.js";
import type { NetworkAccess, SandboxSettings } from "./sandbox-config.js";
import { withoutSecrets } from "./shell.js";

// Qué puede hacer un comando aislado, igual para todos los sistemas: seatbelt.ts lo convierte en un perfil de macOS y
// bubblewrap.ts en las opciones de bwrap. Todas las rutas son las de verdad, sin enlaces simbólicos por el camino

export interface SandboxPolicy {
  root: string;
  network: NetworkAccess;
  // Donde se puede escribir: el proyecto, su repositorio si está fuera, las cachés y lo que digas en «write»
  writable: string[];
  // Lo que no se puede leer ni escribir
  hidden: string[];
  // Lo que está dentro de lo anterior pero no se toca: lo que git o vipcode ejecutarían después, ya sin aislar
  locked: string[];
  // Las carpetas internas de git en las que se puede escribir (para git commit)
  gitDirs: string[];
  // Las de tus ficheros (el proyecto y lo que digas en «write»), donde se busca lo que git o vipcode ejecutarían después
  open: string[];
  // La carpeta del repositorio del proyecto, que puede ser una de más arriba («» si no hay)
  repo: string;
  // Carpeta de temporales de este comando
  tmp: string;
  // Caché de npm, pip, cargo… de los comandos aislados
  cache: string;
}

// Lo que suele guardar claves, contraseñas o sesiones, desde tu carpeta personal
const SECRETS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".password-store",
  ".netrc",
  "_netrc",
  ".git-credentials",
  ".config/git/credentials",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".my.cnf",
  ".vault-token",
  ".config/gcloud",
  ".config/gh",
  ".config/hub",
  ".config/op",
  ".config/rclone",
  ".terraform.d/credentials.tfrc.json",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".gem/credentials",
  ".config/stripe",
  ".config/configstore",
  ".config/composer/auth.json",
  ".composer/auth.json",
  ".m2/settings.xml",
  ".gradle/gradle.properties",
  ".yarnrc.yml",
  ".s3cfg",
  ".boto",
  ".fly",
  ".kaggle",
  ".huggingface",
  ".cache/huggingface/token",
  ".cache/huggingface/stored_tokens",
  // Lo que has escrito en las terminales
  ".bash_history",
  ".bash_sessions",
  ".zsh_history",
  ".zsh_sessions",
  ".local/share/fish",
  ".python_history",
  ".node_repl_history",
  ".psql_history",
  ".mysql_history",
  ".sqlite_history",
  ".rediscli_history",
  ".irb_history",
  ".lesshst",
  // Los ficheros de arranque de las terminales: ahí se ponen las claves con «export» (el README lo aconseja)
  ".profile",
  ".bash_profile",
  ".bash_login",
  ".bashrc",
  ".zshenv",
  ".zprofile",
  ".zshrc",
  ".zlogin",
  ".config/fish",
  // Las cuentas de otros agentes
  ".claude.json",
  ".claude/.credentials.json",
  ".codex/auth.json",
  ".gemini/oauth_creds.json",
  ".local/share/opencode/auth.json",
];
// Los programas de escritorio que guardan sesiones abiertas: navegadores, editores (con las claves de sus extensiones), chats
const EDITORS = ["Code", "Code - Insiders", "VSCodium", "Cursor", "Windsurf"].map((name) => `${name}/User/globalStorage`);
const BROWSERS_MAC = ["Google", "Chromium", "BraveSoftware", "Firefox", "Microsoft Edge", "Arc", "Vivaldi", "com.operasoftware.Opera"];
// Y llaveros, correo y mensajes
const SECRETS_MAC = ["Keychains", "Cookies", "Safari", "Mail", "Messages", "HTTPStorages", "WebKit", "Containers", "Group Containers", ...[...BROWSERS_MAC, "Slack", "discord", ...EDITORS].map((name) => `Application Support/${name}`)].map((name) => `Library/${name}`);
const SECRETS_LINUX = [
  ...["google-chrome", "chromium", "BraveSoftware", "microsoft-edge", "vivaldi", "Slack", "discord", ...EDITORS].map((name) => `.config/${name}`),
  ...[".mozilla", ".thunderbird", ".local/share/keyrings", ".local/share/kwalletd", ".pki", ".var/app", "snap/firefox", "snap/chromium", ".Xauthority"],
];
// Variables con las que esos ficheros pueden estar en otro sitio
const SECRET_VARS = ["HISTFILE", "GNUPGHOME", "KUBECONFIG", "DOCKER_CONFIG", "CLOUDSDK_CONFIG", "AWS_SHARED_CREDENTIALS_FILE", "AWS_CONFIG_FILE", "XAUTHORITY"];

// Lo del proyecto que otros programas ejecutan después: los hooks de git de siempre y la configuración de vipcode
export const LOCKED_NAMES = [".gitmodules", ".husky", ".githooks", "vipcode.json", ".vipcode/config.json"];
// Lo mismo dentro de una carpeta de git. «commondir» le dice a git que use la configuración de otra carpeta
export const LOCKED_GIT_NAMES = ["config", "config.lock", "config.worktree", "config.worktree.lock", "commondir", "hooks"];

function expand(entry: string, root: string): string {
  return path.resolve(root, entry.replace(/^~(?=$|[\\/])/, os.homedir()));
}

function read(file: string): string {
  return (readRegular(file) || "").trim();
}

// La carpeta interna de git que usa este proyecto, que puede estar fuera de él: en una carpeta de más arriba (abres una
// subcarpeta del repositorio) o donde diga un fichero .git (un worktree o un submódulo). Ese fichero lo puede traer un proyecto
// malicioso apuntando a cualquier otro repositorio tuyo: solo vale si el repositorio también apunta aquí
export function gitDirsOf(root: string): { repo: string; entry: string; dirs: string[] } | null {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const entry = path.join(dir, ".git");
    let stat: fs.Stats | null = null;
    try {
      stat = fs.lstatSync(entry);
    } catch {
      // aquí no hay
    }
    // Sin HEAD no es un repositorio: git sigue buscando más arriba
    if (stat?.isDirectory() && fs.existsSync(path.join(entry, "HEAD"))) {
      return { repo: dir, entry, dirs: [entry] };
    }
    // Un enlace, solo si no sale del propio repositorio
    if (stat?.isSymbolicLink()) {
      const target = realPath(entry);
      return isInside(target, dir) && fs.existsSync(path.join(target, "HEAD")) ? { repo: dir, entry, dirs: [target] } : null;
    }
    if (stat?.isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(read(entry));
      const gitDir = pointer ? realPath(path.resolve(dir, pointer[1].trim())) : "";
      return { repo: dir, entry, dirs: gitDir ? linkedDirs(dir, entry, gitDir) : [] };
    }
    if ((stat && !stat.isDirectory()) || path.dirname(dir) === dir) {
      return null;
    }
  }
}

function linkedDirs(repo: string, entry: string, gitDir: string): string[] {
  if (isInside(gitDir, repo)) {
    return [gitDir];
  }
  const back = read(path.join(gitDir, "gitdir"));
  const common = read(path.join(gitDir, "commondir"));
  if (back && common) {
    const main = realPath(path.resolve(gitDir, common));
    const listed = path.dirname(gitDir) === path.join(main, "worktrees");
    return listed && realPath(path.resolve(gitDir, back)) === entry ? [main] : [];
  }
  const worktree = /^\s*worktree\s*=\s*"?([^"\n]+?)"?\s*$/m.exec(read(path.join(gitDir, "config")));
  return worktree && realPath(path.resolve(gitDir, worktree[1])) === repo ? [gitDir] : [];
}

export function sandboxCacheDir(home = os.homedir()): string {
  return process.platform === "darwin" ? path.join(home, "Library", "Caches", "vipcode") : path.join(process.env.XDG_CACHE_HOME || path.join(home, ".cache"), "vipcode");
}

const unique = (list: string[]) => [...new Set(list)];

export function sandboxPolicy(settings: SandboxSettings, projectRoot: string, tmp: string): SandboxPolicy {
  const root = realPath(path.resolve(projectRoot));
  const home = realPath(os.homedir());
  // Tu carpeta personal entera (o el disco) como proyecto: dejar escribir en ella sería no aislar nada
  if (isInside(home, root)) {
    throw new Error(t("la carpeta abierta es tu carpeta personal (o contiene la tuya), y un comando aislado puede escribir en toda la carpeta del proyecto. Abre vipcode en la carpeta de un proyecto"));
  }
  const git = gitDirsOf(root);
  const gitDirs = git?.dirs ?? [];
  const cache = realPath(sandboxCacheDir(home));
  // Solo si existen: en el sitio de una que no existe, un comando podría crear un enlace a cualquier otra
  const extra = settings.write.map((entry) => realPath(expand(entry, root))).filter((dir) => fs.existsSync(dir));
  const secrets = [...SECRETS, ...(process.platform === "darwin" ? SECRETS_MAC : SECRETS_LINUX)].map((name) => path.join(home, name));
  const variables = SECRET_VARS.flatMap((name) => (process.env[name] || "").split(path.delimiter)).filter((value) => path.isAbsolute(value));
  if (process.env.ZDOTDIR && path.isAbsolute(process.env.ZDOTDIR)) {
    variables.push(...[".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zsh_history", ".zsh_sessions"].map((name) => path.join(process.env.ZDOTDIR!, name)));
  }
  // Cada una como se escribe y con los enlaces seguidos: ~/.ssh puede ser un enlace a otro disco
  const hidden = unique([...secrets, ...variables, ...settings.hide.map((entry) => expand(entry, root))].flatMap((file) => [file, realPath(file)])).filter((file) => !isInside(root, file));
  const data = unique([HOME_DIR, realPath(HOME_DIR)]);
  const locked = [
    ...LOCKED_NAMES.map((name) => path.join(root, name)),
    ...gitDirs.flatMap((dir) => LOCKED_GIT_NAMES.map((name) => path.join(dir, name))),
    ...(git ? hooksPaths(git.repo, git.entry).map(realPath) : []),
    // La instalación de vipcode: su código se ejecuta sin aislar
    ...protectedDirs().filter(({ read: unreadable }) => !unreadable).map(({ dir }) => realPath(dir)),
  ];
  return {
    root,
    network: settings.network,
    // El almacén de pnpm no está: sus ficheros son los mismos que usan tus otros proyectos, y los ejecutan sin aislar
    writable: unique([root, ...gitDirs, cache, ...extra]),
    hidden: unique([...hidden, ...data]),
    locked: unique(locked),
    gitDirs,
    open: unique([root, ...extra]),
    repo: git?.repo ?? "",
    tmp,
    cache,
  };
}

// Las carpetas que llevan hasta estas rutas. Protegen de dar un rodeo: si se pudiera mover «proyecto/.git», se cambiaría por
// otra carpeta con los hooks que se quisiera
export function parentsOf(files: string[]): string[] {
  const parents = new Set<string>();
  for (const file of files) {
    for (let dir = path.dirname(file); path.dirname(dir) !== dir; dir = path.dirname(dir)) {
      parents.add(dir);
    }
  }
  return [...parents];
}

// Con lo que se habla con programas que están fuera del aislamiento (el agente de ssh, el escritorio, tmux…): sus sockets no
// se alcanzan, y sin la variable los programas lo dicen claro en vez de intentarlo
const OUTSIDE_VARS = /^(SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|TMUX|TMUX_PANE|STY|DOCKER_HOST|WSL_INTEROP|npm_config_cache)$/i;
// Con estas, una terminal lee un fichero tuyo al arrancar aunque no se le pida
const STARTUP_VARS = /^(BASH_ENV|ENV|ZDOTDIR)$/;

// El entorno de un comando aislado: sin tus claves, con sus temporales y con cachés aparte. Las cachés de siempre no se
// comparten porque lo que se guarda en ellas se ejecuta después sin aislar (npx, los crates de cargo…)
export function sandboxEnv(env: Record<string, string | undefined>, policy: SandboxPolicy, tmp: string): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(withoutSecrets(env))) {
    if (!OUTSIDE_VARS.test(name) && !STARTUP_VARS.test(name)) {
      clean[name] = value;
    }
  }
  // GIT_CONFIG_KEY_0 tiene nombre de clave, pero es la configuración de git de este comando
  for (const [name, value] of Object.entries(env)) {
    if (/^GIT_CONFIG_KEY_\d+$/.test(name) && value !== undefined) {
      clean[name] = value;
    }
  }
  const cache = (name: string) => path.join(policy.cache, name);
  Object.assign(clean, {
    VIPCODE_SANDBOX: "1",
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    npm_config_cache: cache("npm"),
    PIP_CACHE_DIR: cache("pip"),
    UV_CACHE_DIR: cache("uv"),
    GOCACHE: cache("go-build"),
    BUN_INSTALL_CACHE_DIR: cache("bun"),
    YARN_GLOBAL_FOLDER: cache("yarn"),
  });
  // El Python de Apple guarda lo compilado en tu Library, y pip no instala nada que haya que compilar si no puede
  if (process.platform === "darwin") {
    clean.PYTHONPYCACHEPREFIX = cache("python");
  }
  // Sin internet no se podrían llenar: entonces se usa lo que ya tengas descargado, que se puede leer
  if (policy.network === true) {
    Object.assign(clean, { CARGO_HOME: cache("cargo"), GOMODCACHE: cache("go-mod"), DENO_DIR: cache("deno"), COREPACK_HOME: cache("corepack") });
  }
  return clean;
}
