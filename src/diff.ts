// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from "./i18n.js";
// Las diferencias entre dos textos, línea a línea: lo que se enseña de cada edición

interface DiffLine {
  type: " " | "-" | "+";
  text: string;
  // Número de línea en el fichero nuevo (o en el viejo si es una línea quitada)
  line: number;
}

// Las operaciones del diff por líneas (iguales, quitadas y añadidas), en orden
function diffOps(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split("\n");
  const b = newText.split("\n");

  // Quitamos lo común al principio y al final para que el cálculo sea pequeño
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const ops: DiffLine[] = [];
  let lineA = 1;
  let lineB = 1;
  const keep = (text: string) => {
    ops.push({ type: " ", text, line: lineB });
    lineA++;
    lineB++;
  };
  const remove = (text: string) => {
    ops.push({ type: "-", text, line: lineA });
    lineA++;
  };
  const add = (text: string) => {
    ops.push({ type: "+", text, line: lineB });
    lineB++;
  };

  for (let i = 0; i < start; i++) {
    keep(a[i]);
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m <= 4000000) {
    // lcs[i][j] = longitud de la subsecuencia común más larga de midA[i..] y midB[j..]
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          lcs[i][j] = lcs[i + 1][j + 1] + 1;
        } else {
          lcs[i][j] = Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        keep(midA[i]);
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) {
        remove(midA[i]);
        i++;
      } else {
        add(midB[j]);
        j++;
      }
    }
  } else {
    // Demasiado grande para compararlo línea a línea: todo lo viejo fuera y todo lo nuevo dentro
    for (const line of midA) {
      remove(line);
    }
    for (const line of midB) {
      add(line);
    }
  }

  for (let i = endA; i < a.length; i++) {
    keep(a[i]);
  }
  return ops;
}

// Cuántas líneas se añaden y se quitan de verdad (el diff que se enseña puede ir recortado)
export function diffCounts(oldText: string, newText: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const op of diffOps(oldText, newText)) {
    if (op.type === "+") {
      added++;
    } else if (op.type === "-") {
      removed++;
    }
  }
  return { added, removed };
}

// Diff por líneas al estilo de git: solo los trozos que cambian, con unas líneas de contexto (lo colorea la UI)
export function unifiedDiff(oldText: string, newText: string, context = 3, maxLines = 120): string {
  const ops = diffOps(oldText, newText);

  // Marcamos qué líneas se muestran: los cambios y su contexto
  const visible = new Array<boolean>(ops.length).fill(false);
  for (let k = 0; k < ops.length; k++) {
    if (ops[k].type !== " ") {
      for (let c = Math.max(0, k - context); c <= Math.min(ops.length - 1, k + context); c++) {
        visible[c] = true;
      }
    }
  }

  const out: string[] = [];
  let changed = 0;
  for (let k = 0; k < ops.length; k++) {
    if (!visible[k]) {
      continue;
    }
    if (k === 0 || !visible[k - 1]) {
      out.push(t`@@ línea ${ops[k].line} @@`);
    }
    if (ops[k].type === " ") {
      out.push(`  ${ops[k].text}`);
    } else {
      out.push(`${ops[k].type} ${ops[k].text}`);
      changed++;
    }
  }

  if (changed === 0) {
    return t("(sin cambios)");
  }
  if (out.length > maxLines) {
    return t`${out.slice(0, maxLines).join("\n")}\n[… ${out.length - maxLines} líneas más del diff]`;
  }
  return out.join("\n");
}
