// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Interface } from "node:readline/promises";
import pc from "picocolors";
import type { AgentEvents } from "./agent.js";
import type { Progress, UiAdapter } from "./app-types.js";
import { type AgentDefinition, agentLabel } from "./agents.js";
import { dateLocale, t } from "./i18n.js";
import { toolLabel } from "./labels.js";
import { renderMarkdown } from "./markdown.js";
import { permissionAnswer } from "./permission-keys.js";
import { NOBODY_RUN, type PermissionReply, type PermissionRequest, type SessionGrants, suggestPattern } from "./permissions.js";
import { showControl, showLine, stripControl, stripUnsafe } from "./sanitize.js";
import { type Session, sessionMarkdownPath, sessionTitle } from "./session.js";
import { formatTodos } from "./tools.js";
import { type UpdateStep, stepProgress } from "./update.js";

export const ui = {
  text(chunk: string) {
    process.stdout.write(chunk);
  },
  // Los mensajes pueden llevar texto de los proveedores o del modelo: sin secuencias de la terminal
  info(message: string) {
    console.log(pc.dim(stripUnsafe(message)));
  },
  notice(message: string) {
    console.log(pc.yellow(`⚠ ${stripUnsafe(message)}`));
  },
  error(message: string) {
    console.log(pc.red(`✖ ${stripUnsafe(message)}`));
  },
  tool(name: string, summary: string, depth = 0) {
    const indent = depth > 0 ? "      " : "  ";
    console.log(pc.cyan(`${indent}● ${showControl(name)}`) + pc.dim(` ${showControl(summary)}`));
  },
  banner(agent: string, slots: number) {
    console.log(pc.bold(pc.magenta("vipcode")) + pc.dim(t` · agente ${agent} · ${slots} modelos · /help para ayuda`));
  },
  prompt(agent: AgentDefinition): string {
    if (agent.name === "planear") {
      return pc.blue(`${agentLabel(agent)} ❯ `);
    }
    if (agent.name !== "programar") {
      return pc.yellow(`${agentLabel(agent)} ❯ `);
    }
    return pc.magenta("❯ ");
  },
};

// En un fichero con saltos de línea de Windows, cada línea del diff acaba en \r y se vería un ␍ en todas. Se quita solo si es así en
// todo lo que cambia: si no, el cambio puede ser justo ese y hay que verlo. En lo que no es un diff (un comando) no se toca
function hideWindowsEnds(preview: string): string {
  const lines = preview.split("\n");
  const changed = lines.filter((line) => /^[+-] /.test(line));
  const isDiff = lines.every((line) => line.trim() === "" || /^(@@|[+-] |  |…)/.test(line));
  if (!isDiff || changed.length === 0 || !changed.every((line) => line.endsWith("\r"))) {
    return preview;
  }
  return lines.map((line) => line.replace(/\r$/, "")).join("\n");
}

// Líneas quitadas en rojo, añadidas en verde, cabeceras @@ en cian y el contexto atenuado.
// Es lo que apruebas: los caracteres de control se ven (␛) en vez de actuar
export function colorPreview(preview: string, faint: (text: string) => string = pc.dim): string {
  return showControl(hideWindowsEnds(preview))
    .split("\n")
    .map((line) => {
      if (line.startsWith("+ ")) {
        return pc.green(line);
      }
      if (line.startsWith("- ")) {
        return pc.red(line);
      }
      if (line.startsWith("@@")) {
        return pc.cyan(line);
      }
      if (line.startsWith("  ")) {
        return faint(line);
      }
      return line;
    })
    .join("\n");
}

function indent(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => prefix + line)
    .join("\n");
}

// Eventos del agente pintados como texto normal
export function plainEvents(options: { showReasoning: boolean }): AgentEvents {
  let reasoning = "";
  let reasoningShown = false;
  const flushReasoning = () => {
    if (reasoningShown) {
      process.stdout.write("\n");
    }
    reasoning = "";
    reasoningShown = false;
  };
  return {
    onText: (chunk, depth) => {
      if (depth > 0) {
        return;
      }
      flushReasoning();
      process.stdout.write(stripControl(chunk));
    },
    onTextEnd: (depth) => {
      if (depth === 0) {
        process.stdout.write("\n");
      }
    },
    onReasoning: (chunk, depth) => {
      if (!options.showReasoning || depth > 0) {
        return;
      }
      // Solo el principio del razonamiento, en una línea atenuada
      if (reasoning.length < 240) {
        if (!reasoningShown) {
          process.stdout.write(pc.dim("  💭 "));
          reasoningShown = true;
        }
        const piece = stripControl(chunk).replace(/\s+/g, " ").slice(0, 240 - reasoning.length);
        reasoning += piece;
        process.stdout.write(pc.dim(piece));
        if (reasoning.length >= 240) {
          process.stdout.write(pc.dim("…"));
        }
      }
    },
    onToolStart: (event) => {
      flushReasoning();
      ui.tool(event.name, event.summary, event.depth);
    },
    onToolEnd: (event) => {
      const pad = event.depth > 0 ? "        " : "    ";
      if (event.isError) {
        console.log(pc.red(`${pad}${stripControl(event.output.split("\n")[0]).slice(0, 200)}`));
      } else if (event.display && event.depth === 0) {
        console.log(indent(colorPreview(event.display), pad));
      }
    },
    onNotice: (message) => {
      flushReasoning();
      ui.notice(message);
    },
    onInfo: (message) => ui.info(message),
    onTodos: (todos) => console.log(pc.dim(indent(formatTodos(todos), "    "))),
  };
}

// Pregunta (las letras, en permission-keys.ts) antes de escribir ficheros o ejecutar comandos
// «getSignal»: lo que está en marcha. Si lo cancelas (Ctrl+C) con la pregunta delante, la pregunta se da por contestada que no
export function plainPermissionPrompt(getReadline: () => Interface | null, grants: () => SessionGrants, getSignal: () => AbortSignal | undefined = () => undefined) {
  return async (request: PermissionRequest): Promise<PermissionReply> => {
    const rl = getReadline();
    if (!rl || !process.stdin.isTTY) {
      return { allow: false, feedback: t(NOBODY_RUN) };
    }
    const signal = getSignal();
    if (signal?.aborted) {
      return { allow: false, feedback: t("cancelado") };
    }
    console.log("");
    console.log(pc.bold(pc.yellow(`? ${showLine(request.title)}`)));
    console.log(colorPreview(request.preview));
    let options = t("[s]í / [n]o / [t]odo en esta sesión / [e] no y explicar");
    let pattern = "";
    if (request.kind === "bash") {
      pattern = suggestPattern(request.subject);
      const where = request.workdir ? t` en ${showLine(request.workdir)}` : "";
      const always = pattern ? t` / [p] siempre «${pattern}»${where}` : "";
      options = t`[s]í / [n]o / [t]odo${always} / [e] no y explicar`;
    }
    while (true) {
      let answer = "";
      try {
        answer = (await rl.question(pc.yellow(t`  ¿Permitir? ${options}: `), { signal }));
      } catch {
        return { allow: false, feedback: signal?.aborted ? t("cancelado") : t("sin respuesta") };
      }
      const choice = permissionAnswer(answer);
      if (choice === "once") {
        return { allow: true };
      }
      if (choice === "no") {
        return { allow: false };
      }
      if (choice === "kind") {
        grants().allowKind(request.kind);
        return { allow: true };
      }
      if (choice === "pattern" && pattern) {
        grants().allowPattern("bash", pattern, request.workdir);
        return { allow: true };
      }
      if (choice === "explain") {
        let why = "";
        try {
          why = (await rl.question(pc.yellow(t("  ¿Qué debería hacer en su lugar?: ")), { signal })).trim();
        } catch {
          why = "";
        }
        return { allow: false, feedback: why || undefined };
      }
    }
  };
}

// La conversación de una sesión a la que vuelves, en el modo de texto simple
export function printLog(session: Session, max = 300) {
  const entries = session.log;
  if (entries.length === 0) {
    return;
  }
  const shown = entries.slice(-max);
  console.log(pc.dim(t`── Conversación anterior: «${stripControl(sessionTitle(session))}» · ${new Date(session.updated).toLocaleString(dateLocale())} ──`));
  if (entries.length > shown.length) {
    console.log(pc.dim(t`… ${entries.length - shown.length} pasos antes; la conversación entera está en ${sessionMarkdownPath(session)}`));
  }
  for (const entry of shown) {
    if (entry.role === "user") {
      console.log(`\n${pc.magenta("❯")} ${stripControl(entry.text)}`);
    } else if (entry.role === "assistant") {
      console.log(`\n${renderMarkdown(entry.text, process.stdout.columns || 80)}`);
    } else if (entry.role === "tool" && entry.tool) {
      ui.tool(toolLabel(entry.tool.name), entry.tool.summary);
    } else {
      console.log(pc.dim(stripControl(entry.text)));
    }
  }
  console.log(pc.dim(t("\n── Sigues desde aquí (/new empieza otra conversación) ──")));
}

// Barra de carga en una línea que se redibuja (en una terminal; si no, cada paso en su línea): /update en el modo de
// texto y «vipcode update»
export function progressLine() {
  if (!process.stdout.isTTY) {
    return { step: (step: UpdateStep) => ui.info(`${step.text}…`), done: () => {} };
  }
  let current: UpdateStep | null = null;
  let stepSince = 0;
  const since = Date.now();
  const draw = () => {
    if (!current) {
      return;
    }
    const value = stepProgress(current, Date.now() - stepSince);
    const cells = 24;
    const filled = Math.round(value * cells);
    const percent = `${String(Math.floor(value * 100)).padStart(3)} %`;
    const tail = ` · ${Math.floor((Date.now() - since) / 1000)} s`;
    // Sin pasar del ancho: si la línea saltara a la siguiente, el \r ya no la podría redibujar
    const room = Math.max(0, (process.stdout.columns || 80) - 1 - cells - percent.length - 4 - tail.length - 1);
    const text = stripControl(current.text);
    const shown = text.length > room ? `${text.slice(0, Math.max(0, room - 1))}…` : `${text}…`;
    process.stdout.write(`\r\x1b[2K${pc.green("█".repeat(filled))}${pc.dim("░".repeat(cells - filled))} ${percent}${pc.dim(` · ${shown}${tail}`)}`);
  };
  const timer = setInterval(draw, 100);
  return {
    step(step: UpdateStep) {
      current = step;
      stepSince = Date.now();
      draw();
    },
    // Quita la barra: lo siguiente se escribe en su sitio
    done() {
      clearInterval(timer);
      if (current) {
        process.stdout.write("\r\x1b[2K");
      }
    },
  };
}

let progress: ReturnType<typeof progressLine> | null = null;

// Interfaz mínima para los comandos / en el modo de texto
export const plainAdapter: UiAdapter = {
  info: (text) => ui.info(text),
  notice: (text) => ui.notice(text),
  error: (text) => ui.error(text),
  block: (text) => console.log(stripUnsafe(text)),
  progress: (state: Progress | null) => {
    if (state) {
      progress ||= progressLine();
      progress.step(state);
    } else {
      progress?.done();
      progress = null;
    }
  },
};
