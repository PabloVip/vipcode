// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// /commit en la interfaz completa, en una pseudo-terminal y con un repositorio git de verdad
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CLI, ROOT, lastUserText, provider, startMock, systemEnv, tempWorkspace } from "./helpers/mock-llm.mjs";

const hasExpect = spawnSync("expect", ["-v"], { stdio: "ignore" }).status === 0;

function runExpect(script, ws, env = {}) {
  return new Promise((resolve) => {
    const child = spawn("expect", [path.join(ROOT, "test", "fixtures", script), CLI], {
      cwd: ws.proj,
      env: { ...systemEnv(ws.home), VIPCODE_HOME: ws.home, TERM: "xterm-256color", LANG: "en_US.UTF-8", ...env },
    });
    const chunks = [];
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => chunks.push(d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 100000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, plain: Buffer.concat(chunks).toString("utf8").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "") });
    });
  });
}

test("interfaz: /commit con «Editarlo», varias líneas, cancelar a medias y un hook de git que falla", { skip: !hasExpect && "falta el programa expect" }, async () => {
  const ws = tempWorkspace({ "a.txt": "uno\n" });
  // Sin la configuración de git de quien ejecuta las pruebas
  const gitEnv = { GIT_CONFIG_GLOBAL: path.join(ws.dir, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n\tname = Pruebas\n\temail = pruebas@example.com\n');
  const git = (...args) => execFileSync("git", args, { cwd: ws.proj, encoding: "utf8", env: { ...process.env, ...gitEnv } });
  git("init", "-q");
  git("add", "a.txt");
  git("commit", "-q", "-m", "Primer commit");
  fs.writeFileSync(path.join(ws.proj, "a.txt"), "dos\n");
  git("add", "a.txt");
  // El hook deja o no según los ficheros que ponga el guion, y apunta lo que sigue vivo cuando tarda
  const beats = path.join(ws.dir, "latidos");
  fs.writeFileSync(
    path.join(ws.proj, ".git", "hooks", "pre-commit"),
    `#!/bin/sh\nif [ -f ../hook-lento ]; then i=0; while [ $i -lt 300 ]; do echo x >> ../latidos; sleep 0.1; i=$((i+1)); done; fi\nif [ -f ../bloqueado ]; then echo 'el hook dice que no' >&2; exit 1; fi\n`,
    { mode: 0o755 },
  );
  let slow = 0;
  const mock = await startMock(async ({ body }) => {
    if (fs.existsSync(path.join(ws.dir, "lenta"))) {
      slow++;
      await new Promise((resolve) => setTimeout(resolve, 60000).unref());
    }
    if (fs.existsSync(path.join(ws.dir, "tarda"))) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return { text: lastUserText(body).includes("Staged diff") ? "Propuesta de la IA\n\nPorque «sí» y $HOME" : "OTRA-COSA" };
  });
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"], autoUpdateModels: false, checkUpdates: false });
  try {
    const result = await runExpect("tui-commit.exp", ws, gitEnv);
    assert.equal(result.code, 0, result.plain.slice(-4000));
    assert.match(result.plain, /TUI-COMMIT-OK/);
    assert.equal(slow, 1);
    // Nada de lo que se ha escrito para el commit ha llegado al modelo como mensaje: solo «hola»
    const others = mock.chats().map((chat) => lastUserText(chat.body)).filter((text) => !text.includes("Staged diff"));
    assert.equal(others.length, 1, JSON.stringify(others));
    assert.match(others[0], /hola/);
    // Al parar el commit se ha parado también el hook
    const size = fs.statSync(beats).size;
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(fs.statSync(beats).size, size);
    assert.equal(git("rev-list", "--count", "HEAD").trim(), "4");
    assert.ok(!fs.existsSync(path.join(ws.proj, ".git", "index.lock")));
  } finally {
    void mock.close();
    ws.cleanup();
  }
});
