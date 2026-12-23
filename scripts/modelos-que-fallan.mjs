// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Qué modelos existen pero no funcionan, según un resultado del banco de tareas. El banco (banco-tareas.mjs) apunta cada vez
// que un modelo falla y cada vez que contesta; la vigilancia diaria (vigilar.mjs) lee el último resultado y a los que
// fallaban casi siempre les pregunta con más cuidado antes de darlos por buenos.

// Los avisos del router son «proveedor/modelo: qué ha pasado → qué hago» (src/router.ts)
const NOTICE = /^(\S+\/\S+): ([\s\S]+) → [^→]+$/;
// Lo que no dice nada de si el modelo está roto: se ha acabado el cupo, está saturado o tarda, no hay conexión, es cosa de la
// clave o la conversación no le cabe
const NOT_BROKEN = /límite|sin créditos|plan gratis|saturado|no ha empezado a contestar|dejó de responder|no responde|sin conexión|clave|sin acceso|demasiado larga/i;

// Falla casi siempre: al menos estas veces, en al menos estas tareas (una conversación rara no basta) y casi sin contestar nunca
const MIN_FAILED = 3;
const MIN_TASKS = 2;
const MIN_SHARE = 0.8;

// Los fallos que hay en los avisos de una tarea, contados: [{ model, detail, times }]
export function failuresOf(notices) {
  const found = new Map();
  for (const notice of notices) {
    const match = NOTICE.exec(String(notice).trim());
    if (match) {
      const [, model, detail] = match;
      const key = `${model}\n${detail}`;
      const entry = found.get(key) || { model, detail, times: 0 };
      entry.times++;
      found.set(key, entry);
    }
  }
  return [...found.values()];
}

// Los modelos que fallaron casi siempre en un resultado del banco: cuántas veces de cuántas y qué decían. Los resultados
// de antes no traen las cuentas: se sacan de los avisos que guardaban (solo los últimos de cada tarea)
export function failingModels(result) {
  const totals = new Map();
  const total = (model) => {
    if (!totals.has(model)) {
      totals.set(model, { failed: 0, answered: 0, tasks: 0, details: new Map() });
    }
    return totals.get(model);
  };
  for (const run of Array.isArray(result?.runs) ? result.runs : []) {
    const failures = Array.isArray(run?.failures) ? run.failures : failuresOf(Array.isArray(run?.notices) ? run.notices : []);
    const failedHere = new Set();
    for (const { model, detail, times } of failures) {
      if (typeof model !== "string" || typeof detail !== "string" || !Number.isInteger(times) || times < 1 || NOT_BROKEN.test(detail)) {
        continue;
      }
      const entry = total(model);
      entry.failed += times;
      entry.tasks += failedHere.has(model) ? 0 : 1;
      entry.details.set(detail, (entry.details.get(detail) || 0) + times);
      failedHere.add(model);
    }
    const answers = Array.isArray(run?.answers) ? run.answers : (Array.isArray(run?.models) ? run.models : []).map((model) => ({ model, times: 1 }));
    for (const { model, times } of answers) {
      if (typeof model === "string" && Number.isInteger(times) && times > 0) {
        total(model).answered += times;
      }
    }
  }
  return [...totals]
    .filter(([, entry]) => entry.failed >= MIN_FAILED && entry.tasks >= MIN_TASKS && entry.failed >= (entry.failed + entry.answered) * MIN_SHARE)
    .map(([model, entry]) => ({
      model,
      failed: entry.failed,
      asked: entry.failed + entry.answered,
      detail: [...entry.details].sort((a, b) => b[1] - a[1])[0][0],
    }))
    .sort((a, b) => b.failed - a.failed);
}
