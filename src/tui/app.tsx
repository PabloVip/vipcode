// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { Box, Text, render, useAnimation, useApp, useInput, usePaste, useWindowSize } from "ink";
import pc from "picocolors";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ToolEvent, UserInput } from "../agent.js";
import type { App } from "../app.js";
import type { Progress, RunOptions, SelectItem, UiAdapter } from "../app-types.js";
import { runningJobs } from "../background.js";
import { configNotices } from "../config.js";
import { formatUSD } from "../cost.js";
import { discoveryIsStale } from "../discovery.js";
import { agentLabel } from "../agents.js";
import { canonicalCommand } from "../app-commands.js";
import { afterText, dateLocale, t } from "../i18n.js";
import { isImagePath, readClipboardImage, toDataUrl } from "../images.js";
import { providerName, quotaFor } from "../limits.js";
import { renderMarkdown } from "../markdown.js";
import { type Notifier, createNotifier, watchTerminal } from "../notify.js";
import type { PermissionReply, PermissionRequest } from "../permissions.js";
import { refreshRemoteCatalog } from "../remote-catalog.js";
import { NoSlotError } from "../router.js";
import { showControl, stripControl } from "../sanitize.js";
import { type Session, appendHistory, loadHistory, sessionMarkdownPath, sessionTitle } from "../session.js";
import { suggestFiles } from "../mentions.js";
import type { Todo } from "../tools-base.js";
import { onFileListChange } from "../filelist.js";
import { type TutorialCard, tutorialCard } from "../tutorial.js";
import { colorPreview } from "../ui.js";
import { CHECK_MS, checkForUpdate, stepProgress } from "../update.js";
import { INTERFACES, interfaceFor } from "../interfaces.js";
import { useConversation } from "./conversation.js";
import { CreaturePanel, anotherCreature, creatureLayout, makeCreature } from "./creatures.js";
import { ChecklistDialog, type PermissionChoice, PermissionDialog, PromptDialog, SelectDialog, applyTyped } from "./dialogs.js";
import * as E from "./editor.js";
import { Bullet, type Item, type NewItem, ToolHeader, formatDuration, oneLine, shortTokens, tildify } from "./items.js";
import { look, setLook } from "./theme.js";

// Cada pregunta de permiso lleva su número: así se pinta siempre un diálogo nuevo, aunque la siguiente llegue antes de que se
// haya quitado la anterior (React juntaría los dos cambios y reutilizaría el diálogo ya contestado, con su opción marcada)
let permissionSeq = 0;

type Dialog =
  | { kind: "permission"; id: number; request: PermissionRequest; agent: string; resolve: (choice: PermissionChoice) => void }
  | { kind: "select"; title: string; items: SelectItem<unknown>[]; resolve: (value: unknown) => void }
  | { kind: "checklist"; title: string; items: () => SelectItem<unknown>[]; toggle: (value: unknown) => void; resolve: () => void }
  | { kind: "prompt"; title: string; mask?: boolean; placeholder?: string; resolve: (value: string | null) => void };

interface Suggestion {
  label: string;
  description?: string;
  apply: (state: E.EditorState) => E.EditorState;
  // Al aceptarla con Enter se envía directamente (comandos sin argumentos)
  submit: boolean;
}

interface Live {
  text: string;
  reasoning: string;
  running: Map<string, { event: ToolEvent; progress: string; since: number }>;
  // Modelo al que se le está preguntando ahora
  model: string;
  // !comando en marcha
  shell: { command: string; output: string } | null;
}

// Al volver a una sesión se enseñan sus últimos pasos (el .md los tiene todos)
const REPLAY_MAX = 300;

// Comandos que se pueden usar mientras el agente trabaja (solo consultan)
const SAFE_WHILE_BUSY = ["/help", "/usage", "/todos", "/mcp", "/lsp", "/providers", "/skills", "/exit", "/quit"];

// Los que tardan y se pueden cancelar con Esc: llaman a la IA o a git con sus hooks. Mientras, cuentan como trabajando
const CANCELLABLE = ["/commit"];

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function Spinner(props: { color?: string }) {
  const { frame } = useAnimation({ interval: 80 });
  return <Text color={props.color || "cyan"}>{SPINNER[frame % SPINNER.length]}</Text>;
}

function Elapsed(props: { since: number; hideUnderMs?: number }) {
  useAnimation({ interval: 1000 });
  const ms = Date.now() - props.since;
  if (props.hideUnderMs && ms < props.hideUnderMs) {
    return null;
  }
  return <Text dimColor>{formatDuration(ms)}</Text>;
}

// Barra de carga (/update): el paso en el que va, cuánto lleva hecho y el tiempo
function ProgressBar(props: { progress: Progress & { since: number; stepSince: number }; width: number }) {
  useAnimation({ interval: 100 });
  const value = stepProgress(props.progress, Date.now() - props.progress.stepSince);
  const cells = Math.max(10, Math.min(30, props.width - 60));
  const filled = Math.round(value * cells);
  return (
    <Box flexDirection="column" marginTop={look.gap}>
      <Text>
        <Spinner color="green" /> <Text bold>{props.progress.title}</Text>
      </Text>
      <Text wrap="truncate-end">
        {"  "}
        <Text color="green">{"█".repeat(filled)}</Text>
        <Text dimColor>{"░".repeat(cells - filled)}</Text> {Math.floor(value * 100)} %
        <Text dimColor> · {stripControl(props.progress.text)}… · </Text>
        <Elapsed since={props.progress.since} />
      </Text>
    </Box>
  );
}

function lastLines(text: string, count: number): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines.slice(-count).join("\n");
}

function TodoPanel(props: { todos: Todo[] }) {
  const open = props.todos.some((todo) => todo.status === "pending" || todo.status === "in_progress");
  if (!open) {
    return null;
  }
  const done = props.todos.filter((todo) => todo.status === "completed").length;
  return (
    <Box flexDirection="column" marginTop={look.gap} paddingX={1}>
      <Text dimColor>
        {t`Tareas (${done}/${props.todos.length})`}
      </Text>
      {props.todos.slice(0, 10).map((todo, index) => {
        if (todo.status === "completed") {
          return (
            <Text key={index} color="green" strikethrough>
              ☑ {stripControl(todo.content)}
            </Text>
          );
        }
        if (todo.status === "in_progress") {
          return (
            <Text key={index} color="yellow">
              ◐ {stripControl(todo.content)}
            </Text>
          );
        }
        if (todo.status === "cancelled") {
          return (
            <Text key={index} dimColor strikethrough>
              ☒ {stripControl(todo.content)}
            </Text>
          );
        }
        return <Text key={index}>☐ {stripControl(todo.content)}</Text>;
      })}
      {props.todos.length > 10 ? <Text dimColor>{t`… y ${props.todos.length - 10} más`}</Text> : null}
    </Box>
  );
}

function InputBox(props: { editor: E.EditorState; color: string; placeholder: string; attachments: number; maxLines: number; width: number }) {
  const { editor } = props;
  // Con ! delante es un comando para la terminal
  const shell = editor.value.startsWith("!");
  const color = shell ? "yellow" : props.color;
  const lines = editor.value.split("\n");
  const { line, column } = E.cursorPosition(editor);
  // Con textos pegados muy largos solo se ve una ventana alrededor del cursor (el cuadro no puede pasar de la pantalla)
  const start = Math.max(0, Math.min(line - Math.floor(props.maxLines / 2), lines.length - props.maxLines));
  const end = Math.min(lines.length, start + props.maxLines);
  const maxChars = Math.max(200, props.width * 3);
  // Sin partir un emoji por la mitad al recortar
  const clip = (text: string, from: number, size = maxChars) => text.slice(from, E.safeIndex(text, Math.min(text.length, from + size)));
  return (
    <Box
      flexDirection="column"
      // Compacta y zen: solo una raya encima, para que quepa más conversación
      borderStyle={look.bare ? "single" : "round"}
      borderLeft={!look.bare}
      borderRight={!look.bare}
      borderBottom={!look.bare}
      borderColor={color}
      borderDimColor={look.bare}
      paddingX={look.bare ? 0 : 1}
      marginTop={look.gap}
    >
      {props.attachments > 0 ? (
        <Text color="cyan">
          {Array.from({ length: props.attachments }, (_, i) => t`[Imagen ${i + 1}]`).join(" ")}
          <Text dimColor>{t(" (se envían con el próximo mensaje)")}</Text>
        </Text>
      ) : null}
      {start > 0 ? <Text dimColor>  {t`↑ ${start} líneas más`}</Text> : null}
      {lines.slice(start, end).map((text, offset) => {
        const index = start + offset;
        // En líneas larguísimas se enseña el trozo donde está el cursor
        const from = index === line ? E.safeIndex(text, Math.max(0, column - Math.floor(maxChars / 2))) : 0;
        const cursor = E.splitAtCursor(text, column);
        // Vacía, la ayuda en una sola línea (si no cabe, se corta): en una ventana estrecha ocuparía tres
        return (
          <Text key={index} wrap={editor.value === "" ? "truncate-end" : "wrap"}>
            <Text color={color}>{index === 0 ? (shell ? "$ " : "❯ ") : "  "}</Text>
            {editor.value === "" ? (
              <>
                <Text inverse> </Text>
                <Text dimColor>{props.placeholder}</Text>
              </>
            ) : index === line ? (
              <>
                {from > 0 ? "…" : ""}
                {text.slice(from, column)}
                <Text inverse>{cursor.under}</Text>
                {clip(cursor.after, 0, maxChars - (column - from))}
              </>
            ) : (
              clip(text, 0) + (text.length > maxChars ? "…" : "")
            )}
          </Text>
        );
      })}
      {end < lines.length ? <Text dimColor>  {t`↓ ${lines.length - end} líneas más`}</Text> : null}
      {shell ? <Text dimColor>{t`Enter lo ejecuta en ${tildify(process.cwd())} · el agente verá la salida`}</Text> : null}
    </Box>
  );
}

// Medidor de contexto: ▰▰▰▱▱▱▱▱ 34 %
// Texto del indicador de contexto («75% de 128k», o solo «75%» si falta sitio)
function gaugeLabel(used: number, total: number, detail: boolean): string {
  const percent = `${Math.round(Math.min(1, used / total) * 100)}%`;
  return detail ? t`${percent} de ${shortTokens(total)}` : percent;
}

function ContextGauge(props: { used: number; total: number; detail: boolean }) {
  if (props.used <= 0 || props.total <= 0) {
    return null;
  }
  const ratio = Math.min(1, props.used / props.total);
  const filled = Math.min(8, Math.ceil(ratio * 8));
  let color = "green";
  if (ratio >= 0.85) {
    color = "red";
  } else if (ratio >= 0.6) {
    color = "yellow";
  }
  return (
    <Text>
      <Text dimColor> · </Text>
      <Text color={color}>{"▰".repeat(filled)}</Text>
      <Text dimColor>
        {"▱".repeat(8 - filled)} {gaugeLabel(props.used, props.total, props.detail)}
      </Text>
    </Text>
  );
}

// Líneas de vista previa que caben en el diálogo de permiso (la zona en directo no puede pasar del alto de la pantalla)
function permissionRoom(rows: number): number {
  return Math.max(6, rows - 16);
}

function StatusBar(props: { app: App; agentName: string; busy: boolean; model: string; width: number; flash?: string | null }) {
  const { app } = props;
  const agent = app.agents.find((item) => item.name === props.agentName);
  const agentText = agent ? agentLabel(agent) : props.agentName;
  const current = props.model || app.router.pinned || app.agent.lastSlot;
  const slot = app.router.slotFor(current);
  const context = app.router.slotFor(app.agent.lastSlot)?.model.context || 0;
  const available = app.router.availableCount();
  // Con favoritos se ve siempre con cuántos se trabaja (y si los has apagado en esta sesión)
  let modelsText = t` · ${available}/${app.router.slots.length} modelos`;
  if (app.router.favoritesActive()) {
    modelsText = t` · ♥ ${available}/${app.router.slots.length} favoritos`;
  } else if (app.router.favorites().length > 0) {
    modelsText = t`${modelsText} · favoritos apagados`;
  }
  const usage = app.agent.session.usage;
  const spent = usage.prompt + usage.completion;
  // Lo gastado en los modelos de pago en esta sesión: solo si se ha usado alguno, y siempre a la vista (es dinero)
  const money = app.router.spendStatus();
  const moneyText = money.used ? ` · ${formatUSD(money.session)}` : "";
  let moneyColor: string | undefined;
  if (money.reached) {
    moneyColor = "red";
  } else if (money.near) {
    moneyColor = "yellow";
  }
  const queued = app.agent.queue.length;
  // Lo que el agente ha dejado en marcha se ve siempre: no puede quedarse nada corriendo sin que lo sepas
  const jobs = runningJobs().length;
  // Cuánto queda del plan gratis del modelo en uso (/limites lo enseña todo)
  const quota = slot ? quotaFor(app.router, slot) : null;
  let quotaColor: string | undefined;
  if (quota && quota.remaining <= 0) {
    quotaColor = "red";
  } else if (quota && quota.limit && quota.remaining / quota.limit <= 0.1) {
    quotaColor = "yellow";
  }
  // A la derecha, la ayuda (y su versión corta por si no cabe)
  let hint = { text: t("ctrl+p comandos · /help"), short: "/help", color: undefined as string | undefined, bold: false };
  if (props.flash) {
    hint = { text: props.flash, short: props.flash, color: "green", bold: false };
  } else if (props.busy) {
    hint = { text: t("esc interrumpe · escribe para añadir instrucciones"), short: t("esc interrumpe"), color: undefined, bold: false };
  } else if (app.updateInstalled) {
    hint = { text: t("✓ vipcode actualizado · ciérralo y vuelve a abrirlo para usarlo"), short: t("✓ reinicia vipcode"), color: "green", bold: false };
  } else if (app.newVersion && app.newVersionSecurity) {
    const version = stripControl(app.newVersion);
    hint = { text: t`↑ vipcode ${version} trae arreglos de seguridad · escribe /update`, short: t`↑ ${version} seguridad · /update`, color: "red", bold: true };
  } else if (app.newVersion) {
    const version = stripControl(app.newVersion);
    hint = { text: t`↑ vipcode ${version} disponible · escribe /update`, short: `↑ ${version} · /update`, color: "green", bold: true };
  }

  // Si no cabe todo en una línea se va quitando, por este orden (primero lo que menos falta hace): la ayuda larga, los
  // tokens, el detalle del contexto, los modelos disponibles, la nota del modelo, su nombre largo («kilo/nvidia/x» →
  // «nvidia/x» → «x»), la ayuda corta, el medidor de contexto si todavía no avisa de nada y, lo último, de quién es el
  // límite (es lo que dice a qué se refiere «quedan 46/50»)
  // En la zen, lo justo: el agente, el modelo y lo que queda (y a la derecha solo los avisos que importan)
  const lean = look.minimal;
  const fit = { hint: lean && !hint.color && !props.busy ? 0 : 2, tokens: spent > 0 && !lean, detail: !lean, models: !lean, score: !lean, name: 0, gauge: !lean, who: true };
  const names = [current || t("rotación automática"), slot?.model.id, slot?.model.id.split("/").pop()];
  const model = () => ` · ${names[fit.name] || names[0]}${slot && slot.score !== null && fit.score ? ` ★${slot.score}` : ""}${app.router.pinned ? t(" (fijado)") : ""}`;
  const gauge = () => fit.gauge && app.agent.lastTokens > 0 && context > 0;
  // De quién es el límite: «OpenRouter: quedan 46/50 hoy»
  const quotaText = () => (quota && slot && fit.who ? `${providerName(slot.provider)}: ${quota.short}` : quota?.short || "");
  const hintText = () => [" ", hint.short, hint.text][fit.hint].trim();
  const width = () =>
    agentText.length +
    model().length +
    (quota ? quotaText().length + 3 : 0) +
    (gauge() ? 12 + gaugeLabel(app.agent.lastTokens, context, fit.detail).length : 0) +
    (fit.models ? modelsText.length : 0) +
    (fit.tokens ? ` · ${shortTokens(spent)} tokens`.length : 0) +
    (queued > 0 ? t` · ${queued} en cola`.length : 0) +
    (jobs > 0 ? t` · ${jobs} en segundo plano`.length : 0) +
    moneyText.length +
    (app.yolo ? 7 : 0) +
    (hintText() ? 2 + hintText().length : 0);
  const warning = context > 0 && app.agent.lastTokens / context >= 0.6;
  const steps = [
    () => (fit.hint = 1),
    () => (fit.tokens = false),
    () => (fit.detail = false),
    () => (fit.models = false),
    () => (fit.score = false),
    () => (fit.name = 1),
    () => (fit.name = 2),
    // Un aviso de un momento («✓ copiado», «Abriendo… en el navegador») no se quita: se recorta lo de la izquierda
    () => (fit.hint = props.flash ? fit.hint : 0),
    () => (fit.gauge = warning),
    () => (fit.who = false),
  ];
  const room = props.width - 2;
  for (const step of steps) {
    if (width() <= room) {
      break;
    }
    step();
  }

  return (
    <Box justifyContent="space-between" paddingX={1}>
      <Text wrap="truncate-end">
        <Text bold color={agent?.color || "magenta"}>
          {agentText}
        </Text>
        <Text dimColor>{model()}</Text>
        {quota ? (
          <Text color={quotaColor} dimColor={!quotaColor}>
            {" "}
            · {stripControl(quotaText())}
          </Text>
        ) : null}
        {gauge() ? <ContextGauge used={app.agent.lastTokens} total={context} detail={fit.detail} /> : null}
        <Text dimColor>
          {fit.models ? modelsText : ""}
          {fit.tokens ? ` · ${shortTokens(spent)} tokens` : ""}
          {queued > 0 ? t` · ${queued} en cola` : ""}
        </Text>
        {moneyText ? (
          <Text color={moneyColor} dimColor={!moneyColor}>
            {moneyText}
          </Text>
        ) : null}
        {jobs > 0 ? <Text color="yellow">{t` · ${jobs} en segundo plano`}</Text> : null}
        {app.yolo ? <Text color="red"> · yolo</Text> : null}
      </Text>
      {hintText() ? (
        <Text wrap="truncate-start" color={hint.color} dimColor={!hint.color} bold={hint.bold}>
          {hintText()}
        </Text>
      ) : null}
    </Box>
  );
}

function Main(props: { app: App; initial: string }) {
  const { app } = props;
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [items, setItems] = useState<Item[]>([{ id: 0, kind: "banner" }]);
  const nextId = useRef(1);
  const [editor, paintEditor] = useState<E.EditorState>(E.EMPTY);
  // Lo que hay de verdad en la caja, aunque todavía no se haya pintado: si llegan varias teclas seguidas, cada una tiene que partir
  // de la anterior, no de lo último que se pintó
  const latestEditor = useRef(editor);
  const setEditor = (next: E.EditorState | ((current: E.EditorState) => E.EditorState)) => {
    latestEditor.current = typeof next === "function" ? next(latestEditor.current) : next;
    paintEditor(latestEditor.current);
  };
  const [busy, setBusy] = useState(false);
  // El comando que está en marcha («/commit»), si es uno de los que tardan
  const [busyWith, setBusyWith] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [todos, setTodos] = useState<Todo[]>(app.agent.session.todos);
  const [progress, setProgress] = useState<(Progress & { since: number; stepSince: number }) | null>(null);
  // La interfaz (/interfaz) y la conversación en pantalla completa: scroll, selección, Ctrl+F y herramientas que se
  // despliegan; en la de criaturas, con el panel de la criatura a la derecha (un clic saca otra)
  const [interfaceId, setInterfaceId] = useState(look.interface.id);
  const [creature, setCreature] = useState(() => makeCreature());
  const layout = creatureLayout(columns, rows);
  // Al pincharla sale otra, que se presenta (salvo si es dorada: entonces lo dice)
  const pokeCreature = () => {
    setCreature((current) => {
      const next = anotherCreature(current);
      return next.rare ? next : { ...next, message: t`¡Hola! Soy ${next.name}` };
    });
  };
  const side = layout
    ? { width: layout.width, render: (height: number) => <CreaturePanel creature={creature} busy={busy} layout={layout} height={height} />, onClick: pokeCreature }
    : null;
  // Un clic en un /comando que sale en la conversación (por ejemplo «/update») lo deja escrito en la caja
  const conversation = useConversation({
    app,
    items,
    columns,
    rows,
    dialog,
    interfaceId,
    side,
    onCommand: (command) => setEditor({ value: `${command} `, cursor: command.length + 1 }),
    onMention: (file) =>
      setEditor((current) => {
        const value = `${current.value}${current.value && !/\s$/.test(current.value) ? " " : ""}@${file} `;
        return { value, cursor: value.length };
      }),
  });
  const [attachments, setAttachments] = useState<string[]>([]);
  const [selectedSuggestion, setSelectedSuggestion] = useState(0);
  // La sugerencia marcada, al día aunque ↓ y Enter lleguen juntos (sin esperar a que se pinte): Enter coge la que se ha marcado
  const latestSuggestion = useRef(0);
  const selectSuggestion = (index: number) => {
    latestSuggestion.current = index;
    setSelectedSuggestion(index);
  };
  const [suggestionsClosed, setSuggestionsClosed] = useState(false);
  const [agentName, setAgentName] = useState(app.agent.agent.name);
  const [, setVersion] = useState(0);
  const live = useRef<Live>({ text: "", reasoning: "", running: new Map(), model: "", shell: null });
  const dirty = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const quitting = useRef(false);
  const startedAt = useRef(Date.now());
  // Para el pie de cada respuesta: modelo que contestó y tokens al empezar
  const answered = useRef("");
  const tokensAtStart = useRef(0);
  const history = useRef<string[]>(loadHistory());
  const historyIndex = useRef<number | null>(null);
  const draft = useRef("");
  const lastCtrlC = useRef(0);
  const dialogRef = useRef<Dialog | null>(null);
  dialogRef.current = dialog;
  // Avisos de la terminal cuando no estás mirando (null si están quitados)
  const notifier = useRef<Notifier | null>(null);

  const refresh = () => setVersion((v) => v + 1);

  const push = (item: NewItem): number => {
    const id = nextId.current++;
    setItems((previous) => [...previous, { ...item, id } as Item]);
    return id;
  };

  const agentColor = () => app.agents.find((item) => item.name === app.agent.agent.name)?.color || "magenta";

  // Pasa el texto en directo al historial fijo de arriba
  const flushText = () => {
    const text = live.current.text;
    if (text.trim() !== "") {
      push({ kind: "assistant", text, color: agentColor() });
    }
    live.current.text = "";
    live.current.reasoning = "";
    dirty.current = true;
  };

  const adapter = useMemo<UiAdapter>(
    () => ({
      info: (text) => push({ kind: "info", text }),
      notice: (text) => push({ kind: "notice", text }),
      error: (text) => push({ kind: "error", text }),
      block: (text) => push({ kind: "block", text }),
      select: <T,>(title: string, list: SelectItem<T>[]) =>
        new Promise<T | null>((resolve) => {
          setDialog({
            kind: "select",
            title,
            items: list as SelectItem<unknown>[],
            resolve: (value) => {
              setDialog(null);
              resolve(value as T | null);
            },
          });
        }),
      checklist: <T,>(title: string, list: () => SelectItem<T>[], toggle: (value: T) => void) =>
        new Promise<void>((resolve) => {
          setDialog({
            kind: "checklist",
            title,
            items: list as () => SelectItem<unknown>[],
            toggle: toggle as (value: unknown) => void,
            resolve: () => {
              setDialog(null);
              resolve();
            },
          });
        }),
      prompt: (title, options) =>
        new Promise<string | null>((resolve) => {
          setDialog({
            kind: "prompt",
            title,
            mask: options?.mask,
            placeholder: options?.placeholder,
            resolve: (value) => {
              setDialog(null);
              resolve(value);
            },
          });
        }),
      setInput: (text) => {
        // Lo que estuvieras escribiendo mientras tanto no se pierde: queda en el historial (↑)
        const typed = latestEditor.current.value;
        if (typed.trim() !== "" && typed !== text) {
          history.current.push(typed);
        }
        historyIndex.current = null;
        setEditor({ value: text, cursor: text.length });
        // Si acaba en «@algo», Enter tiene que enviarlo y no elegir un fichero
        setSuggestionsClosed(true);
      },
      remember: (text) => {
        appendHistory(text);
        history.current.push(text);
      },
      progress: (state) => setProgress((previous) => (state ? { ...state, since: previous?.since ?? Date.now(), stepSince: Date.now() } : null)),
      updated: (version) => push({ kind: "updated", version }),
      tutorial: (card) => push({ kind: "tutorial", ...card }),
      setInterface: (id: string) => {
        const next = INTERFACES.find((item) => item.id === id) || INTERFACES[0];
        setLook(next);
        setInterfaceId(next.id);
        push({ kind: "info", text: t`Interfaz «${t(next.label)}».` });
      },
    }),
    [],
  );

  // Si se interrumpe con un permiso pendiente, se contesta que no para que el agente no se quede esperando
  const cancelDialog = () => {
    const current = dialogRef.current;
    if (!current) {
      return;
    }
    if (current.kind === "permission") {
      current.resolve({ reply: { allow: false } });
    } else if (current.kind === "select") {
      current.resolve(null);
    } else {
      current.resolve(null);
    }
    setDialog(null);
  };

  const quit = async () => {
    // Una vez basta, aunque se pulse o se escriba otra vez mientras se cierra
    if (quitting.current) {
      return;
    }
    quitting.current = true;
    // Lo que había en cola no se lanza: vipcode se está cerrando (y sus herramientas llegarían a ejecutarse)
    app.agent.queue.length = 0;
    controller.current?.abort();
    cancelDialog();
    await app.shutdown();
    exit();
    setTimeout(() => process.exit(0), 100);
  };

  // «Reiniciar ahora» tras /update: se cierra la interfaz y la versión nueva la abre index.ts (este proceso no sale)
  const restart = async () => {
    // Igual que al salir: este proceso sigue vivo esperando a la versión nueva, y lo que hubiera en cola seguiría por detrás
    quitting.current = true;
    app.agent.queue.length = 0;
    controller.current?.abort();
    cancelDialog();
    await app.shutdown();
    exit();
  };

  const sessionTokens = () => app.agent.session.usage.prompt + app.agent.session.usage.completion;

  // Si lo que acaba de pasar completa el paso del tutorial, el siguiente
  const tutorialStep = (card: TutorialCard | null) => {
    if (card) {
      push({ kind: "tutorial", ...card });
    }
  };

  const runAgent = async (input: UserInput, options: RunOptions) => {
    const ranAs = options.agent || app.agent.agent.name;
    setBusy(true);
    startedAt.current = Date.now();
    const started = startedAt.current;
    answered.current = "";
    tokensAtStart.current = sessionTokens();
    live.current.model = "";
    const abort = new AbortController();
    controller.current = abort;
    try {
      await app.runPrompt(input, options, abort.signal);
    } catch (err) {
      if (abort.signal.aborted) {
        push({ kind: "info", text: t("(interrumpido)") });
      } else if (err instanceof NoSlotError) {
        push({ kind: "error", text: err.message });
      } else {
        push({ kind: "error", text: (err as Error).message || String(err) });
      }
    } finally {
      flushText();
      if (answered.current) {
        push({
          kind: "answer",
          slot: answered.current,
          score: app.router.slotFor(answered.current)?.score ?? null,
          ms: Date.now() - startedAt.current,
          tokens: sessionTokens() - tokensAtStart.current,
        });
        // Interfaz de criaturas: con cada respuesta, otra
        if (look.interface.pets) {
          setCreature((current) => anotherCreature(current));
        }
      }
      // Si se acaban las peticiones gratis de hoy, la cuenta gratis que más da (una vez por proveedor)
      const tip = app.lowQuotaTip();
      if (tip) {
        push({ kind: "notice", text: tip });
      }
      tutorialStep(app.tutorialEvent({ kind: "message", text: input.text, agent: ranAs }));
      live.current.running.clear();
      live.current.model = "";
      controller.current = null;
      setBusy(false);
      setAgentName(app.agent.agent.name);
      setTodos([...app.agent.session.todos]);
      refresh();
      // Lo que se escribió al final y no llegó a entregarse se lanza ahora (salvo si vipcode se está cerrando)
      const next = quitting.current ? undefined : app.agent.queue.shift();
      if (next) {
        void runAgent(next, {});
      } else if (!quitting.current) {
        notifier.current?.finished(started);
      }
    }
  };

  // !comando: se ejecuta en la carpeta del proyecto y la salida le llega al agente con el siguiente mensaje
  const runShell = async (command: string) => {
    setBusy(true);
    startedAt.current = Date.now();
    const started = startedAt.current;
    const abort = new AbortController();
    controller.current = abort;
    live.current.shell = { command, output: "" };
    try {
      const result = await app.runShell(
        command,
        (text) => {
          if (live.current.shell) {
            live.current.shell.output = (live.current.shell.output + text).slice(-4000);
            dirty.current = true;
          }
        },
        abort.signal,
      );
      push({ kind: "shell", command, output: result.output, code: result.code });
      tutorialStep(app.tutorialEvent({ kind: "shell", text: command, agent: app.agent.agent.name }));
    } finally {
      live.current.shell = null;
      controller.current = null;
      setBusy(false);
      refresh();
      if (!quitting.current) {
        notifier.current?.finished(started);
      }
    }
  };

  // Un comando que tarda: se ve que está en marcha, Esc lo cancela y lo que escribas mientras espera a que termine
  const runCancellable = async (command: string, text: string) => {
    const abort = new AbortController();
    setBusy(true);
    setBusyWith(command);
    startedAt.current = Date.now();
    controller.current = abort;
    try {
      return await app.handleCommand(text, { ...adapter, signal: abort.signal });
    } finally {
      controller.current = null;
      setBusy(false);
      setBusyWith("");
      const next = quitting.current ? undefined : app.agent.queue.shift();
      if (next) {
        void runAgent(next, {});
      }
    }
  };

  const submit = async (raw: string) => {
    const text = raw.trim();
    if (text === "" && attachments.length === 0) {
      return;
    }
    // Mientras se instala la versión nueva, nada más: que no se mezclen ficheros de las dos versiones
    if (progress) {
      push({ kind: "error", text: t("Espera a que termine la actualización.") });
      return;
    }
    setEditor(E.EMPTY);
    historyIndex.current = null;
    // Al escribir se vuelve abajo del todo (y se quita lo seleccionado)
    conversation.toBottom();
    if (text !== "") {
      appendHistory(text);
      history.current.push(text);
    }

    if (text.startsWith("!")) {
      const command = text.slice(1).trim();
      if (!command) {
        return;
      }
      if (busy) {
        push({ kind: "error", text: t("Espera a que termine (o pulsa Esc) para ejecutar un comando.") });
        return;
      }
      void runShell(command);
      return;
    }

    const images = attachments;
    setAttachments([]);

    if (text.startsWith("/")) {
      const command = canonicalCommand(app, text.split(/\s+/)[0]);
      if (busy && !SAFE_WHILE_BUSY.includes(command)) {
        push({ kind: "error", text: t("Espera a que termine (o pulsa Esc) para usar ese comando.") });
        return;
      }
      push({ kind: "info", text: `❯ ${text}` });
      try {
        const result = CANCELLABLE.includes(command) ? await runCancellable(command, text) : await app.handleCommand(text, adapter);
        setAgentName(app.agent.agent.name);
        setTodos([...app.agent.session.todos]);
        refresh();
        if (result.exit) {
          await quit();
          return;
        }
        if (result.restart) {
          await restart();
          return;
        }
        if (result.loaded) {
          startOver(app.agent.session);
        }
        tutorialStep(app.tutorialEvent({ kind: "command", text, agent: app.agent.agent.name }));
        if (result.run) {
          void runAgent({ ...result.run.input, images }, result.run.options);
        }
      } catch (err) {
        push({ kind: "error", text: (err as Error).message });
      }
      return;
    }

    if (busy) {
      app.agent.queue.push({ text, images });
      push({ kind: "user", text, images: images.length, queued: true, color: agentColor() });
      return;
    }
    push({ kind: "user", text, images: images.length, color: agentColor() });
    void runAgent({ text, images }, {});
  };

  // La primera vez que se van a usar proveedores sin clave, explicamos qué pasa con lo que envías
  const askPrivacy = async () => {
    const choice = await adapter.select!(t`¡Te damos la bienvenida a vipcode!\n${app.privacyNotice()}`, [
      { label: t("Empezar"), description: t("con las IAs gratuitas sin registro"), value: "ok" },
      { label: t("Conectar antes una cuenta gratuita"), description: t("para tener más mensajes y más modelos"), value: "connect" },
      { label: t("Prefiero usar solo mis cuentas"), description: t("y no las IAs sin registro"), value: "off" },
    ]);
    if (!choice) {
      // Con Esc se vuelve a preguntar la próxima vez
      return;
    }
    app.acceptPrivacyNotice();
    if (app.tutorialStep === null) {
      push({ kind: "info", text: t("¿Es tu primera vez con vipcode? Escribe /tutorial: en 5 pasos aprendes lo básico, sin tocar tus ficheros.") });
    }
    if (choice === "connect") {
      await app.connect(adapter, "");
    } else if (choice === "off") {
      app.disableKeyless();
      push({ kind: "info", text: t('Hecho: solo usaré las cuentas que conectes. Si cambias de idea, pon "keyless": true en tu configuración (/config te dice dónde está).') });
      if (app.router.allSlots.length === 0) {
        await app.connect(adapter, "");
      }
    }
    refresh();
  };

  // Otra conversación (/new, o una cargada con /sessions): se limpia la pantalla y se ve solo esa, con la bienvenida arriba
  const startOver = (session: Session) => {
    setItems([{ id: nextId.current++, kind: "banner" }]);
    conversation.toBottom();
    if (session.log.length > 0) {
      replay(session);
    } else {
      push({ kind: "info", text: t("Sesión nueva.") });
    }
  };

  // La conversación de una sesión a la que vuelves, tal como la viste
  const replay = (session: Session) => {
    const entries = session.log;
    if (entries.length === 0) {
      push({ kind: "info", text: t`Sesión «${sessionTitle(session)}» cargada.` });
      return;
    }
    const shown = entries.slice(-REPLAY_MAX);
    push({ kind: "info", text: t`── Conversación anterior: «${sessionTitle(session)}» · ${new Date(session.updated).toLocaleString(dateLocale())} ──` });
    if (entries.length > shown.length) {
      push({ kind: "info", text: t`… ${entries.length - shown.length} pasos antes; la conversación entera está en ${sessionMarkdownPath(session)}` });
    }
    shown.forEach((entry, index) => {
      if (entry.role === "user") {
        push({ kind: "user", text: entry.text, images: entry.images || 0, color: agentColor() });
      } else if (entry.role === "assistant") {
        push({ kind: "assistant", text: entry.text, color: agentColor() });
      } else if (entry.role === "tool" && entry.tool) {
        const event = { id: `historial-${index}`, name: entry.tool.name, summary: entry.tool.summary, depth: 0, agent: "" };
        push({ kind: "tool", event: { ...event, output: entry.text, display: entry.tool.display, stats: entry.tool.stats, isError: entry.tool.isError }, ms: 0 });
      } else {
        push({ kind: "info", text: entry.text });
      }
    });
    push({ kind: "info", text: t("── Sigues desde aquí (/new empieza otra conversación) ──") });
  };

  // Paleta de comandos (Ctrl+P): todos los comandos, skills y agentes con su descripción
  const openPalette = async () => {
    const commands = app.commandSuggestions();
    const choice = await adapter.select!(
      t("Comandos y skills"),
      commands.map((command) => ({ label: `/${command.name}`, description: command.description, value: command })),
    );
    if (!choice) {
      return;
    }
    if (choice.needsArgs) {
      const value = `/${choice.name} `;
      setEditor({ value, cursor: value.length });
      return;
    }
    void submit(`/${choice.name}`);
  };

  // Los avisos: la terminal dice cuándo tiene el foco y lo que llega cuenta como que estás delante
  useEffect(() => {
    const current = createNotifier(app.config);
    if (!current) {
      return;
    }
    notifier.current = current;
    const stop = watchTerminal(current);
    return () => {
      notifier.current = null;
      stop();
    };
  }, []);

  // Conectamos el agente con la pantalla
  useEffect(() => {
    app.agent.events = {
      onText: (chunk, depth) => {
        if (depth > 0) {
          return;
        }
        live.current.text += chunk;
        live.current.reasoning = "";
        dirty.current = true;
      },
      onReasoning: (chunk, depth) => {
        if (depth > 0 || !app.config.showReasoning) {
          return;
        }
        live.current.reasoning = (live.current.reasoning + chunk).slice(-600);
        dirty.current = true;
      },
      onTextEnd: (depth) => {
        if (depth === 0) {
          flushText();
        }
      },
      onToolStart: (event) => {
        flushText();
        live.current.running.set(`${event.depth}:${event.id}`, { event, progress: "", since: Date.now() });
        dirty.current = true;
      },
      onToolProgress: (event, text) => {
        const entry = live.current.running.get(`${event.depth}:${event.id}`);
        if (entry) {
          entry.progress = (entry.progress + text).slice(-2000);
          dirty.current = true;
        }
      },
      onToolEnd: (event) => {
        const key = `${event.depth}:${event.id}`;
        const since = live.current.running.get(key)?.since || Date.now();
        live.current.running.delete(key);
        push({ kind: "tool", event, ms: Date.now() - since });
        dirty.current = true;
      },
      onModel: (slot, depth) => {
        if (depth === 0) {
          live.current.model = slot;
          dirty.current = true;
        }
      },
      onAnswer: (slot) => {
        answered.current = slot;
        dirty.current = true;
      },
      onNotice: (message) => {
        flushText();
        const text = message.trim();
        // El router avisa cuando cambia de modelo: no es un problema, solo información
        const next = afterText(text, "usando {0}");
        if (next !== null) {
          push({ kind: "info", text: t`↻ sigue con ${next}` });
          return;
        }
        push({ kind: "notice", text });
      },
      onInfo: (message) => {
        if (message.trim().startsWith("↳")) {
          return;
        }
        push({ kind: "info", text: message });
      },
      onTodos: (list) => setTodos([...list]),
      onStep: () => refresh(),
    };
    // Algo del agente en segundo plano ha terminado: al historial, sin cortar lo que está escribiendo (y la barra de abajo
    // deja de contarlo)
    app.jobNotice = (text, failed) => push({ kind: failed ? "notice" : "info", text });
    app.promptPermission = (request: PermissionRequest, agent) =>
      new Promise<PermissionReply>((resolve) => {
        // Un comando que no cabe en el diálogo se escribe entero en el historial antes de preguntar: lo que apruebas
        // tienes que poder leerlo todo, y 30 líneas inofensivas podrían esconder una maliciosa al final
        if (request.kind === "bash" && request.preview.split("\n").length > permissionRoom(process.stdout.rows || 24)) {
          push({ kind: "block", text: `${pc.yellow(t("Comando entero que pide ejecutar:"))}\n${colorPreview(request.preview)}` });
        }
        // Si no estás mirando, la terminal te avisa de que vipcode te espera
        const stopNotice = notifier.current?.waiting();
        setDialog({
          kind: "permission",
          id: ++permissionSeq,
          request,
          agent: agent.name === "programar" ? agent.name : agentLabel(agent),
          resolve: (choice) => {
            stopNotice?.();
            if (choice.grant === "kind") {
              app.grants.allowKind(request.kind);
            } else if (choice.grant === "pattern" && choice.pattern) {
              app.grants.allowPattern("bash", choice.pattern, request.workdir);
            }
            setDialog(null);
            resolve(choice.reply);
          },
        });
      });

    const timer = setInterval(() => {
      if (dirty.current) {
        dirty.current = false;
        refresh();
      }
    }, 60);

    // Tareas de arranque en segundo plano
    let starting: Promise<void> = Promise.resolve();
    for (const notice of configNotices) {
      push({ kind: "notice", text: notice });
    }
    if (app.agent.session.log.length > 0) {
      replay(app.agent.session);
    }
    if (app.router.allSlots.length > 0 && app.router.slots.length === 0) {
      push({ kind: "notice", text: t("Ninguno de tus favoritos se puede usar ahora mismo. Cámbialos con /favoritos, o escribe /favoritos off para usar los demás modelos en esta sesión.") });
    }
    if (app.router.allSlots.length === 0) {
      push({
        kind: "notice",
        text: t("Para empezar, conecta una IA gratuita: elige una de la lista y sigue los pasos (puedes repetirlo cuando quieras con /connect)."),
      });
      // Un error al conectar (por ejemplo, si no se puede guardar la clave) se enseña: sin el catch cerraría vipcode
      void app
        .connect(adapter, "")
        .catch((err) => push({ kind: "error", text: (err as Error).message }))
        .then(refresh);
    } else if (app.needsPrivacyNotice()) {
      starting = askPrivacy().catch((err) => {
        push({ kind: "error", text: (err as Error).message });
      });
    } else if (app.onlyAnonymous()) {
      push({ kind: "info", text: app.anonymousNotice() });
    }
    void app.startMcp(refresh).then(() => {
      for (const server of app.mcp?.status() || []) {
        if (server.state === "error") {
          push({ kind: "notice", text: t`MCP ${server.name}: ${server.error}` });
        }
      }
      refresh();
    });
    // En Windows sin Git para Windows, el consejo de instalarlo (una vez al día)
    const gitNotice = app.gitNotice();
    if (gitNotice) {
      push({ kind: "notice", text: gitNotice });
    }
    // La primera vez que abres una versión nueva, lo que trae, desde su título (con la bienvenida o el aviso de otra
    // versión debajo, en una ventana normal solo se vería el final)
    const news = app.takeNews();
    if (news) {
      conversation.reveal(push({ kind: "news", ...news }));
    }
    // «vipcode tutorial»: el primer paso
    if (app.tutorialStep !== null) {
      push({ kind: "tutorial", ...tutorialCard(app.tutorialStep) });
    }
    // Mira en npm y GitHub si hay una versión nueva de vipcode (como mucho una vez por hora). Al abrirlo la anuncia
    // con el recuadro; si sale con vipcode abierto, en la barra de abajo
    let updates: ReturnType<typeof setInterval> | undefined;
    if (app.config.checkUpdates !== false) {
      void checkForUpdate().then((update) => {
        if (update) {
          app.newVersion = update.version;
          app.newVersionSecurity = update.security;
          push({ kind: "update", version: update.version, security: update.security });
        }
      });
      updates = setInterval(() => {
        void checkForUpdate().then((update) => {
          if (update && !app.updateInstalled && update.version !== app.newVersion) {
            app.newVersion = update.version;
            app.newVersionSecurity = update.security;
            refresh();
          }
        });
      }, CHECK_MS / 6);
    }
    // Una vez al día, las listas de modelos del catálogo que ya no existen y de los que fallan (las publica la vigilancia
    // diaria de vipcode): si cambian, se los salta o los deja detrás desde ya
    if (app.config.remoteCatalog !== false) {
      void refreshRemoteCatalog(app.config)
        .then((changed) => {
          if (changed) {
            app.reloadProviders();
            refresh();
          }
        })
        .catch(() => {});
    }
    if (app.config.autoUpdateModels && discoveryIsStale()) {
      void app
        .refreshModels()
        .then((summary) => {
          const added = summary.updated.reduce((total, entry) => total + entry.added.length, 0);
          if (added > 0) {
            push({ kind: "info", text: t`He encontrado ${added} modelos gratis nuevos (/models para verlos).` });
          }
          refresh();
        })
        .catch(() => {});
    }
    void app.snapshots.cleanup().catch(() => {});
    // El mensaje con el que se abrió (vipcode "tarea") espera a que contestes el aviso de privacidad
    void starting.then(() => {
      if (props.initial.trim() !== "") {
        void submit(props.initial);
      }
    });
    return () => {
      clearInterval(timer);
      clearInterval(updates);
    };
  }, []);

  // La lista de ficheros para @ se recorre en segundo plano: cuando llegan más, se vuelven a calcular las sugerencias
  const [fileListVersion, setFileListVersion] = useState(0);
  useEffect(() => onFileListChange(() => setFileListVersion((version) => version + 1)), []);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (dialog || suggestionsClosed) {
      return [];
    }
    const before = editor.value.slice(0, editor.cursor);
    if (editor.value.startsWith("/") && !before.includes(" ") && !editor.value.includes("\n")) {
      const typed = before.slice(1).toLowerCase();
      return app
        .commandSuggestions()
        .filter((command) => command.name.startsWith(typed))
        .slice(0, 8)
        .map((command) => ({
          label: `/${command.name}`,
          description: command.description,
          apply: () => {
            const value = `/${command.name} `;
            return { value, cursor: value.length };
          },
          submit: !command.needsArgs,
        }));
    }
    const mention = E.mentionAtCursor(editor);
    if (mention) {
      return suggestFiles(app.root, mention.text).map((file) => ({
        label: `@${file}`,
        apply: (state: E.EditorState) => E.replaceRange(state, mention.start, state.cursor, `@${file}${file.endsWith("/") ? "" : " "}`),
        submit: false,
      }));
    }
    return [];
  }, [editor, dialog, suggestionsClosed, fileListVersion]);
  const suggestionsVisible = suggestions.length > 0;
  const selected = Math.min(selectedSuggestion, Math.max(0, suggestions.length - 1));

  const update = (state: E.EditorState) => {
    setEditor(state);
    setSuggestionsClosed(false);
    selectSuggestion(0);
  };

  const accept = (andSubmit: boolean) => {
    const suggestion = suggestions[Math.min(latestSuggestion.current, Math.max(0, suggestions.length - 1))];
    if (!suggestion) {
      return;
    }
    const next = suggestion.apply(editor);
    if (andSubmit && suggestion.submit) {
      void submit(next.value);
      return;
    }
    update(next);
    if (!suggestion.label.endsWith("/")) {
      setSuggestionsClosed(true);
    }
  };

  const attachImage = (dataUrl: string, label: string) => {
    setAttachments((previous) => [...previous, dataUrl]);
    push({ kind: "info", text: t`Imagen adjuntada: ${label}` });
  };

  useInput((input, key) => {
    const editor = latestEditor.current;
    // AvPág/RePág y Ctrl+Inicio/Ctrl+Fin mueven la conversación (lo hace el useInput de arriba)
    if (key.pageUp || key.pageDown || (key.ctrl && (key.home || key.end))) {
      return;
    }
    // Ctrl+F: buscar en la conversación (mientras, el teclado es de la búsqueda)
    if (conversation.searching.current) {
      return;
    }
    if (key.ctrl && input === "f" && !dialogRef.current) {
      conversation.openSearch();
      return;
    }
    // Ctrl+C funciona siempre: interrumpe, cierra el diálogo, borra lo escrito o sale
    if (key.ctrl && input === "c") {
      // Dos veces seguidas sale, aunque esté esperando a una herramienta
      if (Date.now() - lastCtrlC.current < 1500) {
        void quit();
        return;
      }
      if (busy && controller.current) {
        lastCtrlC.current = Date.now();
        controller.current.abort();
        cancelDialog();
        push({ kind: "info", text: t("(pulsa Ctrl+C otra vez para salir)") });
        return;
      }
      if (dialogRef.current) {
        cancelDialog();
        return;
      }
      if (editor.value !== "") {
        update(E.EMPTY);
        return;
      }
      lastCtrlC.current = Date.now();
      push({ kind: "info", text: t("(pulsa Ctrl+C otra vez para salir)") });
      return;
    }
    if (dialogRef.current) {
      // Los diálogos tienen su propio teclado; Esc en el de permisos ya contesta que no
      return;
    }
    if (key.escape) {
      if (suggestionsVisible) {
        setSuggestionsClosed(true);
      } else if (busy && controller.current) {
        controller.current.abort();
      }
      return;
    }
    // Algunas terminales mandan \n en vez de \r al pulsar Enter
    if (key.return || input === "\n") {
      if (key.meta || key.shift) {
        update(E.insert(editor, "\n"));
        return;
      }
      if (suggestionsVisible) {
        accept(true);
        return;
      }
      if (editor.value.endsWith("\\") && editor.cursor === editor.value.length) {
        update({ value: `${editor.value.slice(0, -1)}\n`, cursor: editor.value.length });
        return;
      }
      void submit(editor.value);
      return;
    }
    if (key.tab) {
      if (suggestionsVisible) {
        accept(false);
        return;
      }
      if (!busy) {
        const next = app.cycleAgent(key.shift ? -1 : 1);
        setAgentName(next.name);
      }
      return;
    }
    if (key.upArrow) {
      if (suggestionsVisible) {
        selectSuggestion(Math.max(0, Math.min(latestSuggestion.current, suggestions.length - 1) - 1));
        return;
      }
      const moved = E.moveVertical(editor, -1);
      if (moved) {
        setEditor(moved);
        return;
      }
      const list = history.current;
      if (list.length === 0) {
        return;
      }
      if (historyIndex.current === null) {
        draft.current = editor.value;
        historyIndex.current = list.length;
      }
      if (historyIndex.current > 0) {
        historyIndex.current--;
        const value = list[historyIndex.current];
        setEditor({ value, cursor: value.length });
        setSuggestionsClosed(true);
      }
      return;
    }
    if (key.downArrow) {
      if (suggestionsVisible) {
        selectSuggestion(Math.min(suggestions.length - 1, latestSuggestion.current + 1));
        return;
      }
      const moved = E.moveVertical(editor, 1);
      if (moved) {
        setEditor(moved);
        return;
      }
      if (historyIndex.current === null) {
        return;
      }
      historyIndex.current++;
      if (historyIndex.current >= history.current.length) {
        historyIndex.current = null;
        setEditor({ value: draft.current, cursor: draft.current.length });
      } else {
        const value = history.current[historyIndex.current];
        setEditor({ value, cursor: value.length });
      }
      setSuggestionsClosed(true);
      return;
    }
    if (key.leftArrow) {
      setEditor(E.moveLeft(editor, key.meta || key.ctrl));
      return;
    }
    if (key.rightArrow) {
      setEditor(E.moveRight(editor, key.meta || key.ctrl));
      return;
    }
    if ((key.home && !key.ctrl) || (key.ctrl && input === "a")) {
      setEditor(E.lineStart(editor));
      return;
    }
    if ((key.end && !key.ctrl) || (key.ctrl && input === "e")) {
      setEditor(E.lineEnd(editor));
      return;
    }
    if (key.backspace) {
      update(key.meta ? E.deleteWordBack(editor) : E.backspace(editor));
      return;
    }
    if (key.delete) {
      update(E.deleteForward(editor));
      return;
    }
    if (key.ctrl) {
      if (input === "u") {
        update(E.deleteToLineStart(editor));
      } else if (input === "k") {
        update(E.deleteToLineEnd(editor));
      } else if (input === "w") {
        update(E.deleteWordBack(editor));
      } else if (input === "j") {
        update(E.insert(editor, "\n"));
      } else if (input === "p") {
        void openPalette();
      } else if (input === "d") {
        if (editor.value === "") {
          void quit();
        } else {
          update(E.deleteForward(editor));
        }
      } else if (input === "v") {
        void readClipboardImage().then((image) => {
          if (image) {
            attachImage(image, "portapapeles");
          } else {
            push({ kind: "info", text: t("No hay ninguna imagen en el portapapeles (para texto usa Cmd+V).") });
          }
        });
      }
      return;
    }
    if (key.meta) {
      if (input === "b") {
        setEditor(E.moveLeft(editor, true));
      } else if (input === "f") {
        setEditor(E.moveRight(editor, true));
      }
      return;
    }
    if (input) {
      // Algunas terminales mandan "texto + Enter" de golpe: el Enter final envía, no es un salto de línea
      if (input.length > 1 && /[\r\n]$/.test(input) && !/[\r\n]/.test(input.slice(0, -1))) {
        void submit(E.insert(editor, input.slice(0, -1)).value);
        return;
      }
      // Una tecla de borrar mantenida puede llegar como varias de golpe, y un borrado no es una letra
      if (/[\x7f\b]/.test(input)) {
        update(applyTyped(editor, input.replace(/\r\n?/g, "\n"), E.backspace, E.insert));
        return;
      }
      update(E.insert(editor, input.replace(/\r\n?/g, "\n")));
    }
  });

  usePaste(
    (text) => {
      // Arrastrar una imagen a la terminal pega su ruta: la adjuntamos como imagen
      const candidate = text.trim().replace(/^['"]|['"]$/g, "").replace(/\\ /g, " ");
      if (isImagePath(candidate)) {
        const file = path.resolve(app.root, candidate);
        if (fs.existsSync(file)) {
          try {
            attachImage(toDataUrl(file), path.basename(file));
          } catch (err) {
            push({ kind: "error", text: (err as Error).message });
          }
          return;
        }
      }
      update(E.insert(latestEditor.current, text.replace(/\r\n?/g, "\n")));
    },
    { isActive: !dialog && conversation.searchBar === null },
  );

  const agent = app.agents.find((item) => item.name === agentName);
  const color = agent?.color || "magenta";
  // La zona en directo no puede pasar del alto de la pantalla (Ink no sabe borrar lo que se ha ido hacia arriba)
  const liveRoom = Math.max(4, rows - 14);
  // Partida al mismo ancho que tendrá en la conversación (menos el «● » y la columna del cursor «▍»), para que no se
  // mueva al terminar
  const liveText = live.current.text ? lastLines(renderMarkdown(live.current.text, Math.max(20, columns - 3)), liveRoom) : "";
  const running = [...live.current.running.values()];
  const shell = live.current.shell;

  let dialogView: React.ReactNode = null;
  if (dialog?.kind === "permission") {
    const lines = dialog.request.preview.split("\n");
    const room = permissionRoom(rows);
    let request = dialog.request;
    if (lines.length > room) {
      const where = dialog.request.kind === "bash" ? t(": el comando entero está justo encima, léelo antes de aprobarlo") : "";
      request = { ...request, preview: t`${lines.slice(0, room).join("\n")}\n… ${lines.length - room} líneas más${where}` };
    }
    dialogView = <PermissionDialog key={`permission-${dialog.id}`} request={request} agent={dialog.agent} onDone={dialog.resolve} />;
  } else if (dialog?.kind === "select") {
    dialogView = <SelectDialog key="select" title={dialog.title} items={dialog.items} onDone={dialog.resolve} />;
  } else if (dialog?.kind === "checklist") {
    dialogView = <ChecklistDialog key="checklist" title={dialog.title} items={dialog.items} onToggle={dialog.toggle} onDone={dialog.resolve} />;
  } else if (dialog?.kind === "prompt") {
    dialogView = <PromptDialog key="prompt" title={dialog.title} mask={dialog.mask} placeholder={dialog.placeholder} onDone={dialog.resolve} />;
  }

  let placeholder = t("Escribe tu mensaje… (@ ficheros · / comandos · ! terminal · Ctrl+P paleta)");
  if (busy) {
    placeholder = t("Escribe para añadir instrucciones mientras trabaja…");
  }

  // Lo de abajo: lo que está pasando ahora, la caja de escribir (o el diálogo) y la barra
  const bottom = (
    <Box flexDirection="column" flexShrink={0}>
      {live.current.reasoning ? (
        <Text dimColor italic wrap="truncate-end">
          💭 {lastLines(stripControl(live.current.reasoning).replace(/\s+/g, " "), 1).slice(-Math.max(20, columns - 6))}
        </Text>
      ) : null}
      {liveText ? (
        <Box marginTop={look.gap}>
          <Bullet color={color} />
          <Box flexDirection="column" flexGrow={1}>
            <Text>
              {liveText}
              <Text color={color}>▍</Text>
            </Text>
          </Box>
        </Box>
      ) : null}
      {running.map(({ event, progress, since }) => (
        <Box key={`${event.depth}:${event.id}`} flexDirection="column" marginLeft={event.depth > 0 ? 4 : 0}>
          <Text wrap="truncate-end">
            <Spinner /> <ToolHeader name={event.name} summary={oneLine(event.summary)} /> <Elapsed since={since} hideUnderMs={2000} />
          </Text>
          {progress ? (
            <Text dimColor wrap="truncate-end">
              {"    "}
              {lastLines(stripControl(progress), 1).slice(0, Math.max(20, columns - 8))}
            </Text>
          ) : null}
        </Box>
      ))}
      {shell ? (
        <Box flexDirection="column" marginTop={look.gap}>
          <Text>
            <Spinner color="yellow" /> <Text bold>{showControl(shell.command)}</Text> <Elapsed since={startedAt.current} hideUnderMs={1000} />
          </Text>
          {shell.output ? <Text dimColor>{lastLines(stripControl(shell.output), Math.min(8, liveRoom)).replace(/^/gm, "  ")}</Text> : null}
        </Box>
      ) : null}
      <TodoPanel todos={todos} />
      {progress ? <ProgressBar progress={progress} width={columns} /> : null}
      {busyWith && !dialog ? (
        <Box marginTop={look.gap}>
          <Text wrap="truncate-end">
            <Spinner /> <Text dimColor>{t`${busyWith} en marcha (Esc lo cancela)…`} </Text>
            <Elapsed since={startedAt.current} hideUnderMs={1000} />
          </Text>
        </Box>
      ) : null}
      {busy && !busyWith && !shell && running.length === 0 && !liveText && !answered.current ? (
        <Box marginTop={look.gap}>
          <Text wrap="truncate-end">
            <Spinner /> <Text dimColor>{live.current.model ? t`Pensando con ${live.current.model}…` : t("Pensando…")} </Text>
            <Elapsed since={startedAt.current} hideUnderMs={1000} />
          </Text>
        </Box>
      ) : null}
      {dialogView ||
        conversation.searchBar || (
        <InputBox
          editor={editor}
          color={color}
          placeholder={placeholder}
          attachments={attachments.length}
          maxLines={Math.max(3, Math.floor(rows / 2) - 4)}
          width={columns}
        />
      )}
      {suggestionsVisible && !dialog ? (
        <Box flexDirection="column" paddingX={2}>
          {suggestions.map((suggestion, index) => (
            <Text key={`${index}-${suggestion.label}`} color={index === selected ? "cyan" : undefined} wrap="truncate-end">
              {index === selected ? "❯ " : "  "}
              {suggestion.label}
              {suggestion.description ? <Text dimColor> {suggestion.description}</Text> : null}
            </Text>
          ))}
        </Box>
      ) : null}
      <StatusBar app={app} agentName={agentName} busy={busy} model={busy ? live.current.model : ""} width={columns} flash={conversation.flash} />
    </Box>
  );

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      {conversation.viewport}
      {bottom}
    </Box>
  );
}

export async function startTui(app: App, options: { initial?: string } = {}) {
  // La interfaz elegida con /interfaz (o en tu configuración); todas ocupan la pantalla completa
  setLook(interfaceFor(app.config));
  const instance = render(<Main app={app} initial={options.initial || ""} />, {
    exitOnCtrlC: false,
    kittyKeyboard: { mode: "auto" },
    alternateScreen: true,
  });
  await instance.waitUntilExit();
  // Lo gastado en los modelos de pago, si se ha usado alguno (la pantalla completa no deja nada en la terminal)
  const spend = app.spendSummary();
  if (spend && !app.relaunch) {
    console.log(pc.dim(spend));
  }
  // La pantalla completa no deja la conversación en la terminal: se recuerda cómo seguir con ella
  if (!app.relaunch && !app.installedVersion && app.agent.session.messages.length > 0) {
    console.log(pc.dim(t("Conversación guardada: «vipcode -c» sigue con ella.")));
  }
  // Tras /update sigue abierta la versión de antes: se recuerda cómo abrir la nueva (salvo si ya se va a reiniciar)
  if (app.installedVersion && !app.relaunch) {
    console.log(pc.green(t`✓ Abre vipcode otra vez para usar la versión ${stripControl(app.installedVersion)} (vipcode -c sigue con esta conversación).`));
  }
}
