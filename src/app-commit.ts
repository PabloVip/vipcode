// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { App } from "./app.js";
import type { SelectItem, UiAdapter } from "./app-types.js";
import { cleanCommitMessage, commitContext, commitLine, commitMessages, gitCommit, gitRoot, pendingFiles, runGit, stagedFiles } from "./commit.js";
import { gitRisk } from "./git-risk.js";
import { t } from "./i18n.js";
import { showLine, stripControl } from "./sanitize.js";
import { isSecretPath } from "./secrets.js";
import { projectTrust } from "./trust.js";
import { joinList } from "./trustinfo.js";

// /commit [mensaje]: confirma lo preparado (si no hay nada, ofrece preparar todo). Sin mensaje, la IA propone uno y
// tú decides; con mensaje, se usa ese. Nunca hace push, y /undo no deshace el commit
export async function commit(app: App, given: string, ui: UiAdapter) {
  const found = await gitRoot(app.root);
  if ("error" in found) {
    ui.error(found.error);
    return;
  }
  const root = found.root;
  // Un repositorio cuya configuración de git (o la de un submódulo) ejecuta programas (filtros, includes…: un .git descargado,
  // por ejemplo) los ejecutaría al preparar y al confirmar: se avisa y se pregunta siempre, también con /commit <mensaje>
  const risk = await gitRisk(root);
  if (risk && !projectTrust(app.root).gitTrusted) {
    ui.notice(t`Ojo: el git de este repositorio puede ejecutar programas (${risk}), y git add y git commit los usarían. Si no lo has puesto tú, revisa .git/config antes de seguir; si te fías de la carpeta, «vipcode trust» en la terminal y no vuelvo a preguntarlo.`);
    const go = ui.select ? await ui.select(t("¿Sigo con el commit?"), [{ label: "No", value: false }, { label: t("Sí, la configuración es mía"), value: true }]) : false;
    if (!go) {
      ui.info(t("No he hecho nada."));
      return;
    }
  }
  let staged = await stagedFiles(root);
  if (staged.length === 0) {
    const pending = await pendingFiles(root);
    if (pending.length === 0) {
      ui.info(t("No hay cambios que confirmar."));
      return;
    }
    if (!ui.select) {
      ui.error(t("No hay nada preparado para el commit: prepara los cambios con «git add» y vuelve a probar."));
      return;
    }
    const shown = pending.slice(0, 20).map((file) => `  ${showLine(file)}`);
    if (pending.length > shown.length) {
      shown.push(t`  … y ${pending.length - shown.length} más`);
    }
    ui.block(shown.join("\n"));
    const secrets = pending.filter((file) => isSecretPath(file));
    if (secrets.length > 0) {
      ui.notice(t`Ojo: ${joinList(secrets.map(showLine))} ${secrets.length === 1 ? t("suele") : t("suelen")} guardar claves o contraseñas. Si no quieres que entren en el commit, di que no y añádelos a .gitignore.`);
    }
    const prepare = await ui.select(
      t`No hay nada preparado. ¿Preparo todos estos cambios (${pending.length} ${pending.length === 1 ? t("fichero") : t("ficheros")}, también los nuevos que no estén ignorados)?`,
      [
        { label: t("Sí, prepararlo todo"), value: true },
        { label: "No", description: t("prepara tú lo que quieras con «git add» y vuelve a usar /commit"), value: false },
      ],
    );
    if (!prepare) {
      ui.info(t("No he hecho nada."));
      return;
    }
    const add = await runGit(root, ["-c", "core.fsmonitor=false", "add", "-A"], { timeoutMs: app.config.bashTimeoutMs });
    if (add.code !== 0) {
      ui.error(t("No he podido preparar los cambios (git add):"));
      ui.block(stripControl(`${add.stderr}${add.stdout}`.trim()).slice(0, 4000));
      return;
    }
    staged = await stagedFiles(root);
    if (staged.length === 0) {
      ui.info(t("No hay cambios que confirmar."));
      return;
    }
  }

  let message = given;
  if (!message) {
    const context = await commitContext(root, staged);
    if (context.hidden.length > 0) {
      ui.notice(t`No le mando a la IA el contenido de ${joinList(context.hidden.map(showLine))}: ${context.hidden.length === 1 ? t("suele") : t("suelen")} guardar claves. Solo va el nombre.`);
    }
    ui.info(t`Pidiendo a la IA un mensaje para el commit (${staged.length} ${staged.length === 1 ? t("fichero") : t("ficheros")})…`);
    try {
      const result = await app.router.chat({ messages: commitMessages(context) }, ui.signal, { onNotice: (notice) => ui.notice(notice) });
      message = cleanCommitMessage(result.message.content || "");
    } catch (err) {
      if (ui.signal?.aborted) {
        ui.info(t("Cancelado: no he hecho el commit (lo preparado sigue preparado)."));
        return;
      }
      ui.error(t`No he podido pedir el mensaje a la IA: ${(err as Error).message.replace(/\.?$/, ".")} Puedes escribirlo tú: /commit <mensaje>.`);
      return;
    }
    if (!message) {
      ui.error(t("La IA no ha devuelto ningún mensaje. Puedes escribirlo tú: /commit <mensaje>."));
      return;
    }
    ui.block(message);
    if (!ui.select) {
      ui.info(t("No hago el commit sin preguntarte: si te vale, usa /commit con ese mensaje."));
      return;
    }
    const choices: SelectItem<string>[] = [{ label: t("Hacer el commit"), description: t("con este mensaje (no hace push)"), value: "commit" }];
    if (ui.setInput) {
      choices.push({ label: t("Editarlo"), description: t("te lo pongo en la caja de escribir; Enter hace el commit"), value: "edit" });
    }
    choices.push({ label: t("Cancelar"), value: "cancel" });
    const choice = await ui.select(t("¿Hago el commit con este mensaje?"), choices);
    if (choice === "edit" && ui.setInput) {
      ui.setInput(`/commit ${message}`);
      ui.info(t("Cámbialo en la caja, sin quitar el «/commit» del principio, y pulsa Enter para hacer el commit (Alt+Enter añade una línea; Ctrl+C lo deja)."));
      return;
    }
    if (choice !== "commit") {
      ui.info(t("Cancelado: no he hecho el commit (lo preparado sigue preparado)."));
      return;
    }
  }

  const timeoutMs = Math.max(app.config.bashTimeoutMs, 120000);
  const result = await gitCommit(root, message, timeoutMs, ui.signal);
  const output = result.output;
  if (!result.done) {
    if (result.missing) {
      ui.error(t("No encuentro git en este ordenador."));
    } else if (result.stopped === "abort") {
      ui.info(t("Cancelado: no he hecho el commit (lo preparado sigue preparado)."));
    } else if (result.stopped === "timeout") {
      ui.error(t`git commit no ha terminado en ${Math.round(timeoutMs / 1000)} s y lo he parado (¿un hook de git que se queda esperando?):`);
    } else {
      ui.error(t("git commit no ha funcionado:"));
    }
    if (output) {
      ui.block(output.slice(0, 4000));
    }
    if (ui.remember) {
      // El que has escrito tú ya está entre lo que recuperas con ↑
      if (!given) {
        ui.remember(`/commit ${message}`);
      }
      ui.info(t("El mensaje no se pierde: pulsa ↑ para recuperarlo y volver a intentarlo."));
    }
    if (/user\.(email|name)/.test(output)) {
      ui.info(t("Git necesita saber quién eres: «git config --global user.name \"Tu nombre\"» y «git config --global user.email tu@correo»."));
    }
    return;
  }
  if (result.stopped) {
    ui.info(t("El commit ya estaba hecho: solo he parado lo que venía detrás (un hook de git)."));
  } else {
    ui.info(t`Commit hecho: ${commitLine(output)}`);
  }
  ui.info(t("No lo he subido (eso lo hace «git push» cuando quieras). /undo no deshace commits: si te arrepientes, «git reset --soft HEAD~1» lo quita y deja los cambios preparados."));
}
