// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import path from "node:path";
import pc from "picocolors";
import { agentLabel, findAgent } from "./agents.js";
import type { App } from "./app.js";
import { commit } from "./app-commit.js";
import { connect, providersTable } from "./app-connect.js";
import { chooseLanguage } from "./app-language.js";
import { favoritesCommand, modelsCommand } from "./app-models.js";
import type { CommandResult, UiAdapter } from "./app-types.js";
import { usageCommand } from "./app-usage.js";
import { removeAuth } from "./auth.js";
import { type BackgroundJob, allJobs, jobAgo, jobState, runningJobs, stopJob } from "./background.js";
import { BUILTIN_COMMANDS, type BuiltinCommand, canonicalName, commandName } from "./builtin-commands.js";
import { cleanForClipboard, copyToClipboard, lastCodeBlock } from "./clipboard.js";
import { type CommandDefinition, expandCommand } from "./commands.js";
import { CONFIG_PATH, setGlobalConfigValue } from "./config.js";
import { bugReportUrl, doctorReport } from "./doctor.js";
import { describeHooks, hookCount } from "./hooks.js";
import { dateLocale, locale, t } from "./i18n.js";
import { INTERFACES, interfaceFor } from "./interfaces.js";
import { limitsReport } from "./limits.js";
import { isRemoteSession, openBrowser } from "./login.js";
import { errorText } from "./mcp.js";
import { legalNotice } from "./meta.js";
import { AUTH_PATH, HOME_DIR, STATE_PATH } from "./paths.js";
import { runReview } from "./review.js";
import { sandboxStatus } from "./sandbox.js";
import { showControl, showLine } from "./sanitize.js";
import { deleteSession, listSessions, saveExport, saveSession, sessionMarkdownPath, sessionTitle, statsReport } from "./session.js";
import { skillContent } from "./skills.js";
import { formatTodos } from "./tools.js";
import { isProjectFile } from "./trust.js";
import { isTutorialDir, tutorialCard } from "./tutorial.js";
import { updateVipcode } from "./update.js";

// Los comandos con / de la interfaz: qué hace cada uno, la ayuda y el autocompletado

// Colorea la salida de git diff
export function colorGitDiff(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---")) {
        return pc.bold(line);
      }
      if (line.startsWith("+")) {
        return pc.green(line);
      }
      if (line.startsWith("-")) {
        return pc.red(line);
      }
      if (line.startsWith("@@")) {
        return pc.cyan(line);
      }
      if (line.startsWith("diff --git")) {
        return pc.bold(pc.yellow(line));
      }
      return line;
    })
    .join("\n");
}

// /bug: GitHub con el informe de /doctor ya puesto; la persona cuenta qué ha pasado y lo envía ella
export async function reportBug(app: App, ui: UiAdapter, description: string) {
  ui.info(t("Preparando el informe…"));
  // Primero las cuentas de esta conversación (si no cabe todo se recorta por el final): solo números, sin lo que se ha dicho
  const url = bugReportUrl([...statsReport(app.agent.session.stats), await doctorReport(app)].join("\n"), description);
  // Por SSH, o en Linux sin escritorio, el navegador de esta máquina no es el tuyo: el enlace, al portapapeles (salvo si
  // has dicho con VIPCODE_BROWSER cómo abrirlo)
  const local = Boolean(process.env.VIPCODE_BROWSER) || (!isRemoteSession() && (process.platform !== "linux" || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)));
  if (local) {
    openBrowser(url);
    ui.info(t("He abierto GitHub en tu navegador con el informe ya puesto. Cuenta qué ha pasado y pulsa «Submit new issue»: no se envía nada hasta entonces. El informe no lleva tus claves, pero revísalo por si hay algo que no quieras compartir."));
  } else if ((await copyToClipboard(url)) === "portapapeles") {
    ui.info(t("He copiado al portapapeles el enlace para avisar del fallo en GitHub: pégalo en tu navegador, cuenta qué ha pasado y pulsa «Submit new issue»."));
  } else {
    ui.info(t`Abre este enlace en tu navegador para avisar del fallo (no se envía nada hasta que pulses «Submit new issue»):\n${url}`);
  }
}

// Un /review tuyo (en ~/.vipcode/commands, el proyecto o la configuración) manda sobre el de vipcode
function ownReview(app: App): CommandDefinition | undefined {
  return app.commands.find((command) => command.name === "review");
}

// Si hay un comando, una skill o un agente tuyo con ese nombre: los nombres en inglés de vipcode no los tapan
function isOwn(app: App, name: string): boolean {
  return app.commands.some((item) => item.name === name) || app.skills.some((item) => item.name === name && item.userInvocable) || app.agents.some((item) => item.name === name);
}

export function shownName(app: App, command: BuiltinCommand): string {
  return commandName(command, (name) => isOwn(app, name));
}

// «/processes» → «/procesos»: por dentro, un comando se llama siempre como en español
export function canonicalCommand(app: App, command: string): string {
  return command.startsWith("/") ? `/${canonicalName(command.slice(1), (name) => isOwn(app, name))}` : command;
}

// «mouse»: en la interfaz de pantalla completa el ratón lo maneja vipcode (con --plain, la terminal)
export function helpText(app: App, mouse: boolean): string {
  const title = (text: string) => pc.bold(pc.magenta(text));
  const row = (name: string, description: string) => `  ${pc.cyan(name.padEnd(24))} ${description}`;
  const lines = [title(t("Comandos"))];
  for (const command of BUILTIN_COMMANDS.filter((item) => item.name !== "review" || !ownReview(app))) {
    lines.push(row(`/${shownName(app, command)}${command.args ? ` ${t(command.args)}` : ""}`, t(command.description)));
  }
  if (app.commands.length > 0) {
    lines.push("", `${title(t("Comandos con plantilla"))}${pc.dim(t(" (los tuyos en ~/.vipcode/commands o .vipcode/commands)"))}`);
    for (const command of app.commands) {
      lines.push(row(`/${command.name}`, t(command.description)));
    }
  }
  const invocable = app.skills.filter((skill) => skill.userInvocable);
  if (invocable.length > 0) {
    lines.push("", `${title(t("Skills"))}${pc.dim(t(" (el agente las carga solo cuando encajan; también puedes usarlas con /nombre)"))}`);
    for (const skill of invocable) {
      lines.push(row(`/${skill.name}`, skill.description.length > 100 ? `${skill.description.slice(0, 99)}…` : skill.description));
    }
  }
  lines.push(
    "",
    title(t("Atajos")),
    row(t("Enter"), t("envía · Alt+Enter, Ctrl+J o \\ al final: línea nueva")),
    row(t("Tab · Shift+Tab"), t("cambia de agente (programar, planear y los tuyos)")),
    row(t("Ctrl+P"), t("paleta con todos los comandos y skills")),
    row("↑ ↓", t("historial de lo que has escrito")),
    row(t("@ruta"), t("adjunta un fichero, una carpeta o una imagen · Ctrl+V pega una imagen")),
    row(t("!comando"), t("lo ejecuta en la terminal; la salida le llega al agente con tu siguiente mensaje")),
    row(t("Esc"), t("interrumpe al agente (mientras trabaja puedes seguir escribiendo)")),
    row(t("Ctrl+C"), t("interrumpe o borra lo escrito; dos veces seguidas sale")),
  );
  // Con la pantalla completa, el ratón lo maneja vipcode: la rueda mueve la conversación y arrastrar copia
  if (mouse) {
    lines.push(
      row(t("Rueda · AvPág · RePág"), t("sube y baja por la conversación (al escribir vuelves abajo); también la barra de la derecha")),
      row(t("Ctrl+Inicio · Ctrl+Fin"), t("al principio o al final de la conversación")),
      row(t("Ctrl+F"), t("busca en la conversación (Enter o ↑ la anterior, ↓ la siguiente, Esc cierra)")),
      row(t("Copiar"), t("arrastra con el ratón y se copia al soltar; doble clic, una palabra; triple, la línea · /copiar")),
      row(t("Clic en una herramienta"), t("despliega su salida entera (otro clic la pliega)")),
      row(t("Clic en una ruta"), t("añade ese fichero a la caja como @ruta")),
      row(t("Clic en un enlace"), t("lo abre en el navegador; en un /comando, lo escribe en la caja")),
      row(t("Clic en «y más» · «↓ N líneas»"), t("despliega las novedades enteras · baja al final de la conversación")),
    );
  } else {
    lines.push(row(t("Copiar"), t("selecciona con el ratón y Cmd+C (Mac), Ctrl+Shift+C (Linux) o Ctrl+C (Windows Terminal) · /copiar")));
  }
  lines.push("", pc.dim(legalNotice()));
  return lines.join("\n");
}

// Comandos que empiezan por /
export async function handleCommand(app: App, text: string, ui: UiAdapter): Promise<CommandResult> {
  const [typed, ...rest] = text.trim().split(/\s+/);
  const command = canonicalCommand(app, typed);
  const arg = rest.join(" ");
  const name = command.slice(1);

  switch (command) {
    case "/exit":
    case "/quit":
      return { exit: true };
    case "/help":
      ui.block(helpText(app, Boolean(ui.setInterface)));
      return {};
    case "/models":
      return modelsCommand(app, arg, ui);
    case "/model": {
      if (arg === "" || arg === "auto") {
        app.router.pinned = null;
        ui.info(t("Rotación automática."));
      } else if (app.router.slots.some((slot) => slot.key === arg)) {
        app.router.pinned = arg;
        app.router.forgive(arg);
        ui.info(t`Preferido: ${arg}`);
      } else if (app.router.slotFor(arg)) {
        ui.error(t`${arg} no está en tus favoritos. Añádelo con /favoritos añadir ${arg}, o escribe /favoritos off para usar todos.`);
      } else {
        ui.error(t`No existe ${arg}. Mira /models`);
      }
      return {};
    }
    case "/favoritos":
    case "/favorites":
      await favoritesCommand(app, rest, ui);
      return {};
    case "/connect": {
      const [providerName, key] = rest;
      await connect(app, ui, providerName || "", key);
      return {};
    }
    case "/disconnect": {
      if (!arg) {
        ui.error(t("Uso: /disconnect <proveedor>"));
      } else if (removeAuth(arg)) {
        app.reloadProviders();
        ui.info(t`Clave de ${arg} borrada.`);
      } else {
        ui.error(t`No había ninguna clave guardada para ${arg} (las variables de entorno no se pueden borrar desde aquí).`);
      }
      return {};
    }
    case "/providers":
      ui.block(providersTable(app));
      return {};
    case "/agents": {
      const list = app.agents.map((agent) => ({
        label: `${agentLabel(agent)}${agent.name === app.agent.agent.name ? t(" (actual)") : ""}`,
        description: `${agent.mode === "subagent" ? t("subagente · ") : ""}${t(agent.description)}`,
        value: agent.name,
      }));
      if (ui.select) {
        const choice = await ui.select(t("Agentes (Enter cambia al elegido)"), list);
        if (choice) {
          return app.handleCommand(`/agent ${choice}`, ui);
        }
        return {};
      }
      ui.block(list.map((item) => `  ${item.label.padEnd(20)} ${item.description}`).join("\n"));
      return {};
    }
    case "/agent": {
      const found = findAgent(app.agents, arg);
      if (!found) {
        ui.error(t`No existe el agente «${arg}». Mira /agents`);
      } else if (found.mode === "subagent") {
        ui.error(t`«${arg}» es un subagente: lo usa el agente principal con la herramienta task.`);
      } else {
        app.agent.setAgent(found.name);
        ui.info(t`Agente ${agentLabel(found)}: ${t(found.description)}`);
      }
      return {};
    }
    case "/undo": {
      if (app.agent.running) {
        ui.error(t("Espera a que termine (o interrúmpelo con Esc) antes de deshacer."));
        return {};
      }
      try {
        const result = await app.agent.undo();
        if (!result) {
          ui.info(t("No hay nada que deshacer."));
          return {};
        }
        if (result.files.length > 0) {
          ui.info(t`Ficheros restaurados: ${result.files.join(", ")}`);
        } else if (result.kept.length === 0 && !result.unknown) {
          ui.info(t("No había cambios en ficheros."));
        }
        if (result.kept.length > 0) {
          ui.notice(keptNotice(result.kept, t("deshecho")));
        }
        if (result.unknown) {
          ui.notice(t("De ese mensaje no hay instantáneas de antes y de después, así que no sé qué cambiaron sus comandos y qué has cambiado tú: solo deshago lo que haya escrito el agente con sus herramientas en esta sesión. Mira si queda algo suyo."));
        }
        if (result.restoredMessages) {
          ui.info(t("He quitado ese mensaje de la conversación (/redo lo recupera)."));
          ui.setInput?.(result.text);
        }
      } catch (err) {
        ui.error((err as Error).message);
      }
      return {};
    }
    case "/redo": {
      try {
        const result = await app.agent.redo();
        if (!result) {
          ui.info(t("No hay nada que rehacer."));
        } else {
          ui.info(t`Rehecho${result.files.length > 0 ? `: ${result.files.join(", ")}` : ""}.`);
          if (result.kept.length > 0) {
            ui.notice(keptNotice(result.kept, t("rehecho")));
          }
          if (result.unknown) {
            ui.notice(t("De ese mensaje no hay instantáneas de antes y de después: solo rehago lo que escribió el agente con sus herramientas en esta sesión."));
          }
        }
      } catch (err) {
        ui.error((err as Error).message);
      }
      return {};
    }
    case "/diff": {
      const diff = await app.agent.diff(arg === "all");
      if (!diff.trim()) {
        if (app.snapshots.disabledReason) {
          ui.info(t`Sin instantáneas: ${app.snapshots.disabledReason}.`);
        } else {
          ui.info(t("No hay cambios."));
        }
      } else {
        ui.block(colorGitDiff(diff.trimEnd()));
      }
      return {};
    }
    case "/commit":
      // El mensaje tal cual lo escribes, con sus saltos de línea
      await commit(app, text.trim().slice(command.length).trim(), ui);
      return {};
    case "/review": {
      const own = ownReview(app);
      if (own) {
        if (isProjectFile(app.root, own.source)) {
          ui.notice(t`Uso el /review que trae este proyecto (${showLine(path.relative(app.root, own.source!))}), no el de vipcode.`);
        }
        break;
      }
      return { run: { input: { text: text.trim() }, options: { task: (signal) => runReview({ root: app.root, agent: app.agent, router: app.router, config: app.config, ui }, arg, signal) } } };
    }
    case "/todos":
      ui.block(formatTodos(app.agent.session.todos));
      return {};
    case "/skills": {
      app.reloadSkills();
      if (app.skills.length === 0) {
        ui.info(t("No tienes skills. Instala alguna con «vipcode skills add <carpeta o repositorio git>» o crea una con «vipcode skills new <nombre>»."));
        return {};
      }
      if (ui.select && ui.setInput) {
        const choice = await ui.select(
          t("Skills (Enter la prepara para usarla; el agente también las carga solo cuando encajan)"),
          app.skills.map((skill) => ({ label: skill.name, description: `${skill.description} · ${skill.where}`, value: skill.name })),
        );
        const skill = app.skills.find((item) => item.name === choice);
        if (skill && skill.userInvocable) {
          ui.setInput(`/${skill.name} `);
        } else if (skill) {
          ui.info(t`«${skill.name}» solo la usa el agente cuando la tarea encaja.`);
        }
        return {};
      }
      ui.block(app.skills.map((skill) => `  ${`/${skill.name}`.padEnd(26)} ${skill.description}  ${pc.dim(skill.where)}`).join("\n"));
      return {};
    }
    case "/compact": {
      try {
        await app.agent.compact();
      } catch (err) {
        ui.error((err as Error).message);
      }
      return {};
    }
    case "/new":
    case "/clear":
      app.newSession();
      ui.info(t("Sesión nueva."));
      return { loaded: true };
    case "/sessions": {
      app.lastSessions = listSessions(app.root).slice(0, 30);
      if (app.lastSessions.length === 0) {
        ui.info(t("No hay sesiones guardadas en esta carpeta."));
        return {};
      }
      if (ui.select) {
        const choice = await ui.select(
          t("Sesiones de esta carpeta (Enter carga)"),
          app.lastSessions.map((session) => ({
            label: sessionTitle(session),
            description: t`${new Date(session.updated).toLocaleString(dateLocale())} · ${session.messages.length} mensajes · ${session.id}`,
            value: session,
          })),
        );
        if (choice) {
          app.loadSession(choice);
          return { loaded: true };
        }
        return {};
      }
      ui.block(
        app.lastSessions
          .map((session, i) => `  ${pc.bold(String(i + 1).padStart(2))}  ${sessionTitle(session)}  ${pc.dim(`${new Date(session.updated).toLocaleString(dateLocale())} · ${session.id}`)}`)
          .join("\n") + pc.dim(t("\n  /load <n> carga una; desde fuera, vipcode --resume <n o id>")),
      );
      return {};
    }
    case "/load": {
      const chosen = app.lastSessions[Number(arg) - 1];
      if (chosen) {
        app.loadSession(chosen);
        return { loaded: true };
      }
      ui.error(t("Número no válido. Usa /sessions primero."));
      return {};
    }
    case "/delete": {
      const chosen = app.lastSessions[Number(arg) - 1];
      if (chosen && deleteSession(chosen.id)) {
        ui.info(t`Borrada: ${chosen.title}`);
        app.lastSessions.splice(Number(arg) - 1, 1);
      } else {
        ui.error(t("Número no válido. Usa /sessions primero."));
      }
      return {};
    }
    case "/export": {
      saveSession(app.agent.session);
      if (app.agent.session.messages.length === 0) {
        ui.info(t("La conversación está vacía."));
      } else {
        ui.info(t`Conversación guardada en ${saveExport(app.agent.session)} (además se guarda sola en ${sessionMarkdownPath(app.agent.session)})`);
      }
      return {};
    }
    case "/copiar":
    case "/copy": {
      const answers = app.agent.session.log.filter((entry) => entry.role === "assistant").map((entry) => entry.text);
      if (answers.length === 0) {
        ui.error(t("Todavía no hay ninguna respuesta que copiar."));
        return {};
      }
      const code = /^(c[oó]digo|code)\b/i.test(arg.trim());
      const text = code ? lastCodeBlock(answers) : answers[answers.length - 1];
      if (text === null) {
        ui.error(t("Las últimas respuestas no tienen ningún bloque de código. Usa /copiar para copiar la respuesta entera."));
        return {};
      }
      const how = await copyToClipboard(text);
      const what = code ? t("el último bloque de código") : t("la última respuesta");
      const size = t`${cleanForClipboard(text).length.toLocaleString(locale())} caracteres`;
      if (how === "portapapeles") {
        ui.info(t`Copiado ${what} al portapapeles (${size}).`);
      } else if (how === "terminal") {
        ui.info(t`Le he pedido a tu terminal que copie ${what} (${size}). Si no se ha copiado, tu terminal no lo permite: selecciónalo con el ratón.`);
      } else {
        ui.error(t("No he podido copiar: en Linux instala wl-clipboard (Wayland) o xclip, o pon en VIPCODE_CLIPBOARD el programa que copie lo que le llega."));
      }
      return {};
    }
    case "/doctor":
      ui.info(t("Comprobando…"));
      ui.block(await doctorReport(app));
      return {};
    case "/bug":
      await reportBug(app, ui, arg);
      return {};
    case "/interfaz": {
      if (!ui.setInterface || !ui.select) {
        ui.info(t('La interfaz se elige en la interfaz completa (sin --plain), o con "interfaz" en tu configuración.'));
        return {};
      }
      const now = interfaceFor(app.config).id;
      const choice = await ui.select(
        t("¿Cómo quieres ver vipcode? (se guarda para la próxima vez)"),
        INTERFACES.map((item) => ({ label: item.id === now ? t`${t(item.label)} (la de ahora)` : t(item.label), description: t(item.description), value: item.id })),
      );
      if (!choice || choice === now) {
        return {};
      }
      setGlobalConfigValue("interfaz", choice);
      app.config.interfaz = choice;
      ui.setInterface(choice);
      return {};
    }
    case "/idioma":
      await chooseLanguage(app, ui, arg);
      return {};
    case "/tutorial": {
      // Ya en la carpeta de prácticas: se empieza (o se repite el paso en el que vas)
      if (ui.tutorial && (app.tutorialStep !== null || isTutorialDir(app.root))) {
        ui.tutorial(app.tutorialStep !== null ? tutorialCard(app.tutorialStep) : app.startTutorial());
        return {};
      }
      if (!ui.tutorial || !ui.select) {
        ui.info(t("El tutorial necesita la interfaz completa: ábrelo en tu terminal con «vipcode tutorial»."));
        return {};
      }
      const choice = await ui.select(t("El tutorial se hace en una carpeta de prácticas (~/vipcode-tutorial), para no tocar tus ficheros. ¿Lo abro?"), [
        { label: t("Abrir el tutorial"), description: t("cuando acabes, vipcode -c te devuelve a esta conversación"), value: "si" },
        { label: t("Ahora no"), value: "no" },
      ]);
      if (choice === "si") {
        app.relaunch = ["tutorial"];
        return { restart: true };
      }
      return {};
    }
    case "/limites":
    case "/limits":
      ui.block(limitsReport(app.router));
      return {};
    case "/procesos":
    case "/ps": {
      const [action, id] = arg.split(/\s+/);
      const jobs = allJobs();
      if (action === "parar" || action === "stop") {
        const running = runningJobs();
        const target = id ? running.filter((job) => job.id === id) : running;
        if (target.length === 0) {
          ui.info(id ? t`No hay ningún comando ${showControl(id)} en marcha. /procesos enseña los que hay.` : t("No hay nada en marcha."));
          return {};
        }
        await Promise.all(target.map((job) => stopJob(job)));
        ui.info(t`Parado: ${target.map((job) => job.id).join(", ")}.`);
        return {};
      }
      if (jobs.length === 0) {
        ui.info(t("No hay nada en segundo plano. Aquí sale lo que el agente deja en marcha, como unas pruebas largas."));
        return {};
      }
      const line = (job: BackgroundJob) => `  ${job.id.padEnd(6)} ${`${jobState(job)}${job.finished !== null ? ` (${jobAgo(job)})` : ""}`.padEnd(40)} ${showControl(`${job.workdir ? t`(en ${job.workdir}) ` : ""}${job.command}`).slice(0, 100)}`;
      // Primero lo que sigue en marcha; después lo que ha terminado, lo último arriba
      const done = jobs.filter((job) => job.finished !== null).sort((a, b) => b.finished! - a.finished!);
      const parts = [...runningJobs().map(line)];
      if (done.length > 0) {
        parts.push(t`${parts.length > 0 ? "\n" : ""}  Terminados hace poco:`, ...done.map(line));
      }
      ui.block(parts.join("\n"));
      if (runningJobs().length > 0) {
        ui.info(t("/procesos parar los para todos; /procesos parar bg1, solo ese. Al cerrar vipcode se paran solos."));
      }
      return {};
    }
    case "/usage":
      usageCommand(app, ui);
      return {};
    case "/mcp": {
      if (!app.mcp) {
        ui.info(t('No hay servidores MCP. Añádelos en "mcp" de tu config (mira el README).'));
        return {};
      }
      const [action, target] = rest;
      if (action === "login" || action === "logout") {
        if (!target) {
          ui.info(t`Escribe /mcp ${action} <servidor>. /mcp enseña los que hay.`);
          return {};
        }
        try {
          const row = action === "login" ? await app.mcp.login(target, ui) : await app.mcp.logout(target);
          ui.info(`${showControl(target)}: ${t(row.state)}${row.state === "conectado" ? t` (${row.tools} herramientas)` : ""}${row.error ? `. ${showControl(row.error)}` : ""}`);
        } catch (err) {
          ui.error(showControl(errorText(err)));
        }
        return {};
      }
      ui.block(
        app.mcp
          .status()
          .map((server) => `  ${server.name.padEnd(20)} ${t(server.state)}${server.state === "conectado" ? t` (${server.tools} herramientas)` : ""}${server.error ? ` ${pc.red(showControl(server.error))}` : ""}`)
          .join("\n"),
      );
      return {};
    }
    case "/lsp": {
      if (!app.lsp) {
        ui.info(t("Los diagnósticos LSP están desactivados en la configuración."));
        return {};
      }
      const status = await app.lsp.status();
      const available = await app.lsp.availableServers();
      const lines = [];
      if (status.length > 0) {
        lines.push(t("En marcha:"), ...status.map((row) => `  ${row.id.padEnd(28)} ${t(row.state)}${["activo", "cerrado"].includes(row.state) ? t` (${row.files} ficheros)` : ""}`));
      } else {
        lines.push(t("Ninguno en marcha todavía (arrancan solos al editar un fichero)."));
      }
      lines.push("", t("Disponibles en este ordenador:"), ...available.map((line) => `  ${line}`));
      ui.block(lines.join("\n"));
      return {};
    }
    case "/yolo": {
      const value = arg === "" ? !app.yolo : arg === "on";
      app.setYolo(value);
      if (value) {
        ui.notice(app.yoloNotice());
      } else {
        ui.info(t("Modo yolo desactivado: vuelvo a preguntar."));
      }
      return {};
    }
    case "/update": {
      let result;
      try {
        result = await updateVipcode((step) => (ui.progress ? ui.progress({ title: t("Actualizando vipcode"), ...step }) : ui.info(`${step.text}…`)));
      } finally {
        ui.progress?.(null);
      }
      if (result.status === "error") {
        ui.error(result.message);
      } else if (result.status === "manual") {
        ui.notice(result.message);
      } else {
        app.newVersion = null;
        if (result.status === "updated") {
          app.updateInstalled = true;
          app.installedVersion = result.version || null;
        }
        if (result.status === "updated" && result.version && ui.updated) {
          ui.updated(result.version);
        } else {
          ui.info(result.message);
        }
        // La interfaz completa sabe reiniciarse sola, en esta misma conversación
        if (result.status === "updated" && ui.updated && ui.select) {
          const choice = await ui.select(t`vipcode ${result.version || ""} está instalado. ¿Lo reinicias ahora para usarlo?`, [
            { label: t("Reiniciar ahora"), description: t("sigues en esta misma conversación"), value: "ahora" },
            { label: t("Más tarde"), description: t("cuando quieras: /exit y vuelve a abrirlo con vipcode -c"), value: "luego" },
          ]);
          if (choice === "ahora") {
            app.relaunch = app.restartArgs();
            return { restart: true };
          }
        }
      }
      return {};
    }
    case "/reset-limits":
      app.router.resetCooldowns();
      ui.info(t("Pausas borradas."));
      return {};
    case "/config":
      ui.block(
        [
          t`Config global:   ${CONFIG_PATH}`,
          t("Config proyecto: vipcode.json o .vipcode/config.json"),
          t`Claves:          ${AUTH_PATH}`,
          t`Estado:          ${STATE_PATH}`,
          t`Carpeta:         ${HOME_DIR}`,
          t`Aislamiento:     ${sandboxStatus(app.config.sandbox, app.root).text}`,
          t`Hooks:           ${hookCount(app.config.hooks)} (/hooks los enseña)`,
        ].join("\n"),
      );
      return {};
    case "/hooks":
      ui.block(describeHooks(app.config.hooks));
      return {};
  }

  const custom = app.commands.find((item) => item.name === name);
  if (custom) {
    const expanded = await expandCommand(custom, arg, app.root);
    return { run: { input: { text: expanded, display: text.trim() }, options: { agent: custom.agent, model: custom.model, subtask: custom.subtask } } };
  }
  // /nombre-de-skill tarea: se le da la skill ya cargada junto con la tarea
  const skill = app.skills.find((item) => item.name === name && item.userInvocable);
  if (skill) {
    const task = arg ? t`\n\nTarea: ${arg}` : "";
    return { run: { input: { text: t`Usa la skill «${skill.name}» para esto.${task}\n\n${skillContent(skill)}`, display: text.trim() }, options: {} } };
  }
  // /programar, /planear y los tuyos (también /build y /plan, como antes)
  const agent = findAgent(app.primaryAgents(), name);
  if (agent) {
    app.agent.setAgent(agent.name);
    ui.info(t`Agente ${agentLabel(agent)}: ${t(agent.description)}`);
    if (arg) {
      return { run: { input: { text: arg }, options: {} } };
    }
    return {};
  }
  ui.error(t`Comando desconocido: ${typed}. Escribe /help`);
  return {};
}

// Sugerencias para el autocompletado de /comandos
export function commandSuggestions(app: App): { name: string; description: string; needsArgs: boolean }[] {
  const list = BUILTIN_COMMANDS.filter((item) => item.name !== "review" || !ownReview(app)).map((command) => ({
    name: shownName(app, command),
    description: t(command.description),
    needsArgs: Boolean(command.args && command.args.startsWith("<")),
  }));
  for (const command of app.commands) {
    list.push({ name: command.name, description: t(command.description), needsArgs: false });
  }
  for (const skill of app.skills) {
    if (skill.userInvocable && !list.some((item) => item.name === skill.name)) {
      list.push({ name: skill.name, description: `skill: ${skill.description}`, needsArgs: false });
    }
  }
  for (const agent of app.primaryAgents()) {
    if (!list.some((item) => item.name === agentLabel(agent))) {
      list.push({ name: agentLabel(agent), description: t`agente: ${t(agent.description)}`, needsArgs: false });
    }
  }
  return list;
}

// /undo y /redo: los ficheros que no se han tocado porque han cambiado después de ese mensaje, y los repositorios (acabados en /)
function keptNotice(all: string[], done: string): string {
  const repos = all.filter((file) => file.endsWith("/"));
  const files = all.filter((file) => !file.endsWith("/"));
  if (repos.length > 0) {
    const text = t`No he ${done} nada en ${repos.join(", ")}: es un repositorio de git, y lo que tiene dentro no está en las instantáneas. Si sobra, bórralo tú.`;
    return files.length > 0 ? `${text}\n${keptNotice(files, done)}` : text;
  }
  if (files.length === 1) {
    return t`No he ${done} este fichero porque ha cambiado después de ese mensaje (lo has editado tú, o algo que siguió en marcha), y no quiero pisar ese trabajo: ${files[0]}. Si quieres, cámbialo a mano o pídeselo al agente.`;
  }
  return t`No he ${done} estos ficheros porque han cambiado después de ese mensaje (lo has editado tú, o algo que siguió en marcha), y no quiero pisar ese trabajo: ${files.join(", ")}. Si quieres, cámbialo a mano o pídeselo al agente.`;
}
