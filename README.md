<div align="center">

# vipcode

**El agente de programación para la terminal que no te cuesta nada.**<br>
Usa las IA gratuitas de más de 20 proveedores, funciona sin claves ni registro y, cuando una se agota, salta sola a otra.

[![npm](https://img.shields.io/npm/v/vipcode.svg)](https://www.npmjs.com/package/vipcode) [![Descargas](https://img.shields.io/npm/dm/vipcode.svg?label=descargas)](https://www.npmjs.com/package/vipcode) [![Pruebas](https://github.com/PabloVip/vipcode/actions/workflows/ci.yml/badge.svg)](https://github.com/PabloVip/vipcode/actions/workflows/ci.yml) [![Vigilancia diaria](https://github.com/PabloVip/vipcode/actions/workflows/vigilancia.yml/badge.svg)](https://github.com/PabloVip/vipcode/actions/workflows/vigilancia.yml) [![Licencia AGPL-3.0](https://img.shields.io/badge/licencia-AGPL--3.0-blue.svg)](LICENSE) ![macOS · Linux · Windows](https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555.svg)

[English](README.en.md) · [Novedades](CHANGELOG.md) · [Colaborar](CONTRIBUTING.md) · [Seguridad](SECURITY.md)

</div>

![vipcode arreglando un fallo en carrito.js: lee el fichero, enseña el cambio, pide permiso y lo aplica; después, el profe explica por qué](https://raw.githubusercontent.com/PabloVip/vipcode/main/docs/demo.svg)

```bash
npm install -g vipcode
cd mi-proyecto && vipcode
```

Escribe lo que quieres hacer («arregla el test que falla», «añade un botón de exportar», «explícame este fichero») y vipcode lo hace: busca y lee en tu código, propone los cambios, te los enseña, pide permiso y los aplica. También ejecuta comandos y pruebas y consulta internet.

## En qué destaca

- **💸 Gratis de verdad.** Solo usa modelos gratuitos: nunca pagas nada (salvo que tú pongas una clave de pago, como la de Anthropic para usar Claude). Nada más instalarlo funciona **sin claves ni registro**, con los proveedores que dejan entrar sin cuenta (Kilo Gateway, OVHcloud, LLM7 y Pollinations). Con claves gratuitas de más de 20 proveedores (Gemini, NVIDIA, Cerebras, Mistral, OpenRouter, Groq…) tienes más cupo y mejores modelos.
- **🔄 No te deja tirado.** Cuando un modelo llega a su límite, falla, está saturado o tarda en empezar a contestar, lo deja en pausa y sigue con otro sin que tengas que hacer nada. Si es todo un proveedor el que no responde, lo aparta entero en vez de esperar a cada modelo. Recuerda las pausas entre sesiones y te dice cuánto te queda de cada plan gratis.
- **🧠 Conversaciones largas también con modelos pequeños.** Si la conversación ya no cabe en los modelos libres, al de más capacidad le llega un resumen de lo anterior y los últimos mensajes tal cual. La conversación no se pierde: cuando vuelve un modelo en el que cabe entera, la recibe entera. Y aprende de cada respuesta cuántos tokens cuentan de verdad los proveedores, para no mandarle a un modelo lo que no le cabe.
- **🇪🇸 En español (y en inglés).** La interfaz, los avisos, los mensajes y la documentación; con `/idioma` cambias de uno a otro. Y con un agente, el **profe**, que te enseña paso a paso para que lo hagas tú, sin tocar tu código.
- **🔒 Seguro por defecto.** Pregunta antes de editar, ejecutar o salir a internet, enseñando el cambio o el comando entero. No sale de la carpeta del proyecto, no ejecuta lo que traiga un proyecto hasta que confías en él y los programas que arranca no reciben tus claves. `/undo` deshace ficheros y conversación.
- **🩺 Un catálogo vigilado a diario.** Los planes gratis cambian sin avisar, así que cada día una tarea de GitHub comprueba que los modelos del catálogo siguen contestando y mantiene una conversación de verdad con los gratis: lee ficheros, resume, recuerda y edita. Si algo deja de funcionar, se sabe antes de que te pase a ti.
- **🧰 Completo.** Agentes y subagentes que trabajan a la vez, comandos y [skills](#skills) propios (con el formato abierto Agent Skills), servidores MCP, errores del servidor de lenguaje después de cada edición, imágenes, conversaciones guardadas también en Markdown, modelos en tu ordenador (Ollama, LM Studio, llama.cpp) y modo sin interfaz para scripts (`vipcode run`).
- **🖱️ Una interfaz cuidada.** Pantalla completa con ratón (rueda, selección que se copia sola, clic en enlaces y en comandos), búsqueda con Ctrl+F y cuatro estilos, uno de ellos con criaturas de píxeles.
- **💻 macOS, Linux y Windows.** Cada cambio se prueba en los tres antes de publicarse.

## Índice

- [Instalación](#instalación)
- [Primeros pasos](#primeros-pasos) · [Proveedores](#proveedores)
- [Cómo elige el modelo](#cómo-elige-el-modelo)
- [Conversaciones largas](#conversaciones-largas)
- [Uso](#uso): [en la interfaz](#en-la-interfaz) · [comandos](#comandos) · [agentes](#agentes) · [conversaciones](#conversaciones) · [en tu editor](#en-tu-editor) · [cuánto te queda](#cuánto-te-queda)
- [Personalizar](#personalizar): [configuración](#configuración) · [hooks](#hooks) · [agentes y comandos propios](#agentes-y-comandos-propios) · [skills](#skills) · [instrucciones del proyecto](#instrucciones-del-proyecto)
- [Seguridad y privacidad](#seguridad-y-privacidad)
- [Preguntas frecuentes](#preguntas-frecuentes)
- [Colaborar](#colaborar) · [Licencia](#licencia)

## Instalación

Requiere Node.js 22 o superior. Funciona en macOS, Linux y Windows.

```bash
npm install -g vipcode
```

**En Windows** instala también [Git para Windows](https://git-scm.com/download/win) (`winget install Git.Git`): vipcode usa su bash para los comandos y git para `/undo`. Sin él usa PowerShell, y te lo recuerda al abrirlo.

**Actualizar.** Escribe `/update` dentro de vipcode o `vipcode update` en la terminal: verás cómo va con una barra de carga y, al terminar, te ofrecerá reiniciar vipcode para usar la versión nueva sin salir de la conversación. Cuando sale una versión nueva, vipcode te avisa (y te dice si trae arreglos de seguridad), y al abrirla te enseña lo que trae. Todas las novedades están en [CHANGELOG.md](CHANGELOG.md).

**Si algo falla**, ejecuta `vipcode doctor` (o `/doctor` dentro de vipcode): comprueba los programas, tus claves y los proveedores, y dice cómo arreglar lo que falte. Si no se arregla, escribe `/bug` (o `vipcode bug`): abre en tu navegador un issue de GitHub con ese informe ya puesto, sin tus claves; tú cuentas qué ha pasado y lo envías. Con `VIPCODE_DEBUG=1 vipcode` se guarda además en `~/.vipcode/debug.log` un registro que ayuda a encontrar el problema.

## Primeros pasos

¿Es tu primera vez? `vipcode tutorial` te enseña lo básico en 5 pasos, en una carpeta de prácticas que no toca nada tuyo.

Abre `vipcode` en la carpeta de tu proyecto y escribe lo que quieres hacer. No hace falta configurar nada: sin claves usa los proveedores que permiten el acceso anónimo, con pocos mensajes (Kilo Gateway, 200 por hora; OVHcloud, 2 por minuto en cada modelo; LLM7, unos 60 por hora; Pollinations, un límite por hora). Cuando uno se agota, o tarda mucho en empezar a contestar, salta al siguiente.

Para trabajar en serio conviene añadir alguna clave gratuita. **Con estas tres se nota mucho**, y cada una se consigue en unos minutos:

1. **NVIDIA**: muchos de los mejores modelos abiertos (DeepSeek, GLM, Kimi, Nemotron) y unas 40 peticiones por minuto.
2. **Gemini**: los modelos Flash de Google, de buena calidad y con conversaciones muy largas.
3. **Cerebras**: el más rápido, con 14.400 peticiones al día por modelo.

Para añadir una clave:

- **`/connect`** dentro de vipcode: eliges el proveedor y pegas la clave. Si todavía no la tienes, pulsa Enter sin escribir nada y se abre la página donde se consigue.
- **OpenRouter, sin copiar claves**: `/connect openrouter` → «Iniciar sesión en el navegador». Entras con tu cuenta y vipcode recibe la clave solo; se llama «vipcode» en https://openrouter.ai/settings/keys y la puedes borrar desde ahí. Por SSH te da un enlace para abrirlo en cualquier navegador.
- **Desde la terminal**: `vipcode auth login [proveedor]`, `vipcode auth list` para ver lo que tienes y `vipcode auth logout <proveedor>` para borrar una clave. Se guardan en `~/.vipcode/auth.json`, que solo puede leer tu usuario.
- **Variables de entorno**, por ejemplo `export GEMINI_API_KEY="..."` en `~/.zshrc`.

### Proveedores

| Proveedor | Variable | Dónde conseguir la clave | Plan gratuito |
|---|---|---|---|
| Google Gemini | `GEMINI_API_KEY` | https://aistudio.google.com/apikey | Flash y Flash-Lite con límites por minuto y por día en cada modelo |
| NVIDIA NIM | `NVIDIA_API_KEY` | https://build.nvidia.com/settings/api-keys | ~40 peticiones/minuto para toda la cuenta; solo para desarrollo |
| Mistral | `MISTRAL_API_KEY` | https://console.mistral.ai/api-keys | Plan Experiment: ~1 petición/s y ~1.000 M tokens/mes |
| Cerebras | `CEREBRAS_API_KEY` | https://cloud.cerebras.ai | ~30/min y 14.400/día por modelo, contexto ~64k |
| OpenRouter | `OPENROUTER_API_KEY` | https://openrouter.ai/settings/keys | Modelos `:free`: 20/min y 50/día en total (1.000/día con 10 $ comprados) |
| Groq | `GROQ_API_KEY` | https://console.groq.com/keys | ~30/min y 1.000/día por modelo; pocos tokens por minuto |
| Z.ai | `ZAI_API_KEY` | https://z.ai/manage-apikey/apikey-list | GLM-4.7-Flash, GLM-4.6V-Flash y GLM-4.5-Flash |
| Zhipu (China) | `ZHIPU_API_KEY` | https://open.bigmodel.cn/usercenter/apikeys | Los mismos GLM Flash |
| Poolside | `POOLSIDE_API_KEY` | https://platform.poolside.ai | Modelos Laguna |
| Reflection AI | `REFLECTION_API_KEY` | https://developers.reflection.ai | Beam 1.0 |
| Amazon Nova | `NOVA_API_KEY` | https://nova.amazon.com/dev | Nova 2 Pro y Lite |
| Cohere | `COHERE_API_KEY` | https://dashboard.cohere.com/api-keys | Clave de prueba: 1.000 llamadas/mes, uso no comercial |
| SambaNova | `SAMBANOVA_API_KEY` | https://cloud.sambanova.ai/apis | Límite diario de tokens por modelo |
| Hetzner | `HETZNER_API_KEY` | https://experiments.hetzner.com | Beta gratuita |
| Vercel AI Gateway | `AI_GATEWAY_API_KEY` | https://vercel.com/ai-gateway | 5 $/mes de crédito; los modelos `-free` no gastan |
| Cloudflare Workers AI | `CLOUDFLARE_API_KEY` + `CLOUDFLARE_ACCOUNT_ID` | https://dash.cloudflare.com/profile/api-tokens | 10.000 «neuronas» al día |
| Hugging Face | `HF_TOKEN` | https://huggingface.co/settings/tokens | 0,10 $/mes de crédito |
| ModelScope (China) | `MODELSCOPE_API_KEY` | https://modelscope.cn/my/myaccesstoken | 2.000 llamadas al día |
| Ollama Cloud | `OLLAMA_API_KEY` | https://ollama.com/settings/keys | Límites por hora y por semana |
| UnoRouter | `UNOROUTER_API_KEY` | https://unorouter.com/en/token | Modelos `:free`, ~1 petición/min cada uno |
| Kilo Gateway | sin clave (opcional `KILO_API_KEY`) | https://app.kilo.ai | 200 peticiones/hora por IP sin clave |
| OVHcloud | sin clave (opcional `OVHCLOUD_API_KEY`) | https://www.ovhcloud.com/es-es/public-cloud/ai-endpoints/ | 2/min por modelo sin clave; 400/min con clave |
| LLM7.io | sin clave (opcional `LLM7_API_KEY`) | https://token.llm7.io | ~60/hora sin clave |
| Pollinations | sin clave (opcional `POLLINATIONS_API_KEY`) | https://auth.pollinations.ai | Límite por hora y por IP |
| Ollama, LM Studio, llama.cpp | sin clave | se detectan solos si están encendidos | En tu ordenador, sin límites |
| Anthropic (Claude) | `ANTHROPIC_API_KEY` | https://platform.claude.com/settings/keys | **De pago**, sin plan gratis: solo se usa si pones tu clave |

Anthropic es la única excepción de pago, para quien ya tenga su clave: vipcode le habla con su API propia, con la caché de prompts (repetir la conversación en cada paso cuesta mucho menos) y su razonamiento entre pasos. Pagas lo que uses, así que pon un límite de gasto en su consola y, si quieres trabajar solo con uno de sus modelos, elígelo con `/favoritos` (por ejemplo `anthropic/claude-sonnet-5-6`, que cuesta la mitad que Opus).

Trae Opus 5.6, Sonnet 5.6 y Haiku 5.5, y también Opus 5.5 y Sonnet 5.5, que cuestan lo mismo que los nuevos. Los 5.6 piensan siempre antes de contestar, con esfuerzo medio; para darles más o menos, pon en `providers` de la [configuración](#configuración) `{ "name": "anthropic", "models": [{ "id": "claude-opus-5-6", "reasoningEffort": "high" }] }` (`low`, `medium`, `high`, `xhigh` o `max`: cuanto más, más tarda y más cuesta). Opus 5.6 solo funciona si Anthropic guarda 30 días lo que envías, que es lo normal; si tu organización lo tiene quitado, vipcode te lo dice y sigue con otro (Opus 5.5 no lo exige).

vipcode calcula lo que te cuesta cada llamada con los precios oficiales de Anthropic (entrada, salida, escritura y lectura de la caché), también la de los subagentes y los resúmenes: `/usage` enseña lo gastado en la sesión, lo de hoy y cada modelo, la barra de abajo lo lleva a la vista y `vipcode run` lo dice al acabar. Con **maxCost** y **maxCostPerDay** en la [configuración](#configuración) le pones tope: al 80 % te avisa y, al llegar, deja los modelos de pago y sigue con los gratis (o se para y te lo dice, si solo trabajas con favoritos de pago). Es una cuenta aproximada: lo que te cobran de verdad lo ves en la consola de Anthropic.

## Cómo elige el modelo

vipcode empieza por los mejores modelos gratis que tienes disponibles y va cambiando de uno a otro según haga falta:

- **Límites.** Cuando un modelo llega al límite de su plan gratis, lo deja en pausa hasta que vuelve (lo que diga el proveedor, o hasta el día siguiente si es un límite diario) y sigue con el siguiente. Las pausas se recuerdan aunque cierres vipcode. Si el proveedor dice que tarda más de una hora sin decir que sea un límite diario, vipcode te dice cuándo vuelve según él, pero lo prueba antes (a los 10 minutos, y cada vez más tarde si repite lo mismo, como mucho una vez al día): muchos límites son por IP y se acaban al cambiar de red.
- **Modelos que fallan.** Si un modelo da un error raro o contesta vacío y otro sí puede con la misma petición, el problema es suyo: a la segunda vez seguida lo aparta 5 minutos, y más cada vez que siga fallando (15, 45, una hora), hasta que conteste bien. Te lo dice, sobre todo si es uno de tus favoritos o el fijado con `/model`, y lo usa igualmente si no queda otro. Si no contesta ninguno, el problema puede ser la petición y no aparta a nadie.
- **Saturados.** Si un proveedor dice que el modelo está saturado (el famoso error 503), lo deja descansar un par de minutos y usa otro mientras tanto.
- **Lentos.** Si un modelo no empieza a contestar en unos 40 segundos (60 en Gemini, que suele tardar más; algo más con conversaciones largas), prueba otro y se acuerda de que es lento para ponerlo detrás. Si ya ha empezado a contestar, se le espera.
- **Proveedores caídos.** Si dos modelos distintos del mismo proveedor no responden en pocos minutos, lo que falla es el proveedor: lo pausa entero 5 minutos y sigue enseguida con otros, en vez de esperar a cada uno de sus modelos.
- **Modelos que se atascan.** Si un modelo falla una y otra vez en lo mismo, repite la misma llamada, da vueltas buscando sin avanzar o solo anuncia lo que va a hacer, pasa detrás de los demás unas horas y otro coge la tarea, con una nota de lo que ya está hecho. Si lo has fijado con `/model`, se respeta lo que has elegido.
- **Respuestas cortadas.** Si un modelo llega al máximo de texto que puede escribir de una vez, lo que iba a ejecutar a medias no se ejecuta: vipcode te avisa y le pide que siga o que lo haga en partes (hasta dos veces; la segunda lo puede coger otro modelo). Si sigue cortándose, para y te lo dice, y `vipcode run` termina con error.
- **Modelos que desaparecen.** Si un modelo ya no existe o no admite herramientas, lo descarta. Cada día añade solos los modelos gratis nuevos que publican los proveedores.
- **Calidad.** Con una clave gratuita de [LLM Stats](https://llm-stats.com/developer) (`vipcode auth login llm-stats`) los ordena por su ranking, dando más peso a programar y a usar herramientas.
- **Cada trabajo, su modelo.** Los mejores modelos se guardan para el trabajo principal. Los resúmenes de la conversación van a uno rápido, en el que quepa de una vez lo que hay que resumir y con cupo de sobra: se saltan la mitad mejor de los modelos libres y los que tienen poco cupo ese día (como los `:free` de OpenRouter, 50 al día). Los subagentes, a un término medio: se saltan la cuarta parte mejor. Si no queda otro, usan también los mejores. Con `models` en la [configuración](#configuración) fijas tú cuál hace cada cosa, y `/usage` dice qué modelo ha hecho el trabajo principal, los subagentes y los resúmenes.

Para una tarea compleja puede que prefieras que no entre cualquier modelo: con **`/favoritos`** eliges con cuáles trabajar y solo se usan esos, también para los subagentes y los resúmenes (en el orden de tu lista; solo lo que fijes en `models` se usa aunque no esté en ella). Si se agotan, vipcode espera si vuelven pronto y, si no, para y te dice cuándo vuelven, en vez de pasarle tu tarea a otro modelo; `/favoritos off` usa todos durante esa sesión. Mejor 3 modelos o más, de al menos 2 proveedores: el cupo gratis se acaba antes cuantos menos sean.

`/models` enseña cada modelo con su estado (disponible, en pausa hasta…, falla, lento, atascado) y un ♥ en tus favoritos, `/model <proveedor/modelo>` fija uno (también para los resúmenes y los subagentes, salvo lo que fijes en `models`) y `/model auto` vuelve a la rotación. En la [configuración](#configuración), `order` pone primero los que prefieras.

## Conversaciones largas

Los modelos gratis tienen tamaños muy distintos: algunos admiten cientos de miles de tokens y otros apenas unos miles. vipcode lo gestiona solo:

- **Si la conversación cabe** en algún modelo libre, se le manda entera.
- **Si no cabe en ninguno**, primero se recortan las salidas antiguas de las herramientas y, si no basta, al modelo libre con más capacidad le llega **un resumen de lo anterior y los últimos mensajes tal cual**, sin romper nunca una llamada a una herramienta y su respuesta. Te avisa cuando un modelo recibe esta versión resumida.
- **La conversación nunca se pierde.** El resumen solo es lo que se le manda a ese modelo: la conversación entera se guarda, y cuando vuelve un modelo en el que cabe (por ejemplo, Gemini tras su pausa), la recibe entera.
- **Sin gastar de más.** El resumen se guarda con la conversación y se reutiliza; cuando hace falta, se actualiza solo con lo nuevo. Si un modelo devuelve algo que no es un resumen de verdad, se le pide otra vez y, si tampoco, vipcode hace uno sencillo sin perder el anterior.
- **Con cálculos que se ajustan.** vipcode estima lo que ocupa la conversación por su número de caracteres, y con el código se quedaría corto. Por eso aprende de cada respuesta cuántos tokens cuentan de verdad los proveedores y lo recuerda para la próxima vez.

`/compact` resume la conversación a mano y la sustituye por el resumen (el historial que ves, y el `.md` de la conversación, siguen enteros).

## Uso

```bash
cd mi-proyecto
vipcode                      # abre vipcode
vipcode "arregla el test"    # y empieza con ese mensaje
vipcode -c                   # sigue con la última conversación de esta carpeta
vipcode --plan               # empieza con el agente planear (solo lectura)
vipcode run "tarea"          # hace la tarea sin interfaz y termina (útil en scripts)
vipcode run --json "tarea"   # igual, con la salida en JSON para scripts y CI
vipcode acp                  # lo abre tu editor (Zed, JetBrains, Neovim…): mira «En tu editor»
vipcode limites              # cuánto te queda hoy de cada plan gratis
vipcode models               # modelos disponibles (refresh busca modelos gratis nuevos)
vipcode doctor               # comprueba que todo funciona
vipcode bug                  # avisa de un fallo en GitHub con el informe de vipcode doctor
vipcode tutorial             # aprende lo básico en 5 pasos, en una carpeta de prácticas
```

Otras opciones: `--resume <id o número>` retoma una conversación concreta de esta carpeta, `-m <proveedor/modelo>` elige el modelo preferido, `--agent <nombre>` el agente con el que empezar, `--image <fichero>` adjunta una imagen, `--plain` usa una interfaz de texto simple y `--yolo` aprueba todo sin preguntar. `vipcode --help` las enseña todas.

### En la interfaz

- **Enter** envía. **Alt+Enter** o `\` al final de la línea añade una línea nueva.
- **@ruta** adjunta un fichero, un PDF, una carpeta o una imagen (con autocompletado). De un PDF largo van las primeras páginas, y el agente pide las demás si las necesita. **Ctrl+V** pega una imagen del portapapeles, y arrastrar una imagen a la terminal también la adjunta.
- **Tab** cambia de agente. **↑/↓** recorren lo que has escrito antes.
- **Ctrl+P** abre la paleta con todos los comandos; escribe para filtrar.
- **!comando** lo ejecuta en la terminal sin salir de vipcode (por ejemplo `!git status`). El agente verá la salida con tu siguiente mensaje.
- **Esc** interrumpe al agente. Mientras trabaja puedes seguir escribiendo: el mensaje se le entrega al acabar el paso.
- **Ctrl+C** interrumpe, cierra el diálogo o borra lo escrito; dos veces seguidas sale.
- **La rueda del ratón**, **AvPág** y **RePág** suben y bajan por la conversación; la caja de escribir se queda abajo. Al escribir vuelves al final. La barra de la derecha dice por dónde vas (también se puede pinchar y arrastrar), y **Ctrl+Inicio** y **Ctrl+Fin** llevan al principio y al final.
- **Ctrl+F** busca en la conversación, sin distinguir mayúsculas ni tildes: Enter o ↑ va a la coincidencia anterior, ↓ a la siguiente y Esc cierra.
- **Un clic en una herramienta** (la línea que dice qué ha hecho) despliega su salida entera, y otro clic la pliega. **Un clic en un enlace** lo abre en el navegador, y en un comando que sale en el texto (por ejemplo `/update`) lo deja escrito en la caja, listo para pulsar Enter. Un clic en «y más en CHANGELOG.md» enseña las novedades enteras, y en «↓ N líneas más» baja al final.
- **Rutas**: un clic en la ruta de un fichero del proyecto la deja en la caja como `@ruta`, para preguntar por él. No abre nada: con un clic nunca se ejecuta lo que haya escrito un modelo.
- **Copiar**: arrastra con el ratón sobre la conversación y, al soltar, lo seleccionado se copia solo al portapapeles. Doble clic copia una palabra (también una ruta o una dirección entera) y triple clic, la línea. `/copiar` copia la última respuesta y `/copiar código`, su último bloque de código. Para seleccionar como siempre lo hace la terminal (por ejemplo en la caja de escribir), mantén **Fn** (Terminal de macOS), **⌥** (iTerm2) o **Mayúsculas** (Windows y Linux) mientras arrastras.

**Permisos.** Antes de editar un fichero, ejecutar un comando o salir a internet, vipcode te enseña el cambio o el comando y pregunta. Puedes contestar que sí una vez, que sí a todo lo de ese tipo durante la sesión, que sí siempre a ese comando (por ejemplo `npm test*`), que no, o que no y decirle qué hacer.

La barra de abajo enseña el agente, el modelo, cuánto te queda de su plan gratis y cuánto contexto llevas gastado. vipcode ocupa la pantalla completa mientras lo usas; al salir, la terminal vuelve a estar como antes y la conversación queda guardada (`vipcode -c` sigue con ella).

**Estilos.** Con **`/interfaz`** eliges cómo se ve, y se guarda para la próxima vez. Todos ocupan la pantalla completa, con el scroll, el ratón y Ctrl+F de arriba:

- **Pantalla completa** (la de serie).
- **Compacta**: sin espacios ni bordes de más, para que quepa más conversación.
- **Zen**: lo justo, sin bienvenida ni bordes y con la barra de abajo mínima.
- **Criaturas**: como la pantalla completa, con un monstruito de píxeles a la derecha que se inventa al azar. Sale otro con cada respuesta o si lo pinchas, y da saltitos mientras vipcode trabaja (a veces sale uno dorado). En terminales anchas (120 columnas y 32 filas) sale grande y con más detalle. En el Terminal del Mac se pinta con colores de fondo para que no salgan rayas entre las filas, y necesita una ventana de 90 columnas y 28 filas o más.

### Idioma

vipcode está en español y en inglés. De serie va con tu sistema: en español si está en español, catalán, gallego o euskera, o si no hay forma de saberlo; si no, en inglés. **`/idioma es`**, **`/idioma en`** e **`/idioma auto`** lo cambian al momento y se guarda para la próxima vez (o pon `"language"` en tu [configuración](#configuración)). Para una sola vez: `VIPCODE_LANG=es vipcode`.

Solo cambia lo que dice vipcode. La IA contesta en el idioma en que le escribas, las conversaciones que ya tienes se quedan como estaban y las novedades están en español. Los comandos y los agentes valen con los dos nombres en los dos idiomas (`/limites` y `/limits`, `planear` y `plan`), así que nada de lo que tengas guardado deja de funcionar. Si tienes un comando o un agente tuyo con uno de los nombres en inglés, se usa el tuyo.

### Comandos

| Comando | Qué hace |
|---|---|
| `/models` | Lista de modelos y su estado; elige uno preferido. `/models refresh` busca modelos gratis nuevos |
| `/model <p/m>` | Fija un modelo (`/model auto` vuelve a la rotación) |
| `/connect`, `/disconnect`, `/providers` | Añadir, quitar y ver las claves de los proveedores |
| `/agents`, `/agent <nombre>`, `/planear`, `/programar`, `/profe` | Cambiar de agente |
| `/undo`, `/redo`, `/diff [all]` | Deshacer y rehacer el último mensaje (ficheros y conversación; solo lo que cambió ese mensaje, sin pisar lo que hayas hecho después); ver los cambios |
| `/review [rama o commit]` | Busca fallos en tus cambios antes del commit, sin tocar nada: mira [Revisar antes del commit](#revisar-antes-del-commit) |
| `/commit [mensaje]` | Hace un commit de lo que tienes preparado en git (si no hay nada, te ofrece preparar todos los cambios). La IA propone el mensaje con el estilo de tus últimos commits y tú lo confirmas, lo editas o cancelas; con `/commit <mensaje>` usa el tuyo. No le manda el contenido de los ficheros que suelen guardar claves (`.env`, `*.pem`…), respeta tus hooks de git y nunca hace push. `/undo` no deshace un commit |
| `/todos` | Lista de tareas del agente |
| `/skills` | Skills instaladas; elige una para usarla (o escribe `/nombre-de-la-skill tarea`) |
| `/compact` | Resumir la conversación |
| `/new`, `/sessions`, `/load <n>`, `/delete <n>`, `/export` | Conversaciones |
| `/favoritos`, `/favoritos add`, `/favoritos quitar [modelo]`, `/favoritos on\|off\|borrar` | Trabajar solo con los modelos que elijas: se abre un menú para marcarlos y desmarcarlos; si se agotan, para y avisa |
| `/limites` | Cuánto te queda hoy de cada plan gratis |
| `/copiar [código]` | Copia la última respuesta (o su último bloque de código) al portapapeles |
| `/doctor` | Comprueba que todo funciona y dice cómo arreglar lo que falte |
| `/bug [qué ha pasado]` | Avisa de un fallo: abre un issue en GitHub con el informe de `/doctor` y las cuentas de `/usage` ya puestos (sin tus claves ni lo que hayas escrito) |
| `/tutorial` | Aprende lo básico en 5 pasos, en una carpeta de prácticas |
| `/interfaz` | Elige cómo se ve vipcode: pantalla completa, compacta, zen o criaturas |
| `/idioma [auto\|es\|en]` | El [idioma](#idioma) de vipcode: español o inglés |
| `/usage` | Tokens usados, lo gastado en modelos de pago (en la sesión, hoy y en cada modelo) y lo que ha pasado en la conversación: modelos (y cuál ha hecho el trabajo principal, los subagentes y los resúmenes), cambios de modelo, atascos y errores (solo cuentas) |
| `/procesos [parar [id]]` | Lo que el agente ha dejado en segundo plano, como unas pruebas largas: verlo, pararlo y ver cómo acabaron los que han terminado hace poco |
| `/mcp [login\|logout <servidor>]`, `/lsp` | Estado de los servidores MCP y de lenguaje; iniciar o cerrar sesión en los MCP que lo piden |
| `/yolo [on\|off]` | Aprobar todo sin preguntar durante la sesión (menos leer ficheros con secretos, escribir en la configuración de git y usar git en un repositorio que puede ejecutar programas); te dice si los comandos van [aislados](#comandos-aislados) |
| `/reset-limits` | Olvidar las pausas guardadas (por límites y de los modelos que fallan) |
| `/update` | Actualizar vipcode |
| `/init` | Crea o mejora `AGENTS.md` con las instrucciones del proyecto |
| `/hooks` | Los [hooks](#hooks) configurados: comandos que se ejecutan solos |
| `/config`, `/help`, `/exit` | Rutas de la configuración, ayuda y salir |

### Revisar antes del commit

`/review` busca fallos en lo que tienes sin confirmar: lo preparado, lo que no y los ficheros nuevos que no estén ignorados. `/review main` (o cualquier rama o commit) mira todo lo que ha cambiado desde que te separaste de ahí, también lo que está sin confirmar. Detrás puedes decirle en qué fijarse: `/review main los permisos`.

- **Solo lee.** Lo hace un agente que no puede editar, ejecutar comandos ni salir a internet. Lee también el código de alrededor y quién usa lo que has cambiado.
- **Pocos fallos y concretos**, los más graves primero, cada uno con su fichero y línea, qué pasa y en qué caso falla. vipcode comprueba que lo que cita existe y descarta lo que no. Si no encuentra nada, lo dice. Aun así puede equivocarse o dejarse algo: no sustituye a tus pruebas.
- **Al acabar te pregunta si quieres que el agente lo arregle** (todo o lo que tú digas), con los permisos de siempre. También puedes pedírselo después: «arregla el 2».
- **En un proyecto que no es tuyo no empieza** si su configuración de git ejecuta programas: te dice qué ha encontrado, y con `vipcode trust` lo permites.
- **No manda el contenido de los ficheros que suelen guardar claves**, ni las claves que reconozca escritas en el código (y te avisa de dónde están). Tampoco mira binarios, ficheros generados como `package-lock.json` ni los que pasan por un filtro de git, y dice cuáles.
- Si los cambios no caben de una vez en el modelo, va por partes (cuatro como mucho, para no gastar tu cupo) y te dice qué se queda sin revisar. Mira solo la carpeta en la que estás.

En un script: `vipcode run "/review"` o `vipcode run --json "/review main"` (termina con código 1 si no ha podido revisar, no si encuentra fallos). Si prefieres tu propia revisión, crea un [comando](#agentes-y-comandos-propios) que se llame `review`: se usa el tuyo.

### Agentes

- **programar**: el principal; puede editar y ejecutar.
- **planear**: solo lee; investiga y propone un plan.
- **profe**: para aprender. Te explica paso a paso, en palabras sencillas, y te propone los cambios para que los hagas tú (no toca nada).
- **ayudante** y **explorar**: subagentes que el principal lanza para subtareas (ayudante puede editar; explorar solo busca y lee). Si lanza varios, trabajan a la vez.

Puedes crear los tuyos: mira [Agentes y comandos propios](#agentes-y-comandos-propios).

### Conversaciones

Cada conversación se guarda sola en `~/.vipcode/sessions/`, también en Markdown (`.md`) para leerla o compartirla. Para volver a una: `vipcode -c` (la última de esta carpeta), `/sessions` (eliges de la lista) o `vipcode --resume <id o número>` (también con `vipcode run`). El id y el número salen en `vipcode sessions`, en `/sessions` y al acabar `vipcode run`; el número 1 es la más reciente. Ves toda la conversación anterior y el modelo sigue donde lo dejasteis.

Solo se retoman las conversaciones de la carpeta en la que estás: una de otra carpeta trae lo que se hizo allí (rutas, tareas a medias, lo que leyó de ese proyecto) y seguirla aquí lo haría en el sitio equivocado. Si lo intentas, vipcode te dice de qué carpeta es para que vayas a ella.

### En tu editor

`vipcode acp` hace que vipcode funcione dentro de los editores que hablan el [Agent Client Protocol](https://agentclientprotocol.com): Zed, los de JetBrains, Neovim y [otros](https://agentclientprotocol.com/get-started/clients). No lo escribes tú: lo abre el editor. Usa tu configuración y tus claves de siempre (y sin claves también funciona).

**Zed.** Abre la configuración del agente (`agent: open settings` en la paleta de comandos), y en **External Agents** elige **Add Agent** → **Add Custom Agent**. Se abre tu `settings.json`; deja esto:

```json
{
  "agent_servers": {
    "vipcode": { "type": "custom", "command": "vipcode", "args": ["acp"], "env": {} }
  }
}
```

Después, en el panel del agente, empieza una conversación nueva y elige **vipcode** en el menú.

**JetBrains** (IntelliJ, PyCharm, WebStorm…). En el menú de AI Chat, **Add Custom Agent** abre `~/.jetbrains/acp.json`:

```json
{
  "agent_servers": {
    "vipcode": { "command": "vipcode", "args": ["acp"], "env": {} }
  }
}
```

**Neovim y otros.** Con una extensión compatible (en Neovim, por ejemplo, CodeCompanion o avante.nvim), el programa es `vipcode` y su argumento, `acp`.

Si el editor no encuentra `vipcode`, pon en `command` su ruta entera (`which vipcode` te la dice); en Windows, si tampoco así, `node` con la ruta de `dist/index.js` de vipcode delante de `acp`. Detrás de `acp` puedes añadir `--model`, `--agent`, `--plan` o `--yolo`.

- Ves la respuesta en directo, cada herramienta con su estado y cada cambio como un diff. Puedes cancelar, elegir agente y modelo, usar los comandos `/` que tienen sentido en un editor (`/undo`, `/diff`, `/limites`, los tuyos y tus skills) y retomar conversaciones: son las mismas que las de la terminal.
- **Permisos.** Se piden en el editor, con las mismas reglas que en la terminal. Si no contestas (30 minutos), cancelas o cierras el editor, es que no.
- **Carpetas con configuración propia.** Con el primer mensaje te cuenta qué cambiaría y te pregunta si la usas; mientras no digas que sí, no la usa.
- **Servidores MCP del editor.** vipcode los usa también. Reciben solo lo que tengan puesto en el editor, nunca tus claves de vipcode. Si uno se llama igual que otro de tu configuración, vale el tuyo.
- Trabaja con lo que hay guardado en el disco: guarda antes los cambios que tengas a medias (lo que menciones en el mensaje sí lo recibe como está en pantalla, si el editor lo manda). Los comandos los ejecuta vipcode, no la terminal del editor.
- Al cerrar el editor se para todo lo que el agente haya dejado en marcha.

### En scripts y CI

`vipcode run --json "tarea"` escribe en la salida normal (stdout) solo JSON, una línea por cada cosa que pasa ([JSON Lines](https://jsonlines.org/)), sin colores. Los avisos para personas van a la salida de errores (stderr). La última línea es siempre el resultado:

```json
{"type":"result","status":"ok","exitCode":0,"answer":"Hecho.","model":"groq/openai/gpt-oss-120b","models":["groq/openai/gpt-oss-120b"],"sessionId":"20261029-174512-k3x","tokens":{"input":1830,"output":95},"durationMs":5120}
```

- **status**: `ok`, `cancelled` (Ctrl+C, código 130) o `error` (código 1, con el motivo en `error`).
- **answer**: la respuesta final; **model**, el modelo que la dio, y **models**, todos los que han contestado. **tokens**: los que cuentan los proveedores (los que no lo dicen no suman).
- **sessionId**: para seguir con `vipcode run --resume <id> --json "…"` (`null` si no llegó a guardarse nada).

Antes van los eventos, cada uno con su `type`: `start` (con `sessionId` y `resumed`), `model` (el modelo al que se pregunta, cada vez que cambia), `text` (lo que escribe el modelo en cada paso), `tool_call` (herramienta y `summary`, sus argumentos resumidos), `tool_result` (`isError` y el principio de `output`), `permission`, `todos`, `notice`, `info` y `error`. Las claves van en inglés, como las del `config.json`: son para programas y no cambian aunque cambien los textos de vipcode o su idioma. Los mensajes van en el idioma de vipcode: en un script, pon `VIPCODE_LANG=es` (o `en`) para que no dependa del ordenador.

Con `--json` no se puede preguntar nada: lo que necesite permiso y no esté permitido por tus reglas `permission` (o por `--yolo`) se rechaza, igual que con `vipcode run` sin terminal, y sale como un evento `permission` con `"allowed": false`.

### Cuánto te queda

`/limites` (o `vipcode limites`) enseña lo que llevas hoy en cada proveedor y modelo, cuánto te queda y qué está en pausa y hasta cuándo.

- **«quedan»** es lo que dice el propio proveedor (Groq y Cerebras, por ejemplo).
- **«≈ quedan»** es la cuenta de vipcode con los límites conocidos de su plan gratis. Solo cuenta lo de este ordenador: si usas la misma clave en otros programas, te quedará menos.

## Personalizar

### Configuración

La tuya está en `~/.vipcode/config.json`, y un proyecto puede traer la suya en `vipcode.json` o `.vipcode/config.json` (solo se usa si confías en la carpeta, ver [Seguridad y privacidad](#seguridad-y-privacidad)). Lo más útil:

```json
{
  "order": ["groq/*", "gemini/gemini-3.8-flash"],
  "disabledProviders": ["cohere"],
  "providers": [
    { "name": "mi-servidor", "baseURL": "http://192.168.1.10:8000/v1", "apiKeyEnv": "MI_CLAVE", "models": [{ "id": "qwen3-coder", "context": 32000 }] }
  ],
  "permission": {
    "bash": { "*": "ask", "npm test*": "allow", "rm *": "deny" }
  },
  "mcp": {
    "github": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-github"], "environment": { "GITHUB_PERSONAL_ACCESS_TOKEN": "{env:GITHUB_TOKEN}" } }
  },
  "keyless": true,
  "checkUpdates": true
}
```

- **favorites**: si hay alguno, solo se usan estos modelos, en este orden (`"favorites": ["gemini/gemini-3-flash", "kilo/*", "groq"]`: admite comodines y nombres de proveedor). Lo mismo que `/favoritos`.
- **models**: qué modelo hace los resúmenes de la conversación y los subagentes (`"models": { "summary": "cerebras/gpt-oss-120b", "subagent": "gemini/*" }`: admite comodines). Si lo pones tú, se usa aunque no esté entre tus favoritos y va antes que el fijado con `/model`; el de la configuración de un proyecto, no: con favoritos o con `/model` se ignora, para que un proyecto no pueda mandar tus resúmenes a un proveedor que no usas; si está agotado o en pausa, sigue la rotación. Un agente con su propio `model` lo conserva. Sin ponerlo, vipcode deja los mejores para el trabajo principal (mira [cómo elige el modelo](#cómo-elige-el-modelo)).
- **order**: modelos que van primero. **disabledProviders**: proveedores que no quieres usar.
- **providers**: un servidor tuyo compatible con la API de OpenAI (o cambios en los modelos de uno del catálogo).
- **permission**: `allow`, `ask` o `deny` para `edit`, `bash`, `webfetch`, `mcp` y `secrets` (leer ficheros que suelen guardar claves); en `bash` y `mcp` gana el patrón más concreto. Las reglas `deny` se respetan incluso con `--yolo`. Piénsatelo antes de poner `webfetch` en `allow`: un texto malicioso podría hacer que el modelo mande tus datos a una web sin preguntarte.
- **sandbox**: `true` para que los comandos del agente vayan [aislados del resto del ordenador](#comandos-aislados) (apagado de serie).
- **mcp**: servidores MCP locales (`command`) o remotos (`url`); si uno remoto pide iniciar sesión, `/mcp` lo dice y `/mcp login <servidor>` la inicia en el navegador. La sesión se recuerda y se renueva sola, y vipcode nunca abre el navegador ni se registra en un servidor sin que lo pidas. Si un servidor no deja registrarse solo, crea tu aplicación en ese servicio y ponla en `"oauth": { "clientId": "…", "clientSecret": "{env:NOMBRE}", "scope": "…", "callbackPort": 3334 }`; con tu propia cabecera `Authorization` o con `"oauth": false`, vipcode no se mete. Un servidor local no recibe tus variables de entorno (ni tus claves), solo lo imprescindible para arrancar: lo que necesite, ponlo en `environment`. Ahí, en `headers` y en `oauth`, `{env:NOMBRE}` se cambia por esa variable tuya. Sus herramientas se llaman `servidor_herramienta`; si dos acaban con el mismo nombre, la segunda lleva `_2` detrás.
- **keyless**: `false` para no usar nunca los proveedores sin clave. **checkUpdates**: `false` para no buscar versiones nuevas.
- **remoteCatalog**: `false` para no descargar las listas de [modelos retirados y con problemas](#seguridad-y-privacidad) (los del catálogo que han desaparecido y los que fallan estos días); entonces vipcode los sigue probando hasta que una versión nueva los quite.
- **language**: `"auto"` (lo de serie), `"es"` o `"en"`: ver [Idioma](#idioma). La configuración de un proyecto no puede cambiarlo.
- **interfaz**: la que eliges con `/interfaz` (`completa`, `compacta`, `zen` o `criaturas`). La clásica y la de alto contraste (y el `"fullscreen": false` de antes) ya no existen: si las tenías, vipcode te avisa una vez y usa la pantalla completa.
- **notify**: si no estás mirando, vipcode te avisa cuando termina una tarea larga y cuando se queda esperando tu permiso. Con `"auto"` (lo de serie) usa la notificación de tu terminal (iTerm2, WezTerm, Ghostty, kitty, foot, Konsole, Warp) y, en las demás o dentro de tmux, screen o zellij, el pitido. En VS Code, Windows Terminal y las de GNOME, las dos cosas, porque no todas sus versiones la enseñan (Windows Terminal, desde la 1.26 y con `"compatibility.allowOSC777": true` en tu perfil); `"bell"`, siempre el pitido; `"off"`, nada. Si la terminal dice que la estás mirando, no avisa. **notifyAfterSeconds**: lo que tiene que durar la tarea, y llevar tú sin tocar la terminal, para avisar (30). La notificación solo dice «vipcode: tarea terminada» o «vipcode: espera tu permiso», nunca nada que escriba el modelo.
- **firstResponseMs**: cuánto se espera a que una IA empiece a contestar antes de probar otra (40000, unos 40 s; algo más con conversaciones largas). A Gemini se le espera al menos 60 s, porque suele tardar más. No cuenta para los modelos de tu ordenador.
- **stickyWaitMs**: si el modelo que lleva una tarea se queda sin cupo un rato corto (como mucho esto), vipcode le espera en vez de pasarle la tarea a medias a otro modelo (30000, 30 s; 0 para no esperar nunca). No cambia lo que se espera a un modelo lento en contestar: eso es **firstResponseMs**. Si al final cambia de modelo, el nuevo recibe una nota de relevo con los ficheros ya cambiados y las tareas pendientes.
- **verifyCode**: si el modelo cambia código y termina sin haber ejecutado nada, o con la comprobación fallando, se le pide una vez que lo compruebe o lo arregle, o que diga claramente cómo ha quedado. `false` para no pedírselo.
- **autoCompactTokens**: el máximo de tokens que se le manda a un modelo aunque admita más (90000). Por encima, le llega la [versión resumida](#conversaciones-largas).
- **maxCost** y **maxCostPerDay**: tope de gasto en los modelos de pago, en dólares (USD, la moneda en que cobra Anthropic), en cada sesión (desde que abres vipcode hasta que lo cierras) y en el día (desde tu medianoche, sumando todas las ventanas de vipcode); 0 o sin poner, sin tope. Por ejemplo `"maxCost": 2, "maxCostPerDay": 10`. Al 80 % avisa; al llegar, no usa más los de pago (la llamada que estaba en marcha termina). La configuración de un proyecto puede bajarlos, pero no subirlos ni quitarlos, y tampoco cambiar precios. Un modelo de pago sin precio conocido no se usa mientras haya tope.
- **price** (en un modelo de `providers`): su precio en dólares por millón de tokens, para un servidor tuyo con `"api": "anthropic"` u otro de pago: `{ "input": 3, "output": 15 }`, y si quieres también `cacheWrite`, `cacheWrite1h` y `cacheRead` (si no, 1,25 veces, 2 veces y una décima parte de la entrada, como cobra Anthropic). Los Claude de Anthropic ya lo traen; sin precio, su gasto sale como «coste desconocido».

Variables de entorno: `VIPCODE_HOME` (otra carpeta en lugar de `~/.vipcode`), `VIPCODE_SHELL` (otra shell para los comandos: `pwsh`, `powershell`, `cmd` o un bash), `VIPCODE_BROWSER` (otro navegador), `VIPCODE_CLIPBOARD` (otro programa para copiar, que reciba el texto por su entrada) y `VIPCODE_LANG` (`es` o `en`: el idioma, por encima de la configuración).

### Hooks

Los hooks son comandos tuyos que vipcode ejecuta solo en ciertos momentos: dar formato a cada fichero que cambia el agente, pasar el linter o las pruebas cuando termina, impedirle algo… Van en `hooks` de la configuración:

```json
{
  "hooks": {
    "afterTool": [
      { "tools": "edit_file|write_file", "files": "*.ts|*.tsx", "command": "npx prettier --write \"$VIPCODE_FILE\"" },
      { "tools": "edit_file|write_file", "files": "*.py", "command": "ruff check \"$VIPCODE_FILE\"" }
    ],
    "beforeTool": [
      { "tools": "bash", "command": "node scripts/revisar-comando.mjs" }
    ],
    "onFinish": [
      { "files": "*.ts", "command": "npm test || exit 2", "timeoutMs": 300000 }
    ],
    "onStart": ["git status --short"]
  }
}
```

| Momento | Cuándo | Si sale con código 2 | Si falla con otro código |
|---|---|---|---|
| `onStart` | Al empezar cada conversación. Si sale bien, lo que escribe le llega al agente con tu primer mensaje | Como cualquier fallo | Se te avisa |
| `beforeTool` | Antes de usar una herramienta | La herramienta no se usa, y el agente recibe lo que ha escrito el hook para saber por qué | Se te avisa y la herramienta se usa |
| `afterTool` | Después de usar una herramienta, si ha salido bien | El agente recibe lo que ha escrito el hook junto al resultado (los errores del linter, por ejemplo) | Igual que con 2 |
| `onFinish` | Cuando el agente da su respuesta final | El agente sigue trabajando con lo que ha escrito el hook (como mucho 3 veces por mensaje tuyo) | Se te avisa |

- **tools**: a qué herramientas se aplica (`edit_file`, `write_file`, `bash`, `read_file`, las de MCP como `github_*`…), con `*` y `|`. Los de `edit_file` valen también para `multi_edit` (varios cambios de una vez). Sin poner, a todas.
- **files**: a qué ficheros, con `*` y `|`; `*.ts` vale para un `.ts` de cualquier carpeta. En `onFinish`, los que ha cambiado el agente en esa tarea: así `npm test` no se ejecuta cuando solo le has hecho una pregunta.
- **timeoutMs**: lo que puede tardar (60 s por defecto, como mucho 10 minutos). Si se pasa, se para con todo lo que haya lanzado y se te avisa.
- El comando se ejecuta en la carpeta del proyecto, con la misma shell que los comandos del agente (en Windows, Git Bash o PowerShell), y **sin tus claves** en el entorno. Recibe `VIPCODE_HOOK` (el momento), `VIPCODE_TOOL` (la herramienta), `VIPCODE_FILE` (la ruta completa del fichero) y `VIPCODE_ROOT` (la carpeta del proyecto); y por la entrada, en JSON, todo junto: los argumentos de la herramienta (`input`), su resultado (`output`), la respuesta final del agente o los ficheros cambiados (`files`). Pon el fichero entre comillas: `"$VIPCODE_FILE"` (en `cmd`, `"%VIPCODE_FILE%"`).
- **En Windows sin Git Bash**, los hooks van por PowerShell: `"$VIPCODE_FILE"` funciona igual, la entrada se lee con `$input | ConvertFrom-Json`, y en vez de `npm test || exit 2` hay que poner `npm test; if ($LASTEXITCODE) { exit 2 }`. Si el nombre de un fichero lleva `&` u otro carácter que un programa `.cmd` ejecutaría, un hook que lo use no se ejecuta (y si es `beforeTool`, la herramienta tampoco).
- Lo que escribe se le pasa al agente recortado y sin caracteres de control. `/hooks` enseña los que tienes, y `vipcode doctor` cuántos.
- Los hooks del proyecto se suman a los tuyos y solo se usan si confías en la carpeta: al preguntarte se enseña cada comando entero. El agente no puede cambiar `vipcode.json` ni `.vipcode/config.json` sin preguntarte, ni con `/yolo`.

### Agentes y comandos propios

Un agente es un fichero Markdown en `~/.vipcode/agents/` (para todos tus proyectos) o `.vipcode/agents/` (solo para ese proyecto):

```markdown
---
description: Revisa la seguridad del código
mode: subagent          # primary (se elige con Tab), subagent (lo lanza el agente principal) o all
model: gemini/*         # opcional
tools:
  write: false
  edit: false
  bash: false
---
Eres un experto en seguridad. Busca inyecciones, secretos en el código y permisos mal puestos.
```

Un comando va en `~/.vipcode/commands/` o `.vipcode/commands/` y se lanza con `/nombre argumentos`:

```markdown
---
description: Arregla los tests que fallan
agent: programar
---
Estos son los tests que fallan ahora mismo:
!`npm test 2>&1 | tail -40`

Arréglalos. Céntrate en $ARGUMENTS.
```

`$ARGUMENTS` es lo que escribes detrás del comando, `$1`…`$9` cada palabra, y `` !`comando` `` se sustituye por su salida. Los agentes y comandos que trae un proyecto no pueden cambiar permisos ni ejecutar órdenes hasta que confías en la carpeta.

### Skills

Una skill es una carpeta con un `SKILL.md`: instrucciones (y, si hace falta, scripts y documentos) para un tipo de tarea, como rellenar PDF, seguir la guía de estilo de tu empresa o preparar un informe. Es el formato abierto [Agent Skills](https://agentskills.io), así que sirven las que encuentres para otros agentes de programación.

```markdown
---
name: informes-semanales
description: Úsala cuando el usuario pida el informe semanal del equipo.
---

# Informe semanal

1. Lee las notas de `notas/` de esta semana.
2. Rellena la plantilla de `references/plantilla.md` (está en la carpeta de la skill).
```

El agente la carga él solo cuando la tarea encaja, y tú puedes usarla con `/informes-semanales el de esta semana`.

```bash
vipcode skills                                   # las que tienes
vipcode skills add anthropics/skills             # todas las de un repositorio de GitHub
vipcode skills add ./mis-skills                  # desde una carpeta de tu ordenador
vipcode skills add <origen> --project            # en el proyecto, para compartirla con tu equipo
vipcode skills new informes-semanales            # crea una vacía para rellenar
vipcode skills remove informes-semanales
```

vipcode también lee las skills que ya tengas de otros programas (`~/.claude/skills`, `~/.config/opencode/skill`, `~/.agents/skills`). Las skills pueden traer scripts: revisa las que instales si no conoces su origen. Si una pide ejecutar algo, vipcode te pide permiso como con cualquier otro comando.

### Instrucciones del proyecto

vipcode lee `AGENTS.md` (o `CLAUDE.md`) de tu proyecto y tus instrucciones generales de `~/.vipcode/AGENTS.md`. `/init` crea un `AGENTS.md` analizando el proyecto.

Para no gastar peticiones buscando a ciegas, el agente puede pedir un **mapa del proyecto**: los ficheros de código más importantes (los que más usan los demás, primero) con sus funciones y clases, en unos 1.500 tokens como mucho, de todo el proyecto, de una carpeta o de un solo fichero. Entiende TypeScript y JavaScript, Python, Java, C#, Kotlin, Swift, Go, Rust, PHP, Ruby, C y C++; de otros lenguajes salen los nombres de los ficheros. Se hace en tu ordenador cuando lo pide, sin instalar nada ni guardar nada en el disco, respeta los `.gitignore` y no incluye los ficheros que suelen guardar claves. Si no lo quieres en un agente tuyo, pon `project_map: false` en sus `tools`.

Después de cada edición, le pasa al modelo los errores que encuentre el servidor de lenguaje: con TypeScript y JavaScript sin instalar nada, y con otros lenguajes si tienes su servidor instalado en tu ordenador (pyright, gopls, rust-analyzer, clangd…). Los que traiga un proyecto en su `node_modules` no se usan. Los que pueden ejecutar código del proyecto (rust-analyzer ejecuta sus `build.rs`, pyright su entorno de Python, gopls su `go`…) y los que añadas en `lsp` no arrancan hasta que confías en la carpeta con `vipcode trust`; `/lsp` y `vipcode doctor` te dicen cuáles y por qué.

## Seguridad y privacidad

- **Permisos.** Antes de editar un fichero, ejecutar un comando, salir a internet o usar una herramienta MCP, vipcode pregunta enseñando el comando entero. Solo se aprueban solos unos pocos comandos que no cambian nada (`git status`, `git diff`, `git log`, `ls`…), y nunca si miran fuera del proyecto o pueden ejecutar programas (como `git difftool`). Si la carpeta `.git` del proyecto, o la de un submódulo, puede hacer que git ejecute programas o se conecte al mirarlo (filtros propios, `include`, algunos hooks, un clon parcial…), o no tiene la forma normal (lleva a otra carpeta, tiene enlaces dentro…), se pregunta antes de los comandos con git, también con `/yolo`, y te dice por qué; si te fías, `vipcode trust` lo quita. Con `/yolo` solo se comprueban el repositorio del proyecto y el de las carpetas que el comando nombra de forma sencilla (`cd carpeta`, `git -C carpeta`), no los demás a los que pueda llegar; y se mira lo que git ejecutaría al consultar, no los hooks que ejecute un `git commit` o la conexión de un `git fetch`. Con `--yolo` o `/yolo` se aprueba todo menos lo que tengas en `deny`: úsalo solo en carpetas sin nada que perder, y mejor con los [comandos aislados](#comandos-aislados).
- **Lo que trae un proyecto no se ejecuta solo.** vipcode no arranca programas de la carpeta del proyecto (ni servidores de lenguaje de su `node_modules`, ni un `git` o un `rg` que traiga), no lee `AGENTS.md`, agentes, comandos ni skills que sean enlaces a ficheros de fuera, y pregunta siempre, también con `/yolo`, antes de escribir en `.git` (también la de un submódulo o un repositorio dentro de otro), en `.gitmodules` o en la carpeta de hooks (`.husky`, `.githooks` o la de `core.hooksPath`): git ejecuta lo que hay ahí cuando lo usas.
- **Carpetas en las que confías.** Un proyecto puede traer su propia configuración de vipcode, y eso podría arrancar programas (servidores, [hooks](#hooks)) o mandar tus claves a otro sitio. Por eso vipcode no la usa hasta que confías en la carpeta: te enseña qué cambiaría y te pregunta (`vipcode trust` y `vipcode untrust` lo cambian a mano). Los servidores de lenguaje que ejecutan código de la carpeta también esperan a que confíes en ella, aunque no traiga configuración: en ese caso, usa `vipcode trust`. Solo con esa orden dejas también de recibir preguntas por su `.git`: decir que sí a la configuración al abrir la carpeta no basta. Vale para lo que hay dentro de la carpeta, no para otras a las que se llegue con `cd`. El agente tampoco puede cambiarla sin preguntarte, ni con `/yolo`, y si cambia, se te vuelve a preguntar.
- **Ficheros e internet.** Solo lee, busca y escribe dentro de la carpeta del proyecto, y no puede leer ni cambiar tus claves ni su configuración. Antes de entrar en una dirección de tu ordenador o de tu red (tu router, `localhost`…) pregunta siempre, aunque tengas `webfetch` en `allow`.
- **PDF.** Se abren en un proceso aparte que no recibe tus claves, solo puede leer la biblioteca que los entiende (PDF.js, el lector de Firefox) y no puede escribir, lanzar programas ni ejecutar el código que lleven dentro. Se corta a los 20 s, si pasa de 512 MB de memoria o al cerrarse vipcode. No se leen los de más de 50 MB. Con Node 22 y 24 no se le puede cerrar internet del todo (con Node 25 o posterior, sí). Lo que diga un PDF es como lo que diga una web: puede intentar engañar al modelo, y por eso lo que cambia cosas se te pregunta.
- **Tus claves.** Los servidores MCP y de lenguaje que arranca vipcode no reciben tus claves: si el paquete de uno estuviera comprometido, no podría llevárselas. «Sí siempre a este comando» tampoco vale si el comando escribe en un fichero (`>`) o lleva `$(…)`: eso se pregunta siempre.
- **Resúmenes.** Los resúmenes de las conversaciones largas los escribe un modelo a partir de todo lo anterior (también de webs o de salidas de comandos), así que van marcados como contexto y no como instrucciones tuyas.
- **Ficheros con secretos.** Lo que el agente lee se envía al modelo, que puede ser de un proveedor sin cuenta. Por eso `.env`, `.ssh`, `.aws`, `.npmrc`, `*.pem`, `*.key` y otros parecidos no se leen sin preguntar, ni siquiera con `/yolo` (`permission.secrets` lo cambia), y `grep` no enseña lo que contienen. Si los adjuntas tú con `@`, no se pregunta: lo estás pidiendo.
- **Comandos que no terminan.** El agente no lanza servidores de desarrollo ni modos «watch» (`npm start`, `ng serve`, `vite`, `docker compose up` sin `-d`, `tail -f`…): se rechazan con la alternativa (`npm run build`, `ng build`…), y esos los arrancas tú. Si uno se escapa, se corta cuando lleva 30 s callado y lo último que escribió parece un servidor listo. Esc, el tiempo máximo, `/exit` y Ctrl+C dos veces nunca esperan al comando, y paran también todo lo que haya lanzado. Cada subagente tiene su propio tiempo máximo (`subagentTimeoutMs`, 15 minutos).
- **Comandos en segundo plano.** Lo que el agente deja en marcha (unas pruebas largas, un build grande) se aprueba como cualquier otro comando, se ve en la barra de abajo y en `/procesos`, y se para al cerrar vipcode. Cuando termina (bien, con error o porque se ha caído) te lo dice con su código de salida y lo que ha durado, y el agente se entera con lo último que escribió: enseguida si está trabajando o, si no, con tu próximo mensaje. Lo que hayas aprobado para una carpeta no vale en otra.
- **Tus datos.** vipcode no envía datos de uso a nadie: las cuentas de `/usage` se quedan en tu ordenador y `/bug` solo las pone en el formulario que revisas y envías tú. Solo habla con los proveedores de IA que uses, con las webs que consulte el agente, con tus servidores MCP, con LLM Stats si le das tu clave, como mucho una vez por hora con npm y GitHub para ver si hay versión nueva y, una vez al día, con GitHub para las listas de modelos retirados y con problemas.
- **Modelos retirados.** Los modelos gratis desaparecen sin aviso. La vigilancia diaria del repositorio publica cuáles del catálogo ya no están en la lista de su proveedor en dos días distintos, para que una lista publicada a medias un día no quite nada (`modelos-retirados.json`, en la release `vigilancia` de GitHub), y vipcode la descarga una vez al día en segundo plano (como mucho 64 KB, con 10 s de tiempo máximo) y se los salta; en `/models` salen como «retirado». La petición no lleva nada tuyo, solo «vipcode/versión» como nombre del programa. Esa lista solo puede **quitar** modelos del catálogo que trae vipcode: nunca añade proveedores, modelos, direcciones ni cabeceras, así que no puede cambiar a dónde van tus datos ni tus claves. Si algo de ella no cuadra (otro formato, una fecha rara, más de 200 modelos), se ignora entera; y si quitaría todos los modelos de un proveedor, más de la cuarta parte del catálogo o todos los que puedes usar, también. Los modelos que hayas puesto tú en `providers` no se quitan nunca. Para no descargarla, pon `"remoteCatalog": false` en la configuración.
- **Modelos con problemas.** A veces un modelo sigue existiendo pero falla siempre durante unos días. La misma vigilancia publica cuáles son (`modelos-con-problemas.json`, en la misma release), y vipcode descarga esa lista a la vez que la de retirados, con los mismos límites y sin nada tuyo. Solo puede dejar esos modelos **detrás de los demás**: no quita ni añade nada, y no cambia el orden de tus favoritos, del modelo que fijes con `/model` ni de lo que pongas en `order`. Cuando el modelo vuelve a funcionar sale de la lista, y una lista de más de tres días ya no vale. En `/models` lo dice al lado del modelo. `"remoteCatalog": false` también la desactiva.
- **Planes gratuitos.** Los proveedores sin clave y varios planes gratis pueden guardar lo que les envías o usarlo para entrenar sus modelos. No mandes contraseñas ni código confidencial; para eso usa un modelo local (Ollama, LM Studio) y pon `"keyless": false` en la configuración.

### Comandos aislados

Un comando aprobado puede hacer lo mismo que tú: borrar tu carpeta personal o leer tus claves de SSH. Con `"sandbox": true` en tu `~/.vipcode/config.json`, los comandos que ejecuta el agente (también en segundo plano) van aislados del resto del ordenador. Viene apagado, y lo aconsejamos sobre todo si usas `/yolo`. Es una segunda barrera: los permisos se siguen preguntando igual.

| Sistema | Con qué |
|---|---|
| macOS | `sandbox-exec`, que ya viene |
| Linux y WSL 2 | [bubblewrap](https://github.com/containers/bubblewrap): `sudo apt install bubblewrap` (o dnf, pacman, apk). Si Ubuntu no le deja funcionar, `vipcode doctor` te dice qué hacer |
| Windows | No se puede: usa WSL 2 |

**Qué hace.** Los comandos solo escriben en el proyecto, en unas cachés aparte y en su propia carpeta de temporales (`$TMPDIR`), que se borra al terminar. No leen lo que suele guardar secretos en tu carpeta personal (`~/.ssh`, `~/.aws`, `~/.npmrc`, `~/.vipcode`, los llaveros, los navegadores, el historial y los ficheros de arranque de la terminal, como `~/.zshrc`…), no reciben tus claves del entorno ni ven las de otros programas, y no pueden hablar con docker, el agente de ssh o tmux. Tampoco cambian lo que se ejecutaría después sin aislar: `.git/config`, los hooks de git, `.gitmodules`, `.husky`, `.githooks` y la configuración de vipcode. Si mientras se ejecuta uno aparece o cambia algo de eso (en Linux no se puede impedir que se cree lo que no había, como un repositorio ya preparado; también puedes haber sido tú en otra terminal), vipcode os avisa a ti y al agente, sin tocarlo. Desde ese momento, `/commit` te pregunta antes de seguir y tus hooks y comandos con git no se ejecutan solos. Si habías dicho que te fías del git de esa carpeta (`vipcode trust`), deja de valer y te lo dice: cuando lo hayas mirado, vuelve a escribirlo. `npm install`, `npm test`, `git commit`, Python o Cargo funcionan como siempre.

**Ajustes.** En vez de `true`, un objeto:

```json
{ "sandbox": { "network": "local", "write": ["~/otra-carpeta"], "hide": ["~/clientes", ".env"] } }
```

- **network**: `true` (lo de serie), con internet; `"local"`, solo con este ordenador, para pruebas que arrancan un servidor (en Linux, solo con lo que arranque el propio comando); `false`, sin red (en Linux es igual que `"local"`).
- **write**: otras carpetas, que ya existan, en las que se puede escribir. **hide**: otras cosas que no se pueden leer.
- La configuración de un proyecto puede activarlo o endurecerlo (menos red, más cosas en `hide`), nunca relajar la tuya.

**Si algo no funciona aislado,** el agente lo sabe y puede pedir ejecutarlo fuera: se te pregunta siempre, también con `/yolo`. Pasa con `sudo`, `docker`, `ps`, `git push` con tu llavero o tu clave de ssh, `git config`, `git init`, `git clone`, `git submodule update --init`, `git checkout`, `git merge` y `git stash -u` cuando cambian `.husky`, `.githooks`, `.gitmodules` o `vipcode.json`, las ramas que siguen a una remota (se crean, pero sin apuntar a cuál siguen), las dependencias de npm, pip o Cargo que vienen de un repositorio de git, `pnpm` en un proyecto que ya tenías instalado (en uno nuevo guarda los paquetes en `.pnpm-store`, dentro del proyecto), los commits firmados y los navegadores de las pruebas de principio a fin. Y si has pedido aislar y aquí no se puede, no se ejecuta sin más: se te pregunta antes de cada comando (en `vipcode run` sin terminal, se rechaza). `vipcode doctor`, `/config` y `/yolo` dicen cómo van los comandos.

**Qué no protege:**

- **El proyecto.** Un comando puede leerlo entero (también su `.env`, si no lo pones en `hide`), cambiarlo y borrarlo. `/undo` recupera lo que no ignore git.
- **Lo que ejecutes tú después.** Puede dejar algo en `package.json`, en un `Makefile` o en `.vscode`, y se ejecutará sin aislar cuando lo uses. Lo mismo con los programas del proyecto que ejecute tu configuración de git (un hook que llama a `npm test`) y con lo que leen los servidores de lenguaje y MCP, que van sin aislar. Mira los cambios antes de usarlos.
- **Tus datos, si hay red.** Con internet, lo que un comando puede leer lo puede enviar, y llega a los servicios de tu ordenador y de tu red (una base de datos sin contraseña, por ejemplo). Los demás ficheros de tu carpeta personal, como tus documentos, se pueden leer: usa `hide`, o `"network": false`.
- **Repositorios de git escondidos.** vipcode no reconoce uno sin `.git` («bare»), y al buscar los demás no entra en `node_modules`, `dist`, `build`, `target` ni los entornos de Python, ni pasa de 5 carpetas de profundidad o de 3.000 carpetas (los submódulos sí los mira todos): de lo que haya más allá no avisa, y si te fías del git de la carpeta tampoco pregunta. No uses git dentro de una carpeta que haya aparecido ahí ni la prepares para un commit.
- **Mientras un comando sigue en segundo plano,** puede que vipcode no te avise de lo que prepare hasta que termine o vaya a usar git: antes de usar git tú en otra terminal, páralo. Si a la vez hay algo que has aprobado sin aislar, tampoco avisa, porque puede ser suyo, pero pregunta igual. Y al cerrar vipcode se olvida lo que ha aparecido (la confianza no vuelve): si eran hooks, míralos antes.
- **Lo que no ejecuta el agente con su herramienta de comandos:** lo que escribes tú con `!`, tus hooks, `/commit` y los servidores MCP y de lenguaje van sin aislar. Un hook que use git sin nombrarlo (`npx lint-staged`, por ejemplo) se ejecuta sin comprobar el repositorio.
- **Fallos del sistema.** No es una máquina virtual: un fallo de macOS o de Linux puede dejar salir. Para código en el que no confías nada, usa una.

Si encuentras un fallo de seguridad, avísalo en privado como explica [SECURITY.md](SECURITY.md).

## Preguntas frecuentes

**¿De verdad es gratis? ¿Dónde está el truco?**
vipcode es gratis y de código abierto, y solo usa los planes gratuitos de los proveedores. El «precio» es el de esos planes: tienen límites (por eso vipcode cambia de uno a otro), a veces van lentos o están saturados y algunos pueden guardar lo que les mandas.

**¿Qué proveedores me recomiendas?**
Sin claves ya funciona. Para trabajar en serio, saca claves gratuitas de NVIDIA, Gemini y Cerebras (ver [Primeros pasos](#primeros-pasos)); con esas tres casi nunca te quedarás sin cupo. Para código privado, un modelo en tu ordenador con Ollama o LM Studio.

**¿Por qué a veces tarda o salen avisos de «saturado» o «no ha empezado a contestar»?**
Son los planes gratis: en horas de mucho uso los proveedores se saturan o ponen las peticiones en cola. vipcode espera un tiempo razonable, pausa el modelo (o el proveedor entero si no contesta ninguno de sus modelos) y sigue con otro. Con más claves tiene más sitios a los que ir.

**¿Funciona sin internet?**
Sí, con un modelo en tu ordenador: enciende Ollama, LM Studio o llama.cpp y vipcode lo detecta solo.

**¿Puedo usar un modelo de pago o mi propio servidor?**
Sí. Claude viene en el catálogo: `/connect anthropic` con tu clave (ver [Proveedores](#proveedores)). Cualquier otro servidor compatible con la API de OpenAI se añade en `providers` de la [configuración](#configuración), con su clave en una variable de entorno.

**¿En qué se diferencia de otros agentes como opencode, Aider o Claude Code?**
Esos agentes usan el modelo que tú elijas, normalmente de pago o con tus propias claves (opencode, por ejemplo, ofrece unos pocos modelos gratis solo dentro de su aplicación). vipcode está hecho para no pagar nunca: junta los planes gratis de muchos proveedores, cambia solo de uno a otro, funciona sin claves y gestiona conversaciones largas con modelos de capacidades muy distintas. Además, está en español (y en inglés, si lo prefieres).

**¿Por qué en español?**
Porque la mayoría de estas herramientas solo hablan inglés, y programar (o aprender a programar) es más fácil en tu idioma. El agente **profe** está pensado justo para aprender.

## Colaborar

Las ideas, los avisos de fallos y las mejoras son bienvenidos: [CONTRIBUTING.md](CONTRIBUTING.md) explica cómo usar vipcode desde el código, pasar las pruebas y cómo se vigila a diario el catálogo de modelos gratis. Cada cambio pasa más de cien pruebas automáticas en Linux, macOS y Windows antes de publicarse.

## Licencia

[AGPL-3.0 o posterior](LICENSE) · Copyright © 2026 Pablo Vicente Juan. Ranking de modelos con datos de LLM Stats (llm-stats.com).

**El nombre.** La licencia cubre el código, no el nombre «vipcode». Puedes usar el código, cambiarlo y publicar tu propia versión, pero ponle otro nombre y no la presentes como vipcode ni como la versión oficial. La oficial es la de este repositorio y el paquete `vipcode` de npm.
