// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// Recorre src/ y saca los textos: los que pasan por la traducción (t, msg, isText y afterText de src/i18n.ts) y los que
// parecen español y no pasan. Lo usa idiomas.test.mjs; a mano: node test/helpers/textos.mjs [src/fichero.ts…]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SyntaxKind as K } from "typescript/ast";
import { API } from "typescript/sync";

const ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..", "..");

export function sourceFiles(dir = "src") {
  const found = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...sourceFiles(file));
    } else if (/\.tsx?$/.test(entry.name) && !/^src\/i18n(\/|\.ts$)/.test(file)) {
      found.push(file);
    }
  }
  return found.sort();
}

// El texto de una plantilla con {n} donde van los valores, como en src/i18n.ts
function templateText(node) {
  return node.templateSpans.reduce((text, span, i) => `${text}{${i}}${span.literal.text}`, node.head.text);
}

function literalText(node) {
  if (node.kind === K.StringLiteral || node.kind === K.NoSubstitutionTemplateLiteral || node.kind === K.JsxText) {
    return node.text;
  }
  return node.kind === K.TemplateExpression ? templateText(node) : null;
}

const ACCENTS = /[áéíóúüñ¿¡«»]/i;
// Palabras que no son también inglés ni nombres de cosas del código
const WORDS =
  /(^|[^\p{L}\p{N}_./<-])(del?|la|el|los|las|con|sin|para|por|que|una?|en|se|tu|su|sus|tus|lo|al|es|son|hay|ya|muy|todo|todos|todas|este|esta|esto|ese|esa|pero|como|cuando|desde|hasta|entre|sobre|cada|otra?|otros|otras|nada|algo|ninguna?|modelos?|ficheros?|carpetas?|claves?|cambios?|tareas?|comandos?|ordenador|disponibles?|usando|elige|escribe|prueba|falta|faltan|error de|tarda|vale|gratis|nuevos?|nuevas?|borrado|creado|agente|agentes|herramientas?|aislado|cancelado|interrumpido|fijado|favoritos?|lista|sale|siguiente|hecho|empezar|terminal de|y|o)(?=$|[^\p{L}\p{N}_/>-])/iu;

export function looksSpanish(text) {
  const clean = text.replace(/\{\d+\}/g, " ");
  return ACCENTS.test(clean) || WORDS.test(clean);
}

// Lo que no ve nadie: los registros de depuración, las expresiones regulares y las comparaciones
const HIDDEN_CALLS = /^(debugLog|new RegExp|RegExp|path\.\w+|.*\.(startsWith|endsWith|includes|indexOf|split|has|get|replace|test|match))$/;
const COMPARISONS = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken]);

export function scan(files = sourceFiles()) {
  const api = new API();
  // key → dónde se usa; prefixes: las que sirven para reconocer un texto
  const used = new Map();
  const prefixes = new Set();
  const loose = [];
  const wrong = [];
  try {
    for (const file of files) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      const result = api.createSourceFile(path.join(ROOT, file), text);
      const source = result.sourceFile ?? result;
      const line = (node) => text.slice(0, text.length - text.slice(node.pos).trimStart().length).split("\n").length;
      const use = (node, key) => used.set(key, [...(used.get(key) ?? []), `${file}:${line(node)}`]);
      // Un texto que no se enseña: solo se mira lo que lleve dentro
      const visitHidden = (node) => {
        if (node.kind === K.TemplateExpression) {
          node.templateSpans.forEach((span) => visit(span.expression));
        } else if (literalText(node) === null) {
          visit(node);
        }
      };
      const visit = (node) => {
        if (node.kind === K.ImportDeclaration || node.kind === K.ExportDeclaration || node.kind === K.LiteralType || node.kind === K.RegularExpressionLiteral) {
          return;
        }
        if (node.kind === K.TaggedTemplateExpression && node.tag.text === "t") {
          use(node, literalText(node.template));
          node.template.templateSpans?.forEach((span) => visit(span.expression));
          return;
        }
        if (node.kind === K.CallExpression) {
          const name = node.expression.text;
          if (name === "t" || name === "msg" || name === "isText" || name === "afterText") {
            const last = node.arguments[node.arguments.length - 1];
            const key = last.kind === K.TemplateExpression ? null : literalText(last);
            if (key !== null) {
              use(node, key);
              if (name === "isText" || name === "afterText") {
                prefixes.add(key);
              }
            } else if (last.kind === K.TemplateExpression) {
              wrong.push(`${file}:${line(node)}: ${name}(\`…\${…}\`): con valores dentro es t\`…\`, sin paréntesis`);
            }
            node.arguments.forEach((item) => (item === last && key !== null ? undefined : visit(item)));
            return;
          }
          if (HIDDEN_CALLS.test(text.slice(node.expression.pos, node.expression.end).trim())) {
            // Los argumentos que son texto no se enseñan; lo que tengan dentro, sí se mira
            visit(node.expression);
            node.arguments.forEach(visitHidden);
            return;
          }
        }
        if (node.kind === K.BinaryExpression && COMPARISONS.has(node.operatorToken.kind)) {
          visitHidden(node.left);
          visitHidden(node.right);
          return;
        }
        if (node.kind === K.CaseClause) {
          node.statements.forEach(visit);
          return;
        }
        if (node.kind === K.PropertyAssignment) {
          // Con el nombre calculado, [msg("…")]: es una clave más
          if (node.name.kind === K.ComputedPropertyName) {
            visit(node.name);
          }
          visit(node.initializer);
          return;
        }
        const own = literalText(node);
        if (own !== null && own.trim() !== "" && looksSpanish(own)) {
          loose.push({ file, line: line(node), text: own });
        }
        node.forEachChild(visit);
      };
      source.forEachChild(visit);
    }
  } finally {
    api.close();
  }
  return { used, prefixes, loose, wrong };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { used, loose, wrong } = scan(process.argv.length > 2 ? process.argv.slice(2) : undefined);
  for (const item of loose) {
    console.log(`${item.file}:${item.line}: ${JSON.stringify(item.text)}`);
  }
  console.log(`${used.size} textos con traducción, ${loose.length} sin ella${wrong.length > 0 ? `\n${wrong.join("\n")}` : ""}`);
}
