// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later

// Respuestas cortadas por el límite de tokens de salida (finish_reason «length» en la API compatible con OpenAI): una
// llamada a herramienta cortada no se ejecuta nunca, aunque su JSON parezca válido; se le pide al modelo que siga o que lo
// haga en partes unas pocas veces, y si sigue cortándose se para y se avisa (vipcode run termina con error)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { contentText, lastMessage, lastUserText, provider, runVip, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

const AVISO = /límite de tokens de salida/;

function nudged(body) {
  return body.messages.some((m) => m.role === "user" && /\[Aviso de vipcode\]/.test(contentText(m.content)) && AVISO.test(contentText(m.content)));
}

test("respuesta cortada: una llamada a write_file cortada no se ejecuta aunque su JSON parezca válido, y se le pide en partes", async () => {
  const mock = await startMock(({ body }) => {
    const last = lastMessage(body);
    if (last.role === "tool") {
      return { text: "Hecho en dos partes." };
    }
    if (!nudged(body)) {
      // El JSON está completo, pero el proveedor dice que se ha quedado sin salida: el contenido puede ir a medias
      return {
        text: "Lo escribo.",
        tools: [{ name: "write_file", rawArgs: JSON.stringify({ path: "grande.txt", content: "contenido a med" }) }],
        finishReason: "length",
      };
    }
    return { tools: [{ name: "write_file", args: { path: "grande.txt", content: "parte 1\n" } }] };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"] });
  const result = await runVip(["run", "escribe un fichero grande", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /cortado por el límite de salida del modelo a mitad de la llamada a write_file: no la ejecuto/);
  assert.match(result.output, /Hecho en dos partes/);
  // Solo se ha escrito lo de la segunda respuesta, que no estaba cortada
  assert.equal(ws.read("grande.txt"), "parte 1\n");

  const chats = mock.chats();
  assert.equal(chats.length, 3);
  const second = chats[1].body;
  // La respuesta cortada vuelve sin sus llamadas (no hay resultado de herramienta para ellas) y con una nota
  const cut = second.messages.filter((m) => m.role === "assistant").at(-1);
  assert.ok(!cut.tool_calls || cut.tool_calls.length === 0, JSON.stringify(cut));
  assert.match(contentText(cut.content), /Lo escribo\.[\s\S]*no se ha ejecutado/);
  assert.ok(!second.messages.some((m) => m.role === "tool"));
  assert.match(lastUserText(second), /edit_file/);
  await mock.close();
  ws.cleanup();
});

test("respuesta cortada: si el texto se corta, se le pide que siga y sale entero", async () => {
  const mock = await startMock(({ body }) => {
    if (!nudged(body)) {
      return { text: "Primera mitad de la explicación", finishReason: "length" };
    }
    return { text: " y segunda mitad.", finishReason: "stop" };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"] });
  const result = await runVip(["run", "explícame algo largo"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Primera mitad de la explicación/);
  assert.match(result.output, /le pido que siga/);
  assert.match(result.output, /y segunda mitad\./);
  assert.equal(mock.chats().length, 2);
  assert.match(lastUserText(mock.chats()[1].body), /Sigue justo donde lo dejaste/);
  await mock.close();
  ws.cleanup();
});

test("respuesta cortada: si sigue cortándose, para, avisa y vipcode run termina con error; con dos modelos lo intenta el otro", async () => {
  const mock = await startMock(({ body }) => ({
    tools: [{ name: "write_file", rawArgs: `{"path": "a.txt", "content": "${body.model}` }],
    finishReason: "length",
  }));
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["uno", "dos"])], enabledProviders: ["p"], order: ["p/uno", "p/dos"] });
  const result = await runVip(["run", "escribe a.txt", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /se ha cortado 3 veces seguidas por su límite de tokens de salida y la llamada a write_file no se ha ejecutado/);
  assert.match(result.output, /lo intenta otro modelo/);
  assert.ok(!fs.existsSync(path.join(ws.proj, "a.txt")));
  const models = mock.chats().map((chat) => chat.body.model);
  assert.equal(models.length, 3);
  assert.deepEqual(models.slice(0, 2), ["uno", "uno"]);
  assert.equal(models[2], "dos");
  await mock.close();
  ws.cleanup();
});

test("respuesta cortada: una llamada escrita como texto y cortada tampoco se ejecuta ni se enseña", async () => {
  const mock = await startMock(({ body }) => {
    if (!nudged(body)) {
      return { text: '{"name": "write_file", "arguments": {"path": "b.txt", "content": "hola"}}', finishReason: "length" };
    }
    return { text: "No me cabe: lo dejo aquí." };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"] });
  const result = await runVip(["run", "escribe b.txt", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 0, result.output);
  assert.ok(!fs.existsSync(path.join(ws.proj, "b.txt")));
  assert.doesNotMatch(result.output, /"arguments"/);
  assert.match(result.output, /a mitad de la llamada a write_file/);
  await mock.close();
  ws.cleanup();
});

test("respuesta cortada antes de contestar nada (todo razonamiento): se prueba otro modelo", async () => {
  const mock = await startMock(({ body }) => {
    if (body.model === "piensa") {
      return { reasoning: "pienso y pienso", finishReason: "length" };
    }
    return { text: "Respuesta del otro." };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["piensa", "otro"])], enabledProviders: ["p"], order: ["p/piensa", "p/otro"] });
  const result = await runVip(["run", "hola"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /piensa: se ha quedado sin tokens de salida antes de contestar → pruebo otro/);
  assert.match(result.output, /Respuesta del otro\./);
  await mock.close();
  ws.cleanup();
});

test("respuesta cortada en un subagente: si sigue cortándose, su informe dice que está INCOMPLETO y no se ejecuta nada", async () => {
  const mock = await startMock(({ body }) => {
    const last = lastMessage(body);
    if (!/SUBAGENTE/.test(contentText(body.messages[1]?.content))) {
      if (last.role === "tool") {
        return { text: `informe: ${contentText(last.content).split("\n")[0]}` };
      }
      return { tools: [{ name: "task", args: { description: "escribir", prompt: "SUBAGENTE: escribe c.txt", subagent_type: "ayudante" } }] };
    }
    return { tools: [{ name: "write_file", args: { path: "c.txt", content: "a medias" } }], finishReason: "length" };
  });
  const ws = tempWorkspace();
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"] });
  const result = await runVip(["run", "delega", "--yolo"], { cwd: ws.proj, home: ws.home });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /informe: \[Subagente INCOMPLETO: sus respuestas se cortaban por el límite de tokens de salida del modelo; la llamada a write_file no se ha ejecutado\]/);
  assert.ok(!fs.existsSync(path.join(ws.proj, "c.txt")));
  assert.equal(mock.chats().filter((chat) => /SUBAGENTE/.test(contentText(chat.body.messages[1]?.content))).length, 3);
  await mock.close();
  ws.cleanup();
});
