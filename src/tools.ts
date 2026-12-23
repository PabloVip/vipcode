// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { stripControl } from "./sanitize.js";
import { backgroundTool, bashTool } from "./tools-bash.js";
import { type Todo, type Tool, type ToolContext, type ToolOutput, isTrue, rel, resolvePath } from "./tools-base.js";
import { editFile, multiEdit, writeFile } from "./tools-edit.js";
import { readFile } from "./tools-read.js";
import { globTool, grepTool, listDir, mapTool } from "./tools-search.js";
import { webFetch, webSearch } from "./tools-web.js";

// Lo que las pruebas piden aquí aunque viva en otro fichero (en src se importa de donde está)
export { expandMentions, projectFiles, suggestFiles } from "./mentions.js";
export { unifiedDiff } from "./diff.js";
export { utf16Encoding } from "./text-encoding.js";
export { rel, resolvePath } from "./tools-base.js";
export { gitSafetyEnv } from "./tools-bash.js";
export { beginTurn, undoLastTurn } from "./tools-edit.js";
export { htmlToText, isInternalAddress, isInternalHost, parseSearchResults } from "./tools-web.js";

// La lista de herramientas del agente y cómo se ejecuta cada llamada. Las herramientas están en los ficheros tools-*.ts; aquí,
// solo las que no tocan ficheros ni comandos: la lista de tareas, los diagnósticos y los subagentes
const STATUS_ICON: Record<Todo["status"], string> = { pending: "[ ]", in_progress: "[~]", completed: "[x]", cancelled: "[-]" };

export function formatTodos(todos: Todo[]): string {
  if (todos.length === 0) {
    return "(lista de tareas vacía)";
  }
  return todos.map((todo) => `${STATUS_ICON[todo.status] || "[ ]"} ${stripControl(String(todo.content))}`).join("\n");
}

const todoWrite: Tool = {
  name: "todowrite",
  description:
    "Crea o actualiza la lista de tareas de esta conversación (sustituye la lista entera). Úsala en tareas de 3 pasos o más: apunta los pasos, marca uno como in_progress mientras trabajas en él y como completed nada más acabarlo.",
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            content: { type: "string", description: "Qué hay que hacer" },
            status: { type: "string", enum: ["pending", "in_progress", "completed", "cancelled"] },
            priority: { type: "string", enum: ["high", "medium", "low"] },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    if (!ctx.todos) {
      return "Error: la lista de tareas no está disponible aquí.";
    }
    const valid = ["pending", "in_progress", "completed", "cancelled"];
    const list: Todo[] = (Array.isArray(args.todos) ? args.todos : [])
      .filter((item: any) => item && typeof item.content === "string" && item.content.trim() !== "")
      .map((item: any) => {
        const todo: Todo = { content: item.content.trim(), status: "pending" };
        if (valid.includes(item.status)) {
          todo.status = item.status;
        }
        if (["high", "medium", "low"].includes(item.priority)) {
          todo.priority = item.priority;
        }
        return todo;
      });
    ctx.todos.set(list);
    const pending = list.filter((todo) => todo.status === "pending" || todo.status === "in_progress").length;
    return `Lista actualizada (${pending} pendientes):\n${formatTodos(list)}`;
  },
};

const todoRead: Tool = {
  name: "todoread",
  description: "Lee la lista de tareas actual de esta conversación.",
  parameters: { type: "object", properties: {} },
  permission: "none",
  readOnly: true,
  async run(_args, ctx) {
    if (!ctx.todos) {
      return "Error: la lista de tareas no está disponible aquí.";
    }
    return formatTodos(ctx.todos.get());
  },
};

const diagnosticsTool: Tool = {
  name: "diagnostics",
  description:
    "Pide al servidor de lenguaje (LSP) los errores y avisos de un fichero: tipos, sintaxis, imports… Más rápido que compilar todo el proyecto.",
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: "Fichero a revisar" } },
    required: ["path"],
  },
  permission: "none",
  readOnly: true,
  async run(args, ctx) {
    const file = resolvePath(ctx.root, args.path);
    if (!ctx.diagnostics) {
      return "No hay servidor de lenguaje disponible para este fichero.";
    }
    const found = await ctx.diagnostics(file, true);
    if (!found) {
      return `Sin errores en ${rel(ctx.root, file)} (o no hay servidor de lenguaje para este tipo de fichero).`;
    }
    return found;
  },
};

// La herramienta "task" lista los subagentes que hay, así que se crea cuando se conocen
export function taskTool(subagents: { name: string; description: string }[]): Tool {
  return {
    name: "task",
    description: `Lanza un subagente que trabaja por su cuenta, con su propio contexto, y te devuelve un informe. Úsalo para investigaciones amplias o tareas independientes que llenarían tu contexto. Lanza varios a la vez si son independientes. Revisa cada informe: si empieza por [Subagente INCOMPLETO] o solo anuncia lo que iba a hacer, esa parte no está hecha. Tipos:\n${subagents
      .map((agent) => `- ${agent.name}: ${agent.description}`)
      .join("\n")}`,
    parameters: {
      type: "object",
      properties: {
        description: { type: "string", description: "Resumen de la tarea en 3-5 palabras" },
        prompt: { type: "string", description: "Instrucciones completas para el subagente: qué hacer y qué debe devolverte" },
        subagent_type: { type: "string", enum: subagents.map((agent) => agent.name) },
      },
      required: ["description", "prompt", "subagent_type"],
    },
    permission: "none",
    readOnly: true,
    async run(args, ctx) {
      if (!ctx.subagent) {
        return "Error: los subagentes no están disponibles aquí.";
      }
      return await ctx.subagent(String(args.subagent_type || "ayudante"), String(args.prompt || ""), String(args.description || ""));
    },
  };
}

// Herramientas propias de vipcode (las de MCP y "task" se añaden aparte)
export const CORE_TOOLS: Tool[] = [
  readFile,
  writeFile,
  editFile,
  multiEdit,
  listDir,
  mapTool,
  globTool,
  grepTool,
  backgroundTool,
  bashTool,
  webFetch,
  webSearch,
  todoWrite,
  todoRead,
  diagnosticsTool,
];

// Definiciones que se mandan al modelo
export function toolDefinitions(tools: Tool[]): ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function" as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export async function runTool(tools: Tool[], name: string, rawArgs: string, ctx: ToolContext, readOnlyMode: boolean): Promise<ToolOutput> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    return { output: `Error: la herramienta ${name} no existe. Usa solo las de la lista.`, isError: true };
  }
  if (readOnlyMode && !tool.readOnly) {
    return { output: "Error: estás en modo de solo lectura. Propón los cambios en texto.", isError: true };
  }
  let args: any = {};
  try {
    args = JSON.parse(rawArgs);
  } catch {
    return { output: `Error: argumentos JSON inválidos: ${rawArgs.slice(0, 200)}`, isError: true };
  }
  if (args === null || typeof args !== "object") {
    args = {};
  }
  // Los modelos flojos a veces llaman sin algún argumento: se lo decimos claro para que lo corrijan
  const required: string[] = Array.isArray(tool.parameters.required) ? (tool.parameters.required as string[]) : [];
  const missing = required.filter((key) => args[key] === undefined || args[key] === null || (key === "path" && String(args[key]).trim() === ""));
  if (missing.length > 0) {
    return {
      output: `Error: a ${name} le faltan argumentos obligatorios: ${missing.join(", ")}. Vuelve a llamarla con todos ellos en el JSON de argumentos.`,
      isError: true,
    };
  }
  try {
    const result = await tool.run(args, ctx);
    if (typeof result === "string") {
      return { output: result, isError: result.startsWith("Error") };
    }
    return { ...result, isError: result.isError ?? result.output.startsWith("Error") };
  } catch (err) {
    return { output: `Error: ${(err as Error).message}`, isError: true };
  }
}

// Resumen corto de una llamada para mostrarlo en pantalla
export function describeCall(name: string, rawArgs: string): string {
  try {
    const args = JSON.parse(rawArgs);
    if (name === "task") {
      return `${args.subagent_type || "ayudante"}: ${args.description || ""}`.trim();
    }
    if (name === "todowrite" && Array.isArray(args.todos)) {
      return `${args.todos.length} tareas`;
    }
    if (name === "skill") {
      return `${args.name || ""}${args.file ? ` · ${args.file}` : ""}`;
    }
    // Un comando se resume por su primera línea con algo (un «python - <<EOF» de varias líneas, por esa)
    if (name === "background") {
      return `${args.action === "stop" ? "para" : args.action === "output" ? "mira" : "lista"}${args.id ? ` ${args.id}` : ""}`;
    }
    if (name === "bash" && args.command) {
      const lines = String(args.command).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      let text = lines[0] || "";
      if (lines.length > 1) {
        text += " …";
      }
      if (isTrue(args.background)) {
        text = `(en segundo plano) ${text}`;
      }
      if (args.workdir && String(args.workdir).trim() !== "" && String(args.workdir).trim() !== ".") {
        text = `(${args.workdir}) ${text}`;
      }
      return text.slice(0, 120);
    }
    if (name === "multi_edit" && args.path && Array.isArray(args.edits)) {
      return `${args.path} (${args.edits.length} cambios)`;
    }
    if (args.path && args.pattern) {
      return `${args.pattern} en ${args.path}`;
    }
    if (args.path) {
      return String(args.path);
    }
    if (args.pattern) {
      return String(args.pattern);
    }
    if (args.command) {
      return String(args.command).slice(0, 120);
    }
    if (args.url) {
      return String(args.url).slice(0, 120);
    }
    if (args.query) {
      return String(args.query).slice(0, 120);
    }
  } catch {
    // ignorar
  }
  return "";
}
