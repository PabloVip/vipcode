// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Cómo se cuenta cada herramienta en pantalla y en las conversaciones guardadas
const TOOL_LABEL: Record<string, string> = {
  read_file: "Lee",
  write_file: "Escribe",
  edit_file: "Edita",
  multi_edit: "Edita",
  list_dir: "Lista",
  project_map: "Mapa",
  glob: "Busca ficheros",
  grep: "Busca",
  bash: "Ejecuta",
  background: "Segundo plano",
  webfetch: "Abre",
  websearch: "Busca en internet",
  todowrite: "Tareas",
  todoread: "Tareas",
  diagnostics: "Diagnósticos",
  task: "Subagente",
  skill: "Skill",
};

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] || name;
}
