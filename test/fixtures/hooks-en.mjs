// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Ejecuta hooks de verdad con la shell de VIPCODE_SHELL (vipcode la elige una vez por proceso: por eso va aparte) y escribe en
// un fichero cómo han ido. Lo lanza test/hooks-windows.test.mjs: node hooks-en.mjs <casos.json> <resultados.json>
import fs from "node:fs";

const { runHook } = await import("../../dist/hooks.js");
const [casesFile, resultFile] = process.argv.slice(2);
const results = [];
for (const { hook, run } of JSON.parse(fs.readFileSync(casesFile, "utf8"))) {
  const started = Date.now();
  const { code, output, reason, error } = await runHook(hook, run);
  results.push({ code, output, reason, error, ms: Date.now() - started });
}
fs.writeFileSync(resultFile, JSON.stringify(results));
