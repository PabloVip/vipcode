// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { CLAUDE_CONTENT } from "./anthropic.js";
import { t } from "./i18n.js";
import type { Slot } from "./router-types.js";

// Los mensajes que se mandan a cada proveedor: cuántos tokens ocupan y cómo los quiere cada uno

// Estimación rápida de tokens (unos 3,6 caracteres por token; cada imagen cuenta como ~1.200)
export function estimateTokens(value: unknown): number {
  let chars = 0;
  let images = 0;
  const walk = (item: unknown) => {
    if (typeof item === "string") {
      if (item.startsWith("data:image/")) {
        images++;
      } else {
        chars += item.length;
      }
    } else if (Array.isArray(item)) {
      for (const child of item) {
        walk(child);
      }
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) {
        chars += key.length + 3;
        walk(child);
      }
    } else if (item !== undefined && item !== null) {
      chars += String(item).length;
    }
  };
  walk(value);
  return Math.ceil(chars / 3.6) + images * 1200;
}

export function hasImages(messages: ChatCompletionMessageParam[]): boolean {
  return messages.some((message) => Array.isArray(message.content) && message.content.some((part: any) => part?.type === "image_url"));
}

// Cambia las imágenes por un aviso de texto para los modelos que no ven
export function stripImages(messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) {
      return message;
    }
    const parts = message.content.map((part: any) => {
      if (part?.type === "image_url") {
        return { type: "text", text: t("[imagen omitida: este modelo no acepta imágenes]") };
      }
      return part;
    });
    return { ...message, content: parts } as ChatCompletionMessageParam;
  });
}

// Id corto y alfanumérico: Mistral exige 9 caracteres y el resto acepta cualquier cosa
export function shortId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let id = "";
  for (let i = 0; i < 9; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

// Cada proveedor quiere el historial un poco distinto
// Los mensajes con la nota de relevo añadida al prompt de sistema (o como primer mensaje de sistema si no hay)
export function withHandoff(messages: ChatCompletionMessageParam[], handoff: string): ChatCompletionMessageParam[] {
  const note = t`\n\n# Relevo\nOtro modelo llevaba esta tarea hasta ahora y tú la continúas desde aquí. Respeta lo que ya está decidido (nombres de paquetes, rutas, enfoque) salvo que veas un error claro, y no rehagas lo que ya está hecho.\n${handoff}`;
  if (messages.length > 0 && messages[0].role === "system" && typeof messages[0].content === "string") {
    return [{ ...messages[0], content: messages[0].content + note }, ...messages.slice(1)];
  }
  return [{ role: "system", content: note.trim() }, ...messages];
}

export function prepareMessages(slot: Slot, messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  const gemini = slot.provider.baseURL.includes("generativelanguage.googleapis.com");
  return messages.map((original: any) => {
    // Lo guardado para Claude no se le manda a nadie más
    let message = original;
    if (message.role === "assistant" && CLAUDE_CONTENT in message) {
      const { [CLAUDE_CONTENT]: _claude, ...rest } = message;
      message = rest;
    }
    if (message.role !== "assistant" || !Array.isArray(message.tool_calls)) {
      return message;
    }
    const toolCalls = message.tool_calls.map((call: any) => {
      const { extra_content, ...rest } = call;
      if (!gemini) {
        return rest;
      }
      // Gemini 3 exige la "firma de pensamiento" en cada llamada; si vino de otro modelo, usamos la de comodín
      const signature = extra_content?.google?.thought_signature || "skip_thought_signature_validator";
      return { ...rest, extra_content: { google: { thought_signature: signature } } };
    });
    return { ...message, tool_calls: toolCalls };
  });
}
