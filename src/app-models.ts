// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import pc from "picocolors";
import type { App } from "./app.js";
import type { CommandResult, UiAdapter } from "./app-types.js";
import { type Config, setGlobalConfigValue } from "./config.js";
import { t } from "./i18n.js";
import { wildcardMatch } from "./match.js";
import { Ranking, loadRankingData, rankingKey } from "./ranking.js";
import { showControl } from "./sanitize.js";

// Con qué modelos se trabaja: /models, su orden según LLM Stats y /favoritos

function shortContext(tokens: number): string {
  if (tokens >= 1000000) {
    return `${Number((tokens / 1000000).toFixed(1))}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

export function buildRanking(config: Config): Ranking | null {
  if (config.ranking?.enabled === false) {
    return null;
  }
  const data = loadRankingData();
  if (!data) {
    return null;
  }
  return new Ranking(data, config.ranking?.metric || "coding");
}

export function rankingInfo(app: App): string {
  if (app.config.ranking?.enabled === false) {
    return t("Orden del catálogo (ranking desactivado con \"ranking\": { \"enabled\": false }).");
  }
  if (!app.ranking) {
    return t("Orden del catálogo. Para ordenarlos de mejor a peor con los datos de LLM Stats, consigue una clave gratis en https://llm-stats.com/developer y guárdala con «vipcode auth login llm-stats».");
  }
  let update = t("con tu clave de LLM Stats se actualizan solos cada día");
  if (!rankingKey()) {
    update = t("sin clave ya no se actualizan: vipcode auth login llm-stats");
  }
  return t`Ordenados de mejor a peor. Datos de LLM Stats (llm-stats.com) del ${app.ranking.data.updated}; ${update}.`;
}

export function modelsTable(app: App): string {
  const rows = app.router.describe(true);
  if (rows.length === 0) {
    return t("No hay modelos: añade una clave con /connect o «vipcode auth login».");
  }
  // En el orden real de la rotación, con la nota de LLM Stats delante
  const lines: string[] = [pc.dim(rankingInfo(app)), pc.dim(app.ranking ? t("  nota  modelo") : t("  modelo")), ""];
  for (const row of rows) {
    let color = pc.green;
    if (!row.available) {
      color = pc.yellow;
    }
    const vision = row.vision ? t(" imagen") : "";
    let score = "";
    if (app.ranking) {
      score = `${row.score !== null ? pc.cyan(String(row.score).padStart(4)) : pc.dim("   —")}  `;
    }
    lines.push(`  ${score}${row.favorite ? "♥ " : "  "}${row.key.padEnd(52)} ${color(row.status)} ${pc.dim(`${shortContext(row.context)}${vision}`)}`);
  }
  const total = app.router.favoritesActive() ? t`${app.router.slots.length} favoritos` : String(rows.length);
  lines.push("", pc.dim(t`${app.router.availableCount()} de ${total} disponibles ahora · /models refresh busca modelos gratis nuevos · /favoritos elige con cuáles trabajar`));
  return lines.join("\n");
}

// /models: elegir uno, o buscar nuevos con «refresh»
export async function modelsCommand(app: App, arg: string, ui: UiAdapter): Promise<CommandResult> {
  if (arg === "refresh") {
    ui.info(t("Buscando modelos gratis nuevos…"));
    await app.detectLocalModels();
    const summary = await app.refreshModels();
    for (const entry of summary.updated) {
      let added = "";
      if (entry.added.length > 0) {
        added = t` (nuevos: ${entry.added.slice(0, 5).join(", ")}${entry.added.length > 5 ? "…" : ""})`;
      }
      ui.info(t`  ${entry.name}: ${entry.count} modelos${added}`);
    }
    for (const entry of summary.failed) {
      ui.notice(`  ${entry.name}: ${entry.error}`);
    }
    if (summary.updated.length === 0 && summary.failed.length === 0) {
      ui.info(t("No hay proveedores con clave que listen modelos."));
    }
    return {};
  }
  if (ui.select && app.router.allSlots.length > 0) {
    const rows = app.router.describe(true);
    const choice = await ui.select<string>(t("Elige el modelo preferido (Esc para salir)"), [
      { label: "auto", description: t("rotación automática: los mejores primero según LLM Stats"), value: "auto" },
      ...rows.map((row) => ({
        label: `${row.favorite ? "♥ " : ""}${row.key}`,
        description: `${row.score !== null ? `★${row.score} · ` : ""}${row.status} · ${shortContext(row.context)}${row.vision ? t(" · imagen") : ""}`,
        value: row.key,
      })),
    ]);
    if (choice) {
      return app.handleCommand(`/model ${choice}`, ui);
    }
    return {};
  }
  ui.block(modelsTable(app));
  return {};
}

// /favoritos: con qué modelos se trabaja. Se guarda en tu configuración; «off» dura solo esta sesión
export async function favoritesCommand(app: App, rest: string[], ui: UiAdapter) {
  const router = app.router;
  const [action, ...patterns] = rest;
  const save = (list: string[]) => {
    setGlobalConfigValue("favorites", list);
    router.setFavorites(list);
  };
  // Sin decir cuál, el menú: /favoritos, /favoritos add o /favoritos quitar
  const adding = action === "añadir" || action === "anadir" || action === "add";
  const removing = action === "quitar" || action === "remove";
  if ((action === undefined || ((adding || removing) && patterns.length === 0)) && (ui.checklist || ui.select) && router.allSlots.length > 0) {
    await favoritesMenu(app, ui, save);
    ui.block(favoritesReport(app));
    return;
  }
  if (action === "off") {
    router.setFavoritesOff(true);
    ui.info(router.favorites().length > 0 ? t("En esta sesión se usan todos los modelos. /favoritos on vuelve a tu lista (y al abrir vipcode otra vez, también).") : t("No tienes favoritos: ya se usan todos los modelos."));
  } else if (action === "on") {
    router.setFavoritesOff(false);
    ui.block(favoritesReport(app));
  } else if (action === "borrar" || action === "clear") {
    save([]);
    ui.info(t("Lista de favoritos borrada: se usan todos los modelos."));
  } else if (adding) {
    const unknown = patterns.filter((pattern) => !router.allSlots.some((slot) => pattern === slot.provider.name || wildcardMatch(pattern, slot.key)));
    if (patterns.length === 0 || unknown.length > 0) {
      ui.error(patterns.length === 0 ? t("Escribe qué modelo: /favoritos añadir proveedor/modelo (también kilo/* o el nombre de un proveedor).") : t`No hay ningún modelo que encaje con ${unknown.map((one) => t`«${showControl(one)}»`).join(", ")}. /models enseña los que hay.`);
      return;
    }
    save([...new Set([...router.favorites(), ...patterns])]);
    ui.block(favoritesReport(app));
  } else if (removing) {
    const unknown = patterns.filter((pattern) => !router.favorites().includes(pattern));
    if (patterns.length === 0 || unknown.length > 0) {
      ui.error(patterns.length === 0 ? t("Escribe cuál: /favoritos quitar proveedor/modelo.") : t`${unknown.map((one) => t`«${showControl(one)}»`).join(", ")} no está en tu lista, que es: ${router.favorites().join(", ") || t("(vacía)")}.`);
      return;
    }
    save(router.favorites().filter((pattern) => !patterns.includes(pattern)));
    ui.block(favoritesReport(app));
  } else if (action !== undefined && action !== "ver" && action !== "list") {
    ui.error(t("Uso: /favoritos · /favoritos añadir <modelo> · /favoritos quitar <modelo> · /favoritos on · /favoritos off · /favoritos borrar"));
  } else {
    ui.block(favoritesReport(app));
  }
}

// El menú para marcar y desmarcar. En la interfaz de texto simple, que no tiene casillas, se pregunta uno a uno
async function favoritesMenu(app: App, ui: UiAdapter, save: (list: string[]) => void) {
  const router = app.router;
  const title = t("Tus modelos favoritos\nSolo se usan los que marques. Si se agotan, vipcode para y te avisa.");
  const items = () => router.describe(true).map((row) => ({ label: `${row.favorite ? "♥" : " "} ${row.key}`, description: `${row.status} · ${shortContext(row.context)}`, value: row.key }));
  const toggle = (key: string) => {
    const list = router.favorites();
    if (list.includes(key)) {
      save(list.filter((pattern) => pattern !== key));
    } else if (router.isFavorite(key)) {
      ui.notice(t`${key} está en tu lista por un patrón. Para quitarlo: /favoritos quitar ${list.find((pattern) => pattern === router.slotFor(key)?.provider.name || wildcardMatch(pattern, key))}`);
    } else {
      save([...list, key]);
    }
  };
  if (ui.checklist) {
    await ui.checklist(title, items, toggle);
    return;
  }
  for (let choice = await ui.select!<string>(title, items()); choice; choice = await ui.select!<string>(title, items())) {
    toggle(choice);
  }
}

function favoritesReport(app: App): string {
  const router = app.router;
  const list = router.favorites();
  if (list.length === 0) {
    return t("No tienes favoritos: se usan todos los modelos. /favoritos para elegirlos.");
  }
  const lines = [router.favoritesActive() ? t("Favoritos: solo se usan estos, en este orden.") : t("Tienes favoritos, pero en esta sesión se usan todos los modelos (/favoritos on vuelve a tu lista).")];
  const rows = router.describe(true).filter((row) => row.favorite);
  for (const row of router.favoritesActive() ? router.describe() : rows) {
    lines.push(`  ♥ ${row.key.padEnd(52)} ${row.status} ${pc.dim(shortContext(row.context))}`);
  }
  const empty = list.filter((pattern) => !router.allSlots.some((slot) => pattern === slot.provider.name || wildcardMatch(pattern, slot.key)));
  for (const pattern of empty) {
    lines.push(`  ${pc.yellow(t`⚠ «${showControl(pattern)}» no encaja con ningún modelo disponible`)}`);
  }
  const chosen = router.allSlots.filter((slot) => router.isFavorite(slot.key));
  if (chosen.length < 3 || new Set(chosen.map((slot) => slot.provider.name)).size < 2) {
    lines.push("", pc.yellow(t("Son pocos: el cupo gratis se acaba antes y, si se agotan, vipcode para. Recomiendo al menos 3 modelos de 2 proveedores distintos.")));
  }
  lines.push("", pc.dim(t("/favoritos añadir <modelo> · /favoritos quitar <modelo> · /favoritos off (solo esta sesión) · /favoritos borrar")));
  return lines.join("\n");
}
