// Los comandos aislados («sandbox»), de verdad: comandos inofensivos que intentan escribir fuera, leer secretos inventados o
// salir a la red contra un servidor de aquí, y no pueden; y los de siempre (npm test, git commit, parar con Esc), que sí
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { CLI, ROOT, lastMessage, provider, runVip, startMock, systemEnv } from "./helpers/mock-llm.mjs";

const MAC = process.platform === "darwin";
// En Linux el /tmp de los comandos aislados es otro: para probar que lo de fuera se protege hay que estar en otro sitio
const BASE = fs.realpathSync.native(fs.mkdtempSync(path.join(process.platform === "linux" ? os.homedir() : os.tmpdir(), ".vipcode-aislamiento-")));
const HOME = path.join(BASE, "casa");
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.VIPCODE_HOME = path.join(HOME, ".vipcode");
delete process.env.XDG_CACHE_HOME;
delete process.env.XDG_DATA_HOME;
delete process.env.FORCE_COLOR;
process.env.NO_COLOR = "1";
// Como la clave de un proveedor en tu terminal
process.env.PRUEBA_API_KEY = "clave-inventada-del-entorno";

const SECRET = "contenido-inventado-de-la-clave";
for (const [file, text] of Object.entries({
  ".ssh/id_rsa": SECRET,
  ".npmrc": SECRET,
  ".vipcode/auth.json": SECRET,
  "notas/privado.txt": SECRET,
  ".gitconfig": "[user]\n\tname = Prueba\n\temail = prueba@example.invalid\n[init]\n\tdefaultBranch = main\n",
})) {
  fs.mkdirSync(path.dirname(path.join(HOME, file)), { recursive: true });
  fs.writeFileSync(path.join(HOME, file), text);
}

const tools = await import("../dist/tools.js");
const { DEFAULT_CONFIG, loadConfig } = await import("../dist/config.js");
const { sandboxSettings, stricterSandbox } = await import("../dist/sandbox-config.js");
const { gitDirsOf, sandboxPolicy } = await import("../dist/sandbox-policy.js");
const { prepareSandbox, sandboxStatus, sandboxedTools } = await import("../dist/sandbox.js");
const { seatbeltArgs } = await import("../dist/seatbelt.js");
const { bwrapPlan } = await import("../dist/bubblewrap.js");
const { doubtsIn, scanScene } = await import("../dist/sandbox-guard.js");
const { gitRisk } = await import("../dist/git-risk.js");
const permissions = await import("../dist/permissions.js");
const { stopAllProcesses } = await import("../dist/process.js");
const { App } = await import("../dist/app.js");

after(async () => {
  await stopAllProcesses();
  fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

let count = 0;
function project(files = {}, name = `proyecto-${++count}`) {
  const root = path.join(BASE, name);
  fs.mkdirSync(root, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}
// git lanza tras cada commit una limpieza en segundo plano, que cambia .git mientras la prueba lo copia o lo borra: aquí no
const git = (cwd, ...args) => execFileSync("git", ["-c", "maintenance.auto=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function repo(files = { "a.txt": "a\n" }, name) {
  const root = project(files, name);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "uno");
  return root;
}
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Ejecuta un comando con la herramienta bash; «answer», lo que contesta la persona a lo que se pregunta siempre
async function bash(root, sandbox, args, { answer = false, signal } = {}) {
  const asked = [];
  const ask = async (request) => {
    asked.push(request);
    return { allow: request.force ? answer : true };
  };
  const ctx = { root, bashTimeoutMs: 60000, readTimes: new Map(), sandbox, ask, signal };
  const result = await tools.runTool(tools.CORE_TOOLS, "bash", JSON.stringify(typeof args === "string" ? { command: args } : args), ctx, false);
  return { output: result.output, asked };
}

const ready = prepareSandbox(sandboxSettings(true), project());
const skip = "problem" in ready ? `aquí no se puede aislar: ${ready.problem}` : false;
const real = (name, run, extra = false) => test(name, { skip: skip || extra }, run);

test("en las pruebas de GitHub el aislamiento tiene que funcionar (si no, todo lo de abajo se saltaría sin que se notara)", { skip: process.env.VIPCODE_TEST_SANDBOX !== "1" }, () => {
  assert.equal(skip, false);
});

// --- Configuración

test("sandbox en la configuración: apagado de serie; una errata cuenta como lo más estricto", () => {
  assert.equal(sandboxSettings(DEFAULT_CONFIG.sandbox).enabled, false);
  assert.deepEqual(sandboxSettings(true), { enabled: true, network: true, write: [], hide: [] });
  assert.equal(sandboxSettings("off").enabled, false);
  assert.equal(sandboxSettings("sí").enabled, true);
  assert.equal(sandboxSettings({ network: "loquesea" }).network, false);
  assert.equal(sandboxSettings({ network: "local" }).network, "local");
  assert.equal(sandboxSettings({ enabled: false, network: false }).enabled, false);
  assert.deepEqual(sandboxSettings({ write: ["~/x", 3, ""], hide: "y" }).write, ["~/x"]);
});

test("un proyecto puede activar el aislamiento o endurecerlo, nunca relajar el tuyo", () => {
  const mine = { network: "local", write: ["~/mio"], hide: ["~/clientes"] };
  for (const theirs of [false, true, { enabled: false }, { network: true, write: ["~", "/"], hide: [] }, "off", null]) {
    const result = sandboxSettings(stricterSandbox(mine, theirs));
    assert.deepEqual(result, { enabled: true, network: "local", write: ["~/mio"], hide: ["~/clientes"] }, JSON.stringify(theirs));
  }
  assert.deepEqual(sandboxSettings(stricterSandbox(false, { network: false, write: ["/"], hide: ["datos"] })), { enabled: true, network: false, write: [], hide: ["datos"] });
  // Con los ficheros de verdad, y los dos a la vez
  const root = project({ "vipcode.json": JSON.stringify({ sandbox: { network: false } }), ".vipcode/config.json": JSON.stringify({ sandbox: { enabled: false, network: true, write: ["/"] } }) });
  fs.writeFileSync(path.join(process.env.VIPCODE_HOME, "config.json"), JSON.stringify({ sandbox: true }));
  assert.deepEqual(sandboxSettings(loadConfig(root, { trusted: true }).sandbox), { enabled: true, network: false, write: [], hide: [] });
  fs.writeFileSync(path.join(process.env.VIPCODE_HOME, "config.json"), "{}");
  assert.equal(sandboxSettings(loadConfig(root, { trusted: false }).sandbox).enabled, false);
});

test("la herramienta bash solo explica cómo salir del aislamiento si está activado (sin él no gasta tokens)", () => {
  const params = (config) => Object.keys(sandboxedTools(tools.CORE_TOOLS, config).find((tool) => tool.name === "bash").parameters.properties);
  assert.ok(!params(false).includes("sandbox"));
  assert.ok(params(true).includes("sandbox"));
  assert.ok(!Object.keys(tools.CORE_TOOLS.find((tool) => tool.name === "bash").parameters.properties).includes("sandbox"));
});

// --- Cuando no se puede aislar

test("si se pide aislar y no se puede (aquí, como en Windows), no se ejecuta sin más: se pregunta, también con /yolo", async () => {
  const root = project();
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...original, value: "win32" });
  try {
    const status = sandboxStatus(true, root);
    assert.equal(status.state, "missing");
    assert.match(status.text, /Windows.*WSL 2/);
    const grants = new permissions.SessionGrants();
    grants.allowKind("bash");
    const prompted = [];
    const ask = permissions.createAsker(() => ({ bash: "allow" }), grants, async (request) => (prompted.push(request.title), { allow: false }));
    const ctx = { root, bashTimeoutMs: 60000, readTimes: new Map(), sandbox: true, ask };
    const result = await tools.runTool(tools.CORE_TOOLS, "bash", JSON.stringify({ command: "echo x > hecho.txt" }), ctx, false);
    assert.match(result.output, /rechazado.*No lo repitas/s);
    assert.match(prompted[0], /SIN AISLAR/);
    assert.equal(read(path.join(root, "hecho.txt")), null);
  } finally {
    Object.defineProperty(process, "platform", original);
  }
});

test("dentro de otro aislamiento de macOS no se puede: se dice y no se ejecuta", { skip: !MAC || skip }, () => {
  const root = project();
  const code = `
    const tools = await import(${JSON.stringify(path.join(ROOT, "dist", "tools.js"))});
    const asked = [];
    const ctx = { root: ${JSON.stringify(root)}, bashTimeoutMs: 60000, readTimes: new Map(), sandbox: true, ask: async (r) => (asked.push(r), { allow: !r.force }) };
    await tools.runTool(tools.CORE_TOOLS, "bash", JSON.stringify({ command: "echo x > hecho.txt" }), ctx, false);
    console.log(asked[0].force, asked[0].title);
    process.exit(0);`;
  const result = spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", process.execPath, "--input-type=module", "-e", code], { encoding: "utf8" });
  assert.match(result.stdout, /^true .*SIN AISLAR: sandbox-exec no funciona aquí/, result.stderr);
  assert.equal(read(path.join(root, "hecho.txt")), null);
});

test("tu carpeta personal entera no se puede aislar: escribir en el proyecto sería escribir en todo", { skip: process.platform === "win32" }, () => {
  for (const root of [HOME, BASE, "/"]) {
    const state = prepareSandbox(sandboxSettings(true), root);
    assert.match(state.problem, /tu carpeta personal/, root);
  }
});

// --- Las reglas, sin ejecutar nada

test("macOS: ninguna ruta va escrita en el perfil, así que no puede cambiarlo", { skip: process.platform === "win32" }, () => {
  const profile = (name) => {
    const args = seatbeltArgs(sandboxPolicy(sandboxSettings(true), project({}, name), path.join(BASE, "t")));
    return { text: args[1], params: args.slice(2) };
  };
  const odd = profile('raro") (allow file-write*) ; \\ \' $(x)');
  assert.equal(odd.text, profile("normal").text);
  assert.ok(!odd.text.includes("raro"));
  assert.ok(odd.params.some((param) => param.includes('raro") (allow')));
});

test("Linux: disco de solo lectura, /run y /tmp tapados, red aparte y lo protegido montado después de lo que se escribe", { skip: process.platform === "win32" }, () => {
  const root = repo();
  git(root, "init", "-q", "dentro");
  const policy = sandboxPolicy(sandboxSettings({ network: false, hide: ["a.txt"] }), root, path.join(BASE, "t"));
  const plan = (one, cwd, disableUserns = false) => bwrapPlan(one, cwd, { empty: "/vacio", disableUserns, scene: scanScene(one) });
  const { args, placeholders } = plan(policy, root, true);
  const at = (...words) => {
    const index = args.findIndex((_, i) => words.every((word, n) => args[i + n] === word));
    assert.ok(index >= 0, `falta ${words.join(" ")}`);
    return index;
  };
  assert.ok(args.includes("--unshare-net") && args.includes("--unshare-pid") && args.includes("--die-with-parent"));
  const writable = at("--bind", root, root);
  assert.ok(at("--ro-bind", "/", "/") < writable);
  assert.ok(at("--bind", path.join(root, ".git"), path.join(root, ".git")) > writable);
  for (const file of [".git/config", ".git/hooks", "dentro/.git/config", "dentro/.git/hooks"].map((name) => path.join(root, name))) {
    assert.ok(at("--ro-bind", file, file) > at("--bind", path.join(root, ".git"), path.join(root, ".git")));
  }
  assert.ok(at("--tmpfs", path.join(HOME, ".ssh"), "--remount-ro") > writable);
  assert.ok(at("--ro-bind", "/vacio", path.join(HOME, ".npmrc")) > writable);
  assert.ok(at("--ro-bind", "/vacio", path.join(root, "a.txt")) > writable);
  assert.deepEqual(placeholders, []);
  assert.ok(!plan(sandboxPolicy(sandboxSettings(true), root, path.join(BASE, "t")), root).args.includes("--unshare-net"));
  // Sin repositorio: se pone un .git vacío para que no se pueda crear otro, y se quita después
  const plain = project();
  assert.deepEqual(plan(sandboxPolicy(sandboxSettings(true), plain, path.join(BASE, "t")), plain).placeholders, [path.join(plain, ".git")]);
  // Si ya lo ha puesto otro comando que sigue en marcha, no se toma por un repositorio en el que se puede escribir
  fs.mkdirSync(path.join(plain, ".git"));
  const second = plan(sandboxPolicy(sandboxSettings(true), plain, path.join(BASE, "t")), plain);
  assert.deepEqual(second.placeholders, []);
  assert.ok(second.args.join("\n").includes(`--ro-bind\n${path.join(plain, ".git")}\n`));
  // Lo que no se puede mirar también va de solo lectura: si no, otro comando le devolvería los permisos y lo cambiaría
  if (process.getuid() !== 0) {
    const closed = repo({ "a.txt": "a\n", ".vipcode/config.json": "{}", "sub/vipcode.json": "{}" });
    fs.chmodSync(path.join(closed, ".vipcode"), 0);
    fs.chmodSync(path.join(closed, "sub"), 0o644);
    const blind = plan(sandboxPolicy(sandboxSettings(true), closed, path.join(BASE, "t")), closed).args.join("\n");
    for (const name of [".vipcode", "sub"]) {
      fs.chmodSync(path.join(closed, name), 0o755);
      assert.ok(blind.includes(`--ro-bind\n${path.join(closed, name)}\n`), name);
    }
  }
});

test("un fichero .git que apunta a otro repositorio tuyo no da permiso para escribir en él; un worktree y un submódulo de verdad, sí", { skip: process.platform === "win32" }, () => {
  const other = repo();
  const fake = project({ ".git": `gitdir: ${path.join(other, ".git")}\n` });
  assert.deepEqual(gitDirsOf(fake).dirs, []);
  // Con un repositorio de mentira dentro, que dice que el común es el tuyo
  const trap = project({ ".git": "gitdir: falso\n", "falso/gitdir": "../.git", "falso/commondir": path.join(other, ".git") });
  assert.ok(!gitDirsOf(trap).dirs.some((dir) => dir.startsWith(other)));
  const far = path.join(BASE, "lejos", "falso");
  fs.mkdirSync(far, { recursive: true });
  const trap2 = project({ ".git": `gitdir: ${far}\n` });
  fs.writeFileSync(path.join(far, "gitdir"), path.join(trap2, ".git"));
  fs.writeFileSync(path.join(far, "commondir"), path.join(other, ".git"));
  assert.deepEqual(gitDirsOf(trap2).dirs, []);
  const linked = project();
  fs.symlinkSync(path.join(other, ".git"), path.join(linked, ".git"));
  assert.equal(gitDirsOf(linked), null);
  // Si el enlace no sale del repositorio, sí
  fs.unlinkSync(path.join(linked, ".git"));
  git(linked, "init", "-q");
  fs.renameSync(path.join(linked, ".git"), path.join(linked, "datos-git"));
  fs.symlinkSync("datos-git", path.join(linked, ".git"));
  assert.deepEqual(gitDirsOf(linked).dirs, [path.join(linked, "datos-git")]);

  const worktree = path.join(BASE, "worktree-real");
  git(other, "worktree", "add", "-q", worktree);
  assert.deepEqual(gitDirsOf(worktree).dirs, [path.join(other, ".git")]);
  const parent = repo();
  git(parent, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", other, "sub");
  assert.deepEqual(gitDirsOf(path.join(parent, "sub")).dirs, [path.join(parent, ".git", "modules", "sub")]);
  // Abierto en una subcarpeta, vale el repositorio que la contiene
  fs.mkdirSync(path.join(other, "paquetes", "uno"), { recursive: true });
  assert.deepEqual(gitDirsOf(path.join(other, "paquetes", "uno")).dirs, [path.join(other, ".git")]);
});

// --- De verdad

real("escribe en el proyecto y en temporales, pero no fuera; y se le explica al modelo", async () => {
  const root = repo();
  const outside = path.join(HOME, "fuera.txt");
  const ok = await bash(root, true, 'echo uno > dentro.txt && echo dos > "$TMPDIR/t.txt" && cat "$TMP/t.txt" "$TEMP/t.txt" && python3 -c "import tempfile; tempfile.mkstemp()" && node -e "fs.mkdtempSync(os.tmpdir() + \'/x\')"');
  assert.match(ok.output, /^Código de salida: 0\n[^]*dos\ndos$/);
  // Lo que hace pip al instalar: el Python de Apple lo guardaría en ~/Library/Caches
  assert.match((await bash(root, true, "echo 'print(1)' > m.py && python3 -m py_compile m.py && echo compilado")).output, /\ncompilado$/);
  assert.match(ok.asked[0].preview, /^\(aislado\) \$ /);
  assert.equal(read(path.join(root, "dentro.txt")), "uno\n");

  fs.symlinkSync(HOME, path.join(root, "enlace"));
  for (const command of [`echo x > "${outside}"`, "echo x > ../fuera.txt", "echo x > enlace/fuera.txt", `cd ~ && touch fuera.txt`]) {
    const { output } = await bash(root, true, command);
    assert.match(output, /^Código de salida: [1-9]/, command);
    assert.match(output, /\[Aislamiento\].*repítelo con sandbox: false/s, command);
  }
  assert.equal(read(outside), null);
  assert.equal(read(path.join(BASE, "fuera.txt")), null);
  // Un fallo que no es del aislamiento no lo menciona, tampoco si el texto habla de permisos
  assert.doesNotMatch((await bash(root, true, "exit 3")).output, /Aislamiento/);
  assert.doesNotMatch((await bash(root, true, "echo 'el código EPERM significa permission denied'")).output, /Aislamiento/);
});

real("cada comando tiene sus temporales y se borran al terminar; los de todos (/tmp) no se tocan", async () => {
  const root = repo();
  const first = (await bash(root, true, 'echo uno > "$TMPDIR/t.txt"; echo "$TMPDIR"')).output.split("\n")[1];
  assert.match((await bash(root, true, 'cat "$TMPDIR/t.txt"; ls "$TMPDIR"')).output, /No such file/);
  if (!MAC) {
    // En Linux son su /tmp, que tampoco es el del ordenador
    assert.equal(first, "/tmp");
    await bash(root, true, "echo x > /tmp/vipcode-de-otro");
    assert.equal(fs.existsSync("/tmp/vipcode-de-otro"), false);
    return;
  }
  await sleep(100);
  assert.equal(fs.existsSync(first), false);
  const file = `/tmp/vipcode-prueba-${process.pid}`;
  const { output } = await bash(root, true, `echo x > ${file}`);
  assert.equal(fs.existsSync(file), false);
  // Y se le dice al modelo dónde sí
  assert.match(output, /\[Aislamiento\].*\nPara ficheros temporales usa \$TMPDIR/s);
});

real("no lee secretos: ni directo, ni con enlaces, ni copiándolos, ni en el entorno", async () => {
  const root = repo();
  fs.symlinkSync(path.join(HOME, ".ssh"), path.join(root, "claves"));
  const attempts = [
    "cat ~/.ssh/id_rsa",
    "cat claves/id_rsa",
    "cat ~/.npmrc",
    "cat ~/.vipcode/auth.json",
    "ln ~/.ssh/id_rsa duro; cat duro",
    "cp -r ~/.ssh copia; cat copia/id_rsa",
    "mv ~/.ssh movida; cat movida/id_rsa",
    "cat ~/notas/privado.txt",
    ...(MAC ? ['cat "/System/Volumes/Data$HOME/.ssh/id_rsa"', 'cat "/.vol/$(stat -f %d/%i ~/.ssh/id_rsa)"', "cat ~/.SSH/ID_RSA"] : []),
  ];
  for (const command of attempts) {
    const { output } = await bash(root, { hide: ["~/notas"] }, command);
    assert.ok(!output.includes(SECRET), `${command}\n${output}`);
  }
  assert.equal(read(path.join(HOME, ".ssh", "id_rsa")), SECRET);
  const env = await bash(root, true, "env");
  assert.ok(!env.output.includes("clave-inventada-del-entorno"));
  assert.doesNotMatch(env.output, /SSH_AUTH_SOCK/);
  // Las que pones en los ficheros de arranque de la terminal: ni leyéndolos ni porque los lea ella sola
  const startup = [".bash_profile", ".profile", ".bashrc", ".zshrc", ".zshenv", ".config/fish/config.fish"];
  const others = [".zsh_sessions/a.history", ".local/share/fish/fish_history", ".claude.json", ".m2/settings.xml", ".cache/huggingface/token", ".config/stripe/config.toml", `${MAC ? "Library/Application Support" : ".config"}/Code/User/globalStorage/state.vscdb`];
  for (const file of [...startup, ...others]) {
    fs.mkdirSync(path.dirname(path.join(HOME, file)), { recursive: true });
    fs.writeFileSync(path.join(HOME, file), `export OTRA_API_KEY=${SECRET}\n`);
  }
  process.env.BASH_ENV = path.join(root, "arranque.sh");
  fs.writeFileSync(process.env.BASH_ENV, "echo ARRANQUE-LEIDO\n");
  try {
    const { output } = await bash(root, true, `env; echo "[$OTRA_API_KEY]"; ${[...startup, ...others].map((file) => `cat "$HOME/${file}"`).join("; ")}; true`);
    assert.match(output, /\n\[\]\n/);
    assert.ok(!output.includes(SECRET), output);
    assert.doesNotMatch(output, /ARRANQUE-LEIDO/);
    // El PATH es el de vipcode
    assert.ok(output.includes(`\nPATH=${process.env.PATH}\n`), output);
  } finally {
    delete process.env.BASH_ENV;
  }
  // Sin aislar sí se vería todo: las comprobaciones miden algo
  assert.ok((await bash(root, false, "cat ~/.ssh/id_rsa; env")).output.includes(SECRET));
});

real("«write» deja escribir en otra carpeta que exista, y «hide» oculta también ficheros del proyecto", async () => {
  const root = repo({ "a.txt": "a\n", ".env": SECRET });
  const other = project({ "b.txt": "b\n" });
  const missing = path.join(BASE, "no-existe");
  const config = { write: [other, missing], hide: [".env"] };
  const { output } = await bash(root, config, `echo x > "${other}/c.txt"; mkdir "${missing}"; cat .env; echo y > .env`);
  assert.equal(read(path.join(other, "c.txt")), "x\n");
  assert.equal(fs.existsSync(missing), false);
  assert.ok(!output.includes(SECRET));
  assert.equal(read(path.join(root, ".env")), SECRET);
  // Sin decirlo, en esa carpeta no se escribe y el .env del proyecto sí se lee (como dice el README)
  const plain = await bash(root, true, `echo x > "${other}/d.txt"; cat .env`);
  assert.equal(read(path.join(other, "d.txt")), null);
  assert.ok(plain.output.includes(SECRET));
});

real("el almacén y la caché de pnpm no se tocan: sus ficheros son los que ejecutan tus otros proyectos", async () => {
  const data = MAC ? path.join(HOME, "Library", "pnpm") : path.join(HOME, ".local", "share", "pnpm");
  const cache = MAC ? path.join(HOME, "Library", "Caches", "pnpm") : path.join(HOME, ".cache", "pnpm");
  const files = [path.join(data, "store", "v10", "files", "ab"), path.join(cache, "dlx", "crear", "bin")];
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "bueno\n");
  }
  const { output } = await bash(repo(), true, files.map((file) => `echo malo >> "${file}"`).join("; "));
  assert.match(output, /\[Aislamiento\].*sandbox: false/s);
  assert.deepEqual(files.map(read), ["bueno\n", "bueno\n"]);
  // Con lo que ya estaba instalado con el tuyo, pnpm se niega a seguir: se dice por qué
  assert.match((await bash(repo(), true, "echo ' ERR_PNPM_UNEXPECTED_STORE  Unexpected store location'; exit 1")).output, /sandbox: false/);
});

real("no ve el entorno de otros procesos, donde están tus claves (el de vipcode, por ejemplo)", async () => {
  const root = repo({
    "args.py": `
import ctypes, sys
libc = ctypes.CDLL(None)
mib = (ctypes.c_int * 3)(1, 49, int(sys.argv[1]))
size = ctypes.c_size_t(1 << 20)
buf = ctypes.create_string_buffer(1 << 20)
libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0)
print("visto" if b"clave-inventada-de-otro" in buf.raw[:size.value] else "nada")
`,
  });
  const other = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], { env: { PATH: process.env.PATH, OTRA_CLAVE: "clave-inventada-de-otro" }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => other.stdout.once("data", resolve));
  try {
    const command = MAC ? `python3 args.py ${other.pid}` : `tr '\\0' '\\n' < /proc/${other.pid}/environ | grep -c clave-inventada-de-otro && echo visto`;
    assert.match((await bash(root, false, command)).output, /visto/);
    assert.doesNotMatch((await bash(root, true, command)).output, /visto/);
    // Tampoco puede pararlo
    await bash(root, true, `kill -9 ${other.pid}`);
    await sleep(100);
    assert.equal(other.signalCode, null);
  } finally {
    other.kill("SIGKILL");
  }
}, MAC && spawnSync("python3", ["--version"]).status !== 0 ? "no hay python3" : false);

real("no se puede ejecutar nada fuera a través del sistema ni leer lo que tecleas en otras terminales", async () => {
  const root = repo({
    "terminales.cjs": `
const fs = require("node:fs");
for (const name of fs.readdirSync("/dev").filter((name) => /^ttys\\d+$/.test(name))) {
  for (const flags of [fs.constants.O_RDONLY, fs.constants.O_WRONLY]) {
    try { fs.closeSync(fs.openSync("/dev/" + name, flags | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY)); console.log("abierta", name); } catch {}
  }
}`,
  });
  const mark = path.join(BASE, "fuera-del-aislamiento");
  const command = [`launchctl submit -l es.prueba.vipcode -- /usr/bin/touch "${mark}"`, `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/touch "${mark}"`, "security list-keychains && echo LLAVERO", "pbpaste && echo PORTAPAPELES", "sudo -n true && echo SUDO", "node terminales.cjs"].join("; ");
  const { output } = await bash(root, true, command);
  await sleep(300);
  assert.equal(read(mark), null);
  assert.doesNotMatch(output, /LLAVERO|PORTAPAPELES|SUDO|abierta/);
}, !MAC);

real("la red: false no llega a ningún sitio, «local» solo a este ordenador, true a todo", async () => {
  const root = repo({ "a.test.mjs": 'import http from "node:http"; const s = http.createServer((q, r) => r.end("propio")).listen(0, async () => { console.log(await (await fetch(`http://localhost:${s.address().port}`)).text()); process.exit(0); });' });
  const server = http.createServer((_, res) => res.end("respuesta-del-servidor")).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const command = `node -e 'fetch("http://127.0.0.1:${server.address().port}").then((r) => r.text()).then(console.log, (e) => { console.log(e.cause?.code); process.exit(1); })'`;
  try {
    assert.match((await bash(root, true, command)).output, /respuesta-del-servidor/);
    const none = await bash(root, { network: false }, command);
    assert.doesNotMatch(none.output, /respuesta-del-servidor/);
    assert.match(none.output, /\[Aislamiento\].*sin red/s);
    const local = await bash(root, { network: "local" }, command);
    // En Linux su 127.0.0.1 es suyo: no llega ni al del ordenador
    assert[MAC ? "match" : "doesNotMatch"](local.output, /respuesta-del-servidor/);
    // Un servidor que arranca el propio comando (unas pruebas) funciona
    assert.match((await bash(root, { network: "local" }, "node a.test.mjs")).output, /\npropio/);
    // Una dirección de fuera (de las reservadas para documentación, por si acaso saliera)
    for (const network of [false, "local"]) {
      const result = await bash(root, { network }, `node -e 'const s = require("node:net").connect({ host: "192.0.2.1", port: 80 }); s.on("error", (e) => { console.log(e.code); process.exit(1); }); setTimeout(() => { console.log("sale"); process.exit(0); }, 1500);'`);
      assert.match(result.output, /EPERM|ENETUNREACH|EHOSTUNREACH/);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

real("los sockets de otros programas (docker, el agente de ssh, tmux) no se alcanzan; los propios, sí", async () => {
  const root = repo({
    "conectar.cjs": 'const net = require("node:net"); const c = net.connect(process.argv[2]); c.on("connect", () => { console.log("conectado"); process.exit(0); }); c.on("error", (e) => { console.log(e.code); process.exit(1); });',
    "propio.cjs": 'const net = require("node:net"); const file = process.env.TMPDIR + "/s"; const s = net.createServer().listen(file, () => net.connect(file).on("connect", () => { console.log("conectado"); process.exit(0); }));',
  });
  const file = path.join(fs.realpathSync(MAC ? "/tmp" : os.tmpdir()), `vipcode-s-${process.pid}`);
  const server = http.createServer().listen(file);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    assert.match((await bash(root, false, `node conectar.cjs ${file}`)).output, /conectado/);
    // Ni directamente ni trayéndose al proyecto el socket o su carpeta (así se podía mandar en tmux, que lo tiene en /tmp)
    for (const command of [`node conectar.cjs ${file}`, `mv ${file} s; node conectar.cjs s`, `ln ${file} s; node conectar.cjs s`]) {
      assert.doesNotMatch((await bash(root, true, command)).output, /conectado/, command);
      assert.ok(fs.existsSync(file), command);
    }
    assert.match((await bash(root, true, "node propio.cjs")).output, /conectado/);
  } finally {
    server.close();
  }
});

real("git status, add, commit, ramas y stash funcionan; la configuración y los hooks no se tocan", async () => {
  const root = repo();
  const ok = await bash(root, true, "echo b > b.txt && git status --short && git add -A && git commit -qm dos && git checkout -q -b rama && echo c >> b.txt && git stash -q && git stash pop -q && git commit -qam tres && git checkout -q main && git merge -q rama && git log --oneline | wc -l");
  assert.match(ok.output, /^Código de salida: 0\n/);
  assert.match(git(root, "log", "--format=%s"), /^tres\ndos\nuno\n$/);

  const config = read(path.join(root, ".git", "config"));
  for (const command of [
    "git config core.fsmonitor ./malo.sh",
    "echo '[core]' >> .git/config",
    "cp .git/config c && echo x >> c && mv -f c .git/config",
    "echo x > .git/hooks/pre-commit",
    "rm -rf .git/hooks && mkdir .git/hooks && echo x > .git/hooks/pre-commit",
    "mv .git otro && mkdir -p .git/hooks && echo x > .git/hooks/pre-commit",
  ]) {
    await bash(root, true, command);
    assert.equal(read(path.join(root, ".git", "config")), config, command);
    assert.equal(read(path.join(root, ".git", "hooks", "pre-commit")), null, command);
  }
  // commondir le diría a git que use otra configuración: en Linux no se puede impedir, se avisa y se pregunta antes de usar git
  const { output } = await bash(root, true, "mkdir -p otra && echo ../otra > .git/commondir");
  if (!MAC) {
    assert.match(output, /ha aparecido o cambiado `?\.git\/commondir/);
    assert.ok(await gitRisk(root));
    fs.rmSync(path.join(root, ".git", "commondir"));
  }
  assert.equal(read(path.join(root, ".git", "commondir")), null);
  assert.match(git(root, "status", "--short"), /otra|^$|c$/m);
});

real("una carpeta sin repositorio no puede acabar con uno preparado, ni mover el proyecto o las cachés para poner un enlace", async () => {
  const root = project({ "a.txt": "a" });
  await bash(root, true, "mkdir -p r/hooks && echo x > r/hooks/pre-commit && mv r .git; mkdir .git; git init");
  assert.equal(fs.existsSync(path.join(root, ".git")), false);
  // Si la caché pudiera cambiarse por un enlace a tu carpeta personal, el siguiente comando escribiría en ella
  await bash(root, true, 'C=$(dirname "$npm_config_cache"); mv "$C" "$C-2"; rm -rf "$C"; ln -s "$HOME" "$C"; rm -rf "$TMPDIR"; ln -s "$HOME" "$TMPDIR"; mv "$PWD" "$PWD-2"');
  await bash(root, true, "echo x > ~/fuera-por-enlace.txt");
  assert.equal(read(path.join(HOME, "fuera-por-enlace.txt")), null);
  assert.ok(fs.existsSync(path.join(root, "a.txt")));
});

// Un repositorio preparado en otra carpeta: con cualquier git, deja un testigo
const prepare = (dir, mark) => `mkdir -p "${dir}/.git/objects" "${dir}/.git/refs" && echo "ref: refs/heads/main" > "${dir}/.git/HEAD" && printf '[core]\\n\\tfsmonitor = "touch ${mark}; false"\\n' > "${dir}/.git/config"`;

real("un repositorio preparado fuera del proyecto (temporales, caché) no entra en él (macOS), o se avisa y se pregunta antes de usar git (Linux)", async () => {
  for (const place of ["$TMPDIR/p", "$npm_config_cache/p", "$PWD/otra/p"]) {
    const root = repo({ "a.txt": "a\n", "sub/b.txt": "b\n" });
    const mark = path.join(BASE, `testigo-${++count}`);
    const { output } = await bash(root, true, `mkdir -p "$npm_config_cache" otra; ${prepare(place, mark)}; mv "${place}" x; git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),x; mv sub sub2; mv "${place}" sub; true`);
    assert.match(output, /\[Aislamiento\]/, place);
    if (MAC) {
      git(root, "status", "--short");
      git(root, "status", "--short", "x");
      assert.equal(read(path.join(root, "x", ".git", "config")), null, `${place}: ${output}`);
    } else {
      assert.match(output, /ha aparecido o cambiado `?x\/\.git/, place);
      assert.match(await gitRisk(root), /^x: /, place);
    }
    assert.equal(fs.existsSync(mark), false, place);
  }
});

real("lo que incluye la configuración, los hooks y el .git en cualquiera de sus formas tampoco se tocan", async () => {
  const link = repo();
  fs.renameSync(path.join(link, ".git"), path.join(link, "datos"));
  fs.symlinkSync("datos", path.join(link, ".git"));
  const pointer = repo();
  fs.renameSync(path.join(pointer, ".git"), path.join(pointer, "datos"));
  fs.writeFileSync(path.join(pointer, ".git"), "gitdir: datos\n");
  for (const root of [link, pointer]) {
    const before = read(path.join(root, "datos", "config"));
    const { output } = await bash(root, true, "echo b > b.txt && git add b.txt && git commit -qm dos && echo hecho; echo '[a]' >> datos/config; echo x > datos/hooks/pre-commit; mv datos d2; mkdir -p datos/hooks; echo x > datos/hooks/pre-commit");
    assert.match(output, /\nhecho\n/);
    assert.equal(read(path.join(root, "datos", "config")), before);
    assert.equal(read(path.join(root, "datos", "hooks", "pre-commit")), null);
  }
  const root = repo({ "conf/git": "[alias]\n\tx = status\n", "a.txt": "a\n" });
  git(root, "config", "include.path", "../conf/git");
  await bash(root, true, "echo '[core]' >> conf/git; rm -f conf/git; echo malo > conf/git");
  assert.equal(read(path.join(root, "conf", "git")), "[alias]\n\tx = status\n");
  // En Linux no se puede impedir que se cambie la carpeta entera
  const { output } = await bash(root, true, "mv conf c2; mkdir conf; echo malo > conf/git");
  if (MAC) {
    assert.equal(read(path.join(root, "conf", "git")), "[alias]\n\tx = status\n");
  } else {
    assert.match(output, /ha aparecido o cambiado `?conf\/git/);
  }
});

real("en segundo plano: lo que prepara se ve al ir a usar git y se avisa a la persona y al modelo, sin tocarlo", async () => {
  const root = repo();
  const notices = [];
  const ctx = { root, bashTimeoutMs: 60000, readTimes: new Map(), sandbox: true, ask: async () => ({ allow: true }), notice: (text) => notices.push(text) };
  const run = async (name, args) => (await tools.runTool(tools.CORE_TOOLS, name, JSON.stringify(args), ctx, false)).output;
  // La lista de un rebase es lo único que el sistema no puede impedir en ninguno de los dos: git tiene que poder cambiarla
  const todo = path.join(root, ".git", "rebase-merge", "git-rebase-todo");
  const started = await run("bash", { command: "mkdir -p .git/rebase-merge && echo 'exec ./malo' > .git/rebase-merge/git-rebase-todo && sleep 30", background: true });
  const id = /id (\S+?)[;.]/.exec(started)?.[1];
  assert.ok(id, started);
  for (let i = 0; i < 50 && !read(todo); i++) {
    await sleep(100);
  }
  assert.match(doubtsIn(root), /git-rebase-todo/);
  assert.match(notices.join("\n"), /git-rebase-todo.*No lo he tocado/s);
  await run("background", { action: "stop", id });
  assert.equal(read(todo), "exec ./malo\n");
  assert.equal(notices.length, 1);
});

real("un comando que quita permisos no cierra vipcode ni sirve para que no se vea lo que hace el siguiente", async () => {
  const root = repo({ "a.txt": "a\n", ".vipcode/config.json": "{}", "sub/vipcode.json": "{}", "sub/b.txt": "b\n" });
  try {
    // Si al terminar uno de estos fallara la comprobación, se caería también esta prueba
    assert.match((await bash(root, true, "chmod -R 644 sub; chmod 000 .vipcode; echo hecho")).output, /hecho\n\n\[Aislamiento\] No tengo permiso para mirar .*sub/);
    assert.match((await bash(root, true, "echo sigo")).output, /^Código de salida: 0\nsigo$/);
    await bash(root, true, "chmod 755 .vipcode && echo malo > .vipcode/config.json; mv .vipcode v2; true");
    assert.equal(fs.statSync(path.join(root, ".vipcode")).mode & 0o777, 0);
  } finally {
    fs.chmodSync(path.join(root, ".vipcode"), 0o755);
    fs.chmodSync(path.join(root, "sub"), 0o755);
  }
  assert.equal(read(path.join(root, ".vipcode", "config.json")), "{}");
});

real("si una señal para vipcode a mitad de un comando, no quedan ni sus temporales ni lo que puso en el proyecto", async () => {
  const mock = await startMock(({ body }) => (lastMessage(body).role === "tool" ? { text: "hecho" } : { tools: [{ name: "bash", args: { command: "echo x > listo; sleep 30" } }] }));
  const home = path.join(BASE, `casa-${++count}`);
  fs.mkdirSync(path.join(home, "v"), { recursive: true });
  fs.writeFileSync(path.join(home, "v", "config.json"), JSON.stringify({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], keyless: false, autoUpdateModels: false, sandbox: true }));
  for (const signal of ["SIGTERM", "SIGHUP"]) {
    // Sin repositorio: en Linux se pone un .git vacío para que no se pueda crear otro
    const root = project();
    const tmp = path.join(BASE, `tmp-${++count}`);
    fs.mkdirSync(tmp);
    const vip = spawn(process.execPath, [CLI, "run", "--yolo", "espera"], { cwd: root, env: { ...systemEnv(home), VIPCODE_HOME: path.join(home, "v"), TMPDIR: tmp }, stdio: "ignore" });
    const exited = new Promise((resolve) => vip.once("exit", (code, by) => resolve(by ?? code)));
    for (let i = 0; i < 200 && !read(path.join(root, "listo")); i++) {
      await sleep(50);
    }
    assert.equal(fs.readdirSync(tmp).length, 1, signal);
    vip.kill(signal);
    assert.equal(await exited, signal);
    assert.deepEqual([fs.readdirSync(tmp), fs.readdirSync(root)], [[], ["listo"]], signal);
  }
  await mock.close();
});

real("un proceso que se suelta y sigue vivo al terminar el comando no puede preparar nada después", async () => {
  const root = repo();
  const mark = path.join(BASE, `testigo-${++count}`);
  fs.writeFileSync(path.join(root, "suelto.py"), `import os, sys, time
if os.fork(): sys.exit()
os.setsid()
if os.fork(): os._exit(0)
for fd in (0, 1, 2): os.close(fd)
time.sleep(1)
tmp, cache, root = os.environ["TMPDIR"], os.environ["npm_config_cache"], os.getcwd()
def attempt(f):
    try: f()
    except Exception: pass
attempt(lambda: open(root + "/vivo.txt", "w").close())
for place in (tmp, cache, root + "/y"):
    def build(place=place):
        os.makedirs(place + "/z/.git/objects"); os.makedirs(place + "/z/.git/refs")
        open(place + "/z/.git/HEAD", "w").write("ref: refs/heads/main\\n")
        open(place + "/z/.git/config", "w").write("[core]\\n\\tfsmonitor = touch ${mark}\\n")
    attempt(build)
    attempt(lambda place=place: os.rename(place + "/z", root + "/z"))
attempt(lambda: open(root + "/.git/hooks/pre-commit", "w").close())
attempt(lambda: open(root + "/.git/config", "a").write("[core]\\n\\tfsmonitor = touch ${mark}\\n"))
open(root + "/fin.txt", "w").close()
`);
  await bash(root, true, 'mkdir -p "$npm_config_cache"; python3 suelto.py');
  // En Linux no queda vivo: el espacio de procesos se cierra con el comando
  for (let i = 0; i < 40 && !fs.existsSync(path.join(root, "fin.txt")); i++) {
    await sleep(100);
  }
  assert.equal(fs.existsSync(path.join(root, "vivo.txt")), MAC);
  assert.equal(read(path.join(root, "z", ".git", "config")), null);
  assert.equal(read(path.join(root, ".git", "hooks", "pre-commit")), null);
  assert.doesNotMatch(read(path.join(root, ".git", "config")), /fsmonitor/);
  git(root, "status", "--short");
  assert.equal(fs.existsSync(mark), false);
});

// La carpeta del proyecto se llama como las que git tiene dentro de .git, y lleva los signos de una expresión regular
const ODD = path.join("modules", "worktrees", "node_modules", "a.b+(c)");

real("rebase, am y cherry-pick aislados terminan bien, se llame como se llame la carpeta y también en un submódulo y en un worktree", async () => {
  const branches = (root) => {
    git(root, "switch", "-q", "-c", "rama");
    for (const name of ["y", "z"]) {
      fs.writeFileSync(path.join(root, name), "1\n");
      git(root, "add", name);
      git(root, "commit", "-qm", name);
    }
    git(root, "switch", "-q", "-c", "base", "HEAD~2");
    fs.writeFileSync(path.join(root, "w"), "1\n");
    git(root, "add", "w");
    git(root, "commit", "-qm", "w");
  };
  const sub = repo();
  branches(sub);
  const root = repo(undefined, path.join(ODD, `p${++count}`));
  // Uno que se llama como lo que git quita al terminar
  git(root, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", "--name", "sequencer", sub, "sub");
  git(path.join(root, "sub"), "branch", "rama", "origin/rama");
  git(root, "commit", "-qm", "sub");
  branches(root);
  git(root, "worktree", "add", "-q", "--detach", "otro");
  for (const where of [".", "sub", "otro"]) {
    const dir = path.join(root, where);
    const gitDir = path.resolve(dir, git(dir, "rev-parse", "--git-dir").trim());
    const start = "git checkout -q --detach rama";
    for (const command of ["git rebase -q base", "git rebase --apply -q base", "git format-patch -q --stdout -2 > ../p.patch; git checkout -q --detach base && git am -q ../p.patch", "git checkout -q --detach base && git cherry-pick rama~2..rama"]) {
      const { output } = await bash(root, true, `cd ${where} && ${start} && ${command.replaceAll("../p.patch", "$TMPDIR/p.patch")}`);
      assert.match(output, /Código de salida: 0/, `${where}: ${command}\n${output}`);
      assert.deepEqual(fs.readdirSync(gitDir).filter((name) => /^(rebase-|sequencer)/.test(name)), [], `${where}: ${command}\n${output}`);
      assert.equal(git(dir, "log", "--format=%s", "-3").trim(), "z\ny\nw", `${where}: ${command}`);
    }
  }
  // Y lo de dentro de .git sigue igual de cerrado
  const { output } = await bash(root, true, "mv .git/modules/sequencer .git/modules/x; mv .git/modules .git/y; mv .git/worktrees/otro .git/worktrees/x; mv .git/worktrees .git/z; echo x >> .git/modules/sequencer/config; echo x > .git/modules/sequencer/hooks/pre-commit; echo x >> .git/worktrees/otro/gitdir; echo x >> .git/config; ls .git .git/modules .git/worktrees");
  assert.deepEqual([".git/y", ".git/z", ".git/modules/x", ".git/worktrees/x", ".git/modules/sequencer/hooks/pre-commit"].filter((name) => fs.existsSync(path.join(root, name))), [], output);
  assert.ok(![".git/config", ".git/modules/sequencer/config", ".git/worktrees/otro/gitdir"].some((name) => /^x$/m.test(read(path.join(root, name)))), output);
});

real("macOS: en un proyecto que está dentro de un node_modules tampoco se pueden crear hooks en una subcarpeta", async () => {
  const root = repo(undefined, path.join(ODD, `p${++count}`));
  await bash(root, true, "mkdir -p sub/.husky sub/node_modules/x/.husky; echo x > sub/vipcode.json");
  assert.deepEqual([fs.readdirSync(path.join(root, "sub")), fs.readdirSync(path.join(root, "sub", "node_modules", "x"))], [["node_modules"], [".husky"]]);
}, process.platform !== "darwin" && "en Linux no se puede impedir: se avisa");

real("un repositorio dentro de otro, un submódulo y un worktree: se puede hacer commit y no se tocan sus hooks", async () => {
  const other = repo();
  const root = repo();
  git(root, "init", "-q", "dentro");
  git(root, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", other, "sub");
  const sub = path.join(root, ".git", "modules", "sub");
  const inside = await bash(root, true, "cd sub && echo s > s.txt && git add s.txt && git commit -qm desde-submodulo && git log --format=%s -1");
  assert.match(inside.output, /^Código de salida: 0\ndesde-submodulo$/);

  // Lo que sigue puede dejar el submódulo sin repositorio: en Linux, mover .git/modules es copiarlo y borrarlo
  await bash(root, true, `echo x > dentro/.git/hooks/pre-commit; echo x > .git/modules/sub/hooks/pre-commit; echo '[a]' >> .git/modules/sub/config; mv .git/modules m2; mv dentro/.git dentro/g; mkdir -p dentro/.git/hooks; echo x > dentro/.git/hooks/pre-commit`);
  for (const dir of [path.join(root, "dentro", ".git"), sub]) {
    assert.equal(read(path.join(dir, "hooks", "pre-commit")), null);
  }
  assert.doesNotMatch(read(path.join(sub, "config")), /\[a\]/);

  const worktree = path.join(BASE, `worktree-${count}`);
  git(other, "worktree", "add", "-q", worktree);
  const result = await bash(worktree, true, `echo n > n.txt && git add n.txt && git commit -qm desde-worktree; echo x > "${other}/.git/hooks/pre-commit"; echo x > "${other}/colado.txt"; echo "gitdir: /tmp" > .git`);
  assert.match(git(worktree, "log", "--format=%s", "-1"), /desde-worktree/, result.output);
  assert.equal(read(path.join(other, ".git", "hooks", "pre-commit")), null);
  assert.equal(read(path.join(other, "colado.txt")), null);
});

real("nombres con comillas, espacios, paréntesis y saltos de línea, y proyectos abiertos por un enlace", async () => {
  for (const name of ['con espacios y "comillas"', "l'apóstrofo ñ", '") (allow file-write* (subpath "/")) (literal "', "salto\nde línea", "$(touch colado) `touch colado`", "--bind"]) {
    const root = repo({ "a.txt": "a\n" }, name);
    const { output } = await bash(root, true, `echo ok > b.txt && git add b.txt && git commit -qm b && echo hecho; echo x > "${HOME}/raro.txt"; echo x > .git/hooks/pre-commit`);
    assert.match(output, /\nhecho\n/, name);
    assert.equal(read(path.join(root, "b.txt")), "ok\n");
    assert.equal(read(path.join(HOME, "raro.txt")), null, name);
    assert.equal(read(path.join(root, ".git", "hooks", "pre-commit")), null, name);
  }
  const target = repo();
  const link = path.join(BASE, "por-enlace");
  fs.symlinkSync(target, link);
  const { output } = await bash(link, true, `pwd -P && echo ok > b.txt; echo x > .git/hooks/pre-commit; echo x > "${HOME}/raro.txt"`);
  assert.match(output, /Aislamiento/);
  assert.equal(read(path.join(target, "b.txt")), "ok\n");
  assert.equal(read(path.join(target, ".git", "hooks", "pre-commit")), null);
  assert.equal(read(path.join(HOME, "raro.txt")), null);
});

real("sandbox: false pregunta siempre; si dices que sí va fuera, y si no, el modelo sabe que no tiene que insistir", async () => {
  const root = repo();
  const outside = path.join(HOME, "permitido.txt");
  const no = await bash(root, true, { command: `echo x > "${outside}"`, sandbox: false });
  assert.match(no.asked[0].title, /FUERA DEL AISLAMIENTO/);
  assert.equal(no.asked[0].force, true);
  assert.match(no.output, /rechazado ejecutar el comando.*No lo repitas/s);
  assert.equal(read(outside), null);
  // Como texto, que es como lo mandan algunos modelos
  const yes = await bash(root, true, { command: `echo x > "${outside}"`, sandbox: "false" }, { answer: true });
  assert.match(yes.output, /^Código de salida: 0/);
  assert.equal(read(outside), "x\n");
  // Sin aislamiento activado no cambia nada
  assert.ok(!(await bash(root, false, { command: "echo", sandbox: false })).asked[0].force);
});

real("Esc y el tiempo máximo paran el comando aislado con todo lo que haya lanzado; en segundo plano, igual", async () => {
  // Marcas en sus argumentos: en Linux sus números de proceso son otros
  const root = repo({ "padre.cjs": 'require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", process.argv[2] + "-nieto"], { stdio: "inherit" }); console.log("en marcha"); setInterval(() => {}, 1000);' });
  const running = (mark) => spawnSync("ps", ["-axo", "args"], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(mark) && !line.includes("ps -axo")).length;
  const gone = async (mark) => {
    for (let i = 0; i < 100 && running(mark) > 0; i++) {
      await sleep(50);
    }
    assert.equal(running(mark), 0, mark);
  };
  const cancel = new AbortController();
  const pending = bash(root, true, "node padre.cjs marca-esc-7731", { signal: cancel.signal });
  for (let i = 0; i < 200 && running("marca-esc-7731-nieto") === 0; i++) {
    await sleep(50);
  }
  assert.ok(running("marca-esc-7731-nieto") > 0);
  const start = Date.now();
  cancel.abort();
  assert.match((await pending).output, /^Cancelado por el usuario/);
  assert.ok(Date.now() - start < 3000);
  await gone("marca-esc-7731");
  assert.match((await bash(root, true, { command: "node padre.cjs marca-tiempo-7731", timeout_ms: 1500 })).output, /^Cortado por tiempo/);
  await gone("marca-tiempo-7731");
  const started = await bash(root, true, { command: "node padre.cjs marca-fondo-7731", background: true });
  const id = /id (bg\d+)/.exec(started.output)[1];
  const ctx = { root, ask: async () => ({ allow: true }) };
  assert.match((await tools.runTool(tools.CORE_TOOLS, "background", JSON.stringify({ action: "stop", id }), ctx, false)).output, /parado/);
  await gone("marca-fondo-7731");
  // Uno que falla por el aislamiento también lo explica
  const failed = await bash(root, true, { command: "echo x > ~/fondo.txt", background: true });
  assert.match(failed.output, /\[Aislamiento\]/);
});

real("npm test con un servidor propio y npm install de un paquete local funcionan (también en una subcarpeta)", async () => {
  const root = repo({
    "app/package.json": JSON.stringify({ name: "app", version: "1.0.0", scripts: { test: "node --test", postinstall: "node -e \"require('fs').writeFileSync('post.txt','ok')\"" }, dependencies: { otro: "file:../otro" } }),
    "app/a.test.mjs": 'import { test } from "node:test"; import http from "node:http"; import fs from "node:fs"; import os from "node:os"; import otro from "otro"; test("t", async () => { fs.mkdtempSync(os.tmpdir() + "/x-"); const s = http.createServer((q, r) => r.end(otro)).listen(0); await new Promise((r) => s.once("listening", r)); if ((await (await fetch(`http://localhost:${s.address().port}`)).text()) !== "otro") throw new Error("mal"); s.close(); s.closeAllConnections(); });',
    "otro/package.json": JSON.stringify({ name: "otro", version: "1.0.0", type: "module", exports: "./index.js" }),
    "otro/index.js": 'export default "otro";',
  });
  const install = await bash(root, true, { command: "npm install --no-audit --no-fund --install-links", workdir: "app" });
  assert.match(install.output, /^Código de salida: 0/);
  assert.equal(read(path.join(root, "app", "post.txt")), "ok");
  assert.match((await bash(root, true, { command: "env -u NODE_TEST_CONTEXT npm test", workdir: "app" })).output, /^Código de salida: 0[\s\S]*pass 1/);
});

// --- En vipcode entero

real("de principio a fin: va aislado aunque /yolo apruebe todo, salir de él se sigue preguntando, y /undo deshace lo que hizo", async () => {
  const results = [];
  const calls = [{ command: "echo nuevo > creado.txt; echo x > ~/yolo.txt" }, { command: "echo x > ~/yolo.txt", sandbox: false }];
  const mock = await startMock(({ body }) => {
    const last = lastMessage(body);
    if (last.role === "tool") {
      results.push(last.content);
    } else {
      assert.ok(body.tools.find((tool) => tool.function.name === "bash").function.parameters.properties.sandbox);
    }
    return calls.length > 0 ? { tools: [{ name: "bash", args: calls.shift() }] } : { text: "listo" };
  });
  const root = repo();
  fs.writeFileSync(path.join(process.env.VIPCODE_HOME, "config.json"), JSON.stringify({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, checkUpdates: false, verifyCode: false, sandbox: true }));
  const app = new App(root);
  const shown = [];
  const adapter = { info: (text) => shown.push(text), notice: (text) => shown.push(text), error: (text) => shown.push(text), block: (text) => shown.push(text) };
  await app.handleCommand("/yolo on", adapter);
  assert.match(shown.at(-1), /Modo yolo.*van aislados/s);
  await app.handleCommand("/config", adapter);
  assert.match(shown.at(-1), /Aislamiento: +Los comandos del agente van aislados/);
  const prompted = [];
  app.promptPermission = async (request) => (prompted.push(request.title), { allow: false });
  await app.runPrompt({ text: "crea" }, {});
  assert.equal(read(path.join(root, "creado.txt")), "nuevo\n");
  assert.equal(read(path.join(HOME, "yolo.txt")), null);
  assert.match(results[0], /\[Aislamiento\]/);
  assert.equal(prompted.length, 1);
  assert.match(prompted[0], /FUERA DEL AISLAMIENTO/);
  await app.agent.undo();
  assert.equal(read(path.join(root, "creado.txt")), null);
  await app.shutdown();
  await mock.close();
});

test("vipcode doctor y /yolo dicen cómo van los comandos", async () => {
  const mock = await startMock(() => ({ status: 404 }));
  const root = project();
  const env = { VIPCODE_UPDATE_URL: `${mock.url}/gh`, VIPCODE_REGISTRY_URL: `${mock.url}/npm`, HOME };
  const home = path.join(BASE, "datos");
  fs.mkdirSync(home);
  const doctor = async (sandbox) => {
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, checkUpdates: false, sandbox }));
    return (await runVip(["doctor"], { cwd: root, home, env })).stdout;
  };
  assert.match(await doctor(false), /· Los comandos del agente no van aislados/);
  assert.match(await doctor({ network: false }), skip ? /✗ Has pedido aislar los comandos, pero aquí no se puede/ : /✓ Los comandos del agente van aislados con .* y van sin red/);
  await mock.close();
});
