// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import { stripControl } from "./sanitize.js";

// Avisos para cuando no estás mirando la terminal: al terminar una tarea larga y cuando vipcode se queda esperando tu
// permiso. Se le piden a la propia terminal con una secuencia de escape (sin programas externos) y, si no se sabe cuál
// entiende, con el pitido (BEL)

export type NotifyMode = "auto" | "bell" | "off";
// osc9: iTerm2, WezTerm, Ghostty, Windows Terminal · osc777: las de VTE (GNOME, Ptyxis…), Konsole, foot · osc99: kitty
export type NotifyStyle = "osc9" | "osc777" | "osc99" | "bell";

export const DEFAULT_NOTIFY_SECONDS = 30;

// Textos fijos de vipcode: nada de lo que escribe el modelo llega a la notificación
export const NOTICE_DONE = "tarea terminada";
export const NOTICE_WAITING = "espera tu permiso";

// Que la terminal diga cuándo gana o pierde el foco («ESC[I» y «ESC[O»; Ink las descarta, no llegan a la caja)
export const FOCUS_ON = "\x1b[?1004h";
export const FOCUS_OFF = "\x1b[?1004l";

// La opción de tu configuración, sin fiarse de lo que traiga (la de un proyecto también puede ponerla)
export function notifyMode(value: unknown): NotifyMode {
  if (value === false) {
    return "off";
  }
  return value === "bell" || value === "off" ? value : "auto";
}

// Los segundos que tiene que durar una tarea (y llevar tú sin tocar la terminal) para avisar
export function notifyAfterMs(value: unknown): number {
  const seconds = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : DEFAULT_NOTIFY_SECONDS;
  return Math.round(seconds * 1000);
}

// Cómo avisar en esta terminal (null: no avisar)
export function notifyStyle(mode: NotifyMode, env: NodeJS.ProcessEnv = process.env): NotifyStyle | null {
  if (mode === "off") {
    return null;
  }
  if (mode === "bell") {
    return "bell";
  }
  const term = env.TERM || "";
  // Dentro de tmux o screen, la terminal de fuera no recibe la secuencia (salvo si tmux la deja pasar, y por defecto no):
  // el pitido sí lo reenvían
  if (env.TMUX || env.STY || /^(screen|tmux)/.test(term)) {
    return "bell";
  }
  // TERM_PROGRAM lo pone la terminal en la que estás; las demás variables pueden venir heredadas de otra (por ejemplo, la
  // de VS Code abierto desde iTerm2), así que solo cuentan si no está
  const program = env.TERM_PROGRAM || "";
  if (program === "iTerm.app" || program === "WezTerm" || program === "ghostty") {
    return "osc9";
  }
  if (program === "kitty") {
    return "osc99";
  }
  if (program) {
    return "bell";
  }
  if (env.KITTY_WINDOW_ID || term === "xterm-kitty") {
    return "osc99";
  }
  // LC_TERMINAL es la que iTerm2 manda también por SSH
  if (env.LC_TERMINAL === "iTerm2" || term === "xterm-ghostty" || term === "wezterm" || env.WT_SESSION) {
    return "osc9";
  }
  if (env.VTE_VERSION || env.KONSOLE_VERSION || /^foot/.test(term)) {
    return "osc777";
  }
  return "bell";
}

// El texto, sin nada que pueda cerrar la secuencia y escribir otra cosa: ni caracteres de control (ESC, BEL, el ST de un
// byte…), ni invisibles de dirección, ni «;» (separa los campos de OSC 777)
export function notificationText(text: string): string {
  return stripControl(text)
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .replace(/[؜​‎‏‪-‮⁠-⁤⁦-⁩﻿]/g, "")
    .replace(/;/g, ",")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

// La secuencia que hace saltar la notificación
export function notifySequence(style: NotifyStyle, text: string): string {
  const body = notificationText(text);
  switch (style) {
    case "osc9":
      return `\x1b]9;vipcode: ${body}\x07`;
    case "osc777":
      return `\x1b]777;notify;vipcode;${body}\x07`;
    case "osc99":
      return `\x1b]99;;vipcode: ${body}\x1b\\`;
    default:
      return "\x07";
  }
}

// El último cambio de foco que trae un trozo de lo que llega de la terminal
export function focusEvent(chunk: string): "in" | "out" | null {
  const all = [...chunk.matchAll(/\x1b\[([IO])/g)];
  if (all.length === 0) {
    return null;
  }
  return all[all.length - 1][1] === "I" ? "in" : "out";
}

export interface NotifierOptions {
  style: NotifyStyle;
  afterMs: number;
  write: (text: string) => void;
  now?: () => number;
}

export class Notifier {
  // Si la terminal no avisa del foco, no se sabe: entonces se avisa
  focus: "in" | "out" | "unknown" = "unknown";
  lastActivity: number;
  private readonly now: () => number;
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(private readonly options: NotifierOptions) {
    this.now = options.now || Date.now;
    this.lastActivity = this.now();
  }

  // Has escrito, pinchado o vuelto a la terminal: estás delante
  activity() {
    this.lastActivity = this.now();
  }

  // Lo que llega de la terminal (teclas, ratón, foco)
  input(chunk: string) {
    const focus = focusEvent(chunk);
    if (focus) {
      this.focus = focus;
    }
    // Perder el foco no es estar delante; todo lo demás sí
    if (focus !== "out" || chunk.replace(/\x1b\[[IO]/g, "") !== "") {
      this.activity();
    }
  }

  private idleMs(): number {
    return this.now() - this.lastActivity;
  }

  private send(text: string): boolean {
    if (this.focus === "in") {
      return false;
    }
    try {
      this.options.write(notifySequence(this.options.style, text));
    } catch {
      // la terminal ya no está
    }
    return true;
  }

  // Ha terminado una tarea que empezó en ese momento: se avisa si ha durado y llevas ese rato sin tocar la terminal
  finished(startedAt: number): boolean {
    const after = this.options.afterMs;
    if (this.now() - startedAt < after || this.idleMs() < after) {
      return false;
    }
    return this.send(NOTICE_DONE);
  }

  // vipcode te pregunta algo: si llevas un rato sin tocar la terminal, se avisa ya; si no, cuando se cumpla ese rato sin
  // contestar. Devuelve con qué cancelarlo (al contestar)
  waiting(): () => void {
    const left = this.options.afterMs - this.idleMs();
    if (left <= 0) {
      this.send(NOTICE_WAITING);
      return () => {};
    }
    // Un temporizador puede saltar un poco antes de lo que marca el reloj, y mientras tanto puedes haber tocado la
    // terminal: si aún no ha pasado el rato entero sin que estés, se espera lo que falte (antes se perdía el aviso)
    let timer: NodeJS.Timeout | null = null;
    let cancelled = false;
    const schedule = (ms: number) => {
      timer = setTimeout(() => {
        this.timers.delete(timer!);
        if (cancelled) {
          return;
        }
        const remaining = this.options.afterMs - this.idleMs();
        if (remaining <= 0) {
          this.send(NOTICE_WAITING);
        } else {
          schedule(remaining);
        }
      }, ms);
      timer.unref?.();
      this.timers.add(timer);
    };
    schedule(left);
    return () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
        this.timers.delete(timer);
      }
    };
  }

  dispose() {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}

// El avisador de esta sesión, o null si no hay que avisar (lo has quitado o no hay terminal, como en «vipcode run» con
// la salida a un fichero)
export function createNotifier(config: { notify?: unknown; notifyAfterSeconds?: unknown }, env: NodeJS.ProcessEnv = process.env): Notifier | null {
  const style = notifyStyle(notifyMode(config.notify), env);
  if (!style || !process.stdout.isTTY || !process.stdin.isTTY) {
    return null;
  }
  return new Notifier({ style, afterMs: notifyAfterMs(config.notifyAfterSeconds), write: (text) => process.stdout.write(text) });
}

// En la pantalla completa: le pide a la terminal que diga cuándo tiene el foco y mira lo que llega (envolviendo
// stdin.read, como el ratón en tui/conversation.tsx, sin quitarle nada a Ink). Devuelve con qué dejarlo como estaba
export function watchTerminal(notifier: Notifier): () => void {
  const stdin = process.stdin;
  const read = stdin.read;
  let active = true;
  const wrapped = ((size?: number) => {
    const chunk = read.call(stdin, size);
    if (active && chunk !== null && chunk !== undefined) {
      notifier.input(String(chunk));
    }
    return chunk;
  }) as typeof stdin.read;
  stdin.read = wrapped;
  process.stdout.write(FOCUS_ON);
  const off = () => {
    try {
      fs.writeSync(process.stdout.fd, FOCUS_OFF);
    } catch {
      // la terminal ya no está
    }
  };
  process.on("exit", off);
  return () => {
    active = false;
    // Si otro ha envuelto stdin.read después, se deja: el nuestro ya solo pasa lo que lee
    if (stdin.read === wrapped) {
      stdin.read = read;
    }
    off();
    process.off("exit", off);
    notifier.dispose();
  };
}
