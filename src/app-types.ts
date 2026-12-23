// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { UserInput } from "./agent.js";
import type { TutorialCard } from "./tutorial.js";
import type { UpdateStep } from "./update.js";

export interface SelectItem<T> {
  label: string;
  description?: string;
  value: T;
}

// Lo que la interfaz (completa o de texto simple) ofrece a los comandos /
export interface UiAdapter {
  info(text: string): void;
  notice(text: string): void;
  error(text: string): void;
  // Texto preformateado (tablas, diffs, ayuda)
  block(text: string): void;
  select?<T>(title: string, items: SelectItem<T>[]): Promise<T | null>;
  // Lista con casillas que se queda abierta: «toggle» marca o desmarca, y se vuelven a pedir los «items» para enseñarlo
  checklist?<T>(title: string, items: () => SelectItem<T>[], toggle: (value: T) => void): Promise<void>;
  prompt?(title: string, options?: { mask?: boolean; placeholder?: string }): Promise<string | null>;
  // Vuelve a poner un texto en la caja de escritura (tras /undo)
  setInput?(text: string): void;
  // Guarda un texto para recuperarlo con ↑
  remember?(text: string): void;
  // Lo que cancela un comando que tarda (/commit), con Esc
  signal?: AbortSignal;
  // Barra de carga de algo que tarda (/update); null la quita
  progress?(progress: Progress | null): void;
  // Se ha instalado una versión nueva de vipcode: hay que reiniciarlo para usarla
  updated?(version: string): void;
  // El paso del tutorial en el que vas
  tutorial?(card: TutorialCard): void;
  // /interfaz: la interfaz completa se pinta con la que has elegido
  setInterface?(id: string): void;
}

export interface Progress extends UpdateStep {
  // Lo que se está haciendo, encima de la barra («Actualizando vipcode»)
  title: string;
}

export interface RunOptions {
  agent?: string;
  model?: string;
  subtask?: boolean;
  // Un trabajo de vipcode en vez de un mensaje al agente (/review): la interfaz lo espera y lo cancela igual. Si devuelve algo,
  // es lo que se le pide después al agente
  task?: (signal?: AbortSignal) => Promise<{ input: UserInput; agent?: string } | null>;
}

export interface CommandResult {
  exit?: boolean;
  // Cerrar y abrir la versión nueva en esta misma conversación (tras /update)
  restart?: boolean;
  run?: { input: UserInput; options: RunOptions };
  // Hay otra conversación (nueva o cargada): la interfaz la enseña a ella sola
  loaded?: boolean;
}
