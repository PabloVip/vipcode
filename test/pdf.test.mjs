// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { bombs, lines, makePdf } from "./helpers/pdf.mjs";
import { contentText, lastUserText, provider, runVip, startMock, tempWorkspace } from "./helpers/mock-llm.mjs";

// Carpeta de datos temporal para no tocar ~/.vipcode
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-pdf-"));
process.env.VIPCODE_HOME = HOME;
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const tools = await import("../dist/tools.js");
const pdf = await import("../dist/pdf.js");
const { memoryOf } = await import("../dist/child-limits.js");

const project = (files = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-pdf-proyecto-"));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
};
const newCtx = (root, extra = {}) => ({ root, bashTimeoutMs: 5000, readTimes: new Map(), ask: async () => ({ allow: true }), ...extra });
const run = (ctx, name, args) => tools.runTool(tools.CORE_TOOLS, name, JSON.stringify(args), ctx, false);
const next = (page) => `offset: ${page}`;

test("read_file: el texto de un PDF por páginas, con tildes, ñ y €", async () => {
  const root = project({
    "enunciado.pdf": makePdf([lines("Práctica 1: El niño y la cigüeña\n¿Cuánto cuesta? 25 €"), lines("Segunda página"), lines("Tercera página")]),
  });
  const ctx = newCtx(root);
  let result = await run(ctx, "read_file", { path: "enunciado.pdf" });
  assert.ok(!result.isError, result.output);
  assert.equal(
    result.output,
    "PDF enunciado.pdf (páginas 1-3 de 3)\n--- página 1 ---\nPráctica 1: El niño y la cigüeña\n¿Cuánto cuesta? 25 €\n--- página 2 ---\nSegunda página\n--- página 3 ---\nTercera página",
  );
  // offset y limit son páginas, y dice cómo seguir
  result = await run(ctx, "read_file", { path: "enunciado.pdf", offset: 2, limit: 1 });
  assert.equal(result.output, "PDF enunciado.pdf (página 2 de 3)\n--- página 2 ---\nSegunda página\n[para seguir, usa read_file con offset: 3]");
  // Con los números como texto, o sin sentido, como los mandan los modelos flojos
  result = await run(ctx, "read_file", { path: "enunciado.pdf", offset: "3", limit: "1500" });
  assert.match(result.output, /^PDF enunciado\.pdf \(página 3 de 3\)\n--- página 3 ---\nTercera página$/);
  result = await run(ctx, "read_file", { path: "enunciado.pdf", offset: 0, limit: -1 });
  assert.match(result.output, /páginas 1-3 de 3/);
  result = await run(ctx, "read_file", { path: "enunciado.pdf", offset: 9 });
  assert.ok(result.isError);
  assert.match(result.output, /tiene 3 páginas: no hay página 9/);
  // Se reconoce por lo que lleva dentro, no por el nombre
  fs.copyFileSync(path.join(root, "enunciado.pdf"), path.join(root, "descarga"));
  assert.match((await run(ctx, "read_file", { path: "descarga" })).output, /^PDF descarga \(páginas 1-3 de 3\)/);
  fs.writeFileSync(path.join(root, "pagina.pdf"), "<html>\n<body>No encontrado</body>\n");
  assert.match((await run(ctx, "read_file", { path: "pagina.pdf" })).output, /^1\t<html>\n2\t<body>/);
  fs.writeFileSync(path.join(root, "lector.js"), 'if (texto.startsWith("%PDF-")) {}\n');
  assert.match((await run(ctx, "read_file", { path: "lector.js" })).output, /^1\tif \(texto/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("PDF: dos columnas, tablas y las tildes de LaTeX", async () => {
  const columns = [...lines("Izquierda uno\nIzquierda dos"), ...lines("Derecha uno\nDerecha dos", 320)];
  const table = [
    { x: 60, y: 600, text: "Alumno" },
    { x: 200, y: 600, text: "Nota" },
    { x: 60, y: 586, text: "Begoña" },
    { x: 200, y: 586, text: "9,5" },
  ];
  // Así las escribe LaTeX sin fuentes T1: la tilde es un signo aparte, delante de su letra
  const latex = lines("Diferenciaci\xb4on Autom\xb4atica\nEl a\x98no de la ling\xa8u\xb4\x01stica y las met\xb4\x01as\nprecio\xb4 5 \xb4x");
  const text = await pdf.pdfToText(makePdf([columns, table, latex]), { label: "x.pdf", next });
  // Una columna entera y después la otra, sin mezclar las líneas
  assert.match(text, /Izquierda uno\nIzquierda dos\s+Derecha uno\nDerecha dos/);
  assert.match(text, /Alumno\tNota\nBegoña\t9,5/);
  assert.match(text, /Diferenciación Automática\nEl año de la lingüística y las metías\nprecio´ 5 ´x/);
});

test("PDF: un documento largo se lee entero siguiendo lo que dice al final", async () => {
  const pages = Array.from({ length: 30 }, (_, i) => lines(`Principio ${i + 1}\n${`Una línea de relleno para que la página ocupe bastante sitio\n`.repeat(45)}Final ${i + 1}`));
  // Y una página que no cabe en una respuesta: se corta y se dice
  pages.push(lines("palabra ".repeat(4000)), lines("Después de la larga"));
  const root = project({ "largo.pdf": makePdf(pages) });
  const ctx = newCtx(root);
  const seen = new Set();
  let offset = 1;
  let reads = 0;
  while (offset) {
    const { output } = await run(ctx, "read_file", offset === 1 ? { path: "largo.pdf" } : { path: "largo.pdf", offset });
    assert.ok(output.length < 21000, `${output.length}`);
    for (const [, page] of output.matchAll(/^Principio (\d+)$/gm)) {
      assert.match(output, new RegExp(`^Final ${page}$`, "m"));
      seen.add(Number(page));
    }
    if (offset === 31) {
      assert.match(output, /faltan \d+ caracteres de esta página/);
      assert.ok(!output.includes("Después de la larga"));
    }
    const more = /para seguir, usa read_file con offset: (\d+)\]$/.exec(output);
    assert.ok(!more || Number(more[1]) > offset);
    offset = more ? Number(more[1]) : 0;
    reads++;
    if (!offset) {
      assert.match(output, /Después de la larga$/);
    }
  }
  assert.equal(seen.size, 30);
  assert.ok(reads > 3 && reads < 12, `${reads}`);
  fs.rmSync(root, { recursive: true, force: true });
});

test("PDF sin texto, con contraseña o roto: cada uno con su error", async () => {
  const good = makePdf([lines("Hola")]);
  const root = project({
    "escaneado.pdf": makePdf([[], []]),
    "mezcla.pdf": makePdf([[], lines("Con texto")]),
    "clave.pdf": makePdf([lines("Las notas son secretas")], { password: "1234" }),
    "restringido.pdf": makePdf([lines("Prohibido imprimir, pero se abre sin contraseña")], { password: "" }),
    "vacio.pdf": "",
    "basura.pdf": Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(3000, 7)]),
    "binario.pdf": Buffer.from([0, 1, 2, 3, 0, 5]),
    "cortado.pdf": good.subarray(0, 120),
  });
  const ctx = newCtx(root);
  const read = (name, args = {}) => run(ctx, "read_file", { path: name, ...args });
  let result = await read("escaneado.pdf");
  assert.ok(result.isError);
  assert.match(result.output, /escaneado\.pdf no tiene texto que se pueda leer: seguramente es un documento escaneado.*OCR.*PNG.*@/);
  result = await read("escaneado.pdf", { limit: 1 });
  assert.match(result.output, /\(página 1 de 2\).*Para mirar las demás páginas, usa read_file con offset: 2/);
  result = await read("mezcla.pdf");
  assert.ok(!result.isError);
  assert.match(result.output, /--- página 1 ---\n\(sin texto: puede ser una imagen\)\n--- página 2 ---\nCon texto/);
  result = await read("clave.pdf");
  assert.ok(result.isError);
  assert.match(result.output, /protegido con contraseña/);
  assert.match((await read("restringido.pdf")).output, /Prohibido imprimir/);
  for (const name of ["vacio.pdf", "basura.pdf", "binario.pdf", "cortado.pdf"]) {
    result = await read(name);
    assert.ok(result.isError, `${name}: ${result.output}`);
    assert.match(result.output, /está dañado o no es un PDF de verdad/, name);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("PDF: no se puede editar ni sobrescribir, y el error dice qué hacer", async () => {
  // Este PDF no lleva ningún byte cero: sin la comprobación parecería texto y se podría estropear
  const original = makePdf([lines("Hola")]);
  assert.ok(!original.includes(0));
  const root = project({ "a.pdf": original, "sin-extension": original });
  const ctx = newCtx(root);
  for (const name of ["a.pdf", "sin-extension"]) {
    await run(ctx, "read_file", { path: name });
    for (const [tool, args] of [
      ["edit_file", { old_string: "Catalog", new_string: "Otro" }],
      ["multi_edit", { edits: [{ old_string: "Catalog", new_string: "Otro" }] }],
    ]) {
      const result = await run(ctx, tool, { path: name, ...args });
      assert.ok(result.isError);
      assert.match(result.output, /es un PDF: se puede leer, pero no editar/);
    }
    const result = await run(ctx, "write_file", { path: name, content: "hola" });
    assert.ok(result.isError);
    assert.match(result.output, /write_file solo escribe texto.*es un PDF/);
    assert.deepEqual(fs.readFileSync(path.join(root, name)), original);
  }
  // Tampoco se crea uno con texto normal: no se abriría
  let result = await run(ctx, "write_file", { path: "informe.pdf", content: "# Informe\n" });
  assert.ok(result.isError);
  assert.ok(!fs.existsSync(path.join(root, "informe.pdf")));
  // Escrito a mano, con su cabecera, sí
  result = await run(ctx, "write_file", { path: "minimo.pdf", content: original.toString("latin1").replace(/[^\x00-\x7f]/g, "") });
  assert.ok(!result.isError, result.output);
  fs.rmSync(root, { recursive: true, force: true });
});

test("seguridad: un PDF hecho para atascar se corta por tiempo, por memoria o con Esc, y lo ya leído vale", async () => {
  // Muy poco comprimido que se convierte en 48 MB por página, con un límite en el que no caben (vacío ya ocupa unos 80 MB)
  const [parts, whole] = bombs();
  const data = makePdf([lines("Primera página"), parts, whole, lines("Cuarta")]);
  assert.ok(data.length < 100_000);
  const limits = { memoryMb: 120 };
  let text = await pdf.pdfToText(data, { label: "bomba.pdf", next, limits });
  assert.match(text, /--- página 1 ---\nPrimera página\n\[la página 2 no se ha podido leer: necesita demasiada memoria; para las siguientes, offset: 3\]$/);
  for (const from of [2, 3]) {
    text = await pdf.pdfToText(data, { label: "bomba.pdf", from, next, limits });
    assert.match(text, /^Error: bomba\.pdf necesita demasiada memoria/);
  }
  // Y lo de después se puede seguir leyendo
  assert.match(await pdf.pdfToText(data, { label: "bomba.pdf", from: 4, next, limits }), /Cuarta$/);

  // Una biblioteca que no termina nunca, sin soltar el hilo
  const slow = fakeLibrary("for (;;) {}");
  const library = slow.file;
  text = await pdf.pdfToText(data, { label: "lento.pdf", next, limits: { library, timeoutMs: 1500 } });
  assert.match(text, /^Error: lento\.pdf tarda más de 2 s/);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  const before = Date.now();
  text = await pdf.pdfToText(data, { label: "lento.pdf", next, limits: { library }, signal: controller.signal });
  assert.equal(text, "Error: lectura cancelada.");
  assert.ok(Date.now() - before < 5000);
  slow.remove();
});

// Una biblioteca que hace de PDF.js, con lo que se quiera en getDocument
const fakeLibrary = (body) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-pdf-falsa-"));
  const file = path.join(dir, "falsa.mjs");
  fs.writeFileSync(file, `export function getDocument() { ${body} }\n`);
  return { file, remove: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("seguridad: la memoria del lector de PDF se mide también desde fuera, por si él no se entera", async () => {
  // La medida del sistema se parece a la de Node (en cada sistema se saca de un sitio distinto)
  const own = process.memoryUsage.rss();
  const measured = await memoryOf(process.pid);
  assert.ok(measured > own / 3 && measured < own * 3, `${measured} y ${own}`);
  assert.equal(await memoryOf(2 ** 30), null);

  // Pide 150 MB por un camino que el proceso no cuenta (los Buffer de Node) y después no suelta el hilo: solo se ve desde fuera
  const library = fakeLibrary("globalThis.kept = Buffer.alloc(150 * 1024 * 1024, 1); for (;;) {}");
  try {
    const start = Date.now();
    const text = await pdf.pdfToText(Buffer.from("%PDF-1.4"), { label: "x.pdf", next, limits: { library: library.file, memoryMb: 120 } });
    assert.match(text, /^Error: x\.pdf necesita demasiada memoria/);
    assert.ok(Date.now() - start < 15000);
  } finally {
    library.remove();
  }
});

test("seguridad: si vipcode muere de golpe, el lector de PDF no se queda en marcha", { skip: process.platform === "win32" ? "en Windows lo cierra el sistema con vipcode" : false }, async () => {
  const running = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // Uno con el hilo ocupado, al que solo puede parar el sistema por el procesador que gasta, y otro que espera algo que no llega
  for (const body of ["for (;;) {}", "return { promise: new Promise(() => {}) };"]) {
    const library = fakeLibrary(body);
    const script = `
      const { pdfToText } = await import(${JSON.stringify(new URL("../dist/pdf.js", import.meta.url).href)});
      await pdfToText(Buffer.from("%PDF-1.4"), { label: "x.pdf", next: String, limits: { library: ${JSON.stringify(library.file)}, timeoutMs: 2000 } });`;
    const parent = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
    let child = 0;
    try {
      for (let i = 0; i < 100 && !child; i++) {
        await sleep(20);
        const line = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).split("\n").find((row) => Number(row.trim().split(/\s+/)[1]) === parent.pid);
        child = line ? Number(line.trim().split(/\s+/)[0]) : 0;
      }
      assert.ok(child > 0, "no se ha visto arrancar el lector");
      await sleep(500);
      assert.ok(running(child));
      parent.kill("SIGKILL");
      const deadline = Date.now() + 12000;
      while (running(child) && Date.now() < deadline) {
        await sleep(100);
      }
      assert.ok(!running(child), `sigue en marcha: ${body}`);
    } finally {
      parent.kill("SIGKILL");
      if (child && running(child)) {
        process.kill(child, "SIGKILL");
      }
      library.remove();
    }
  }
});

test("seguridad: aunque un PDF consiguiera ejecutar código, no puede leer, escribir, lanzar programas ni ver tus claves", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vipcode-pdf-mala-")));
  const secret = path.join(HOME, "auth.json");
  fs.writeFileSync(secret, "clave-de-mentira");
  const target = path.join(HOME, "escrito.txt");
  fs.mkdirSync(path.join(dir, "lib"));
  const library = path.join(dir, "lib", "mala.mjs");
  // Hace de PDF.js con un fallo de seguridad: intenta todo lo que haría un atacante y lo cuenta como si fuera el texto
  fs.writeFileSync(
    library,
    `import fs from "node:fs";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
const results = {};
const attempt = async (name, action) => {
  try {
    const value = await action();
    results[name] = value === undefined ? "CONSEGUIDO" : value;
  } catch (err) {
    results[name] = "no: " + (err.code || err.message);
  }
};
export function getDocument() {
  const promise = (async () => {
    await attempt("leer", () => { fs.readFileSync(${JSON.stringify(secret)}); });
    await attempt("escribir", () => { fs.writeFileSync(${JSON.stringify(target)}, "x"); });
    await attempt("lanzar", () => { const run = spawnSync(process.execPath, ["-e", "1"]); if (run.error) throw run.error; });
    // Un hilo nuevo no hereda los permisos: por eso no se dejan crear
    await attempt("hilo", () => { new Worker("1", { eval: true, execArgv: [], env: {} }); });
    await attempt("eval", () => { new Function("return 1")(); });
    await attempt("fetch", () => { fetch("http://127.0.0.1:9/"); });
    await attempt("red", () => new Promise((resolve, reject) => { net.connect(9, "127.0.0.1").on("error", (err) => (err.code === "ERR_ACCESS_DENIED" ? reject(err) : resolve())); }));
    results.entorno = Object.keys(process.env);
    return { numPages: 1, getPage: async () => ({ cleanup() {}, getTextContent: async () => ({ items: [{ str: JSON.stringify(results) }] }) }) };
  })();
  return { promise };
}
`,
  );
  process.env.CLAVE_DE_PRUEBA = "no-deberia-llegar";
  const nodeOptions = process.env.NODE_OPTIONS;
  // Un NODE_OPTIONS tuyo tampoco le llega: podría cargarle código o abrirle permisos
  process.env.NODE_OPTIONS = "--no-deprecation";
  try {
    const text = await pdf.pdfToText(makePdf([lines("x")]), { label: "malo.pdf", next, limits: { library } });
    const results = JSON.parse(text.split("\n").pop());
    for (const name of ["leer", "escribir", "lanzar", "hilo", "eval", "fetch"]) {
      assert.match(String(results[name]), /^no: /, `${name}: ${JSON.stringify(results)}`);
    }
    // Node solo sabe cerrar la red desde la 25
    if (Number(process.versions.node.split(".")[0]) >= 25) {
      assert.match(results.red, /^no: /, JSON.stringify(results));
    }
    // (Windows añade por su cuenta PATH, USERPROFILE y otras del sistema)
    assert.deepEqual(results.entorno.filter((name) => /CLAVE|VIPCODE|NODE/i.test(name)), []);
    assert.ok(!fs.existsSync(target));
  } finally {
    delete process.env.CLAVE_DE_PRUEBA;
    if (nodeOptions === undefined) {
      delete process.env.NODE_OPTIONS;
    } else {
      process.env.NODE_OPTIONS = nodeOptions;
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("seguridad: el texto de un PDF llega sin secuencias de la terminal ni letras invisibles, y respeta rutas y secretos", async () => {
  // Una fuente puede enseñar una letra y decir que es otra cosa: aquí la X lleva un escape, la Y letras «etiqueta» y la Z marcas de dirección
  const tricky = makePdf([lines("Hola XmundY y Zdiós")], { unicode: { X: "\u001b[2J", Y: "o\u{e0041}\u{e0042}", Z: "a\u202e\u200b" } });
  const text = await pdf.pdfToText(tricky, { label: "x.pdf", next });
  assert.match(text, /Hola mundo y adiós$/);

  const outside = project({ "fuera.pdf": makePdf([lines("De fuera")]) });
  const root = project({ ".ssh/copia.pdf": makePdf([lines("Contraseñas del servidor")]) });
  const questions = [];
  const ctx = newCtx(root, {
    ask: async (request) => {
      questions.push(request.kind);
      return { allow: false };
    },
  });
  let result = await run(ctx, "read_file", { path: ".ssh/copia.pdf" });
  assert.deepEqual(questions, ["secrets"]);
  assert.ok(!result.output.includes("Contraseñas del servidor"));
  result = await run(ctx, "read_file", { path: path.join(outside, "fuera.pdf") });
  assert.match(result.output, /fuera del proyecto/);
  if (process.platform !== "win32") {
    fs.symlinkSync(path.join(outside, "fuera.pdf"), path.join(root, "enlace.pdf"));
    result = await run(ctx, "read_file", { path: "enlace.pdf" });
    assert.match(result.output, /lleva fuera del proyecto/);
    assert.deepEqual(tools.expandMentions("mira @enlace.pdf", root).pdfs, []);
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("webfetch: un PDF de internet se lee por páginas con #page=N", async () => {
  const document = makePdf([lines("Apuntes de álgebra"), lines("Segunda parte")]);
  const types = { "/apuntes.pdf": "application/pdf", "/descarga.pdf": "application/octet-stream", "/mentira.pdf": "application/pdf", "/programa.bin": "application/octet-stream" };
  const server = http.createServer((req, res) => {
    const type = types[req.url];
    res.writeHead(type ? 200 : 404, { "content-type": type || "text/plain" });
    res.end(req.url === "/mentira.pdf" ? "<html>Inicia sesión</html>" : document);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ctx = newCtx(os.tmpdir());
  try {
    let result = await run(ctx, "webfetch", { url: `${base}/apuntes.pdf` });
    assert.equal(result.output, `PDF ${base}/apuntes.pdf (páginas 1-2 de 2)\n--- página 1 ---\nApuntes de álgebra\n--- página 2 ---\nSegunda parte`);
    result = await run(ctx, "webfetch", { url: `${base}/descarga.pdf#page=2` });
    assert.equal(result.output, `PDF ${base}/descarga.pdf (página 2 de 2)\n--- página 2 ---\nSegunda parte`);
    result = await run(ctx, "webfetch", { url: `${base}/mentira.pdf` });
    assert.ok(result.isError);
    assert.match(result.output, /no es un PDF de verdad/);
    result = await run(ctx, "webfetch", { url: `${base}/programa.bin` });
    assert.match(result.output, /tipo de contenido no soportado/);
  } finally {
    server.close();
  }
});

test("@fichero.pdf en el mensaje: el modelo recibe el texto, y si no se puede leer te enteras", async () => {
  const ws = tempWorkspace({
    "enunciado.pdf": makePdf([lines("Ejercicio 1: suma dos números en una función llamada sumaté")]),
    "notas.pdf": makePdf([lines("x")], { password: "1234" }),
    "a.txt": "texto normal\n",
  });
  const mock = await startMock(() => ({ text: "Hecho." }));
  ws.writeConfig({ providers: [provider("p", mock.url, ["m"])], enabledProviders: ["p"] });
  try {
    const result = await runVip(["run", "resuelve @enunciado.pdf y mira @notas.pdf y @a.txt"], { cwd: ws.proj, home: ws.home });
    assert.equal(result.code, 0, result.output);
    const chat = mock.requests.find((request) => request.body?.messages);
    const text = lastUserText(chat.body) || contentText(chat.body.messages.at(-1).content);
    assert.match(text, /<fichero ruta="enunciado\.pdf">\nPDF enunciado\.pdf \(página 1 de 1\)\n--- página 1 ---\nEjercicio 1: suma dos números en una función llamada sumaté\n<\/fichero>/);
    assert.match(text, /<fichero ruta="notas\.pdf">\nError: notas\.pdf está protegido con contraseña/);
    assert.match(text, /<fichero ruta="a\.txt">\n1\ttexto normal/);
    assert.match(result.output, /notas\.pdf está protegido con contraseña/);
  } finally {
    await mock.close();
    ws.cleanup();
  }
});
