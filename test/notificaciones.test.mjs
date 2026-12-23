// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { CLI, ROOT, lastMessage, provider, startMock, systemEnv, tempWorkspace } from "./helpers/mock-llm.mjs";

const notify = await import("../dist/notify.js");
const { notifyStyle, notifySequence, notificationText, notifyMode, notifyAfterMs, focusEvent, Notifier, createNotifier } = notify;

test("avisos: cada terminal con su secuencia", () => {
  const cases = [
    [{ TERM_PROGRAM: "iTerm.app" }, "osc9"],
    [{ TERM_PROGRAM: "WezTerm" }, "osc9"],
    [{ TERM_PROGRAM: "ghostty", TERM: "xterm-ghostty" }, "osc9"],
    [{ TERM: "xterm-ghostty" }, "osc9"],
    // Windows Terminal no enseña las de OSC 9; las de OSC 777, solo si las activas: también el pitido
    [{ WT_SESSION: "abc" }, "osc777+bell"],
    // WSL dentro de Windows Terminal
    [{ WT_SESSION: "abc", TERM: "xterm-256color", WSL_DISTRO_NAME: "Ubuntu" }, "osc777+bell"],
    // iTerm2 por SSH: TERM_PROGRAM no llega, LC_TERMINAL sí
    [{ LC_TERMINAL: "iTerm2", TERM: "xterm-256color" }, "osc9"],
    [{ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" }, "osc99"],
    [{ TERM: "xterm-kitty" }, "osc99"],
    // La VTE de GNOME, sin el parche de algunas distribuciones, las ignora
    [{ VTE_VERSION: "7600", TERM: "xterm-256color" }, "osc777+bell"],
    [{ KONSOLE_VERSION: "230800" }, "osc777"],
    [{ KONSOLE_VERSION: "220800" }, "bell"],
    [{ TERM: "foot" }, "osc777"],
    [{ TERM_PROGRAM: "WarpTerminal", TERM: "xterm-256color" }, "osc777"],
    // VS Code, desde la 1.110 y si no las has quitado
    [{ TERM_PROGRAM: "vscode", TERM: "xterm-256color" }, "osc99+bell"],
    // Sin reconocerla, el pitido
    [{ TERM: "xterm-256color" }, "bell"],
    [{ TERM_PROGRAM: "Apple_Terminal" }, "bell"],
    [{}, "bell"],
    // Las variables heredadas de otra terminal no cuentan si esta dice cuál es (VS Code abierto desde iTerm2 o kitty)
    [{ TERM_PROGRAM: "vscode", LC_TERMINAL: "iTerm2", KITTY_WINDOW_ID: "3", VTE_VERSION: "7600" }, "osc99+bell"],
    [{ TERM_PROGRAM: "vscode", WT_SESSION: "abc" }, "osc99+bell"],
    [{ TERMINAL_EMULATOR: "JetBrains-JediTerm", LC_TERMINAL: "iTerm2", WT_SESSION: "abc" }, "bell"],
    // Dentro de tmux o screen, solo el pitido (la secuencia no llegaría a la terminal de fuera)
    [{ TMUX: "/tmp/tmux-501/default,1,0", TERM_PROGRAM: "tmux", LC_TERMINAL: "iTerm2" }, "bell"],
    [{ TMUX: "/tmp/x", KITTY_WINDOW_ID: "1" }, "bell"],
    [{ STY: "1234.pts-0.host", TERM: "screen-256color", VTE_VERSION: "7600" }, "bell"],
    [{ TERM: "tmux-256color" }, "bell"],
    [{ TMUX: "/tmp/x", WT_SESSION: "abc" }, "bell"],
    [{ ZELLIJ: "0", TERM_PROGRAM: "ghostty" }, "bell"],
  ];
  for (const [env, style] of cases) {
    assert.equal(notifyStyle("auto", env), style, JSON.stringify(env));
  }
  assert.equal(notifyStyle("bell", { TERM_PROGRAM: "iTerm.app" }), "bell");
  assert.equal(notifyStyle("off", { TERM_PROGRAM: "iTerm.app" }), null);
});

test("avisos: las secuencias", () => {
  assert.equal(notifySequence("osc9", "tarea terminada"), "\x1b]9;vipcode: tarea terminada\x07");
  assert.equal(notifySequence("osc777", "tarea terminada"), "\x1b]777;notify;vipcode;tarea terminada\x07");
  assert.equal(notifySequence("osc99", "espera tu permiso"), "\x1b]99;;vipcode: espera tu permiso\x1b\\");
  assert.equal(notifySequence("bell", "tarea terminada"), "\x07");
  // Donde no se sabe si la enseñará, la notificación y además el pitido
  assert.equal(notifySequence("osc777+bell", "tarea terminada"), "\x1b]777;notify;vipcode;tarea terminada\x07\x07");
  assert.equal(notifySequence("osc99+bell", "tarea terminada"), "\x1b]99;;vipcode: tarea terminada\x1b\\\x07");
  // «OSC 9;4;…» es la barra de progreso (y «9;1» a «9;12», otras órdenes de ConEmu): el texto nunca lo parece
  assert.doesNotMatch(notifySequence("osc9", "4;1;50"), /^\x1b\]9;\s*\d/);
});

test("avisos: un texto con secuencias no puede cerrar la notificación y escribir otra cosa", () => {
  // Un BEL o un ST (de dos bytes o el de un byte, 0x9c) cerrarían la OSC; detrás iría lo que quisiera el modelo
  const evil = "hola\x07\x1b]52;c;ZWNobyBwd25lZA==\x07\x1b\\\x9c\x9d0;titulo\x1b[2J;campo\r\nlínea‮al revés";
  const text = notificationText(evil);
  assert.doesNotMatch(text, /[\x00-\x1f\x7f-\x9f]/);
  assert.doesNotMatch(text, /[;‮]/);
  for (const style of ["osc9", "osc777", "osc99"]) {
    const sequence = notifySequence(style, evil);
    const body = style === "osc99" ? sequence.slice(0, -2) : sequence.slice(0, -1);
    // Solo el ESC del principio y el final que cierra: nada de control en medio
    assert.doesNotMatch(body.slice(1), /[\x00-\x1f\x7f-\x9f]/, style);
    // En OSC 777 los campos van separados por «;»: el texto no puede añadir uno
    if (style === "osc777") {
      assert.equal(body.split(";").length, 4);
    }
  }
  assert.ok(notificationText("x".repeat(500)).length <= 120);
});

test("avisos: la configuración, sin fiarse de lo que traiga", () => {
  assert.equal(notifyMode(undefined), "auto");
  assert.equal(notifyMode("auto"), "auto");
  assert.equal(notifyMode("bell"), "bell");
  assert.equal(notifyMode("off"), "off");
  assert.equal(notifyMode(false), "off");
  assert.equal(notifyMode("\x1b]9;x\x07"), "auto");
  assert.equal(notifyAfterMs(undefined), 30000);
  assert.equal(notifyAfterMs(5), 5000);
  assert.equal(notifyAfterMs(0), 0);
  assert.equal(notifyAfterMs(-3), 30000);
  assert.equal(notifyAfterMs("10"), 30000);
  assert.equal(notifyAfterMs(Number.NaN), 30000);
});

test("avisos: los cambios de foco que manda la terminal", () => {
  assert.equal(focusEvent("\x1b[I"), "in");
  assert.equal(focusEvent("\x1b[O"), "out");
  assert.equal(focusEvent("\x1b[O\x1b[I"), "in");
  assert.equal(focusEvent("hola"), null);
  // Una tecla de función (SS3) no es un cambio de foco
  assert.equal(focusEvent("\x1bOP"), null);
});

function fakeNotifier(afterMs = 30000) {
  const clock = { now: 1000 };
  const written = [];
  const notifier = new Notifier({ style: "osc9", afterMs, write: (text) => written.push(text), now: () => clock.now });
  return { clock, written, notifier };
}

test("avisos: al terminar, solo si la tarea ha durado y no estás delante", () => {
  const { clock, written, notifier } = fakeNotifier();
  // Una tarea corta: nada
  let started = clock.now;
  clock.now += 5000;
  assert.equal(notifier.finished(started), false);
  // Una larga sin tocar nada: aviso
  notifier.activity();
  started = clock.now;
  clock.now += 31000;
  assert.equal(notifier.finished(started), true);
  assert.deepEqual(written, ["\x1b]9;vipcode: tarea terminada\x07"]);
  // Una larga, pero has escrito hace poco: estás mirando
  started = clock.now;
  clock.now += 40000;
  notifier.input("a");
  clock.now += 1000;
  assert.equal(notifier.finished(started), false);
  // Con la terminal delante (la terminal dice que tiene el foco), nunca
  notifier.input("\x1b[I");
  started = clock.now;
  clock.now += 60000;
  assert.equal(notifier.finished(started), false);
  // Si la deja, sí (perder el foco no cuenta como estar delante)
  notifier.input("\x1b[O");
  assert.equal(notifier.focus, "out");
  assert.equal(notifier.finished(started), true);
  assert.equal(written.length, 2);
});

test("avisos: una pregunta te avisa ya si no estás, o cuando pase el rato sin contestar", async () => {
  const { clock, written, notifier } = fakeNotifier(30000);
  clock.now += 45000;
  notifier.waiting();
  assert.deepEqual(written, ["\x1b]9;vipcode: espera tu permiso\x07"]);

  // Con un rato real corto: si contestas antes, nada; si no, avisa
  const real = [];
  const quick = new Notifier({ style: "bell", afterMs: 60, write: (text) => real.push(text) });
  const cancel = quick.waiting();
  cancel();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(real, []);
  quick.activity();
  quick.waiting();
  // En un ordenador cargado el temporizador puede tardar más: se espera a que llegue (con un límite)
  for (let waited = 0; real.length === 0 && waited < 3000; waited += 20) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(real, ["\x07"]);
  // Si mientras tanto vuelves a la terminal, tampoco
  quick.activity();
  quick.waiting();
  quick.input("\x1b[I");
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(real, ["\x07"]);
  quick.dispose();
});

test("avisos: sin terminal no se avisa", () => {
  // Las pruebas no tienen terminal: como «vipcode run» con la salida a un fichero
  assert.equal(createNotifier({ notify: "bell" }, { TERM_PROGRAM: "iTerm.app" }), null);
  assert.equal(createNotifier({ notify: "off" }, {}), null);
});

const hasExpect = spawnSync("expect", ["-v"], { stdio: "ignore" }).status === 0;

test("avisos en la interfaz: al preguntar permiso y al terminar", { skip: !hasExpect && "falta el programa expect" }, async () => {
  const mock = await startMock(({ body }) =>
    lastMessage(body).role === "tool"
      ? { text: "FIN-PERMISOS" }
      : { tools: [{ name: "write_file", args: { path: "uno.txt", content: "1\n" } }, { name: "write_file", args: { path: "dos.txt", content: "2\n" } }] },
  );
  const ws = tempWorkspace();
  // Con 0 segundos avisa siempre (la terminal de expect no dice nada del foco)
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, checkUpdates: false, notifyAfterSeconds: 0 });
  try {
    const output = await new Promise((resolve) => {
      const child = spawn("expect", [path.join(ROOT, "test", "fixtures", "tui-permisos.exp"), CLI], {
        cwd: ws.proj,
        env: { ...systemEnv(ws.home), VIPCODE_HOME: ws.home, TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" },
      });
      const chunks = [];
      child.stdout.on("data", (d) => chunks.push(d));
      child.stderr.on("data", (d) => chunks.push(d));
      const timer = setTimeout(() => child.kill("SIGKILL"), 90000);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, text: Buffer.concat(chunks).toString("utf8") });
      });
    });
    assert.equal(output.code, 0, output.text.slice(-2000));
    // Pide a la terminal que diga cuándo tiene el foco, y lo deja como estaba al salir
    assert.ok(output.text.includes("\x1b[?1004h"));
    assert.ok(output.text.includes("\x1b[?1004l"));
    assert.equal(output.text.split("\x1b]9;vipcode: espera tu permiso\x07").length - 1, 2);
    assert.ok(output.text.includes("\x1b]9;vipcode: tarea terminada\x07"));
  } finally {
    await mock.close();
    ws.cleanup();
  }
});
