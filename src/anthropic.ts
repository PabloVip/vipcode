// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// La API propia de Anthropic (Claude). vipcode guarda la conversación en el formato de OpenAI, que es el que hablan casi
// todos los proveedores; aquí se traduce al de Anthropic y su respuesta se devuelve en el formato de siempre. Hablarle en
// su formato, y no por su capa compatible con OpenAI, permite la caché de prompts (repetir la conversación en cada paso
// cuesta mucho menos) y devolverle su razonamiento entre llamadas a herramientas
import Anthropic from "@anthropic-ai/sdk";
import type { ChatCompletionMessageParam, ChatCompletionMessageToolCall, ChatCompletionTool } from "openai/resources/chat/completions";
import type { ModelConfig } from "./config.js";
import type { CostUsage } from "./cost.js";
import { debugLog } from "./debug.js";
import { msg, t } from "./i18n.js";

type Block = Record<string, any>;
interface ClaudeMessage {
  role: "user" | "assistant";
  content: Block[];
}

// Lo que vipcode guarda en el mensaje del asistente para devolvérselo tal cual a Claude en el siguiente paso (su
// razonamiento firmado va ahí). Los demás proveedores nunca lo ven: el router lo quita antes de mandarles nada
export const CLAUDE_CONTENT = "anthropic_content";

// Lo que se pide como máximo en cada respuesta: el razonamiento cuenta también. En streaming no hay problema de tiempo, y
// solo se paga lo que escribe. Es lo más que admiten los de 4.6 en adelante (lo que recomienda Anthropic para programar con
// ellos) y los anteriores
const MAX_TOKENS = 128000;
const MAX_TOKENS_OLD = 64000;

// La raíz de la API: el SDK añade /v1/messages. Si en tu config pones la URL con /v1 (como en los de OpenAI), vale igual
export function claudeBaseURL(baseURL: string): string {
  return baseURL.replace(/\/+$/, "").replace(/\/v1$/, "");
}

export function claudeClient(apiKey: string, baseURL: string, headers: Record<string, string> = {}): Anthropic {
  return new Anthropic({
    apiKey,
    baseURL: claudeBaseURL(baseURL),
    defaultHeaders: headers,
    maxRetries: 0, // reintentar lo hace el router cambiando de modelo
    timeout: 180000,
  });
}

// Modelos con razonamiento adaptativo y nivel de esfuerzo (Claude 4.6 en adelante); a los anteriores no se les manda
function modern(id: string): boolean {
  return /^claude-(fable|mythos|opus|sonnet|haiku)-(\d{2,}|[5-9]|4-[6-9])\b/.test(id);
}

// Modelos que comprueban que la conversación anterior a su razonamiento no ha cambiado (Claude 5.x): vipcode resume las
// conversaciones largas y cambia de modelo, así que se le pide que descarte el razonamiento que ya no valga en vez de
// dar error
function bindsThinking(id: string): boolean {
  return /^claude-(fable|mythos|opus|sonnet|haiku)-(\d{2,}|[5-9])\b/.test(id);
}

// Modelos con relevo en el propio servidor si rechazan una petición por sus filtros de seguridad (lo pasa a otro Claude).
// Es una lista cerrada: pedirlo con otro (Haiku 5.5, los 4.x) es un error
function hasFallbacks(id: string): boolean {
  return /^claude-(fable-5(-[12])?|mythos-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/.test(id);
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map((part: any) => (part?.type === "text" && typeof part.text === "string" ? part.text : "")).join("\n");
  }
  return "";
}

// Un bloque de texto vacío o solo con espacios es un error para la API
function textBlock(text: string): Block[] {
  return text.trim() ? [{ type: "text", text }] : [];
}

function imageBlock(url: string): Block | null {
  const data = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(url);
  if (data) {
    return { type: "image", source: { type: "base64", media_type: data[1], data: data[2] } };
  }
  if (/^https?:\/\//i.test(url)) {
    return { type: "image", source: { type: "url", url } };
  }
  return null;
}

// Texto e imágenes de un mensaje del usuario o del resultado de una herramienta
function partsOf(content: unknown): Block[] {
  if (typeof content === "string") {
    return textBlock(content);
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const blocks: Block[] = [];
  for (const part of content as any[]) {
    if (part?.type === "text" && typeof part.text === "string") {
      blocks.push(...textBlock(part.text));
    } else if (part?.type === "image_url") {
      const image = imageBlock(String(part.image_url?.url || ""));
      if (image) {
        blocks.push(image);
      }
    }
  }
  return blocks;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value;
    }
  } catch {
    // abajo
  }
  return { argumentos_no_validos: raw };
}

// El id que le puso Claude a una llamada suya. vipcode le pone otro (cada proveedor los quiere de una forma), pero a Claude
// hay que devolverle el suyo: si cambia algo de lo que contestó, deja de valerle el razonamiento que iba detrás. En las
// conversaciones guardadas con versiones anteriores no está, y lo guardado lleva ya el de vipcode
function claudeId(call: any): string {
  const id = call?.extra_content?.anthropic?.id;
  return typeof id === "string" && id ? id : String(call?.id || "");
}

// El mensaje del asistente: lo que contestó Claude tal cual (con su razonamiento firmado) si sigue siendo el mismo, o
// rehecho a partir del texto y las llamadas a herramientas si vino de otro modelo o vipcode lo ha cambiado. En «ids» se
// apunta cómo llama Claude a cada llamada de vipcode, para los resultados que van detrás
function assistantBlocks(message: any, ids: Map<string, string>): Block[] {
  const calls: ChatCompletionMessageToolCall[] = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const saved: unknown = message[CLAUDE_CONTENT];
  if (Array.isArray(saved) && saved.length > 0) {
    const savedIds = saved.filter((block: any) => block?.type === "tool_use").map((block: any) => block.id);
    if (savedIds.length === calls.length && savedIds.every((id, index) => id === claudeId(calls[index]))) {
      for (const call of calls) {
        ids.set(call.id, claudeId(call));
      }
      return saved as Block[];
    }
  }
  const blocks: Block[] = textBlock(typeof message.content === "string" ? message.content : textOf(message.content));
  for (const call of calls) {
    if (call.type === "function") {
      blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input: parseArgs(call.function.arguments) });
    }
  }
  return blocks;
}

// La conversación de vipcode (formato de OpenAI) en el formato de Anthropic: el prompt de sistema aparte, los resultados de
// herramientas dentro de un mensaje del usuario justo detrás de la llamada, y siempre empezando y acabando por el usuario
export function toClaude(messages: ChatCompletionMessageParam[]): { system: string; messages: ClaudeMessage[] } {
  const system: string[] = [];
  const out: ClaudeMessage[] = [];
  const ids = new Map<string, string>();
  let index = 0;
  while (index < messages.length && (messages[index].role === "system" || messages[index].role === "developer")) {
    system.push(textOf(messages[index].content));
    index++;
  }
  const push = (role: ClaudeMessage["role"], blocks: Block[]) => {
    if (blocks.length === 0) {
      return;
    }
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
    } else {
      out.push({ role, content: [...blocks] });
    }
  };
  for (; index < messages.length; index++) {
    const message: any = messages[index];
    if (message.role === "system" || message.role === "developer") {
      // Un aviso a mitad de conversación (nunca se cambia el prompt de sistema de arriba: invalidaría la caché)
      push("user", textBlock(`<aviso-del-sistema>\n${textOf(message.content)}\n</aviso-del-sistema>`));
    } else if (message.role === "user") {
      push("user", partsOf(message.content));
    } else if (message.role === "tool") {
      const parts = partsOf(message.content);
      push("user", [{ type: "tool_result", tool_use_id: ids.get(message.tool_call_id) ?? String(message.tool_call_id || ""), content: parts.length > 0 ? parts : t("(sin salida)") }]);
    } else if (message.role === "assistant") {
      push("assistant", assistantBlocks(message, ids));
    }
  }
  return { system: system.filter((text) => text.trim()).join("\n\n"), messages: pairToolResults(out) };
}

// Cada llamada a una herramienta necesita su resultado en el mensaje siguiente, y un resultado sin su llamada es un error.
// Si la conversación se cortó a medias (cancelaste, se resumió), se apaña: sin resultado se dice que no lo hubo, y un
// resultado suelto pasa a ser texto
function pairToolResults(messages: ClaudeMessage[]): ClaudeMessage[] {
  const out: ClaudeMessage[] = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "assistant") {
      out.push(message);
      const ids = message.content.filter((block) => block.type === "tool_use").map((block) => String(block.id));
      if (ids.length === 0) {
        continue;
      }
      const next = messages[index + 1];
      const following = next && next.role === "user" ? next.content : [];
      const results: Block[] = [];
      const rest: Block[] = [];
      for (const block of following) {
        if (block.type === "tool_result" && ids.includes(block.tool_use_id) && !results.some((one) => one.tool_use_id === block.tool_use_id)) {
          results.push(block);
        } else {
          rest.push(block);
        }
      }
      const answered = ids.map(
        (id) => results.find((block) => block.tool_use_id === id) || { type: "tool_result", tool_use_id: id, content: t("(sin resultado: se interrumpió)"), is_error: true },
      );
      // Los resultados van primero y el texto detrás
      out.push({ role: "user", content: [...answered, ...rest.map(looseResult)] });
      if (next && next.role === "user") {
        index++;
      }
    } else {
      const content = message.content.map(looseResult);
      const last = out[out.length - 1];
      if (last && last.role === "user") {
        last.content.push(...content);
      } else {
        out.push({ role: "user", content });
      }
    }
  }
  if (out.length === 0 || out[0].role !== "user") {
    out.unshift({ role: "user", content: [{ type: "text", text: t("(continuación de una conversación anterior)") }] });
  }
  if (out[out.length - 1].role !== "user") {
    out.push({ role: "user", content: [{ type: "text", text: t("Continúa.") }] });
  }
  return out;
}

function looseResult(block: Block): Block {
  if (block.type !== "tool_result") {
    return block;
  }
  const text = typeof block.content === "string" ? block.content : textOf(block.content);
  return { type: "text", text: t`Resultado de una herramienta:\n${text || t("(sin salida)")}` };
}

export function toClaudeTools(tools: ChatCompletionTool[] = []): Block[] {
  return tools
    .filter((tool) => tool.type === "function")
    .map((tool: any) => {
      const schema = tool.function.parameters && typeof tool.function.parameters === "object" ? tool.function.parameters : {};
      return {
        name: tool.function.name,
        description: tool.function.description || "",
        input_schema: { ...schema, type: "object", properties: schema.properties || {} },
      };
    });
}

// Lo que se ha aprendido de un servidor en esta sesión
export interface ClaudeOptions {
  // Sin lo nuevo (betas, relevo, descartar razonamiento): si la API no lo acepta, se repite una vez así
  plain?: boolean;
  // Sin devolverle su razonamiento anterior: si lo rechaza porque la conversación ha cambiado, se repite una vez así
  forget?: boolean;
}

// La conversación sin algunos bloques de lo que contestó Claude (un mensaje que se quedaría vacío sobra entero)
function withoutBlocks(messages: ClaudeMessage[], types: string[]): ClaudeMessage[] {
  return messages
    .map((message) => (message.role === "assistant" ? { ...message, content: message.content.filter((block) => !types.includes(block.type)) } : message))
    .filter((message) => message.content.length > 0);
}

// La petición para Claude. La caché va puesta sobre toda la conversación: en el paso siguiente solo se paga entera la parte
// nueva
export function claudeParams(model: ModelConfig, request: { messages: ChatCompletionMessageParam[]; tools?: ChatCompletionTool[] }, options: ClaudeOptions = {}) {
  const { system, messages: all } = toClaude(request.messages);
  let messages = all;
  if (options.forget) {
    messages = withoutBlocks(messages, ["thinking", "redacted_thinking"]);
  }
  if (options.plain) {
    messages = withoutBlocks(messages, ["fallback"]);
  }
  const params: Record<string, any> = {
    model: model.id,
    max_tokens: modern(model.id) ? MAX_TOKENS : MAX_TOKENS_OLD,
    messages,
    cache_control: { type: "ephemeral" },
  };
  if (system) {
    params.system = system;
  }
  const tools = toClaudeTools(request.tools);
  if (tools.length > 0) {
    params.tools = tools;
    params.tool_choice = { type: "auto" };
  }
  const betas: string[] = [];
  if (modern(model.id)) {
    // Resumen de lo que piensa, para enseñarlo mientras (sin él, parece que no hace nada hasta que contesta)
    params.thinking = { type: "adaptive", display: "summarized" };
    if (model.reasoningEffort) {
      params.output_config = { effort: model.reasoningEffort === "minimal" ? "low" : model.reasoningEffort };
    }
    if (!options.plain && bindsThinking(model.id)) {
      params.thinking.block_binding = { prefix_mismatch_behavior: "drop_block" };
      betas.push("thinking-binding-controls-2026-08-01");
    }
  }
  const relay = !options.plain && hasFallbacks(model.id);
  if (relay) {
    params.fallbacks = "default";
  }
  // Si en la conversación ya hubo un relevo, la marca que dejó solo se acepta con esta beta, aunque ahora no se pida
  if (relay || messages.some((message) => message.content.some((block) => block.type === "fallback"))) {
    betas.push("server-side-fallback-2026-07-01");
  }
  if (betas.length > 0) {
    params.betas = betas;
  }
  return params;
}

// Qué cambiar para repetir una petición que la API ha rechazado (error 400), o null si no es por nada de esto
function adjust(err: unknown, options: ClaudeOptions): ClaudeOptions | null {
  if (!(err instanceof Anthropic.APIError) || err.status !== 400) {
    return null;
  }
  const text = `${err.message} ${JSON.stringify(err.error || "")}`;
  // El razonamiento que se le devuelve ya no le vale: vipcode ha resumido la conversación, ha cambiado de agente… Claude 5.6
  // da error si no se le ha podido pedir que lo descarte. Va antes que lo demás porque su mensaje nombra block_binding
  if (/bound to a different conversation|invalid.{0,20}signature|thinking.{0,60}cannot be modified/i.test(text)) {
    return options.forget ? null : { forget: true };
  }
  // Algo de lo nuevo que pide vipcode (una beta, el relevo)
  if (/beta|fallbacks|block_binding|prefix_mismatch|display|Extra inputs/i.test(text)) {
    return options.plain ? null : { plain: true };
  }
  return null;
}

// Claude ha rechazado contestar por sus filtros de seguridad (y tampoco lo ha hecho el relevo, si lo tenía)
const REFUSALS: Record<string, string> = {
  cyber: msg("ciberseguridad"),
  cryptanalysis: msg("criptoanálisis"),
  bio: msg("biología"),
  frontier_llm: msg("desarrollo de modelos de IA"),
  reasoning_extraction: msg("le pide que escriba su razonamiento interno"),
  general_harms: msg("contenido que puede hacer daño"),
};

export class ClaudeRefusal extends Error {
  constructor(category: unknown) {
    const why = typeof category === "string" ? t(REFUSALS[category] || category) : "";
    super(t`Claude no ha querido contestar por sus filtros de seguridad${why ? ` (${why})` : ""}. También saltan con trabajo normal: prueba a explicar para qué es`);
  }
}

// Los errores propios de Anthropic que los demás proveedores no dan, explicados. null si no es ninguno de ellos
export function claudeProblem(err: unknown, now = Date.now()): { kind: "unsupported" | "daily" | "other"; retryAfterMs: number; detail: string } | null {
  if (err instanceof ClaudeRefusal) {
    return { kind: "other", retryAfterMs: 0, detail: err.message };
  }
  if (!(err instanceof Anthropic.APIError)) {
    return null;
  }
  const text = `${err.message} ${JSON.stringify(err.error || "")}`;
  // Opus 5.6 y los Fable no funcionan en las organizaciones que tienen quitada la retención de datos
  if (/must have data retention enabled/i.test(text)) {
    return {
      kind: "unsupported",
      retryAfterMs: 0,
      detail:
        t("este modelo solo funciona si Anthropic guarda 30 días lo que envías, y tu organización lo tiene quitado. Actívalo en platform.claude.com/data-controls/retention y escribe /reset-limits, o usa claude-opus-5-5, que no lo exige"),
    };
  }
  // El tope de gasto del mes: el que has puesto tú en su consola (400) o el de tu nivel de cuenta (429, sin retry-after)
  if (/reached your (specified )?(workspace )?API usage limits/i.test(text)) {
    const back = /regain access on (\d{4}-\d{2}-\d{2})(?: at (\d{2}:\d{2}) UTC)?/i.exec(text);
    const until = back ? Date.parse(`${back[1]}T${back[2] || "00:00"}:00Z`) : NaN;
    return {
      kind: "daily",
      retryAfterMs: until > now ? until - now : 24 * 60 * 60 * 1000,
      detail: t("has llegado al tope de gasto del mes de tu cuenta de Anthropic (platform.claude.com/spending/spend-limits)"),
    };
  }
  return null;
}

export interface ClaudeReply {
  text: string;
  toolCalls: ChatCompletionMessageToolCall[];
  // Lo que contestó tal cual, para devolvérselo en el paso siguiente
  content: Block[];
  usage: CostUsage | null;
  // Se ha cortado (por max_tokens o porque no le cabe más en el contexto): las llamadas pueden ir con los argumentos a
  // medias (el SDK completa el JSON parcial, así que parecen válidas) y no se deben ejecutar
  truncated: boolean;
}

// Los tokens que dice la API, con el desglose de la caché para calcular el coste. La escritura en caché va aparte según
// dure 5 minutos o 1 hora (cuestan distinto); si no lo dice, se cuenta como de 5 minutos, que es la que pide vipcode
export function claudeUsage(raw: any, model?: string): CostUsage | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
  const input = count(raw.input_tokens);
  const cacheRead = count(raw.cache_read_input_tokens);
  const written = count(raw.cache_creation_input_tokens);
  const oneHour = Math.min(written, count(raw.cache_creation?.ephemeral_1h_input_tokens));
  const usage: CostUsage = {
    prompt: input + cacheRead + written,
    completion: count(raw.output_tokens),
    input,
    cacheWrite: written - oneHour,
    cacheWrite1h: oneHour,
    cacheRead,
  };
  if (typeof model === "string" && model) {
    usage.model = model;
  }
  return usage;
}

// Las veces que un Claude ha rechazado la petición y también se cobran, cada una al precio del modelo que la rechazó: si ya
// había escrito algo, siempre; si no, solo por algunos motivos. «usage» de la respuesta solo cuenta la que contestó
const BILLED_REFUSALS = ["bio", "frontier_llm", "reasoning_extraction"];
function billedRefusal(usage: any, category: unknown): boolean {
  return usage?.output_tokens > 0 || BILLED_REFUSALS.includes(String(category));
}

function declinedUsage(message: any): CostUsage[] {
  const attempts: any[] = Array.isArray(message.usage?.iterations) ? message.usage.iterations.slice(0, -1) : [];
  const relays: Block[] = (message.content || []).filter((block: Block) => block.type === "fallback");
  return attempts
    .filter((attempt) => billedRefusal(attempt, relays.find((relay) => relay.from?.model === attempt?.model)?.trigger?.category))
    .map((attempt) => claudeUsage(attempt, attempt.model))
    .filter((usage): usage is CostUsage => usage !== null);
}

// Una respuesta en streaming. «alive» se llama con cada evento (también los «ping» con los que la API dice que sigue ahí
// mientras prepara una llamada larga a una herramienta), y con true cuando ya contesta algo. «spent» recibe los tokens
// que se llevan gastados: si la respuesta se corta a medias (cancelas, se cae la conexión), esos también se cobran
export async function streamClaude(
  client: Anthropic,
  params: Record<string, any>,
  signal: AbortSignal,
  handlers: { onText: (text: string) => void; onReasoning?: (text: string) => void; alive: (answer: boolean) => void; spent?: (usage: CostUsage) => void },
  newId: () => string,
): Promise<ClaudeReply> {
  const stream = client.beta.messages.stream(params as any, { signal });
  let soFar: any = null;
  let servedBy: string | undefined;
  for await (const event of stream as AsyncIterable<any>) {
    if ((event.type === "message_start" && event.message?.usage) || (event.type === "message_delta" && event.usage)) {
      servedBy = event.message?.model || servedBy;
      // En los avisos de después, lo que no dicen viene vacío: se queda lo de antes
      for (const [key, value] of Object.entries(event.message?.usage || event.usage)) {
        if (value !== null && value !== undefined) {
          soFar = { ...(soFar || {}), [key]: value };
        }
      }
      const usage = claudeUsage(soFar, servedBy);
      if (usage) {
        handlers.spent?.(usage);
      }
    }
    if (event.type === "content_block_start") {
      handlers.alive(true);
      // Desde aquí contesta otro Claude, y se cobra a su precio
      if (event.content_block?.type === "fallback") {
        servedBy = event.content_block.to?.model || servedBy;
      }
    } else if (event.type === "content_block_delta") {
      handlers.alive(true);
      if (event.delta?.type === "text_delta" && event.delta.text) {
        handlers.onText(event.delta.text);
      } else if (event.delta?.type === "thinking_delta" && event.delta.thinking) {
        handlers.onReasoning?.(event.delta.thinking);
      }
    } else {
      handlers.alive(false);
    }
  }
  const message: any = await stream.finalMessage();
  let blocks: Block[] = Array.isArray(message.content) ? message.content : [];
  const usage = claudeUsage(message.usage, message.model);
  const declined = declinedUsage(message);
  if (usage && declined.length > 0) {
    usage.declined = declined;
  }
  if (message.stop_reason === "refusal") {
    const category = message.stop_details?.category;
    if (usage) {
      const free = !billedRefusal(message.usage, category);
      handlers.spent?.(free ? { ...usage, prompt: 0, completion: 0, input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 } : usage);
    }
    throw new ClaudeRefusal(category);
  }
  // Si otro Claude ha cogido el relevo a mitad, lo que estaba haciendo el primero no cuenta: ni sus llamadas a herramientas
  // (el segundo hace las suyas) ni su razonamiento, que la API ya no acepta. Su texto sí: el segundo sigue desde ahí
  const relay = blocks.map((block) => block.type).lastIndexOf("fallback");
  blocks = blocks.filter((block, index) => index >= relay || block.type === "text" || block.type === "fallback");
  const truncated = message.stop_reason === "max_tokens" || message.stop_reason === "model_context_window_exceeded";
  // Ids propios para que el historial funcione al cambiar de proveedor; el de Claude se guarda en la llamada, para volver a
  // ponérselo al devolvérselo (los demás proveedores no lo ven: el router quita extra_content)
  const content: Block[] = [];
  const toolCalls: ChatCompletionMessageToolCall[] = [];
  let text = "";
  for (const block of blocks) {
    if (block.type === "tool_use") {
      content.push({ ...block });
      const call = { id: newId(), type: "function" as const, function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) }, extra_content: { anthropic: { id: block.id } } };
      toolCalls.push(call);
    } else {
      if (block.type === "text" && typeof block.text === "string") {
        text += block.text;
      }
      content.push(block);
    }
  }
  return { text, toolCalls, content, usage, truncated };
}

// Pregunta a Claude y, si la API rechaza algo que se puede quitar, lo repite sin ello. Lo que haya que quitar se apunta en
// «memory» para no volver a pedirlo en esta sesión
export async function askClaude(
  client: Anthropic,
  model: ModelConfig,
  request: { messages: ChatCompletionMessageParam[]; tools?: ChatCompletionTool[] },
  memory: ClaudeOptions,
  signal: AbortSignal,
  handlers: Parameters<typeof streamClaude>[3],
  newId: () => string,
): Promise<ClaudeReply> {
  for (;;) {
    // Cómo va esta: mientras contesta, otra llamada a la vez (un subagente) puede haber apuntado ya algo en «memory»
    const options = { ...memory };
    try {
      return await streamClaude(client, claudeParams(model, request, options), signal, handlers, newId);
    } catch (err) {
      const change = adjust(err, options);
      if (!change) {
        throw err;
      }
      debugLog("claude: se repite sin", Object.keys(change).join(), String((err as Error).message));
      Object.assign(memory, change);
    }
  }
}
