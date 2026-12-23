// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import pc from "picocolors";
import { claudeBaseURL } from "./anthropic.js";
import type { App } from "./app.js";
import { buildRanking, rankingInfo } from "./app-models.js";
import type { UiAdapter } from "./app-types.js";
import { envNames, maskKey, readAuth, resolveCredentials, saveAuth, urlVars } from "./auth.js";
import { CATALOG } from "./catalog.js";
import { type ProviderConfig, isAnonymous } from "./config.js";
import { isRemoteSession, loginOpenRouter, openBrowser } from "./login.js";
import { AUTH_PATH } from "./paths.js";
import { rankingKey, refreshRanking } from "./ranking.js";

// Las claves de los proveedores: /providers y /connect

// Comprueba una clave pidiendo la lista de modelos
async function checkProvider(provider: ProviderConfig): Promise<{ ok: boolean; message: string }> {
  const credentials = resolveCredentials(provider);
  if (!credentials) {
    return { ok: false, message: "falta la clave o alguna variable" };
  }
  try {
    const headers: Record<string, string> = { ...(provider.headers || {}) };
    let url = `${credentials.baseURL.replace(/\/+$/, "")}/models`;
    if (provider.api === "anthropic") {
      // La API de Anthropic quiere la clave en x-api-key y la versión de la API
      headers["x-api-key"] = credentials.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      url = `${claudeBaseURL(credentials.baseURL)}/v1/models`;
    } else if (credentials.apiKey !== "no-key") {
      headers.authorization = `Bearer ${credentials.apiKey}`;
    }
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: `la clave no es válida (HTTP ${response.status})` };
    }
    if (!response.ok) {
      return { ok: true, message: `no he podido comprobarla (HTTP ${response.status}), pero la guardo` };
    }
    return { ok: true, message: "clave comprobada" };
  } catch (err) {
    return { ok: true, message: `no he podido comprobarla (${(err as Error).message}), pero la guardo` };
  }
}

export function providersTable(app: App): string {
  const auth = readAuth();
  const lines: string[] = [];
  for (const provider of app.providers) {
    const credentials = resolveCredentials(provider, auth);
    let state = pc.dim("sin configurar");
    if (credentials && credentials.apiKey === "no-key") {
      state = pc.green("✓ sin clave (anónimo)");
    } else if (credentials) {
      state = pc.green(`✓ ${credentials.source} ${maskKey(credentials.apiKey)}`);
    }
    if (provider.local) {
      state = app.local[provider.name] ? pc.green(`✓ encendido (${app.local[provider.name].length} modelos)`) : pc.dim("apagado");
    }
    const env = envNames(provider);
    lines.push(`${pc.bold((provider.label || provider.name).padEnd(36))} ${state}`);
    lines.push(pc.dim(`  ${provider.name} · ${provider.models.length} modelos${env.length ? ` · ${env[0]}` : ""}${provider.signup ? ` · ${provider.signup}` : ""}`));
    if (provider.freeInfo) {
      lines.push(pc.dim(`  ${provider.freeInfo}`));
    }
  }
  lines.push("", pc.dim(rankingInfo(app)));
  return lines.join("\n");
}

// La clave de LLM Stats no es de un proveedor de modelos: solo sirve para actualizar el ranking
async function connectRanking(app: App, ui: UiAdapter, key?: string) {
  ui.info("LLM Stats ordena los modelos de mejor a peor. Consigue la clave gratis (250 consultas al día) en https://llm-stats.com/developer");
  let apiKey = key;
  if (apiKey === undefined && ui.prompt) {
    const answer = await ui.prompt("Clave de LLM Stats", { mask: true });
    if (answer === null) {
      return;
    }
    apiKey = answer.trim();
  }
  if (!apiKey) {
    ui.error("No has escrito ninguna clave.");
    return;
  }
  saveAuth("llm-stats", { key: apiKey });
  try {
    const result = await refreshRanking(apiKey);
    app.ranking = buildRanking(app.config);
    app.router.setRanking(app.ranking, app.providers);
    ui.info(`Ranking actualizado: ${result.count} modelos con puntuación. A partir de ahora se actualiza solo cada día.`);
  } catch (err) {
    ui.error(`He guardado la clave, pero no he podido descargar el ranking (${(err as Error).message}). Sigo con los datos que trae vipcode.`);
  }
}

// Añade la clave de un proveedor (pidiéndola si la interfaz sabe preguntar)
export async function connect(app: App, ui: UiAdapter, name: string, key?: string): Promise<void> {
  let providerName = name;
  if (!providerName) {
    if (!ui.select) {
      ui.block(providersTable(app));
      ui.info("Uso: /connect <proveedor> <clave>");
      return;
    }
    const auth = readAuth();
    const choice = await ui.select("¿Qué proveedor quieres conectar?", [
      ...app.providers
        .filter((provider) => !provider.local)
        .map((provider) => {
          let mark = "";
          if (resolveCredentials(provider, auth)) {
            mark = "✓ ";
          }
          return { label: `${mark}${provider.label || provider.name}`, description: provider.freeInfo, value: provider.name };
        }),
      {
        label: `${rankingKey() ? "✓ " : ""}LLM Stats (ranking de modelos)`,
        description: "clave gratis para que el orden de los modelos se actualice solo cada día",
        value: "llm-stats",
      },
    ]);
    if (!choice) {
      return;
    }
    providerName = choice;
  }
  if (providerName === "llm-stats" || providerName === "llmstats") {
    await connectRanking(app, ui, key);
    return;
  }
  const provider = app.providers.find((p) => p.name === providerName) || CATALOG.find((p) => p.name === providerName);
  if (!provider) {
    ui.error(`No conozco el proveedor «${providerName}». Mira /providers`);
    return;
  }
  if (provider.local) {
    ui.info(`${provider.label} no necesita clave: arráncalo y vipcode lo detecta solo al empezar (${provider.baseURL}).`);
    return;
  }

  const anonymous = isAnonymous(provider);
  let apiKey = key;
  let loggedIn = false;
  // Donde el proveedor lo permite oficialmente, iniciar sesión en el navegador crea la clave sola
  if (apiKey === undefined && provider.login === "openrouter" && ui.select) {
    const how = await ui.select(`¿Cómo quieres conectar ${provider.label}?`, [
      { label: "Iniciar sesión en el navegador (recomendado)", description: "la clave se crea y se guarda sola", value: "login" },
      { label: "Pegar una clave que ya tengo", description: provider.signup, value: "key" },
    ]);
    if (!how) {
      return;
    }
    if (how === "login") {
      try {
        const baseURL = resolveCredentials(provider)?.baseURL || provider.baseURL;
        const found = await loginOpenRouter(ui, baseURL, { headless: isRemoteSession() });
        if (!found) {
          ui.error("No se ha completado el inicio de sesión.");
          return;
        }
        apiKey = found;
        loggedIn = true;
      } catch (err) {
        ui.error(`No he podido iniciar sesión en ${provider.label}: ${(err as Error).message}`);
        return;
      }
    }
  }

  if (apiKey === undefined) {
    if (anonymous) {
      ui.info(`${provider.label} ya funciona sin clave. Con una clave gratis tienes más límites${provider.signup ? ` (${provider.signup})` : ""}.`);
    } else if (provider.paid && provider.signup) {
      ui.info(`${provider.label} es de pago: pagas lo que uses con tu clave. Consíguela en ${provider.signup} y pon un límite de gasto allí.`);
    } else if (provider.signup) {
      ui.info(`Consigue la clave gratis en ${provider.signup}`);
    }
  }
  if (apiKey === undefined && ui.prompt) {
    // Con Enter sin escribir nada se abre la página de la clave: allí se inicia sesión y se copia
    const canOpen = !anonymous && Boolean(provider.signup);
    let title = `Clave de ${provider.label}`;
    if (anonymous) {
      title += " (opcional, Enter para seguir sin clave)";
    } else if (canOpen) {
      title += " (Enter sin escribir nada abre la página para conseguirla)";
    }
    let answer = await ui.prompt(title, { mask: true });
    if (answer === null) {
      return;
    }
    if (!answer.trim() && canOpen) {
      openBrowser(provider.signup!);
      ui.info(`He abierto ${provider.signup} en el navegador: inicia sesión, crea la clave y pégala aquí.`);
      answer = await ui.prompt(`Clave de ${provider.label}`, { mask: true });
      if (answer === null) {
        return;
      }
    }
    apiKey = answer.trim();
  }
  if (!apiKey && anonymous) {
    ui.info(`Sigues usando ${provider.label} sin clave.`);
    return;
  }
  if (!apiKey) {
    ui.error("No has escrito ninguna clave.");
    return;
  }

  const vars: Record<string, string> = {};
  for (const variable of urlVars(provider)) {
    if (process.env[variable] || readAuth()[provider.name]?.vars?.[variable]) {
      continue;
    }
    if (!ui.prompt) {
      ui.error(`Este proveedor necesita también ${variable}: expórtala o usa «vipcode auth login ${provider.name}».`);
      return;
    }
    const value = await ui.prompt(`Valor de ${variable}`);
    if (!value) {
      return;
    }
    vars[variable] = value.trim();
  }

  saveAuth(provider.name, { key: apiKey, vars });
  app.reloadProviders();
  const check = await checkProvider(app.providers.find((p) => p.name === provider.name) || provider);
  if (!check.ok) {
    ui.error(`${provider.label}: ${check.message}. La he guardado igualmente; cámbiala con /connect ${provider.name}.`);
  } else {
    ui.info(`${provider.label} conectado (${check.message}). Guardado en ${AUTH_PATH}.`);
  }
  if (check.ok && provider.paid) {
    ui.info(`Ojo: ${provider.label} cobra por uso. Si quieres que vipcode trabaje solo con uno de sus modelos, elígelo con /favoritos.`);
  }
  if (loggedIn && provider.signup) {
    ui.info(`La clave se llama «vipcode» en ${provider.signup}: desde ahí puedes borrarla cuando quieras.`);
  }
  if (provider.discover) {
    const summary = await app.refreshModels([provider.name]);
    const updated = summary.updated.find((entry) => entry.name === provider.name);
    if (updated) {
      ui.info(`${updated.count} modelos gratis disponibles en ${provider.label}.`);
    }
  }
}
