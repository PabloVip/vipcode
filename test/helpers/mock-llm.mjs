import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { removeTemp } from "../../scripts/temporales.mjs";

// Las pruebas comprueban los textos en español, y los ordenadores de CI están en inglés
process.env.VIPCODE_LANG ??= "es";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CLI = path.join(ROOT, "dist", "index.js");

export function contentText(content) {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  }
  return "";
}

export function lastMessage(body) {
  return body.messages[body.messages.length - 1];
}

export function lastUserText(body) {
  const users = body.messages.filter((m) => m.role === "user");
  return contentText(users[users.length - 1]?.content);
}

export function systemText(body) {
  return contentText(body.messages.find((m) => m.role === "system")?.content);
}

// Servidor que imita la API de OpenAI; "handler" decide qué contestar en cada petición:
// { text, tools: [{ name, args (o rawArgs, el texto tal cual) }], reasoning, usage, headers, finishReason } en streaming, { status, json, headers } para errores,
// { json } para /models. Con pauseMs, el razonamiento sale enseguida y el texto tarda eso (una IA que ya contesta)
export async function startMock(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const request = { method: req.method, path: req.url, body, headers: req.headers };
      requests.push(request);
      let reply;
      try {
        reply = await handler(request);
      } catch (err) {
        reply = { status: 500, json: { error: { message: String(err) } } };
      }
      if (!reply) {
        reply = { text: "ok" };
      }
      if (reply.status && reply.status !== 200) {
        res.writeHead(reply.status, { "content-type": "application/json", ...(reply.headers || {}) });
        res.end(JSON.stringify(reply.json || {}));
        return;
      }
      if (reply.json) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply.json));
        return;
      }
      // Ficheros (por ejemplo un paquete .tgz)
      if (reply.body) {
        res.writeHead(200, { "content-type": reply.contentType || "application/octet-stream" });
        res.end(reply.body);
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", ...(reply.headers || {}) });
      // La API propia de Anthropic (/v1/messages) contesta con otros eventos
      if (req.url.endsWith("/v1/messages")) {
        await sendClaude(res, reply);
        return;
      }
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      if (reply.reasoning) {
        send({ choices: [{ delta: { reasoning: reply.reasoning } }] });
      }
      if (reply.pauseMs) {
        await new Promise((resolve) => setTimeout(resolve, reply.pauseMs));
      }
      if (reply.text) {
        send({ choices: [{ delta: { content: reply.text } }] });
      }
      (reply.tools || []).forEach((tool, index) => {
        send({
          choices: [{ delta: { tool_calls: [{ index, id: `c${index}`, type: "function", function: { name: tool.name, arguments: tool.rawArgs ?? JSON.stringify(tool.args || {}) } }] } }],
        });
      });
      // Por qué ha terminado («length»: se ha quedado sin tokens de salida), en su propio trozo como los proveedores
      if (reply.finishReason) {
        send({ choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason }] });
      }
      if (reply.usage) {
        send({ choices: [], usage: reply.usage });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    chats: () => requests.filter((r) => r.path.endsWith("/chat/completions")),
    claude: () => requests.filter((r) => r.path.endsWith("/v1/messages")),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Una respuesta en el formato de la API de Anthropic: { text, tools, reasoning (con firma), usage, stopReason, stopDetails,
// model }. Con «blocks», los bloques tal cual y en ese orden, para lo que no cabe en lo anterior (razonamiento entre llamadas,
// relevos); en uno de razonamiento, «silentMs» es cuánto piensa mandando solo trozos vacíos, como los Claude 5.6
async function sendClaude(res, reply) {
  const send = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
  const usage = reply.usage || { input_tokens: 10, output_tokens: 5 };
  send({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: reply.model || "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input_tokens || 0, cache_read_input_tokens: usage.cache_read_input_tokens || 0, cache_creation_input_tokens: usage.cache_creation_input_tokens || 0, output_tokens: 1 } } });
  let index = 0;
  if (reply.reasoning) {
    send({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } });
    send({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: reply.reasoning } });
    send({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: reply.signature || "firma-de-prueba" } });
    send({ type: "content_block_stop", index });
    index++;
  }
  send({ type: "ping" });
  if (reply.pauseMs) {
    await new Promise((resolve) => setTimeout(resolve, reply.pauseMs));
  }
  if (reply.text) {
    send({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
    send({ type: "content_block_delta", index, delta: { type: "text_delta", text: reply.text } });
    send({ type: "content_block_stop", index });
    index++;
  }
  (reply.tools || []).forEach((tool, n) => {
    send({ type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${n}`, name: tool.name, input: {} } });
    send({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: tool.rawArgs ?? JSON.stringify(tool.args || {}) } });
    send({ type: "content_block_stop", index });
    index++;
  });
  for (const { silentMs = 0, ...block } of reply.blocks || []) {
    const start = { thinking: { thinking: "", signature: "" }, text: { text: "" }, tool_use: { input: {} } }[block.type] || {};
    send({ type: "content_block_start", index, content_block: { ...block, ...start } });
    const delta = (one) => send({ type: "content_block_delta", index, delta: one });
    if (block.type === "thinking") {
      for (let waited = 0; waited < silentMs; waited += 200) {
        delta({ type: "thinking_delta", thinking: "" });
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      delta({ type: "thinking_delta", thinking: block.thinking });
      delta({ type: "signature_delta", signature: block.signature });
    } else if (block.type === "text") {
      delta({ type: "text_delta", text: block.text });
    } else if (block.type === "tool_use") {
      delta({ type: "input_json_delta", partial_json: JSON.stringify(block.input) });
    }
    send({ type: "content_block_stop", index });
    index++;
  }
  const stop = reply.stopReason || ((reply.tools || []).length > 0 || (reply.blocks || []).at(-1)?.type === "tool_use" ? "tool_use" : "end_turn");
  send({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null, ...(reply.stopDetails ? { stop_details: reply.stopDetails } : {}) }, usage: { output_tokens: usage.output_tokens || 0, ...(usage.iterations ? { iterations: usage.iterations } : {}) } });
  send({ type: "message_stop" });
  res.end();
}

// Carpeta temporal con un proyecto y un VIPCODE_HOME propios
export function tempWorkspace(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-test-"));
  const home = path.join(dir, "home");
  const proj = path.join(dir, "proj");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(proj, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return {
    dir,
    home,
    proj,
    writeConfig(config) {
      fs.writeFileSync(path.join(home, "config.json"), JSON.stringify(config, null, 2));
    },
    read(name) {
      return fs.readFileSync(path.join(proj, name), "utf8");
    },
    exists(name) {
      return fs.existsSync(path.join(proj, name));
    },
    cleanup() {
      // Se reintenta un poco, por si un programa que se está cerrando todavía la usa. Si ni así, la prueba falla: queda
      // alguno en marcha
      const error = removeTemp(dir);
      if (error) {
        throw error;
      }
    },
  };
}

// Un proveedor de pruebas que apunta al servidor simulado
export function provider(name, url, models, extra = {}) {
  return {
    name,
    baseURL: `${url}/${name}/v1`,
    apiKey: "x",
    models: models.map((model) => (typeof model === "string" ? { id: model, context: 100000 } : model)),
    ...extra,
  };
}

// Lo mínimo para lanzar programas sin las claves de tu entorno: PATH y una carpeta personal de prueba. En Windows hacen
// falta además algunas variables del sistema (sin SystemRoot, por ejemplo, Node no puede ni abrir conexiones), y la
// carpeta personal sale de USERPROFILE
const WINDOWS_ENV = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];
// Tampoco se descarga la lista de modelos retirados de GitHub: las pruebas nunca salen a internet
export function systemEnv(home) {
  const env = { PATH: process.env.PATH, HOME: home, VIPCODE_REMOTE_CATALOG_URL: "off", VIPCODE_LANG: "es" };
  if (process.platform === "win32") {
    for (const name of WINDOWS_ENV) {
      if (process.env[name] !== undefined) {
        env[name] = process.env[name];
      }
    }
    env.USERPROFILE = home;
  }
  return env;
}

// Ejecuta "vipcode ..." sin las claves de tu entorno (solo PATH y HOME), sin colores y sin abrir el navegador.
// Con input como lista, escribe cada respuesta cuando vipcode ha enseñado su pregunta (readline pierde las líneas que llegan antes)
export function runVip(args, { cwd, home, env = {}, timeout = 60000, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...systemEnv(home), VIPCODE_HOME: home, NO_COLOR: "1", VIPCODE_BROWSER: "true", ...env },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const answers = Array.isArray(input) ? [...input] : null;
    child.stdout.on("data", (d) => {
      stdout += d;
      // Cada pregunta acaba en ": " y espera respuesta
      if (answers && /: $/.test(stdout)) {
        const next = answers.shift();
        if (next === undefined) {
          child.stdin.end();
        } else {
          child.stdin.write(next);
          if (answers.length === 0) {
            child.stdin.end();
          }
        }
      }
    });
    child.stderr.on("data", (d) => (stderr += d));
    if (input !== undefined && !answers) {
      child.stdin.end(input);
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, output: stdout + stderr });
    });
  });
}
