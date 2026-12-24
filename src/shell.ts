// Copyright (C) 2026 Pablo Vicente Juan
// SPDX-License-Identifier: AGPL-3.0-or-later
import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crossSpawn from "cross-spawn";
import { t } from "./i18n.js";

// Lanza un programa. En Windows npm instala los programas como .cmd, que spawn no puede lanzar directamente:
// cross-spawn los lanza a través de cmd.exe con las comillas bien puestas
export function spawnProgram(command: string, args: string[], options: SpawnOptions): ChildProcess {
  if (process.platform === "win32") {
    return crossSpawn(command, args, options);
  }
  return spawn(command, args, options);
}

// Nombres de variables que suelen guardar claves (GEMINI_API_KEY, GITHUB_TOKEN, AWS_SECRET_ACCESS_KEY…)
const SECRET_NAME = /(^|_)(API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)(_|$)/i;

// Tu entorno sin las claves, para los programas que vipcode arranca por su cuenta (los servidores de lenguaje): no
// las necesitan, y así no se las podría llevar uno que estuviera comprometido
export function withoutSecrets(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && !SECRET_NAME.test(name)) {
      clean[name] = value;
    }
  }
  return clean;
}

// Ruta completa de un programa, buscándolo solo en las carpetas absolutas del PATH. Nunca en la carpeta actual (la del
// proyecto): en Windows, lanzar un programa por su nombre lo busca ahí primero, así que un proyecto podría traer su
// propio rg.exe o git.exe y vipcode lo ejecutaría; en macOS y Linux pasaría lo mismo si el PATH tiene «.» o «::»
const programs = new Map<string, string | null>();

export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (path.isAbsolute(name)) {
    return fs.existsSync(name) ? name : null;
  }
  const dirs = env.PATH ?? env.Path ?? "";
  const key = `${name}\u0000${dirs}`;
  if (programs.has(key)) {
    return programs.get(key)!;
  }
  const extensions = process.platform === "win32" && !path.extname(name) ? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  let found: string | null = null;
  for (const dir of dirs.split(path.delimiter)) {
    if (found || !dir || !path.isAbsolute(dir)) {
      continue;
    }
    for (const extension of extensions) {
      const candidate = path.join(dir, name + extension.toLowerCase());
      try {
        if (fs.statSync(candidate).isFile()) {
          found = candidate;
          break;
        }
      } catch {
        // no está en esta carpeta
      }
    }
  }
  programs.set(key, found);
  return found;
}

// Programas de Windows que siempre están en System32
export function system32(name: string): string {
  return findProgram(name) || path.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
}

// Separa los argumentos respetando las comillas: a "b c" d → [a, b c, d]
export function splitArgs(text: string): string[] {
  const result: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    result.push(match[1] ?? match[2] ?? match[3]);
  }
  return result;
}

export interface Shell {
  // Cómo se le cuenta al modelo
  name: string;
  file: string;
  // «hook»: el comando es un hook (en PowerShell se le preparan sus variables y su entrada)
  args(command: string, hook?: boolean): string[];
  // Lo que hay que añadir al entorno para ejecutar ese comando
  env(command: string): Record<string, string>;
  // Solo PowerShell: «windows» es Windows PowerShell 5.1 (powershell.exe), sin && ni ||; «core», PowerShell 7 (pwsh)
  flavor?: "windows" | "core";
}

// El bash de Git para Windows. No vale el de C:\Windows\System32, que es el de WSL y trabaja en otro sistema de ficheros
function gitBash(env: NodeJS.ProcessEnv): string | null {
  const candidates: string[] = [];
  const git = findProgram("git.exe", env);
  if (git) {
    // git.exe está en …\Git\cmd, …\Git\bin o …\Git\mingw64\bin
    candidates.push(path.resolve(path.dirname(git), "..", "bin", "bash.exe"), path.resolve(path.dirname(git), "..", "..", "bin", "bash.exe"));
  }
  const local = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Programs") : undefined;
  for (const base of [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"], local]) {
    if (base) {
      candidates.push(path.join(base, "Git", "bin", "bash.exe"));
    }
  }
  return candidates.find((file) => fs.existsSync(file)) || null;
}

function bash(file: string, name: string, login: boolean): Shell {
  // CHERE_INVOKING: el bash de Git para Windows no se va a tu carpeta personal al arrancar
  return { name, file, args: (command) => [login ? "-lc" : "-c", command], env: () => ({ CHERE_INVOKING: "1" }) };
}

// El script que se manda a PowerShell con el comando dentro. El comando va en una cadena y se comprueba su sintaxis antes
// de ejecutarlo: así un error de sintaxis (por ejemplo un «&&» en Windows PowerShell 5.1) sale en UTF-8 y en claro, con una
// pista, en vez de en la página de códigos de la consola («En l�nea»). Después se ejecuta en el mismo ámbito y con el
// código de salida del último programa (o 1 si falló el último comando de PowerShell).
// En un hook, además, $VIPCODE_FILE y las demás valen como en bash (en PowerShell solo existirían como $env:VIPCODE_FILE, y el
// mismo hook recibiría un fichero vacío), y $input trae lo que llega por la entrada: PowerShell solo la lee si ve $input en
// lo que se le manda, y aquí va dentro de una cadena. Si el hook no usa $input no se toca, para que la lea el programa que lance
export function powershellScript(command: string, hook = false): string {
  // En una cadena de comillas simples solo hay que doblarlas, incluidas las tipográficas, que para PowerShell son lo mismo.
  // No va en base64 porque se codifica otra vez al mandarlo, y Windows no admite más de 32.767 caracteres
  const source = command.replace(/['\u2018\u2019\u201a\u201b]/g, (quote) => quote + quote);
  // Los textos van entre comillas de PowerShell: sus traducciones no pueden llevar comillas
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
    "$OutputEncoding = [Console]::OutputEncoding",
    // PowerShell 7 pinta los errores con colores de la terminal: aquí no los queremos
    "if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }",
    `$vipcodeSource = '${source}'`,
    "$vipcodeTokens = $null",
    "$vipcodeErrors = $null",
    "$vipcodeAst = [System.Management.Automation.Language.Parser]::ParseInput($vipcodeSource, [ref]$vipcodeTokens, [ref]$vipcodeErrors)",
    "if ($vipcodeErrors) {",
    `  foreach ($vipcodeError in $vipcodeErrors) { [Console]::Out.WriteLine("${t("Error de sintaxis de PowerShell (línea")} $($vipcodeError.Extent.StartLineNumber)): $($vipcodeError.Message)") }`,
    `  if ($PSVersionTable.PSVersion.Major -lt 7 -and $vipcodeSource -match '&&|\\|\\|') { [Console]::Out.WriteLine('${t("Pista: esto es Windows PowerShell 5.1, que no tiene && ni ||. Separa los comandos con ; o usa: comando1; if ($?) { comando2 }")}') }`,
    "  exit 1",
    "}",
    "$global:vipcodeOk = $true",
    "$vipcodeBlock = [ScriptBlock]::Create($vipcodeSource + \"`n`$global:vipcodeOk = `$?\")",
    ...(hook
      ? [
          "foreach ($vipcodeName in 'HOOK', 'TOOL', 'FILE', 'ROOT') { Set-Variable \"VIPCODE_$vipcodeName\" ([string][Environment]::GetEnvironmentVariable(\"VIPCODE_$vipcodeName\")) }",
          "if ($vipcodeAst.Find({ param($node) $node -is [System.Management.Automation.Language.VariableExpressionAst] -and $node.VariablePath.UserPath -eq 'input' }, $false)) { [Console]::In.ReadToEnd() | . $vipcodeBlock } else { . $vipcodeBlock }",
        ]
      : [". $vipcodeBlock"]),
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
    "if (-not $global:vipcodeOk) { exit 1 }",
  ].join("\n");
}

function powershell(file: string): Shell {
  const flavor = path.basename(file).toLowerCase().startsWith("pwsh") ? "core" : "windows";
  return {
    name: "PowerShell",
    file,
    flavor,
    // -OutputFormat Text: sin él, con -EncodedCommand PowerShell 7 saca los errores en CLIXML («#< CLIXML <Objs…»), ilegibles
    // para el modelo. Windows PowerShell 5.1 los saca así de todos modos: los decodifica decodeClixml. Va codificado para
    // que las comillas del comando lleguen tal cual
    args: (command, hook) => [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "RemoteSigned",
      "-OutputFormat",
      "Text",
      "-EncodedCommand",
      Buffer.from(powershellScript(command, hook), "utf16le").toString("base64"),
    ],
    env: () => ({}),
  };
}

// Windows PowerShell 5.1 manda los errores en CLIXML aunque se le pida texto: el texto de los errores, decodificado. La
// cabecera sale con el primer error y el XML, al terminar: en medio puede estar lo que han escrito los programas que ha
// lanzado (se deja), y si se le ha parado antes el XML está sin acabar o ni siquiera está
export function decodeClixml(text: string): string {
  if (!text.includes("#< CLIXML")) {
    return text;
  }
  return text.replace(/#< CLIXML\r?\n?/g, "").replace(/<Objs Version="[^"]*" xmlns="http:\/\/schemas\.microsoft\.com\/powershell\/[\s\S]*?(?:<\/Objs>|$)/g, (xml: string) => {
    const parts: string[] = [];
    for (const match of xml.matchAll(/<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g)) {
      parts.push(
        match[1]
          .replace(/_x([0-9A-Fa-f]{4})_/g, (__, hex: string) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/&amp;/g, "&"),
      );
    }
    // Sin códigos de color de la terminal
    return parts.join("").replace(/\u001b\[[0-9;]*m/g, "").replace(/\r\n/g, "\n");
  });
}

// Con chcp, lo que se escriba sale en UTF-8 (en su propia consola, oculta). Pero cmd solo mira qué letras usa al arrancar: su «echo ñ»
// seguiría saliendo mal, así que el comando lo ejecuta otro cmd que arranca después. Le llega en una variable y con «!», que cmd
// cambia cuando ya ha leído la línea: así sus comillas, sus & y sus %…% los entiende una sola vez, el segundo. Las comillas de fuera
// las quita /s, y nada se vuelve a entrecomillar (spawnGroup): si no, las del comando le llegarían como \"
function cmd(file: string): Shell {
  return {
    name: "cmd",
    file,
    args: () => ["/d", "/v:on", "/s", "/c", `">nul 2>&1 chcp 65001 & "${file}" /d /v:off /s /c "!VIPCODE_COMMAND!""`],
    env: (command) => ({ VIPCODE_COMMAND: command }),
  };
}

// ¿Es cmd.exe? Entiende las comillas a su manera, y no como los demás programas
export function isCmd(file: string): boolean {
  return /^cmd(\.exe)?$/i.test(path.win32.basename(file));
}

// La shell de los comandos: bash en macOS y Linux; en Windows, el bash de Git para Windows si lo tienes (los modelos
// escriben comandos de bash) y si no, PowerShell. VIPCODE_SHELL permite elegir otra (bash, pwsh, powershell o cmd)
export function detectShell(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Shell {
  const custom = env.VIPCODE_SHELL;
  if (custom) {
    const base = path.basename(custom).toLowerCase().replace(/\.exe$/, "");
    const file = findProgram(custom, env) || custom;
    if (base === "pwsh" || base === "powershell") {
      return powershell(file);
    }
    if (base === "cmd") {
      return cmd(file);
    }
    return bash(file, base, platform !== "win32");
  }
  if (platform !== "win32") {
    return bash(findProgram("bash", env) || "/bin/bash", "bash", true);
  }
  const found = gitBash(env);
  if (found) {
    return bash(found, "Git Bash", false);
  }
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  return powershell(findProgram("pwsh.exe", env) || findProgram("powershell.exe", env) || path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
}

let cached: Shell | null = null;

export function commandShell(): Shell {
  cached ??= detectShell();
  return cached;
}
