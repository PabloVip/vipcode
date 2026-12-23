# Colaborar con vipcode

¡Gracias por querer ayudar! Las ideas, los avisos de fallos y las mejoras son bienvenidos.

- **¿Has encontrado un fallo?** Lo más fácil es escribir `/bug` dentro de vipcode (o `vipcode bug`): abre un issue con el informe de `vipcode doctor` ya puesto, sin tus claves. Cuenta qué hacías, qué esperabas y qué ha pasado.
- **¿Un fallo de seguridad?** No abras un issue público: sigue [SECURITY.md](SECURITY.md).
- **¿Una idea?** Abre un issue contando qué te gustaría poder hacer y por qué.
- **¿Un cambio en el código?** Mejor si antes lo comentas en un issue, sobre todo si es grande. Después, un pull request con el cambio, sus pruebas y la línea del CHANGELOG (abajo están las normas).

## Usarlo desde el código

```bash
git clone https://github.com/PabloVip/vipcode.git
cd vipcode
npm install
npm run build
npm link        # deja el comando «vipcode» disponible en cualquier carpeta
```

Instalado así, `/update` trae lo último del repositorio con `git pull`, instala las dependencias y compila; si tienes cambios sin guardar en esa carpeta, no toca nada y te avisa.

vipcode no se deja modificar a sí mismo. Para trabajar en su código con un vipcode instalado desde esa misma carpeta, arráncalo con `VIPCODE_ALLOW_SELF_EDIT=1 vipcode`, o usa el instalado con npm.

## Cómo está organizado

Es TypeScript (Node.js 22 o superior, módulos ES) y la interfaz está hecha con [Ink](https://github.com/vadimdemedes/ink) (React para la terminal). Lo principal:

| Fichero | Qué hace |
|---|---|
| `src/index.ts` | La línea de comandos: `vipcode`, `vipcode run`, `auth`, `skills`, `doctor`… |
| `src/app.ts`, `src/app-types.ts` | La aplicación: configuración, proveedores, permisos y sesiones; y lo que tiene que saber hacer una interfaz (`UiAdapter`) |
| `src/app-commands.ts`, `src/app-commit.ts`, `src/app-connect.ts`, `src/app-models.ts`, `src/app-usage.ts`, `src/app-notices.ts` | Los comandos con `/`: todos en el primero, menos los largos (`/commit`, `/connect` y `/providers`, `/models` y `/favoritos`, `/usage`); y los avisos al abrir |
| `src/agent.ts` | El agente: el bucle de pedir al modelo, ejecutar herramientas y seguir, y los subagentes |
| `src/router.ts`, `src/router-types.ts` | Elige el modelo y cambia de uno a otro (límites, pausas, saturados, lentos, proveedores caídos y gasto), y los tipos de lo que se le pide y lo que devuelve |
| `src/router-messages.ts`, `src/router-replies.ts` | Los mensajes que se mandan a cada proveedor (con el cálculo de tokens), y qué significan sus errores y sus cabeceras de límites |
| `src/context.ts` | La versión resumida de las conversaciones que no caben en los modelos libres |
| `src/catalog.ts`, `src/discovery.ts` | Los proveedores gratuitos y sus modelos, y cómo se descubren los nuevos |
| `src/tools.ts`, `src/tools-base.ts` | La lista de herramientas del agente y cómo se ejecuta cada llamada, y lo común a todas: qué es una herramienta y que ninguna ruta salga del proyecto |
| `src/tools-read.ts`, `src/tools-edit.ts`, `src/tools-search.ts`, `src/tools-bash.ts`, `src/tools-web.ts` | Las herramientas, por grupos: leer, editar (y deshacerlo sin git), buscar, ejecutar comandos (también en segundo plano) y consultar la web |
| `src/text-encoding.ts`, `src/diff.ts`, `src/mentions.ts` | En qué codificación está cada fichero, las diferencias que se enseñan de cada edición y las `@rutas` de los mensajes |
| `src/projectmap.ts`, `src/symbols.ts`, `src/gitignore.ts` | El mapa del proyecto: qué ficheros importan más, qué funciones y clases tiene cada uno (por lenguaje) y qué se ignora |
| `src/pdf.ts`, `src/pdf-child.mts`, `src/child-limits.ts` | Leer PDF: el proceso aparte que saca el texto, y los límites de memoria y de procesador que se cumplen aunque se atasque |
| `src/permissions.ts`, `src/trust.ts` | Qué se pregunta antes de hacer, y la confianza en la configuración de cada carpeta |
| `src/session.ts`, `src/snapshot.ts` | Conversaciones guardadas, y las instantáneas de `/undo` |
| `src/background.ts` | Los comandos que siguen en marcha en segundo plano |
| `src/review.ts`, `src/review-diff.ts` | `/review`: lee los cambios de git sin ejecutar nada del repositorio, se los pasa a un agente de solo lectura y comprueba lo que cita |
| `src/acp.ts`, `src/acp-session.ts`, `src/acp-content.ts`, `src/acp-process.ts`, `src/jsonrpc.ts` | `vipcode acp`, para los editores: lo que piden, cada conversación, la traducción de mensajes y herramientas, sus dos procesos y el JSON-RPC |
| `src/i18n.ts`, `src/i18n/en-*.ts`, `src/language.ts` | Los dos idiomas: `t()` y sus parientes, el diccionario inglés (por zonas) y cómo se elige el idioma. Ver [Textos en dos idiomas](#textos-en-dos-idiomas) |
| `src/scope.ts` | Separar lo de cada conversación cuando un proceso lleva varias (`vipcode acp`) |
| `src/process.ts` | Parar un comando con todo lo que haya lanzado, esperar a uno sin quedarse colgado y el registro de los que siguen vivos |
| `src/sandbox.ts`, `src/sandbox-config.ts`, `src/sandbox-policy.ts` | Los comandos aislados: cuándo, su configuración, y qué se puede escribir y qué no se puede leer |
| `src/seatbelt.ts`, `src/bubblewrap.ts` | Lo mismo, dicho a macOS (`sandbox-exec`) y a Linux (`bwrap`) |
| `src/long-running.ts` | Qué comandos no terminan solos (servidores de desarrollo, modos «watch») |
| `src/mcp.ts`, `src/mcp-auth.ts`, `src/lsp.ts`, `src/skills.ts` | Servidores MCP y sus sesiones, servidores de lenguaje y skills |
| `src/tui/` | La interfaz de pantalla completa: conversación, ratón, diálogos, estilos y criaturas |

## Textos en dos idiomas

vipcode se escribe en español y se traduce al inglés. El español está en su sitio, en el código, y es la clave de la traducción:

```ts
ui.info(t("No hay cambios."));
ui.error(t`No existe el modelo ${name}. Mira /models`);   // clave: «No existe el modelo {0}. Mira /models»
```

Para añadir o cambiar un texto que vea quien usa vipcode:

1. Escríbelo en español dentro de `t(…)`, entero: una frase hecha a trozos no se puede traducir bien.
2. Pon su traducción en el `src/i18n/en-*.ts` de su zona (agente, herramientas, comandos, línea de comandos o interfaz), con los mismos `{0}`, `{1}`… (en el orden que pida el inglés). Breve: tiene que caber en el mismo hueco.
3. Pasa `test/idiomas.test.mjs`. Falla si falta una traducción, si sobra, si no coinciden los huecos o si hay un texto en español sin `t(…)`. `node test/helpers/textos.mjs` te enseña la lista.

Y cuidado con esto:

- **Las constantes de un módulo** se calculan al cargarlo, antes de saber el idioma: márcalas con `msg("…")` y tradúcelas al enseñarlas, con `t(CONSTANTE)`.
- **El código no puede depender de un texto traducido.** Compara nombres internos, no frases. Si no hay más remedio que reconocer un texto propio, usa `isText(texto, "clave")` o `afterText(texto, "clave")`, que lo entienden en los dos idiomas (y en las conversaciones guardadas en el otro).
- **«Error» empieza igual en los dos idiomas**, porque así se reconocen los resultados fallidos: la traducción de un texto que empieza por «Error» también empieza por «Error».
- **En los permisos no se puede perder nada.** La traducción dice lo mismo, con los mismos datos. Las teclas están en `src/permission-keys.ts`: ninguna puede aprobar en un idioma y rechazar en el otro.
- **Lo que recibe el modelo en español no cambia** por tener otro idioma, y el prompt en inglés no puede ser más largo.
- **Los nombres de comandos, agentes y ajustes son, por dentro, los españoles.** El inglés es solo otra forma de llamarlos (`english`).
- **Si un texto se queda en español a propósito** (un registro de depuración, un nombre interno), apúntalo con su porqué en la lista `UNTRANSLATED` de esa prueba.

## Pruebas

```bash
npm test
```

Compila y pasa todas las pruebas con `node --test`, con un servidor de IA de mentira (`test/helpers/mock-llm.mjs`) y carpetas temporales: nunca tocan tu `~/.vipcode`. Van en español aunque tu sistema esté en otro idioma (lo fija `mock-llm.mjs`); las de inglés están en `test/idiomas.test.mjs`. Las de la interfaz (`test/fixtures/*.exp`) manejan vipcode en una pseudo-terminal con [expect](https://core.tcl-lang.org/expect/), que viene con macOS y en Linux se instala con `sudo apt-get install expect`; sin él se saltan. Las de los comandos aislados se saltan en Linux si no está bubblewrap (`sudo apt-get install bubblewrap`). En GitHub, cada cambio pasa por Linux (Node 22 y 24), macOS y Windows.

## Normas

- **Todo en español**: los mensajes de vipcode (con su [traducción al inglés](#textos-en-dos-idiomas)), los comentarios del código y la documentación. Que se entiendan sin saber programar mucho.
- **Que funcione en macOS, Linux y Windows.** Ojo con las rutas, las shells y los saltos de línea.
- **Seguridad primero.** Cada función nueva se revisa también pensando en qué podría hacer con ella un modelo engañado o un proyecto malicioso: que no salga de la carpeta, que no lleve claves a otros programas y que no se apruebe sola nada que cambie cosas.
- **Con pruebas.** Cada arreglo o función nueva lleva su prueba, a ser posible una que fallara sin el cambio.
- **CHANGELOG.md.** Todo lo que note quien usa vipcode se apunta en «## [Sin publicar]» (Seguridad, Añadido, Cambiado o Corregido), contado para quien lo usa, no para quien lo programa.
- **Nada de claves en el código**, ni en las pruebas: las de las pruebas son inventadas.

## Publicar una versión

Solo quien mantiene el proyecto: `npm run release -- <versión>` comprueba que todo está en orden, sube la versión, pasa las pruebas, convierte «Sin publicar» del CHANGELOG en la versión nueva, crea la etiqueta y la release de GitHub y publica en npm (`--dry-run` lo simula sin publicar nada).

## Vigilancia diaria de los proveedores

Los planes gratis cambian a menudo: un proveedor quita un modelo, lo deja solo para cuentas antiguas o lo pasa a de pago. Para enterarse antes que los usuarios, la tarea «Vigilancia de proveedores» (`.github/workflows/vigilancia.yml`) lanza cada día `scripts/vigilar.mjs`. El script pide a cada proveedor del catálogo su lista de modelos y, si se puede usar, le hace a cada modelo una pregunta mínima con una herramienta, como las hace vipcode. Si algún modelo del catálogo ya no existe o no contesta, abre un aviso con la etiqueta `vigilancia`; si sigue fallando lo actualiza (y lo comenta si cambia lo que falla), y lo cierra cuando todo vuelve a funcionar. Los límites de peticiones y los errores del servidor salen como avisos pasajeros, sin abrir nada. Al que falla se le pregunta otra vez 20 segundos después: si entonces contesta, también es un aviso pasajero («falla a veces»).

Además, los modelos del catálogo que ya no están en la lista de su proveedor en dos días distintos se publican en `modelos-retirados.json` (los que faltan hoy se guardan en `modelos-ausentes.json`, en la misma release, para saberlo al día siguiente; vipcode no lo descarga), un recurso de la release fija `vigilancia` (marcada como pre-release, para que nunca cuente como la última versión). Lo sube una tarea aparte, la única con permiso para escribir en el repositorio, que no tiene las claves. vipcode lo descarga una vez al día y se los salta (`src/remote-catalog.ts`): esa lista solo puede quitar modelos del catálogo, y vipcode la ignora entera si algo no cuadra o si quitaría demasiados. Los demás problemas (claves, límites, errores) no se publican ahí.

Un modelo también puede seguir en la lista de su proveedor y fallar siempre. Pasó del 20 al 22 de diciembre de 2026 con el mejor modelo sin clave, el Nemotron 3 Ultra de Kilo: daba un error 400 a todo, vipcode lo probaba el primero en cada paso y a los dos días se arregló solo. Retirarlo habría sido un error, así que esos van en otra lista, `modelos-con-problemas.json`, en la misma release:

- **Quién entra:** el que falla las dos veces que se le pregunta. No cuentan los límites de peticiones, los saturados, los que tardan ni, con clave, lo que puede ser de esa cuenta (saldo, permisos). Si fallan todos los de un proveedor, lo que falla es el proveedor y no se publica ninguno. En el aviso salen marcados con ⏳.
- **Quién sale:** la lista se rehace entera cada día, así que el que vuelve a contestar deja de estar en ella ese mismo día. Mira cuánto lleva cada uno (`desde`) antes de quitarlo del catálogo.
- **Qué hace vipcode:** la descarga a la vez que la otra y, como mucho, deja esos modelos detrás de los demás. No los quita, no cambia el orden de tus favoritos, de `/model` ni de `order`, la ignora entera en los mismos casos que la de retirados y deja de usarla a los tres días si no se publica otra. Va en un fichero aparte porque las versiones ya publicadas ignoran `modelos-retirados.json` entero si trae algo que no conocen: no le añadas campos.

La vigilancia lee además el último [banco de tareas](#banco-de-tareas) semanal. Los modelos que allí fallaron casi siempre tienen que contestar las dos veces para darse por buenos; si hoy no se puede saber (por ejemplo, por un límite de peticiones), vale lo que vio el banco, durante tres días como mucho y solo si ninguna vigilancia posterior los ha visto contestar.

Sin claves comprueba los proveedores que funcionan sin registro y los que tienen la lista de modelos pública. Para vigilar los demás, añade su clave como secreto del repositorio (Settings → Secrets and variables → Actions) con el nombre de su variable, por ejemplo `GEMINI_API_KEY`: la lista está en el fichero de la tarea. Las claves nunca salen en el aviso.

Para verlo en tu ordenador (con las claves que tengas en el entorno): `npm run vigilar`. Con `--problemas <fichero>` escribe también la lista de los que fallan, y con `--banco <resultado>` tiene en cuenta un resultado del banco.

## Prueba real diaria

Que los modelos contesten no basta: tienen que saber trabajar con vipcode. Por eso la misma tarea tiene una conversación de verdad con los modelos gratis que no piden clave (`scripts/prueba-real.mjs`), como la de alguien que acaba de instalarlo: lee tres ficheros con datos concretos, la conversación deja de caber entera (se limita a 8.000 tokens para que vipcode tenga que resumirla), pregunta de memoria lo que leyó al principio y edita un fichero. Si algo sale mal dos veces seguidas, abre un aviso con la etiqueta `prueba-real` (y lo cierra cuando vuelve a ir bien). Si no hay modelos gratis que contesten a tiempo no dice nada: eso ya lo vigila la otra comprobación.

Los modelos solo pueden leer y editar en una carpeta temporal (los comandos, la web y MCP están prohibidos) y no ven ninguna clave ni el token de GitHub, que solo usa el paso que abre el aviso. Para hacerla en tu ordenador (no toca tu `~/.vipcode`): `npm run prueba-real`.

## Banco de tareas

La prueba real dice si vipcode funciona; el banco mide **cómo de bien termina el trabajo**. `scripts/banco-tareas.mjs` da a los modelos gratis pequeñas tareas de programación (arreglar un fallo, renombrar en varios ficheros, un caso con trampa, algo que no existe…) y comprueba el resultado con pruebas que decide el script, no el modelo. Cuenta cuántas resuelve y, lo más importante, cuántas veces dice que está hecho sin estarlo.

```bash
npm run banco                                            # todas las tareas
node scripts/banco-tareas.mjs --modelo proveedor/modelo  # solo con ese modelo, sin pasar a otros
node scripts/banco-tareas.mjs --modelos a/x,b/y          # varios, con una tabla por modelo (para elegir tus /favoritos)
node scripts/banco-tareas.mjs --out antes.json           # guarda el resultado
node scripts/banco-tareas.mjs --comparar antes.json despues.json
node scripts/banco-tareas.mjs --contra ../otra --veces 3 # esta versión contra otra, intercaladas (ver abajo)
```

Antes de dar por buena una mejora del agente, compárala con la versión anterior: si no mejora nada, quizá no haga falta. Hazlo con `--contra`, no con dos pasadas seguidas: los cupos de los modelos gratis son de todos, y la versión que pasa primero sus tareas gasta el del mejor modelo y deja peores a la otra. Con `--contra <carpeta>` (otra versión compilada, o donde la dejó `npm install --prefix <carpeta> vipcode@0.4.1`) las dos se intercalan tarea a tarea y se alterna cuál va primero; cada intento apunta qué modelos usó, y el informe compara sobre todo las tareas en que las dos usaron el mismo modelo, dice cuántas no se pueden comparar y avisa cuando la diferencia **no es concluyente** (menos de 8 comparables, o una diferencia que puede ser casualidad). Para que casi todas sean comparables, fija el modelo con `--modelo` y repite con `--veces`. Una vez a la semana lo pasa GitHub (`.github/workflows/banco.yml`), y el informe sale en el resumen de la tarea; lanzándolo a mano desde Actions se puede comparar con una versión publicada, fijar el modelo y elegir cuántas veces.

El resultado guarda también cuántas veces ha contestado y ha fallado cada modelo (`answers` y `failures`), y el informe enseña los que fallan casi siempre: al menos tres veces, en dos tareas o más, y ocho de cada diez intentos (`scripts/modelos-que-fallan.mjs`). Una tarea puede salir bien aunque el primer modelo falle en cada paso, porque la acaba otro: sin esas cuentas no se ve el tiempo perdido. La vigilancia diaria lee ese resultado (solo el del banco programado, no los que lanzas a mano) y comprueba esos modelos con más cuidado.

Aquí se ejecuta código escrito por modelos de fuera. El script deja el entorno sin nada que no haga falta, el único comando permitido es el de las pruebas, y ese código va con el modelo de permisos de Node (sin leer fuera de su carpeta, escribir, lanzar programas ni, desde Node 25, salir a internet). Si añades una tarea, ponle su solución de referencia: `test/banco.test.mjs` comprueba que de partida falla y que con la solución pasa.

