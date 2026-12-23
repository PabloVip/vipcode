// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { StringDecoder } from "node:string_decoder";
import { t } from "./i18n.js";
import { jsonLine } from "./runjson.js";

// JSON-RPC 2.0 en las dos direcciones, con un mensaje JSON por línea (lo que usa el Agent Client Protocol por stdio). Cada
// lado puede preguntar al otro: el editor pide cosas a vipcode y vipcode le pide, por ejemplo, un permiso

export const RPC = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  cancelled: -32800,
  // Los del Agent Client Protocol
  notFound: -32002,
} as const;

// Un error con su código para el otro lado
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export type RpcId = string | number | null;

export interface RpcHandlers {
  // Lo que devuelve es el resultado; lo que lanza, el error. «after»: lo que tiene que salir detrás de la respuesta
  request(method: string, params: unknown, id: RpcId, after: (run: () => void) => void): Promise<unknown>;
  notification(method: string, params: unknown): void;
}

// Un mensaje más largo que esto no se guarda en memoria (una imagen de 8 MB en base64 son 11 MB)
const MAX_MESSAGE = 64 * 1024 * 1024;

export class JsonRpcPeer {
  private readonly decoder = new StringDecoder("utf8");
  private parts: string[] = [];
  private size = 0;
  private skipping = false;
  private nextId = 0;
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private closed = false;

  constructor(
    private readonly write: (text: string) => void,
    private readonly handlers: RpcHandlers,
    private readonly maxMessage = MAX_MESSAGE,
  ) {}

  // Un trozo de la entrada: puede traer media línea o varias
  receive(chunk: Buffer) {
    let text = this.decoder.write(chunk);
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      this.keep(text.slice(0, end));
      text = text.slice(end + 1);
      const line = this.parts.join("");
      const skipped = this.skipping;
      this.parts = [];
      this.size = 0;
      this.skipping = false;
      if (skipped) {
        this.fail(null, new RpcError(RPC.invalidRequest, t`El mensaje es demasiado grande (más de ${Math.round(this.maxMessage / 1024 / 1024)} MB).`));
      } else if (line.trim() !== "") {
        this.line(line);
      }
    }
    this.keep(text);
  }

  private keep(text: string) {
    if (text === "" || this.skipping) {
      return;
    }
    this.size += text.length;
    if (this.size > this.maxMessage) {
      this.parts = [];
      this.skipping = true;
    } else {
      this.parts.push(text);
    }
  }

  private line(line: string) {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      this.fail(null, new RpcError(RPC.parse, t("Eso no es un JSON válido.")));
      return;
    }
    const isObject = typeof message === "object" && message !== null && !Array.isArray(message);
    const id = isObject ? message.id : undefined;
    const validId = typeof id === "string" || typeof id === "number" || id === null;
    if (isObject && message.method === undefined && validId && ("result" in message || "error" in message)) {
      this.answered(message);
      return;
    }
    if (!isObject || message.jsonrpc !== "2.0" || typeof message.method !== "string" || (id !== undefined && !validId)) {
      this.fail(validId ? id : null, new RpcError(RPC.invalidRequest, t("No es una petición JSON-RPC 2.0.")));
      return;
    }
    if (id === undefined) {
      try {
        this.handlers.notification(message.method, message.params);
      } catch (err) {
        // A una notificación no se le contesta nunca, tampoco con un error
        console.error(`${message.method}: ${(err as Error).message}`);
      }
      return;
    }
    void this.serve(message.method, message.params, id);
  }

  private async serve(method: string, params: unknown, id: RpcId) {
    const later: (() => void)[] = [];
    try {
      const result = await this.handlers.request(method, params, id, (run) => later.push(run));
      this.send({ jsonrpc: "2.0", id, result: result ?? {} });
    } catch (err) {
      this.fail(id, err);
      return;
    }
    for (const run of later) {
      run();
    }
  }

  private fail(id: RpcId, err: unknown) {
    const known = err instanceof RpcError;
    const message = err instanceof Error && err.message.trim() !== "" ? err.message : t("Ha fallado sin dar ningún motivo.");
    this.send({ jsonrpc: "2.0", id, error: { code: known ? err.code : RPC.internal, message, ...(known && err.data !== undefined ? { data: err.data } : {}) } });
  }

  private answered(message: { id: RpcId; result?: unknown; error?: { message?: unknown } }) {
    const entry = typeof message.id === "number" ? this.waiting.get(message.id) : undefined;
    if (!entry) {
      // Una respuesta que ya no espera nadie (llegó tarde o no la hemos pedido)
      return;
    }
    this.waiting.delete(message.id as number);
    if (message.error) {
      entry.reject(new Error(String(message.error.message ?? "error")));
    } else {
      entry.resolve(message.result);
    }
  }

  private send(message: Record<string, unknown>) {
    if (!this.closed) {
      this.write(jsonLine(message));
    }
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  // Le pregunta algo al otro lado. Si no contesta en «timeoutMs», si se cancela con «signal» o si se cierra la conexión,
  // falla: quien pregunta decide qué significa no tener respuesta
  request(method: string, params: unknown, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
    if (this.closed || options.signal?.aborted) {
      return Promise.reject(new Error(t("cancelado")));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const give = (reason: string) => {
        if (this.waiting.has(id)) {
          this.notify("$/cancel_request", { requestId: id });
          settle(() => reject(new Error(reason)));
        }
      };
      const onAbort = () => give(t("cancelado"));
      const timer = options.timeoutMs ? setTimeout(() => give(t("sin respuesta")), options.timeoutMs) : undefined;
      const settle = (finish: () => void) => {
        this.waiting.delete(id);
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        finish();
      };
      this.waiting.set(id, { resolve: (value) => settle(() => resolve(value)), reject: (err) => settle(() => reject(err)) });
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  // La conexión se ha acabado: no se escribe nada más y lo que se estaba esperando ya no va a llegar
  close() {
    this.closed = true;
    for (const entry of [...this.waiting.values()]) {
      entry.reject(new Error(t("se ha cerrado la conexión")));
    }
  }
}
