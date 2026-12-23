// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import dns from "node:dns/promises";
import net from "node:net";
import { msg, t } from "./i18n.js";
import { MAX_PDF_BYTES, isPdfResponse, readPdfUrl } from "./pdf.js";
import { type Tool, type ToolContext, rejected, truncate } from "./tools-base.js";

// Consultar internet: webfetch y websearch

// Convierte HTML en texto legible para el modelo (sin etiquetas, scripts ni estilos)
export function htmlToText(html: string): string {
  let text = html.replace(/<(script|style|noscript|svg|head|template)\b[\s\S]*?<\/\1>/gi, "");
  text = text.replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(/<h([1-6])[^>]*>/gi, (_match, level) => `\n\n${"#".repeat(Number(level))} `);
  text = text.replace(/<li[^>]*>/gi, "\n- ");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(p|div|h[1-6]|tr|pre|section|article|header|footer|blockquote|table|ul|ol)>/gi, "\n\n");
  text = text.replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(text: string): string {
  const entities: Record<string, string> = {
    nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
    aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", uuml: "ü",
    Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", Uuml: "Ü",
    iexcl: "¡", iquest: "¿", laquo: "«", raquo: "»", copy: "©", reg: "®", deg: "°", middot: "·",
    ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", euro: "€",
  };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (entities[code] !== undefined) {
      return entities[code];
    }
    const lower = code.toLowerCase();
    if (entities[lower] !== undefined) {
      return entities[lower];
    }
    try {
      if (lower.startsWith("#x")) {
        return String.fromCodePoint(parseInt(lower.slice(2), 16));
      }
      if (lower.startsWith("#")) {
        return String.fromCodePoint(Number(lower.slice(1)));
      }
    } catch {
      // número fuera de rango
    }
    return match;
  });
}

function webSignal(ctx: ToolContext): AbortSignal {
  const signals = [AbortSignal.timeout(30000)];
  if (ctx.signal) {
    signals.push(ctx.signal);
  }
  return AbortSignal.any(signals);
}

const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

export const webFetch: Tool = {
  name: "webfetch",
  description: msg("Descarga una página web (documentación, issues, APIs…) y la devuelve como texto plano. Solo http/https."),
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: msg("URL completa, por ejemplo https://nodejs.org/api/fs.html") },
    },
    required: ["url"],
  },
  permission: "web",
  readOnly: true,
  async run(args, ctx) {
    const url = String(args.url ?? "");
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return t`Error: URL inválida: ${url}`;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return t("Error: solo se admiten URLs http o https.");
    }
    // Una dirección de tu ordenador o de tu red se pregunta siempre, aunque tengas webfetch en allow: un texto
    // malicioso podría pedir al modelo que entre en tu router o en los datos de tu nube
    const internal = await isInternalHost(parsed.hostname);
    const title = internal ? t("Descargar una dirección de tu ordenador o de tu red") : t("Descargar página web");
    const reply = await ctx.ask({ kind: "web", title, preview: `GET ${parsed.href}`, subject: parsed.href, force: internal });
    if (!reply.allow) {
      return rejected(reply, t("descargar la página"));
    }
    // Las redirecciones se siguen a mano: una página de internet no puede mandarte a tu red sin que lo apruebes
    let current = parsed;
    let response: Response;
    for (let hop = 0; ; hop++) {
      response = await fetch(current, {
        signal: webSignal(ctx),
        redirect: "manual",
        headers: { "user-agent": "vipcode", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5" },
      });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location) {
        break;
      }
      if (hop >= 5) {
        return t("Error: demasiadas redirecciones.");
      }
      const next = new URL(location, current);
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        return t("Error: la página redirige a una dirección que no es http ni https.");
      }
      if (!internal && (await isInternalHost(next.hostname))) {
        const again = await ctx.ask({ kind: "web", title: t("La página redirige a una dirección de tu ordenador o de tu red"), preview: `GET ${next.href}`, subject: next.href, force: true });
        if (!again.allow) {
          return rejected(again, t("seguir la redirección"));
        }
      }
      current = next;
    }
    if (!response.ok) {
      return t`Error: HTTP ${response.status} ${response.statusText}`;
    }
    const type = response.headers.get("content-type") || "";
    if (isPdfResponse(type, current)) {
      return readPdfUrl(await readBytes(response, MAX_PDF_BYTES + 1), current, parsed.hash, ctx.signal);
    }
    if (type !== "" && !/text|json|xml|javascript/.test(type)) {
      return t`Error: tipo de contenido no soportado (${type})`;
    }
    let body = await readBody(response);
    if (/html/.test(type)) {
      body = htmlToText(body);
    }
    if (body === "") {
      body = t("(página vacía)");
    }
    return `${current.href}\n\n${truncate(body)}`;
  },
};

// Direcciones de tu ordenador o de tu red: localhost, 10.x, 192.168.x, la de los datos de las nubes (169.254.169.254)…
export function isInternalAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (net.isIPv6(ip)) {
    const words = ipv6Words(ip);
    // Una IPv4 metida en una IPv6 lleva al mismo sitio: ::ffff:127.0.0.1 (que también se escribe ::ffff:7f00:1), ::127.0.0.1,
    // la de NAT64 (64:ff9b::) y la de 6to4 (2002:). Con :: y ::1 sale 0.0.0.x, que también es este ordenador
    const start = words.slice(0, 5).every((word) => word === 0) && (words[5] === 0 || words[5] === 0xffff);
    const nat64 = words[0] === 0x64 && words[1] === 0xff9b;
    if (start || nat64 || words[0] === 0x2002) {
      const [high, low] = words[0] === 0x2002 ? words.slice(1, 3) : words.slice(6);
      return isInternalAddress([high >> 8, high & 255, low >> 8, low & 255].join("."));
    }
    // fc00::/7 (redes privadas), fe80::/10 (la red de al lado) y fec0::/10 (privadas, de las antiguas)
    return (words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xff80) === 0xfe80;
  }
  return false;
}

// Los ocho números de una IPv6, la escriban como la escriban
function ipv6Words(ip: string): number[] {
  const [head, tail] = new URL(`http://[${ip.replace(/%.*$/, "")}]/`).hostname.slice(1, -1).split("::");
  const numbers = (text = "") => (text === "" ? [] : text.split(":").map((word) => Number.parseInt(word, 16)));
  const first = numbers(head);
  const last = numbers(tail);
  return [...first, ...new Array(8 - first.length - last.length).fill(0), ...last];
}

// ¿Esta dirección lleva a tu ordenador o a tu red? (también si es un nombre que apunta a una IP interna)
export async function isInternalHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIP(host)) {
    return isInternalAddress(host);
  }
  if (host === "localhost" || /\.(localhost|local|internal|lan|home)$/.test(host) || !host.includes(".")) {
    return true;
  }
  try {
    return (await dns.lookup(host, { all: true })).some((entry) => isInternalAddress(entry.address));
  } catch {
    // Si no se resuelve, la descarga fallará igualmente
    return false;
  }
}

// Más que esto no se descarga (una página enorme agotaría la memoria)
const MAX_PAGE_BYTES = 5 * 1024 * 1024;

async function readBody(response: Response): Promise<string> {
  return (await readBytes(response, MAX_PAGE_BYTES)).toString("utf8");
}

async function readBytes(response: Response, max: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) {
    return Buffer.alloc(0);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    size += value.length;
    if (size >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks).subarray(0, max);
}

// Resultados de DuckDuckGo (versión HTML, sin clave)
export function parseSearchResults(html: string, max: number): { title: string; url: string; snippet: string }[] {
  const results: { title: string; url: string; snippet: string }[] = [];
  const blocks = html.split(/class="result__a"/).slice(1);
  for (const block of blocks) {
    const link = /href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link) {
      continue;
    }
    let url = decodeEntities(link[1]);
    const redirect = /[?&]uddg=([^&]+)/.exec(url);
    if (redirect) {
      url = decodeURIComponent(redirect[1]);
    }
    if (url.startsWith("//")) {
      url = `https:${url}`;
    }
    if (url.includes("duckduckgo.com/y.js")) {
      continue; // anuncios
    }
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    results.push({
      title: decodeEntities(link[2].replace(/<[^>]+>/g, "")).trim(),
      url,
      snippet: snippet ? decodeEntities(snippet[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "",
    });
    if (results.length >= max) {
      break;
    }
  }
  return results;
}

export const webSearch: Tool = {
  name: "websearch",
  description:
    msg("Busca en internet (DuckDuckGo) y devuelve títulos, enlaces y un resumen de cada resultado. Úsalo para encontrar documentación o errores; después lee la página que te interese con webfetch."),
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: msg("Lo que quieres buscar") },
      max_results: { type: "number", description: msg("Número de resultados (por defecto 8)") },
    },
    required: ["query"],
  },
  permission: "web",
  readOnly: true,
  async run(args, ctx) {
    const query = String(args.query ?? "").trim();
    if (query === "") {
      return t("Error: la búsqueda está vacía.");
    }
    const reply = await ctx.ask({ kind: "web", title: t("Buscar en internet"), preview: t`Buscar: ${query}`, subject: `search:${query}` });
    if (!reply.allow) {
      return rejected(reply, t("buscar en internet"));
    }
    const response = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      signal: webSignal(ctx),
      headers: { "user-agent": BROWSER_UA, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ q: query }).toString(),
    });
    if (!response.ok) {
      return t`Error: el buscador respondió HTTP ${response.status}`;
    }
    let max = 8;
    if (args.max_results && args.max_results > 0) {
      max = Math.min(20, Math.floor(args.max_results));
    }
    const results = parseSearchResults(await response.text(), max);
    if (results.length === 0) {
      return t("Sin resultados (o el buscador ha bloqueado la petición).");
    }
    return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join("\n\n");
  },
};
