// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// «vipcode run --json»: para scripts y CI. En stdout solo JSON, una línea por evento (JSON Lines), y al final una línea
// { "type": "result", ... }. Lo que es para personas (avisos, el texto de los comandos /) va a stderr.
//
// Las claves y los tipos van en inglés, como las del config.json (enabledProviders, showReasoning…) y las de las sesiones
// guardadas: son para programas, y así no cambian aunque cambien los textos de vipcode. Los mensajes (avisos, errores)
// van en español, como siempre.
import fs from "node:fs";
import type { AgentEvents } from "./agent.js";
import { t } from "./i18n.js";
import type { PermissionReply, PermissionRequest } from "./permissions.js";

export type RunStatus = "ok" | "cancelled" | "error";

// Lo que se resume de la salida de una herramienta
const OUTPUT_MAX = 2000;

// Una línea de JSON. JSON.stringify ya escapa los caracteres de control normales (el ESC de los colores incluido); se
// escapan también los C1 (U+0080–U+009F, que algunas terminales leen como órdenes), DEL y los separadores U+2028/U+2029:
// el valor es el mismo para quien lo lee como JSON, y la línea no hace nada si alguien la ve en la terminal
export function jsonLine(event: Record<string, unknown>): string {
  const text = JSON.stringify(event).replace(/[\u007f-\u009f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `${text}\n`;
}

function summarize(text: string): { text: string; truncated: boolean } {
  return text.length > OUTPUT_MAX ? { text: text.slice(0, OUTPUT_MAX), truncated: true } : { text, truncated: false };
}

export class JsonRun {
  private readonly started = Date.now();
  private readonly write: (text: string, done?: () => void) => void;
  private finished = false;
  // Texto del paso que está escribiendo el modelo y la última respuesta completa (la respuesta final)
  private current = "";
  private answer = "";
  private answerModel = "";
  private models: string[] = [];
  private lastModel = new Map<number, string>();
  private tokens = { input: 0, output: 0 };
  private lastError = "";
  private sessionId: () => string | null = () => null;

  // «out»: escribe en el stdout de verdad (el resto de lo que se escriba ahí se manda a stderr, ver captureStdout)
  constructor(out: (text: string, done?: () => void) => void) {
    this.write = out;
    // Si vipcode se cierra de golpe (Ctrl+C dos veces, un error al empezar), la última línea sigue siendo el resultado
    process.once("exit", (code) => {
      if (!this.finished) {
        this.finished = true;
        try {
          fs.writeSync(1, jsonLine(this.resultEvent(code)));
        } catch {
          // stdout cerrado: no hay a quién decírselo
        }
      }
    });
  }

  // Todo lo que se escriba en stdout (avisos, colores, barras de progreso) va a stderr: en stdout solo queda el JSON.
  // Devuelve cómo escribir en el stdout de verdad
  static captureStdout(): (text: string, done?: () => void) => void {
    const original = process.stdout.write.bind(process.stdout);
    process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
    return (text, done) => {
      original(text, done ? () => done() : undefined);
    };
  }

  emit(event: Record<string, unknown>) {
    if (!this.finished) {
      this.write(jsonLine(event));
    }
  }

  // Para el resultado: la sesión, si ya se ha guardado algo (si no, no hay nada que retomar)
  setSession(getId: () => string | null) {
    this.sessionId = getId;
  }

  error(message: string) {
    this.lastError = message;
    this.emit({ type: "error", message });
  }

  // Las preguntas de permiso: no hay a quién preguntar (stdout es para el JSON), así que se dice que no, como en
  // «vipcode run» sin terminal. Lo que ya permiten tus reglas, «allow» o --yolo no llega aquí
  permission(request: PermissionRequest): PermissionReply {
    const reason = t("no hay nadie para aprobarlo (usa --yolo o ajusta los permisos)");
    this.emit({ type: "permission", kind: request.kind, title: request.title, subject: request.subject, allowed: false, reason });
    return { allow: false, feedback: reason };
  }

  events(): AgentEvents {
    let ended = true;
    return {
      onText: (chunk, depth) => {
        if (depth > 0) {
          return;
        }
        if (ended) {
          this.current = "";
          ended = false;
        }
        this.current += chunk;
      },
      onTextEnd: (depth) => {
        if (depth > 0 || ended) {
          return;
        }
        ended = true;
        this.answer = this.current;
        this.emit({ type: "text", text: this.current });
      },
      onModel: (slot, depth) => {
        if (this.lastModel.get(depth) !== slot) {
          this.lastModel.set(depth, slot);
          this.emit({ type: "model", model: slot, depth });
        }
      },
      onStep: (info) => {
        if (!this.models.includes(info.slot)) {
          this.models.push(info.slot);
        }
        if (info.usage) {
          this.tokens.input += info.usage.prompt;
          this.tokens.output += info.usage.completion;
        }
      },
      onAnswer: (slot) => {
        this.answerModel = slot;
      },
      onToolStart: (event) => {
        this.emit({ type: "tool_call", id: event.id, name: event.name, summary: event.summary, depth: event.depth, agent: event.agent });
      },
      onToolEnd: (event) => {
        const output = summarize(event.output);
        this.emit({
          type: "tool_result",
          id: event.id,
          name: event.name,
          depth: event.depth,
          isError: event.isError,
          output: output.text,
          truncated: output.truncated,
          ...(event.stats ? { added: event.stats.added, removed: event.stats.removed } : {}),
        });
      },
      onNotice: (message) => this.emit({ type: "notice", message }),
      onInfo: (message) => this.emit({ type: "info", message: message.trim() }),
      onTodos: (todos) => this.emit({ type: "todos", todos: todos.map((todo) => ({ content: todo.content, status: todo.status })) }),
    };
  }

  private resultEvent(exitCode: number): Record<string, unknown> {
    const status: RunStatus = exitCode === 0 ? "ok" : exitCode === 130 ? "cancelled" : "error";
    return {
      type: "result",
      status,
      exitCode,
      answer: this.answer,
      model: this.answerModel || null,
      models: this.models,
      sessionId: this.sessionId(),
      tokens: this.tokens,
      durationMs: Date.now() - this.started,
      ...(status === "error" ? { error: this.lastError || "error" } : {}),
    };
  }

  // La última línea: el resultado. Espera a que se haya escrito todo (en macOS, stdout a una tubería no se escribe al
  // momento y process.exit lo cortaría)
  finish(exitCode: number): Promise<void> {
    if (this.finished) {
      return Promise.resolve();
    }
    const line = jsonLine(this.resultEvent(exitCode));
    this.finished = true;
    return new Promise((resolve) => this.write(line, resolve));
  }
}
