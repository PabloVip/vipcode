// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { type Folder, type Json, editorServers, invalid, isObject } from "./acp-content.js";
import { AcpSession, type SessionDefaults } from "./acp-session.js";
import { t } from "./i18n.js";
import { JsonRpcPeer, RPC, RpcError, type RpcHandlers, type RpcId } from "./jsonrpc.js";
import { VERSION } from "./meta.js";
import { showLine } from "./sanitize.js";
import { type Session, deleteSession, listSessions, loadSession, sessionTitle } from "./session.js";

// vipcode como agente de un editor (Zed, JetBrains, Neovim…) con el Agent Client Protocol, versión 1:
// https://agentclientprotocol.com. Aquí, lo que pide el editor; cada conversación está en acp-session.ts

const PROTOCOL_VERSION = 1;
// Conversaciones por página en session/list
const PAGE = 50;

// Dos formas de escribir la misma carpeta (un enlace simbólico, otras mayúsculas) son la misma
function realFolder(folder: string): string {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
}

function openFolder(cwd: unknown): Folder {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
    throw invalid(t("«cwd» tiene que ser la ruta absoluta de una carpeta."));
  }
  const root = realFolder(cwd);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw invalid(t`No existe la carpeta ${showLine(cwd)}.`);
  }
  return { cwd, root };
}

export class AcpServer implements RpcHandlers {
  readonly peer: JsonRpcPeer;
  private readonly sessions = new Map<string, AcpSession>();
  // Los mensajes en marcha, para «$/cancel_request»
  private readonly prompts = new Map<RpcId, AcpSession>();
  private client: Json | null = null;

  constructor(
    write: (text: string) => void,
    private readonly defaults: SessionDefaults,
  ) {
    this.peer = new JsonRpcPeer(write, this);
  }

  async request(method: string, raw: unknown, id: RpcId, after: (run: () => void) => void): Promise<unknown> {
    const params = raw === undefined || raw === null ? {} : raw;
    if (!isObject(params)) {
      throw invalid(t("Los parámetros tienen que ser un objeto."));
    }
    if (method === "initialize") {
      return this.initialize(params);
    }
    if (!this.client) {
      throw new RpcError(RPC.invalidRequest, t("Antes de nada hay que mandar «initialize»."));
    }
    switch (method) {
      case "authenticate":
        // Nadie tiene que identificarse: vipcode funciona sin claves, y las que tengas las lee él
        throw invalid(t("vipcode no pide iniciar sesión."));
      case "session/new": {
        const session = this.open(openFolder(params.cwd), params);
        after(() => session.sendCommands());
        return { sessionId: session.id, ...session.state() };
      }
      case "session/load":
      case "session/resume": {
        const session = await this.reopen(params);
        if (method === "session/load") {
          session.replay();
        }
        after(() => session.sendCommands());
        return session.state();
      }
      case "session/list":
        return this.list(params);
      case "session/close":
        await this.close(this.idOf(params));
        return {};
      case "session/delete": {
        const target = this.idOf(params);
        await this.close(target);
        // Solo si existe de verdad: loadSession comprueba que el id no sea una ruta
        if (loadSession(target)) {
          deleteSession(target);
        }
        return {};
      }
      case "session/prompt": {
        const session = this.active(params);
        this.prompts.set(id, session);
        try {
          return { stopReason: await session.prompt(params.prompt) };
        } finally {
          this.prompts.delete(id);
        }
      }
      case "session/set_mode":
        this.active(params).setMode(params.modeId);
        return {};
      case "session/set_config_option":
        return this.active(params).setOption(params.configId, params.value);
      default:
        throw new RpcError(RPC.methodNotFound, t`vipcode no tiene «${showLine(method)}».`);
    }
  }

  notification(method: string, params: unknown) {
    if (!isObject(params)) {
      return;
    }
    if (method === "session/cancel") {
      this.sessions.get(String(params.sessionId))?.cancel();
    } else if (method === "$/cancel_request") {
      this.prompts.get(params.requestId as RpcId)?.cancel();
    }
  }

  private initialize(params: Json) {
    if (!Number.isInteger(params.protocolVersion)) {
      throw invalid(t("Falta «protocolVersion» (un número entero)."));
    }
    this.client = isObject(params.clientCapabilities) ? params.clientCapabilities : {};
    return {
      // Si el editor habla otra versión, decide él si se entiende con esta
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {} },
      },
      agentInfo: { name: "vipcode", title: "vipcode", version: VERSION },
      authMethods: [],
    };
  }

  private open(folder: Folder, params: Json, saved?: Session): AcpSession {
    if (params.systemPrompt !== undefined && params.systemPrompt !== null) {
      throw invalid(t("vipcode no deja cambiar su prompt de sistema."));
    }
    if (Array.isArray(params.additionalDirectories) && params.additionalDirectories.length > 0) {
      console.error(t("vipcode solo trabaja en la carpeta de la conversación: no uso las otras que manda el editor."));
    }
    const features = () => {
      const session = isObject(this.client?.session) ? this.client.session : {};
      return { notices: isObject(session.notices), plan: isObject(this.client?.plan) };
    };
    const session = new AcpSession(this.peer, folder, editorServers(params.mcpServers), features, this.defaults, saved);
    this.sessions.set(session.id, session);
    return session;
  }

  private async reopen(params: Json): Promise<AcpSession> {
    const id = this.idOf(params);
    const folder = openFolder(params.cwd);
    // Lo que venga mal se dice antes de tocar la que esté abierta
    editorServers(params.mcpServers);
    const current = this.sessions.get(id);
    const saved = current?.saved ?? loadSession(id);
    if (!saved) {
      throw this.unknown(id);
    }
    // Una conversación de otra carpeta trae lo que se hizo allí: seguirla aquí lo haría en el sitio equivocado (como
    // «vipcode --resume»)
    if (realFolder(saved.cwd) !== folder.root) {
      throw invalid(t`La conversación ${showLine(id)} es de otra carpeta (${showLine(saved.cwd || t("desconocida"))}): ábrela desde allí.`);
    }
    await this.close(id);
    return this.open(folder, params, saved);
  }

  private async close(id: string) {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    await session?.close();
  }

  private list(params: Json) {
    const { cwd, cursor } = params;
    if (cwd !== undefined && cwd !== null && (typeof cwd !== "string" || !path.isAbsolute(cwd))) {
      throw invalid(t("«cwd» tiene que ser una ruta absoluta."));
    }
    const start = cursor === undefined || cursor === null ? 0 : Number(/^p(\d{1,9})$/.exec(String(cursor))?.[1] ?? Number.NaN);
    if (Number.isNaN(start)) {
      throw invalid(t("Ese «cursor» no es de vipcode."));
    }
    const real = new Map<string, string>();
    const folderOf = (folder: string) => {
      if (!real.has(folder)) {
        real.set(folder, realFolder(folder));
      }
      return real.get(folder);
    };
    // Las de antes de que se guardara la carpeta no se podrían volver a abrir
    const all = listSessions().filter((session) => path.isAbsolute(session.cwd) && (typeof cwd !== "string" || folderOf(session.cwd) === folderOf(cwd)));
    return {
      sessions: all.slice(start, start + PAGE).map((session) => ({
        sessionId: session.id,
        cwd: typeof cwd === "string" ? cwd : session.cwd,
        title: showLine(sessionTitle(session)),
        updatedAt: new Date(session.updated).toISOString(),
      })),
      ...(start + PAGE < all.length ? { nextCursor: `p${start + PAGE}` } : {}),
    };
  }

  private idOf(params: Json): string {
    if (typeof params.sessionId !== "string" || params.sessionId === "") {
      throw invalid(t("Falta «sessionId»."));
    }
    return params.sessionId;
  }

  private unknown(id: string) {
    return new RpcError(RPC.notFound, t`No existe la conversación ${showLine(id)}, o no está abierta.`, { sessionId: id });
  }

  private active(params: Json): AcpSession {
    const id = this.idOf(params);
    const session = this.sessions.get(id);
    if (!session) {
      throw this.unknown(id);
    }
    return session;
  }

  // Se ha ido el editor: se cancela y se para todo
  async shutdown() {
    this.peer.close();
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map((session) => session.close()));
  }
}
