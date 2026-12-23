// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { App } from "./app.js";
import type { UiAdapter } from "./app-types.js";
import { CATALOG } from "./catalog.js";
import { formatUSD } from "./cost.js";
import { locale, t } from "./i18n.js";
import { providerName, quotaFor } from "./limits.js";
import { showLine } from "./sanitize.js";
import { statsReport } from "./session.js";

// Lo que se ha gastado y lo que queda: /usage, el resumen al salir y el aviso de que se acaban las peticiones gratis

// Cuando quedan pocas peticiones gratis hoy en el modelo en uso: lo dice una vez y sugiere las cuentas gratis que más
// dan de las que todavía no tienes
export function lowQuotaTip(app: App, quotaTips: Set<string>): string | null {
  const slot = app.router.slotFor(app.agent.lastSlot);
  const quota = slot ? quotaFor(app.router, slot) : null;
  if (!slot || !quota?.limit || quota.period !== "day" || quota.remaining > Math.max(3, Math.ceil(quota.limit * 0.1)) || quotaTips.has(slot.provider.name)) {
    return null;
  }
  quotaTips.add(slot.provider.name);
  const who = providerName(slot.provider);
  const left =
    quota.remaining <= 0
      ? t`Se han acabado por hoy las peticiones gratis de ${who}: vipcode sigue solo con otro proveedor`
      : (quota.remaining === 1 ? t`Te queda 1 petición gratis hoy en ${who}. Cuando se acaben, vipcode seguirá solo con otro proveedor` : t`Te quedan ${quota.remaining} peticiones gratis hoy en ${who}. Cuando se acaben, vipcode seguirá solo con otro proveedor`);
  const offers = ["cerebras", "groq"]
    .filter((name) => name !== slot.provider.name && !app.router.slots.some((other) => other.provider.name === name))
    .flatMap((name) => {
      const perDay = CATALOG.find((provider) => provider.name === name)?.freeLimits?.perDay;
      return perDay ? [t`/connect ${name} (${perDay.toLocaleString(locale())} al día por modelo)`] : [];
    });
  return offers.length > 0 ? t`${left}. Para tener muchas más, conecta una cuenta gratis: ${offers.join(t(" o "))}.` : `${left}.`;
}

// El gasto en los modelos de pago para /usage: el de la sesión (con subagentes y resúmenes), el de hoy, los topes y cada
// modelo. Nada si no se ha usado ninguno de pago ni hay topes
function spendLines(app: App): string[] {
  const spend = app.router.spendStatus();
  if (!spend.used && spend.maxCost === 0 && spend.maxCostPerDay === 0) {
    return [];
  }
  const cap = (value: number, setting: string) => (value > 0 ? t` (tope: ${formatUSD(value)}, ${setting})` : "");
  const lines = [
    t("Gasto en modelos de pago, en dólares (USD), calculado con los tokens que dice el proveedor (lo que cobra de verdad lo ves en su consola):"),
    t`  En esta sesión: ${formatUSD(spend.session)}${cap(spend.maxCost, "maxCost")} · incluye subagentes y resúmenes`,
    t`  Hoy: ${formatUSD(spend.today)}${cap(spend.maxCostPerDay, "maxCostPerDay")} · todas las ventanas de vipcode`,
  ];
  for (const row of spend.rows) {
    const cost = row.cost === null ? t("coste desconocido (pon su precio con «price» en tu configuración)") : formatUSD(row.cost);
    lines.push(`  ${showLine(row.key).padEnd(40)} ${cost} · ${row.requests} ${row.requests === 1 ? t("petición") : t("peticiones")}`);
  }
  if (spend.reached) {
    lines.push(t`  Tope alcanzado ${spend.reached}: ya no se usan los modelos de pago.`);
  } else if (spend.near) {
    lines.push(t("  Cerca del tope (80 % o más): al llegar, dejo de usar los modelos de pago."));
  }
  return lines;
}

// Una línea con lo gastado al acabar (vipcode run, o al salir) si se ha usado algún modelo de pago
export function spendSummary(app: App): string | null {
  const spend = app.router.spendStatus();
  if (!spend.used) {
    return null;
  }
  const unknown = spend.rows.some((row) => row.cost === null) ? t(" (más lo de algún modelo sin precio conocido)") : "";
  return t`Gasto en modelos de pago: ${formatUSD(spend.session)} en esta sesión${unknown}, ${formatUSD(spend.today)} hoy.`;
}

// /usage
export function usageCommand(app: App, ui: UiAdapter) {
  const usage = app.agent.session.usage;
  const spend = app.router.spendStatus();
  ui.info(
    t`Tokens en esta sesión: ${usage.prompt} de entrada y ${usage.completion} de salida${spend.used ? "" : t(" (todo gratis)")}. Última petición: ~${app.agent.lastTokens} tokens con ${app.agent.lastSlot || "—"}.`,
  );
  const money = spendLines(app);
  if (money.length > 0) {
    ui.block(money.join("\n"));
  }
  const stats = statsReport(app.agent.session.stats);
  if (stats.length > 0) {
    ui.block(stats.join("\n"));
  }
}
