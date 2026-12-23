// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { language, msg } from "./i18n.js";

export interface BuiltinCommand {
  name: string;
  // El nombre que se enseña con vipcode en inglés. Los dos valen siempre, en los dos idiomas
  english?: string;
  args?: string;
  description: string;
}

// Los /comandos integrados de la interfaz. Van aparte para que también los conozca el prompt del modelo (si estuvieran
// en app.ts, prompt.ts tendría que importarlo y se cerraría un círculo de imports)
export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: "help", description: msg("esta ayuda") },
  { name: "models", args: "[refresh]", description: msg("estado de cada modelo; elige uno o busca modelos nuevos") },
  { name: "model", args: "<p/m|auto>", description: msg("fijar un modelo como preferido (auto = rotación)") },
  { name: "favoritos", english: "favorites", args: msg("[add|quitar [modelo]] [on|off|borrar]"), description: msg("solo con los modelos que elijas · add, quitar: menú · on, off: tu lista o todos · borrar") },
  { name: "connect", args: msg("[proveedor]"), description: msg("añadir la clave de un proveedor gratuito (en OpenRouter, iniciando sesión)") },
  { name: "disconnect", args: msg("<proveedor>"), description: msg("borrar la clave guardada de un proveedor") },
  { name: "providers", description: msg("proveedores gratuitos, si tienes clave y dónde conseguirla") },
  { name: "agents", description: msg("agentes disponibles (Tab cambia entre los principales)") },
  { name: "agent", args: msg("<nombre>"), description: msg("cambiar de agente") },
  { name: "planear", english: "plan", description: msg("agente de solo lectura: investiga y propone un plan (antes /plan)") },
  { name: "programar", english: "code", description: msg("agente que puede modificar ficheros (antes /build)") },
  { name: "profe", english: "teacher", description: msg("agente que te enseña paso a paso; no cambia nada, lo haces tú") },
  { name: "limites", english: "limits", description: msg("cuánto te queda hoy de cada plan gratis") },
  { name: "procesos", english: "processes", args: msg("[parar [id]]"), description: msg("lo que el agente ha dejado en segundo plano (tareas largas): verlo, pararlo y cómo acabó") },
  { name: "copiar", english: "copy", args: msg("[código]"), description: msg("copia la última respuesta (o su último bloque de código) al portapapeles") },
  { name: "doctor", description: msg("comprueba que todo funciona (programas, claves, proveedores) y dice cómo arreglar lo que falte") },
  { name: "bug", args: msg("[qué ha pasado]"), description: msg("avisa de un fallo: abre un issue en GitHub con el informe de /doctor ya puesto (sin tus claves)") },
  { name: "tutorial", description: msg("aprende lo básico en 5 pasos, en una carpeta de prácticas") },
  { name: "interfaz", english: "interface", description: msg("elige cómo se ve vipcode: pantalla completa, compacta, zen o criaturas") },
  { name: "idioma", english: "language", args: "[auto|es|en]", description: msg("el idioma de vipcode: español o inglés") },
  { name: "undo", description: msg("deshacer el último mensaje (ficheros y conversación)") },
  { name: "redo", description: msg("rehacer lo deshecho") },
  { name: "diff", args: "[all]", description: msg("cambios del último mensaje (o de toda la sesión)") },
  { name: "review", args: msg("[rama o commit]"), description: msg("busca fallos en lo que está sin confirmar, o en lo que ha cambiado desde esa rama o commit (solo lee)") },
  { name: "commit", args: msg("[mensaje]"), description: msg("commit de lo preparado en git: la IA propone el mensaje y tú decides (no hace push; /undo no lo deshace)") },
  { name: "todos", description: msg("lista de tareas del agente") },
  { name: "skills", description: msg("skills instaladas; elige una para usarla (vipcode skills add instala más)") },
  { name: "compact", description: msg("resumir la conversación para ahorrar contexto") },
  { name: "new", description: msg("empezar una sesión nueva") },
  { name: "sessions", description: msg("sesiones de esta carpeta") },
  { name: "load", args: "<n>", description: msg("cargar una sesión de la lista") },
  { name: "delete", args: "<n>", description: msg("borrar una sesión de la lista") },
  { name: "export", description: msg("guardar la conversación en Markdown") },
  { name: "usage", description: msg("tokens y gasto (modelos de pago) de esta sesión") },
  { name: "mcp", args: msg("[login|logout <servidor>]"), description: msg("estado de los servidores MCP; iniciar o cerrar sesión en los que lo piden") },
  { name: "lsp", description: msg("servidores de lenguaje (diagnósticos)") },
  { name: "yolo", args: "[on|off]", description: msg("aprobar todo sin preguntar en esta sesión (menos leer ficheros con secretos y escribir en la configuración de git)") },
  { name: "reset-limits", description: msg("olvidar las pausas guardadas de los proveedores") },
  { name: "config", description: msg("rutas de configuración") },
  { name: "hooks", description: msg("comandos que se ejecutan solos (al empezar, antes o después de las herramientas, al terminar)") },
  { name: "update", description: msg("actualiza vipcode a lo último del repositorio o a la última versión publicada") },
  { name: "exit", description: msg("salir") },
];

// El nombre que se enseña de un comando. «own» dice si ya hay algo tuyo que se llama así: entonces se queda el de siempre
export function commandName(command: BuiltinCommand, own: (name: string) => boolean = () => false): string {
  return language() === "en" && command.english && !own(command.english) ? command.english : command.name;
}

// El nombre por dentro de un comando escrito con el suyo en inglés (los demás, tal cual)
export function canonicalName(name: string, own: (name: string) => boolean): string {
  const found = BUILTIN_COMMANDS.find((command) => command.english === name);
  return found && !own(name) ? found.name : name;
}
