// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// /idioma: elige el idioma de vipcode. Se guarda para la próxima vez y se cambia en el momento
import type { App } from "./app.js";
import type { UiAdapter } from "./app-types.js";
import { setGlobalConfigValue } from "./config.js";
import { language, setLanguage, t } from "./i18n.js";
import { LANGUAGE_NAMES, LANGUAGE_OPTIONS, type LanguageSetting, languageSetting, pickLanguage } from "./language.js";
import { showLine } from "./sanitize.js";

function settingName(setting: LanguageSetting): string {
  return setting === "auto" ? t("Automático") : LANGUAGE_NAMES[setting];
}

export async function chooseLanguage(app: App, ui: UiAdapter, arg: string) {
  const now = languageSetting(app.config.language);
  const wanted = arg.trim();
  let choice: LanguageSetting | null = wanted === "" ? null : languageSetting(wanted);
  // languageSetting da "auto" con lo que no conoce: aquí hay que decirlo
  if (choice === "auto" && wanted.toLowerCase() !== "auto") {
    ui.error(t`No conozco el idioma «${showLine(wanted)}». Uso: /idioma auto, /idioma es o /idioma en`);
    return;
  }
  if (!choice) {
    if (!ui.select) {
      ui.info(t`Idioma: ${LANGUAGE_NAMES[language()]} (ajuste: ${now}). Para cambiarlo: /idioma auto, /idioma es o /idioma en`);
      return;
    }
    choice = await ui.select(
      t("¿En qué idioma quieres vipcode? (se guarda para la próxima vez)"),
      LANGUAGE_OPTIONS.map(({ value, description }) => ({
        label: value === now ? t`${settingName(value)} (el de ahora)` : settingName(value),
        description: description && t(description),
        value,
      })),
    );
    if (!choice) {
      return;
    }
  }
  setGlobalConfigValue("language", choice);
  app.config.language = choice;
  setLanguage(pickLanguage(choice));
  ui.info(t`Idioma: ${LANGUAGE_NAMES[language()]}. Las respuestas de la IA van en el idioma en que le escribas.`);
  // La variable manda sobre la configuración: si está puesta, la próxima vez volvería al otro sin saber por qué
  const forced = languageSetting(process.env.VIPCODE_LANG);
  if (forced !== "auto" && forced !== language()) {
    ui.notice(t`Tienes VIPCODE_LANG=${forced}: la próxima vez vipcode volverá a abrirse en ese idioma hasta que la quites.`);
  }
}
