// Un editor de mentira: lanza «vipcode acp» y habla con él el Agent Client Protocol por su entrada y su salida
import { spawn } from "node:child_process";
import path from "node:path";
import { CLI, ROOT, systemEnv } from "./mock-llm.mjs";

const TIMEOUT = 20000;

export class Editor {
  updates = [];
  // Las preguntas de permiso que han llegado, y cómo se contestan (por defecto, a la primera opción)
  asked = [];
  answer = (params) => ({ outcome: { outcome: "selected", optionId: params.options[0].optionId } });
  // Lo que sale por stdout y no es del protocolo: tiene que quedarse vacío
  stray = [];
  notifications = [];
  stderr = "";
  #next = 0;
  #waiting = new Map();
  #watchers = new Set();
  #buffer = "";

  constructor(ws, { args = [], env = {}, detached = false } = {}) {
    this.ws = ws;
    this.child = spawn(process.execPath, [CLI, "acp", ...args], {
      // La carpeta del editor no es la del proyecto: la de cada conversación la dice el protocolo
      cwd: ROOT,
      env: { ...systemEnv(ws.home), VIPCODE_HOME: ws.home, VIPCODE_BROWSER: "true", ...env },
      stdio: ["pipe", "pipe", "pipe"],
      detached,
    });
    this.child.stdin.on("error", () => {});
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (text) => this.#read(text));
    this.child.stderr.on("data", (text) => (this.stderr += text));
    this.exit = new Promise((resolve) => this.child.on("close", (code, signal) => resolve({ code, signal })));
  }

  #read(text) {
    this.#buffer += text;
    const lines = this.#buffer.split("\n");
    this.#buffer = lines.pop();
    for (const line of lines) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.stray.push(line);
        continue;
      }
      if (message?.jsonrpc !== "2.0") {
        this.stray.push(line);
      } else if (message.method === "session/request_permission") {
        this.asked.push(message.params);
        void this.#reply(message);
      } else if (message.method === "session/update") {
        this.updates.push({ sessionId: message.params.sessionId, ...message.params.update });
      } else if (message.method) {
        this.notifications.push(message);
      } else {
        this.#waiting.get(message.id)?.(message);
        this.#waiting.delete(message.id);
        if (message.id === null) {
          this.notifications.push(message);
        }
      }
      for (const watcher of [...this.#watchers]) {
        watcher();
      }
    }
  }

  async #reply(message) {
    const result = await this.answer(message.params);
    // undefined: el editor no contesta
    if (result !== undefined) {
      this.send({ jsonrpc: "2.0", id: message.id, result });
    }
  }

  send(message) {
    this.child.stdin.write(typeof message === "string" ? message : `${JSON.stringify(message)}\n`);
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  // La respuesta entera, con «result» o «error»
  raw(method, params, id = ++this.#next) {
    this.send({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} sin respuesta\n${this.stderr}`)), TIMEOUT);
      this.#waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
    });
  }

  async call(method, params) {
    const reply = await this.raw(method, params);
    if (reply.error) {
      throw Object.assign(new Error(reply.error.message), { code: reply.error.code, data: reply.error.data });
    }
    return reply.result;
  }

  // Espera a que se cumpla algo con lo que va llegando
  until(check, what = "algo") {
    return new Promise((resolve, reject) => {
      const look = () => {
        const value = check();
        if (value) {
          clearTimeout(timer);
          this.#watchers.delete(look);
          resolve(value);
        }
      };
      const timer = setTimeout(() => {
        this.#watchers.delete(look);
        reject(new Error(`No ha llegado ${what}\n${JSON.stringify(this.updates, null, 1).slice(-3000)}\n${this.stderr}`));
      }, TIMEOUT);
      this.#watchers.add(look);
      look();
    });
  }

  async start(capabilities = {}) {
    return this.call("initialize", { protocolVersion: 1, clientCapabilities: capabilities, clientInfo: { name: "pruebas", version: "1" } });
  }

  async open(params = {}) {
    await this.start();
    return this.new(params);
  }

  async new({ cwd = this.ws.proj, mcpServers = [] } = {}) {
    return this.call("session/new", { cwd, mcpServers });
  }

  prompt(sessionId, text) {
    return this.call("session/prompt", { sessionId, prompt: typeof text === "string" ? [{ type: "text", text }] : text });
  }

  of(kind, sessionId) {
    return this.updates.filter((update) => update.sessionUpdate === kind && (!sessionId || update.sessionId === sessionId));
  }

  // Lo que ha dicho vipcode, junto
  said(sessionId, kind = "agent_message_chunk") {
    return this.of(kind, sessionId).map((update) => update.content.text).join("");
  }

  // Cómo ha quedado cada herramienta, con todas sus novedades encima
  tools(sessionId) {
    const tools = new Map();
    for (const update of this.updates) {
      if ((update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && (!sessionId || update.sessionId === sessionId)) {
        tools.set(update.toolCallId, { ...tools.get(update.toolCallId), ...update });
      }
    }
    return [...tools.values()];
  }

  async close() {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 15000);
    const result = await this.exit;
    clearTimeout(timer);
    return result;
  }
}

export const MCP_SERVER = path.join(ROOT, "test", "fixtures", "mcp-server.mjs");
