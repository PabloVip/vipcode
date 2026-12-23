// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import type { App } from "./app.js";
import { readAuth, resolveCredentials } from "./auth.js";
import { hasSecurity, localChangelog, sectionsBetween } from "./changelog.js";
import { isAnonymous } from "./config.js";
import { gitAdvice } from "./doctor.js";
import { t } from "./i18n.js";
import { VERSION } from "./meta.js";
import { NOTICES_PATH, ensureHomeDir } from "./paths.js";
import { commandShell, findProgram } from "./shell.js";
import { compareVersions } from "./update.js";

// Los avisos al abrir vipcode: la privacidad de los proveedores sin clave, las novedades y el consejo de instalar Git

// Aviso de privacidad: una sola vez, si se van a usar proveedores que no piden clave
export function needsPrivacyNotice(app: App): boolean {
  if (!app.router.slots.some((slot) => slot.anonymous)) {
    return false;
  }
  try {
    return !JSON.parse(fs.readFileSync(NOTICES_PATH, "utf8")).privacy;
  } catch {
    return true;
  }
}

// «how»: cómo se conecta una cuenta desde donde se lee el aviso (en un editor no hay /connect)
export function privacyNotice(app: App, how = t("con /connect")): string {
  const names = [...new Set(app.router.slots.filter((slot) => slot.anonymous).map((slot) => (slot.provider.label || slot.provider.name).replace(/ \(sin clave\)$/, "")))];
  return [
    t`Para que puedas empezar ya mismo, vipcode usa IAs gratuitas que no piden registro (${names.join(", ")}).`,
    t("Como son gratis, pueden guardar lo que les escribes para mejorar sus modelos, así que mejor no compartas contraseñas, claves ni datos privados."),
    t`Cuando quieras, conecta una cuenta gratuita ${how} y tendrás más mensajes y más modelos.`,
  ].join("\n");
}

// Lo que traen las versiones nuevas desde la última que abriste, para enseñarlo una vez. Si ya usabas vipcode antes
// de que se apuntara la versión, se enseña lo de esta; a quien lo abre por primera vez, nada
export function takeNews(): { version: string; markdown: string; security: boolean } | null {
  let data: Record<string, unknown> = {};
  let existed = false;
  try {
    data = JSON.parse(fs.readFileSync(NOTICES_PATH, "utf8"));
    existed = true;
  } catch {
    // primera vez
  }
  let last = typeof data.lastVersion === "string" ? data.lastVersion : null;
  if (last !== VERSION) {
    data.lastVersion = VERSION;
    try {
      ensureHomeDir();
      fs.writeFileSync(NOTICES_PATH, JSON.stringify(data, null, 2));
    } catch {
      // no es grave
    }
  }
  if (!last && existed && data.privacy) {
    last = "0.0.0";
  }
  if (!last || compareVersions(VERSION, last) <= 0) {
    return null;
  }
  const sections = sectionsBetween(localChangelog(), last, VERSION).slice(0, last === "0.0.0" ? 1 : 5);
  if (sections.length === 0) {
    return null;
  }
  return {
    version: VERSION,
    markdown: sections.map((section) => `**${section.version}**\n\n${section.body}`).join("\n\n"),
    security: hasSecurity(sections),
  };
}

// En Windows sin Git para Windows: el consejo de instalarlo, como mucho una vez al día
export function gitNotice(): string | null {
  const shell = commandShell();
  const advice = gitAdvice(process.platform, findProgram("git") !== null, shell.name, Boolean(process.env.VIPCODE_SHELL));
  if (!advice) {
    return null;
  }
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(fs.readFileSync(NOTICES_PATH, "utf8"));
  } catch {
    // primera vez
  }
  const today = new Date().toISOString().slice(0, 10);
  if (data.gitAdvice === today) {
    return null;
  }
  data.gitAdvice = today;
  try {
    ensureHomeDir();
    fs.writeFileSync(NOTICES_PATH, JSON.stringify(data, null, 2));
  } catch {
    // no es grave
  }
  return advice;
}

export function acceptPrivacyNotice() {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(fs.readFileSync(NOTICES_PATH, "utf8"));
  } catch {
    // primera vez
  }
  data.privacy = new Date().toISOString();
  ensureHomeDir();
  fs.writeFileSync(NOTICES_PATH, JSON.stringify(data, null, 2));
}

// true si todos los modelos disponibles son de proveedores anónimos (no has puesto ninguna clave)
export function onlyAnonymous(app: App): boolean {
  if (app.router.slots.length === 0) {
    return false;
  }
  const auth = readAuth();
  return app.router.slots.every((slot) => isAnonymous(slot.provider) && resolveCredentials(slot.provider, auth)?.apiKey === "no-key");
}

export function anonymousNotice(app: App): string {
  const names = [...new Set(app.router.slots.map((slot) => (slot.provider.label || slot.provider.name).replace(/ \(sin clave\)/, "")))];
  return t`Estás usando IAs gratuitas sin registro (${names.join(", ")}). Consejo: conecta una cuenta gratuita con /connect para tener más mensajes y más modelos (y recuerda no compartir datos privados).`;
}
