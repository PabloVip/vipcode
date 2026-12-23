// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
// El diccionario inglés, junto. Está repartido por partes del programa para que cada fichero se pueda leer
import { AGENT } from "./en-agent.js";
import { CLI } from "./en-cli.js";
import { COMMANDS } from "./en-commands.js";
import { TOOLS } from "./en-tools.js";
import { TUI } from "./en-tui.js";

export const EN: Record<string, string> = { ...AGENT, ...TOOLS, ...COMMANDS, ...CLI, ...TUI };
