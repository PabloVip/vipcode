// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later

// «sandbox» en la configuración: si los comandos del agente se ejecutan aislados y qué se les deja. Aparte de lo demás porque
// lo usa config.ts, que no puede depender de nada que dependa de él

// true: toda la red. "local": solo este ordenador (127.0.0.1). false: nada
export type NetworkAccess = boolean | "local";

export interface SandboxInput {
  enabled?: boolean;
  network?: NetworkAccess;
  // Carpetas de fuera del proyecto en las que también se puede escribir
  write?: string[];
  // Carpetas o ficheros que los comandos no pueden leer, además de los de siempre (~/.ssh, ~/.aws…)
  hide?: string[];
}

export type SandboxConfig = boolean | SandboxInput;

export interface SandboxSettings {
  enabled: boolean;
  network: NetworkAccess;
  write: string[];
  hide: string[];
}

const STRICTNESS = (network: NetworkAccess) => (network === true ? 0 : network === "local" ? 1 : 2);

function paths(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((item): item is string => typeof item === "string" && item.trim() !== "" && !item.includes("\0"));
}

// Un valor que no se entiende cuenta como lo más estricto: quien escribe algo en «sandbox» lo que quiere es aislar, y una
// errata no puede dejarlo sin aislar creyendo que lo está
export function sandboxSettings(value: unknown): SandboxSettings {
  if (value === undefined || value === null || value === false || (typeof value === "string" && /^(off|no|false)$/i.test(value.trim()))) {
    return { enabled: false, network: true, write: [], hide: [] };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return { enabled: true, network: true, write: [], hide: [] };
  }
  const input = value as Record<string, unknown>;
  const network = input.network === undefined || input.network === true ? true : input.network === "local" ? "local" : false;
  return { enabled: input.enabled !== false, network, write: paths(input.write), hide: paths(input.hide) };
}

// Lo tuyo con lo que pide un proyecto: puede activarlo o hacerlo más estricto (menos red, más cosas ocultas), pero no
// apagarlo, abrir la red ni dejar escribir en más sitios
export function stricterSandbox(own: unknown, project: unknown): SandboxConfig {
  const mine = sandboxSettings(own);
  if (project === undefined) {
    return mine;
  }
  const theirs = sandboxSettings(project);
  return {
    enabled: mine.enabled || theirs.enabled,
    network: STRICTNESS(theirs.network) > STRICTNESS(mine.network) ? theirs.network : mine.network,
    write: mine.write,
    hide: [...new Set([...mine.hide, ...theirs.hide])],
  };
}
