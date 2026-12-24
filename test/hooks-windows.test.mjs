// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Los hooks en las shells de Windows, de verdad: PowerShell 5.1 y 7, cmd y Git Bash. En Windows (el CI) tienen que estar todas; en
// los demás solo se prueba PowerShell 7, si lo hay (pwsh en el PATH, o su ruta en VIPCODE_TEST_PWSH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT, tempWorkspace } from "./helpers/mock-llm.mjs";

const shell = await import("../dist/shell.js");
const hooks = await import("../dist/hooks.js");
const windows = process.platform === "win32";

const pwsh = process.env.VIPCODE_TEST_PWSH || shell.findProgram("pwsh");
const powershells = windows
  ? [["PowerShell 5.1", shell.system32("WindowsPowerShell\\v1.0\\powershell.exe")], ["PowerShell 7", pwsh]]
  : [["PowerShell 7", pwsh]];

// Una carpeta con todo lo que suele romper las comillas, y letras que no están en la página de códigos de Windows
const NAME = "mi proyecto ñandú's $HOME (1)";
const TEXT = "echo «ñandú» 'comillas' \"dobles\" € 日本 😀";

// Un programa cualquiera que lanza el hook: cuenta lo que recibe
const PROGRAM = `import fs from "node:fs";
import { spawn } from "node:child_process";
const [mode, value] = process.argv.slice(2);
if (mode === "recibe") {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  console.log(JSON.stringify({ value, command: input.input.command, file: process.env.VIPCODE_FILE, key: process.env.FALSO_API_KEY ?? null, tool: process.env.VIPCODE_TOOL }));
}
if (mode === "error") { console.error("fallo: " + value); process.exit(2); }
if (mode === "tres") { process.exit(3); }
if (mode === "nieto") { setInterval(() => fs.appendFileSync(value, "."), 50); }
if (mode === "arbol") { spawn(process.execPath, [process.argv[1], "nieto", value], { stdio: "inherit" }); setInterval(() => {}, 1000); }
`;

function workspace() {
  const ws = tempWorkspace();
  const root = path.join(ws.dir, NAME);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "programa.mjs"), PROGRAM);
  return { ws, root, file: path.join(root, "src", "año nuevo.ts") };
}

// Los hooks, uno detrás de otro, en un proceso con esa shell
async function runIn(program, ws, cases) {
  const input = path.join(ws.dir, "casos.json");
  const output = path.join(ws.dir, "resultados.json");
  fs.writeFileSync(input, JSON.stringify(cases));
  fs.rmSync(output, { force: true });
  const child = spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "hooks-en.mjs"), input, output], {
    // El entorno de verdad, sin claves: con uno recortado, Windows PowerShell 5.1 tarda 20 segundos en encontrar su primera orden
    env: { ...shell.withoutSecrets(), VIPCODE_HOME: ws.home, VIPCODE_SHELL: program, FALSO_API_KEY: "clave-inventada-de-prueba", POWERSHELL_TELEMETRY_OPTOUT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let written = "";
  child.stdout.on("data", (d) => (written += d));
  child.stderr.on("data", (d) => (written += d));
  await new Promise((resolve) => child.on("close", resolve));
  assert.ok(fs.existsSync(output), written);
  return JSON.parse(fs.readFileSync(output, "utf8"));
}

const forHook = (root, file, extra = {}) => ({ event: "afterTool", root, tool: "bash", input: { command: TEXT }, file, output: "hecho", ...extra });

// El árbol de procesos: el nieto deja de escribir cuando se para el hook
async function assertStopped(beats) {
  assert.ok(fs.existsSync(beats), "el programa del hook no llegó a arrancar");
  let size = -1;
  for (let i = 0; i < 40; i++) {
    const now = fs.statSync(beats).size;
    if (now === size) {
      return;
    }
    size = now;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.fail("el hook se cortó, pero lo que lanzó sigue en marcha");
}

for (const [name, program] of powershells) {
  const skip = !program && !windows && "falta PowerShell (pwsh o VIPCODE_TEST_PWSH)";

  test(`hooks en ${name}: rutas con espacios y tildes, la entrada en JSON y las variables`, { skip }, async () => {
    const { ws, root, file } = workspace();
    const commands = [
      'node programa.mjs recibe "$VIPCODE_FILE"',
      "node programa.mjs recibe $env:VIPCODE_FILE",
      "$input | ConvertFrom-Json | ForEach-Object { Write-Output $_.input.command }",
      "$datos = [Console]::In.ReadToEnd() | ConvertFrom-Json; Write-Output $datos.input.command",
      "$input | node programa.mjs recibe tubo",
      'Write-Output "$VIPCODE_HOOK|$VIPCODE_TOOL|$VIPCODE_ROOT|$VIPCODE_FILE"',
      "if (Test-Path -LiteralPath $VIPCODE_ROOT) { Write-Output 'está' }",
    ];
    const results = await runIn(program, ws, commands.map((command) => ({ hook: { command }, run: forHook(root, file) })));
    for (const [index, result] of results.entries()) {
      assert.equal(result.code, 0, `${commands[index]}\n${JSON.stringify(result)}`);
    }
    const received = { value: file, command: TEXT, file, key: null, tool: "bash" };
    assert.deepEqual(JSON.parse(results[0].output), received);
    assert.deepEqual(JSON.parse(results[1].output), received);
    assert.equal(results[2].output, TEXT);
    assert.equal(results[3].output, TEXT);
    assert.deepEqual(JSON.parse(results[4].output), { ...received, value: "tubo" });
    assert.equal(results[5].output, `afterTool|bash|${root}|${file}`);
    assert.equal(results[6].output, "está");
    ws.cleanup();
  });

  test(`hooks en ${name}: códigos de salida y errores legibles`, { skip }, async () => {
    const { ws, root, file } = workspace();
    const cases = [
      // [comando, código, lo que tiene que decir]
      ["Write-Output 'no se puede: ñ'; exit 2", 2, /^no se puede: ñ$/],
      ["node programa.mjs error ñandú", 2, /^fallo: ñandú$/],
      ["node programa.mjs tres; if ($LASTEXITCODE) { Write-Output 'no pasan'; exit 2 }", 2, /^no pasan$/],
      ["node programa.mjs tres", 3, /^$/],
      ["if ($VIPCODE_FILE -like '*.ts') { [Console]::Error.WriteLine('bloqueado'); exit 2 }", 2, /^bloqueado$/],
      // Un error de PowerShell y lo que escribe un programa por la salida de errores, juntos (en la 5.1, dentro del CLIXML)
      ["Write-Error 'primero'; node programa.mjs error segundo", 2, /primero[\s\S]*fallo: segundo|fallo: segundo[\s\S]*primero/],
      ["throw 'se acabó'", 1, /se acabó/],
      ["programa-que-no-existe", 1, /programa-que-no-existe/],
      ["if (", 1, /Error de sintaxis de PowerShell/],
      ["Write-Output bien", 0, /^bien$/],
    ];
    const results = await runIn(program, ws, cases.map(([command]) => ({ hook: { command }, run: forHook(root, file) })));
    for (const [index, [command, code, text]] of cases.entries()) {
      const shown = `${command}\n${JSON.stringify(results[index])}`;
      assert.equal(results[index].code, code, shown);
      assert.match(results[index].output, text, shown);
      assert.doesNotMatch(results[index].output, /CLIXML|<Objs|\x1b/, shown);
    }
    ws.cleanup();
  });

  test(`hooks en ${name}: uno que no termina se corta con todo lo que ha lanzado`, { skip }, async () => {
    const { ws, root, file } = workspace();
    const beats = path.join(ws.dir, "latidos.txt");
    const [result] = await runIn(program, ws, [
      { hook: { command: `Write-Output empieza; node programa.mjs arbol '${beats}'`, timeoutMs: 6000 }, run: forHook(root, file) },
    ]);
    assert.equal(result.reason, "timeout", JSON.stringify(result));
    assert.equal(result.code, null);
    assert.equal(result.output, "empieza");
    // Contesta a su tiempo, sin esperar a que se pare todo
    assert.ok(result.ms < 9000, String(result.ms));
    await assertStopped(beats);
    ws.cleanup();
  });
}

test("hooks en Git Bash y en cmd: rutas con espacios y tildes, la entrada, las variables y los códigos de salida", { skip: !windows && "solo en Windows" }, async () => {
  const { ws, root, file } = workspace();
  const bash = shell.detectShell({ ...process.env, VIPCODE_SHELL: "" }, "win32");
  assert.equal(bash.name, "Git Bash");
  const received = { value: file, command: TEXT, file, key: null, tool: "bash" };
  for (const [program, variable, block] of [
    [bash.file, '"$VIPCODE_FILE"', "echo 'no: ñ'; exit 2"],
    [shell.system32("cmd.exe"), '"%VIPCODE_FILE%"', "echo no: ñ& exit 2"],
  ]) {
    const commands = [`node programa.mjs recibe ${variable}`, `node "programa.mjs" "recibe" ${variable}`, block, "node programa.mjs error ñandú", 'echo "a & b" && node programa.mjs error "c | d"'];
    const results = await runIn(program, ws, commands.map((command) => ({ hook: { command }, run: forHook(root, file) })));
    const shown = `${program}\n${JSON.stringify(results, null, 1)}`;
    assert.deepEqual(results.map((result) => result.code), [0, 0, 2, 2, 2], shown);
    assert.deepEqual(JSON.parse(results[0].output), received, shown);
    assert.deepEqual(JSON.parse(results[1].output), received, shown);
    assert.equal(results[2].output, "no: ñ", shown);
    assert.equal(results[3].output, "fallo: ñandú", shown);
    // El echo de cmd escribe también las comillas
    assert.match(results[4].output, /^"?a & b"?\s+fallo: c \| d$/, shown);
  }
  ws.cleanup();
});

test("seguridad: en Windows, el nombre de un fichero no puede ejecutar nada a través de un .cmd", async () => {
  const root = path.resolve("/proyecto");
  const hook = { command: 'npx prettier --write "$VIPCODE_FILE"' };
  const unsafe = (name, one = hook, platform = "win32") => hooks.unsafeFileName(one, root, path.join(root, name), platform);
  assert.ok(unsafe("a&calc&.ts"));
  assert.ok(unsafe('a"&calc&".ts'));
  assert.ok(unsafe("a|calc.ts"));
  assert.ok(unsafe("%CMDCMDLINE:~-1%x.ts"));
  assert.ok(unsafe("a&b.ts", { command: "prettier.cmd %vipcode_file%" }));
  assert.ok(!unsafe("src/año nuevo (1).ts"));
  assert.ok(!unsafe("100%.ts"));
  // Si el comando no nombra el fichero no llega a ninguna línea de comandos (el hook lo lee de la entrada o de la variable)
  assert.ok(!unsafe("a&b.ts", { command: "node revisar.mjs" }));
  assert.ok(!unsafe("a&b.ts", hook, "linux"));
  // La carpeta del proyecto la has elegido tú, no el modelo
  const mine = path.resolve("/I+D & más");
  assert.ok(!hooks.unsafeFileName(hook, mine, path.join(mine, "a.ts"), "win32"));

  if (!windows) {
    return;
  }
  // De verdad: sin la protección, «md,pwned» crea la carpeta en PowerShell y en Git Bash
  const ws = tempWorkspace({ "formatea.cmd": "@echo formateado %1\r\n", "a&md,pwned&.ts": "x", "normal.ts": "x" });
  const bash = shell.detectShell({ ...process.env, VIPCODE_SHELL: "" }, "win32").file;
  for (const program of [shell.system32("WindowsPowerShell\\v1.0\\powershell.exe"), bash]) {
    const command = './formatea.cmd "$VIPCODE_FILE"';
    const [bad, guard, good] = await runIn(program, ws, [
      { hook: { command }, run: forHook(ws.proj, path.join(ws.proj, "a&md,pwned&.ts")) },
      { hook: { command }, run: forHook(ws.proj, path.join(ws.proj, "a&md,pwned&.ts"), { event: "beforeTool" }) },
      { hook: { command }, run: forHook(ws.proj, path.join(ws.proj, "normal.ts")) },
    ]);
    assert.ok(!ws.exists("pwned"), program);
    assert.equal(bad.code, 1);
    assert.match(bad.output, /Usa otro nombre/);
    // Uno que decide si se usa la herramienta, si no se puede ejecutar, no la deja usar
    assert.equal(guard.code, hooks.BLOCK_CODE);
    assert.equal(good.code, 0, JSON.stringify(good));
    assert.match(good.output, /formateado .*normal\.ts/);
  }
  ws.cleanup();
});

test("hooks: el JSON que reciben en Windows llega bien en cualquier página de códigos", () => {
  const value = { command: TEXT, file: "C:\\año\\日本.ts" };
  const json = hooks.asciiJson(value);
  assert.match(json, /^[\x20-\x7e]+$/);
  assert.deepEqual(JSON.parse(json), value);
});
