// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { msg, t } from "./i18n.js";
// Cómo se cuenta cada herramienta en pantalla y en las conversaciones guardadas
const TOOL_LABEL: Record<string, string> = {
  read_file: msg("Lee"),
  write_file: msg("Escribe"),
  edit_file: msg("Edita"),
  multi_edit: msg("Edita"),
  list_dir: msg("Lista"),
  project_map: msg("Mapa"),
  glob: msg("Busca ficheros"),
  grep: msg("Busca"),
  bash: msg("Ejecuta"),
  background: msg("Segundo plano"),
  webfetch: msg("Abre"),
  websearch: msg("Busca en internet"),
  todowrite: msg("Tareas"),
  todoread: msg("Tareas"),
  diagnostics: msg("Diagnósticos"),
  task: msg("Subagente"),
  skill: "Skill",
};

export function toolLabel(name: string): string {
  return Object.hasOwn(TOOL_LABEL, name) ? t(TOOL_LABEL[name]) : name;
}
