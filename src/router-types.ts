// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import type { ModelConfig, ProviderConfig } from "./config.js";

// Lo que se le pide al router y lo que devuelve

// Una combinación proveedor + modelo
export interface Slot {
  key: string; // "proveedor/modelo"
  provider: ProviderConfig;
  model: ModelConfig;
  client: OpenAI;
  // Proveedores con la API propia de Anthropic (api: "anthropic"): se les habla con su SDK en vez del de OpenAI
  claude?: Anthropic;
  // Nota de 0 a 100 según LLM Stats (null si no hay datos) y el modelo de LLM Stats con el que se ha emparejado
  score: number | null;
  ratedAs: string | null;
  // Proveedor de internet usado sin clave
  anonymous: boolean;
}

// Para qué es cada petición: el trabajo principal, el de un subagente (la herramienta task) o un resumen de la
// conversación. Los nombres son los de "models" en la configuración
export type WorkKind = "main" | "subagent" | "summary";

export interface ChatRequest {
  messages: ChatCompletionMessageParam[];
  tools?: ChatCompletionTool[];
  temperature?: number;
  // Modelo o patrón preferido para esta petición (por ejemplo el del agente)
  prefer?: string;
  // El modelo que contestó el paso anterior de esta misma tarea y una nota de relevo: si contesta otro, la nota se añade
  // al prompt de sistema para que siga lo que ya estaba decidido (nombres, enfoque, ficheros tocados)
  previousSlot?: string;
  handoff?: string;
  // Si el modelo del paso anterior se queda sin cupo un rato corto (como mucho esto), se le espera en vez de cambiar de
  // modelo a mitad de tarea (una vez por petición)
  stickyWaitMs?: number;
  // Para qué es (si no se dice, el trabajo principal): los resúmenes y los subagentes dejan los mejores modelos para el
  // trabajo principal
  work?: WorkKind;
  // Modelo o patrón fijado para este trabajo en "models" de tu configuración: va el primero, también antes que el de
  // /model, y se usa aunque no esté entre tus favoritos. Si está agotado o en pausa, se sigue con la rotación
  fixed?: string;
}

export interface ChatHandlers {
  onText?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onNotice?: (text: string) => void;
  // Justo antes de preguntar a cada modelo
  onAttempt?: (slot: string) => void;
}

export interface Usage {
  prompt: number;
  completion: number;
  // Solo la API de Anthropic: la entrada sin caché, la escrita en la caché (5 minutos y 1 hora) y la leída de ella, y el
  // modelo que contestó de verdad (con el relevo del servidor puede ser otro Claude). Sirve para calcular el coste
  input?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  cacheRead?: number;
  model?: string;
}

// Lo gastado en un modelo de pago en esta sesión. cost es null si no se sabe su precio
export interface SpendRow {
  key: string;
  requests: number;
  cost: number | null;
}

// Cómo va el gasto en los modelos de pago: el de esta sesión (desde que abriste vipcode, con subagentes y resúmenes), el de
// hoy (todas las ventanas) y los topes de tu configuración (0 = sin tope)
export interface SpendStatus {
  session: number;
  today: number;
  maxCost: number;
  maxCostPerDay: number;
  // Se ha llegado a un tope: qué tope es («en esta sesión», «hoy») o null
  reached: string | null;
  // Se está cerca (80 % o más) de alguno
  near: boolean;
  // Se ha usado algún modelo de pago en esta sesión
  used: boolean;
  rows: SpendRow[];
}

export interface ChatResult {
  // anthropic_content: lo que contestó Claude tal cual, para devolvérselo en el paso siguiente (los demás no lo ven)
  message: { role: "assistant"; content: string | null; tool_calls?: ChatCompletionMessageToolCall[]; anthropic_content?: unknown[] };
  slot: Slot;
  // Tokens que dice el proveedor (null si no lo dice)
  usage: Usage | null;
  // La respuesta se ha cortado por el límite de tokens de salida del modelo. Las llamadas a herramientas de una respuesta
  // cortada no vienen en «message» (sus argumentos pueden estar a medias aunque parezcan válidos): «calls» dice cuáles eran
  truncated?: Truncated;
}

export interface Truncated {
  calls: string[];
}

export interface SlotRow {
  // Está en tu lista de favoritos
  favorite: boolean;
  key: string;
  label: string;
  status: string;
  available: boolean;
  context: number;
  vision: boolean;
  score: number | null;
}

// Lo que dice un proveedor sobre un límite en las cabeceras x-ratelimit-* de su respuesta
export interface LimitWindow {
  limit: number | null;
  remaining: number;
  // Cuándo se recupera (null si no lo dice)
  resetAt: number | null;
  period: "day" | "hour" | "minute" | null;
}

export interface LimitSnapshot {
  at: number;
  requests?: LimitWindow;
  tokens?: LimitWindow;
}

// Peticiones y tokens de un día (UTC) por proveedor y por modelo
export interface UsageDay {
  day: string;
  providers: Record<string, { requests: number; tokens: number; models: Record<string, number> }>;
}
