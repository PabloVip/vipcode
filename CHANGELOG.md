# Novedades

Los cambios importantes de cada versión de vipcode. El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y las versiones, el [versionado semántico](https://semver.org/lang/es/).

## [Sin publicar]

## [0.7.0] - 2026-12-24

### Seguridad

- **Tus comandos con `` !`git …` `` tampoco se ejecutan solos en un repositorio que puede ejecutar programas**, como ya pasa con los hooks: te dice por qué, y `vipcode trust` lo permite. Y `/commit` comprueba el repositorio otra vez justo antes de `git add` y de `git commit`, por si algo ha cambiado mientras contestabas.
- **Los hooks de `edit_file` valen también cuando el agente hace varios cambios de una vez.** Con `multi_edit` no se ejecutaban: ni el que da formato al fichero, ni el que le impedía editar.
- **Windows: el nombre de un fichero no puede colar una orden en un hook.** Un programa `.cmd` (los que instala npm, `mvn`, `gradlew`…) ejecuta lo que va detrás de un `&` en lo que recibe, y ese nombre lo elige el modelo. Un hook que use un fichero así no se ejecuta, y vipcode dice por qué; si es `beforeTool`, la herramienta tampoco.
- **En macOS, escribir en `vipcode.json` se pregunta siempre, también con letras raras.** El disco de los Mac da por iguales algunas letras: `vipcode.jſon`, con una «ſ», es el mismo fichero. vipcode no lo reconocía, y si las ediciones se aprobaban solas, el modelo podía cambiar la configuración del proyecto sin que se te preguntara.

### Añadido

- **vipcode en inglés.** Todo lo que dice vipcode (la interfaz, la ayuda, los permisos, los avisos, los errores, `vipcode run`, `doctor`, el tutorial, `/review`…) está ahora en español y en inglés. De serie va con tu sistema: en español si está en español, catalán, gallego o euskera, o si no hay forma de saberlo; si no, en inglés, y la primera vez te dice cómo cambiarlo. `/idioma es`, `/idioma en` e `/idioma auto` lo cambian al momento y se recuerda (también con `"language"` en la configuración o, para una vez, con `VIPCODE_LANG`). La IA sigue contestando en el idioma en que le escribas, y un proyecto no puede cambiarte el idioma.
- **Nombres en inglés para los comandos y los agentes.** `/favorites`, `/limits`, `/processes`, `/copy`, `/interface`, `/language`, `/code`, `/teacher`… y los agentes `code`, `plan`, `teacher`, `helper` y `explore`. Valen los dos nombres en los dos idiomas, así que nada de lo guardado deja de funcionar; si tienes un comando, una skill o un agente tuyo que se llame así, se usa el tuyo.
- **Las teclas de los permisos en inglés son «y», «a», «p», «n» y «e»**, y en español las de siempre. La «s» del español no hace nada en inglés, para que nadie apruebe algo sin querer.
- **`/review` busca fallos en tus cambios antes del commit.** Antes solo era una petición al agente; ahora vipcode prepara los cambios (lo preparado, lo que no y los ficheros nuevos) y se los pasa a un agente que solo puede leer. Con `/review main`, o cualquier rama o commit, mira todo lo que ha cambiado desde que te separaste de ahí. Da pocos fallos, los más graves primero, cada uno con su fichero y línea, qué pasa y un caso en el que falla; vipcode comprueba que lo que cita existe y descarta lo inventado, y si no encuentra nada, lo dice. Si el modelo contesta a su manera, ves su texto tal cual, avisando de que no está comprobado. Al acabar te ofrece que el agente los arregle. Si los cambios no caben de una vez en el modelo, va por partes, y si algo se queda sin revisar lo dice desde la primera frase. No manda el contenido de los ficheros que suelen guardar claves ni las claves que reconozca en el código, y no ejecuta nada de lo que traiga el repositorio en su configuración de git: si esa configuración ejecuta programas, no empieza hasta que confíes en la carpeta (`vipcode trust`). Vale también con `vipcode run "/review"`. Si tenías un comando propio llamado `review`, se sigue usando el tuyo.
- **vipcode dentro de tu editor.** Con `vipcode acp`, vipcode funciona como agente en los editores que hablan el [Agent Client Protocol](https://agentclientprotocol.com): Zed, los de JetBrains, Neovim y otros. Ves la respuesta en directo, las herramientas con su estado y los cambios como diffs; apruebas los permisos en el editor; puedes cancelar, elegir agente y modelo, usar los comandos `/` y retomar conversaciones (las mismas que las de la terminal). Se respeta todo lo de siempre: tus reglas de permisos, la confianza en la carpeta (te lo pregunta en el editor antes de usar su configuración) y los límites de la carpeta. Si no contestas a un permiso, es que no; los servidores MCP del editor no reciben tus claves, y al cerrar el editor, aunque mate a vipcode a la fuerza, no queda nada en marcha. Cómo ponerlo en cada editor, en el README.
- **Comandos aislados del resto del ordenador.** Hasta ahora, un comando aprobado podía hacer lo mismo que tú, y con `/yolo` se aprueban todos. Con `"sandbox": true` en tu configuración, los que ejecuta el agente solo escriben en el proyecto y en su propia carpeta de temporales, no leen tus secretos (`~/.ssh`, `~/.aws`, `~/.zshrc`, los llaveros, las claves de vipcode…), no cambian la configuración ni los hooks de git y tienen la red que digas (`"network": true`, `"local"` o `false`). Si mientras tanto aparece algo con lo que git o vipcode ejecutarían programas después, vipcode te avisa, sin tocarlo, deja de fiarse del git de esa carpeta hasta que repitas `vipcode trust` y te pregunta antes de un `/commit`. `npm install`, `npm test`, `git commit` y lo demás de siempre funcionan igual; si algo falla por el aislamiento, el agente lo sabe y puede pedirte ejecutarlo fuera, y eso se te pregunta siempre, también con `/yolo`. En macOS no hay que instalar nada; en Linux hace falta bubblewrap y en Windows no se puede (usa WSL 2). Si lo pides y no se puede, no se ejecuta sin más: se te pregunta. Un proyecto puede activarlo o endurecerlo, nunca relajar lo tuyo. Viene apagado; `vipcode doctor`, `/config` y `/yolo` dicen cómo van los comandos, y el README, qué protege y qué no.
- **vipcode lee PDF.** Enunciados, apuntes, documentación: adjúntalos con `@enunciado.pdf` o deja que el agente los abra. Antes decía que eran ficheros binarios. Recibe el texto por páginas (las que caben de una vez, y sabe pedir las siguientes), con sus tildes también en los PDF de LaTeX que las guardan sueltas y con las tablas separadas por columnas. También lee los de internet, y con `#page=8` al final de la dirección empieza en esa página. Si es un documento escaneado, tiene contraseña o está roto, te lo dice y te cuenta qué hacer. Editarlos sigue sin poder hacerse: si lo intenta, el error le explica la alternativa. Un PDF viene de fuera y puede traer trampas, así que se abre en un proceso aparte que no ve tus claves ni otros ficheros, no puede escribir ni lanzar programas, no ejecuta lo que lleve dentro y se corta si tarda más de 20 s o pasa de 512 MB de memoria.

### Corregido

- **`/undo` y `/redo` no borran ni pisan lo que hayas hecho tú.** Había casos raros en los que sí:
  - Si el agente borraba un fichero y después creabas tú una carpeta con el mismo nombre (o al revés, o un fichero que ignora git, como un `.env`), `/undo` se la llevaba con todo lo que tuviera dentro, y `/redo` no la devolvía. Ahora la deja como está y te lo dice.
  - Al deshacer un fichero con corchetes o asteriscos en el nombre (`[id].tsx`), también volvían atrás otros que encajaran con él (`i.tsx`).
  - Si no se había podido guardar cómo quedó todo al acabar un mensaje (porque vipcode se cerró a la mitad, por ejemplo), `/undo` devolvía el proyecto entero a como estaba antes, con tu trabajo incluido. Ahora deshace solo lo que escribió el agente con sus herramientas y te avisa.
  - Afecta a la 0.6.1 y anteriores.
- **`/undo` ya no se queda a medias.** Fallaba si durante la tarea aparecía un repositorio de git dentro del proyecto (con un `git clone`, por ejemplo) o si el agente cambiaba un fichero por una carpeta. El repositorio lo deja como está, porque lo que tiene dentro no está en las instantáneas; deshace lo demás y te lo dice. Y si algo falla, el mensaje no se pierde y puedes repetirlo.
- **Con un `git init` recién hecho dentro del proyecto también hay instantáneas.** Hasta su primer commit, git se negaba a guardar el proyecto entero.
- **Sin git, `/undo` deshace justo el último mensaje, y `/redo` lo rehace.** Si el último no había cambiado ficheros, deshacía los del anterior, y `/redo` solo devolvía la conversación.
- **Un `config.json` guardado con el Bloc de notas o PowerShell ya se lee.** Esos programas ponen a veces una marca invisible delante (BOM), y vipcode decía que no era JSON válido. Vale también para `vipcode.json` y `auth.json`. Y si la configuración tiene un error de verdad, se dice cuál es sin una traza detrás.
- **`/commit` se puede cancelar, y el mensaje no se pierde.** Mientras la IA escribía el mensaje o trabajaban tus hooks de git no se veía nada en marcha ni valía Esc, y si entretanto mandabas un mensaje, la pregunta del commit podía pisar un permiso y dejar al agente esperando para siempre. Ahora se ve que está en marcha, Esc lo para (también lo que haya lanzado un hook) y lo que escribas espera a que termine. Si el commit falla, ↑ recupera el mensaje que propuso la IA; y si un hook se queda colgado, se corta y te lo dice.
- **Los cambios en un fichero con saltos de línea de Windows se leen sin un «␍» al final de cada línea,** al pedirte permiso y en la conversación. Si lo que cambia son los saltos de línea, sí se ve.
- **Windows sin Git Bash: los hooks reciben lo que les toca.** En PowerShell, `"$VIPCODE_FILE"` (como en los ejemplos del README) llegaba vacío, `$input` no traía nada y las tildes de la entrada podían llegar estropeadas. Los errores de PowerShell se leen bien también cuando se mezclan con los de otro programa, o en `!comando`.
- **Windows: con `VIPCODE_SHELL=cmd`, los comandos con comillas funcionan** y lo que escriben sale con sus tildes.
- **Los avisos ya se notan en Windows Terminal, en VS Code y en las terminales de GNOME.** En Windows Terminal y en las de GNOME, vipcode pedía una notificación que ignoran sin decir nada, así que no te enterabas ni con un pitido. Ahora ahí suena siempre el pitido y, si tu versión enseña notificaciones (Windows Terminal, desde la 1.26 y activándolas en tu perfil), también sale. En VS Code sale su propia notificación, en Warp la suya, y dentro de zellij el pitido.
- **Unas pruebas que no terminan a tiempo ya no cuentan como comprobadas.** Si el agente cambiaba código y su comprobación se cortaba por tiempo, daba el trabajo por bueno. Ahora se le pide que lo arregle o que lo diga.
- **Lo que rechazas ya no sale como si se hubiera hecho.** Al decir que no a leer un fichero o a una web, la interfaz ponía «Leídas 1 líneas».
- **Cancelar justo cuando vipcode iba a esperar a un modelo en pausa funciona a la primera.** Antes podía quedarse esperando a que volviera.

## [0.6.1] - 2026-12-23

### Seguridad

- **Un proyecto descargado con su propia carpeta `.git` ya no puede ejecutar programas sin que se te pregunte.** `git status`, `git diff`, `git log` y `git show` se aprueban solos porque no cambian nada, pero la configuración y los hooks de un repositorio pueden hacer que ejecuten programas. vipcode solo reconocía algunos casos y solo en la carpeta principal; ahora comprueba el repositorio del proyecto (también sus submódulos, y el de una carpeta superior si es el que se va a usar) y, si no es claramente normal, pregunta antes de los comandos con git y te dice qué ha encontrado. También si `.git` lleva a un repositorio de fuera del proyecto, que enseñaría lo que hay allí, o si tiene dentro enlaces, tuberías o ficheros enormes, que dejarían a git esperando o tu ordenador sin memoria. `/commit` hace la misma comprobación, y tus hooks de vipcode que usen git no se ejecutan en esos repositorios.
  - **Si te fías, `vipcode trust` y no vuelve a preguntarlo** en esa carpeta. Decir que sí a su configuración de vipcode al abrirla no cuenta: puede ser inofensiva y su `.git` no. En un repositorio normal no notarás nada: remotos, ramas, firmas, Git LFS, husky, worktrees y submódulos siguen sin preguntar. Preguntan, aunque sean tuyos, los clones parciales (`git clone --filter`), porque git se conecta con solo mirarlos; los que tienen el repositorio en otra carpeta (`--separate-git-dir`) o hecho de enlaces (`git-new-workdir`, la herramienta `repo` de Android), y los que usan filtros o programas propios.
  - **Con `/yolo` también se pregunta, pero no lo comprueba todo:** mira el repositorio del proyecto y el de las carpetas que el comando nombra de forma sencilla (`cd carpeta` o `git -C carpeta`). A un repositorio al que se llegue de otra manera, o que el propio comando acabe de descargar, no. Y mira lo que git ejecuta al consultar: los hooks de un `git commit` o la conexión de un `git fetch` funcionan como siempre.
  - Afecta a la 0.6.0 y anteriores: si abres proyectos que no son tuyos, actualiza.
- **Las instantáneas de `/undo` ya no lanzan git dentro de los repositorios que haya en el proyecto.** Se hacen solas en cada mensaje, y la configuración de uno de esos repositorios podía ejecutar programas. Tampoco usan ya tus hooks de git. `/undo` funciona igual que antes.
- **Las opciones de git que escriben ficheros o ejecutan programas se preguntan se escriban como se escriban.** Con comillas o barras por medio no se reconocían, y el comando se aprobaba solo. Tampoco cuando las pone un fichero del proyecto: con uno llamado `--output=index.js`, un `git diff *` sobrescribía `index.js`. También se pregunta `git … --help`, que abre lo que diga el repositorio, y una ruta de fuera pegada a su opción (`-O/ruta`).
- **Lo que se aprueba solo ya no pasa por un enlace que lleva fuera del proyecto.** `ls enlace/carpeta`, o `git diff` en una carpeta sin repositorio, podían enseñar lo que había al otro lado: ahora se pregunta.
- **Un proyecto ya no puede dejar vipcode colgado ni tu ordenador sin memoria con solo abrirlo.** Si su `.gitignore` era un enlace a un dispositivo que no se acaba nunca, como `/dev/zero`, vipcode lo leía sin parar. Ahora los ficheros que trae un proyecto solo se leen si son ficheros normales de un tamaño razonable: `AGENTS.md`, los comandos, los agentes, las skills, `vipcode.json` (si no lo es, no se usa y te lo dice) y los que lea o escriba el agente.
  - `grep` y las instantáneas de `/undo` usan `rg` y git, que leen por su cuenta los `.gitignore` y parecidos: se comprueban antes. Si alguno no es normal, `grep` busca sin ellos, y las instantáneas no se hacen y se te avisa (`/undo` deshace entonces solo lo que el agente cambie con sus herramientas).
  - `grep` se para al minuto si no ha terminado, y da lo que lleve. Tampoco entra ya en `node_modules` si no se le pide, como hacía `glob`.
  - Las comprobaciones tienen un tope: un fichero o un comando con miles de comodines, barras o líneas repetidas no las deja dando vueltas. Y para consultar, git no puede reservar más de 1 GB de una vez.
- **`webfetch` reconoce tu ordenador y tu red también en las direcciones IPv6 que llevan dentro una IPv4.** Una como `http://[::ffff:127.0.0.1]/` se preguntaba como si fuera de internet, y con `webfetch` en `allow` no se preguntaba.
- **Con `--plain`, un comando ya no puede disfrazar la pregunta de permiso.** Con secuencias de la terminal podía borrar la pregunta y pintar otra con un comando inofensivo. Tampoco se ofrece ya «siempre» para un comando que empieza por un comodín, que valdría para cualquiera.
- **vipcode ya no se baja paquetes de npm sin decírtelo.** Al editar JavaScript, el TypeScript que trae vipcode lanzaba por su cuenta un `npm install` en segundo plano para bajarse los tipos de las dependencias del proyecto a la caché de tu usuario (sin ejecutar sus scripts), y seguía en marcha después de cerrar vipcode. Ahora está desactivado: para los errores que vipcode le enseña al modelo no hacía falta.
- **Dependencias con fallos de seguridad conocidos, al día.** La importante es cross-spawn (7.1.2), que en Windows lanza los programas instalados con npm y no escapaba bien algunos argumentos. En vipcode esos argumentos nunca los pone el modelo (son fijos, o los de tu configuración), así que no se podía aprovechar. Las demás (hono, @hono/node-server y es-toolkit) llegan con otras librerías y vipcode no usa la parte afectada.

### Añadido

- **Claude Opus 5.6 y Sonnet 5.6**, para quien use su clave de Anthropic. Cuestan lo mismo que los 5.5, que siguen en el catálogo, y pasan a ser los primeros de cada tamaño. Piensan con esfuerzo medio, el que recomienda Anthropic para empezar; con `reasoningEffort` en el modelo puedes poner más o menos (también `xhigh` y `max`).
- **Los errores propios de Anthropic, explicados.** Si tu organización no tiene la retención de datos que exige Opus 5.6, vipcode te dice dónde activarla y sigue con otro modelo. Si llegas al tope de gasto del mes de tu cuenta, lo dice y no vuelve a intentarlo hasta la fecha que da Anthropic. Y si Claude rechaza una petición por sus filtros de seguridad, dice por qué motivo.
- **vipcode deja para el final los modelos gratis que fallan estos días.** Un modelo puede seguir existiendo y no funcionar: en diciembre, el mejor de los que no piden clave estuvo dos días dando error a todo, y vipcode lo probaba el primero en cada paso. Ahora la vigilancia diaria de vipcode comprueba cuáles fallan y publica la lista, y vipcode la descarga una vez al día, junto a la de modelos retirados, y los prueba después de los demás. No los quita, no toca tus favoritos, tu `/model` ni tu `order`, y cuando la vigilancia los ve funcionar otra vez recuperan su sitio, como mucho un día después (la lista caduca a los tres días). En `/models` lo dice al lado de cada uno. Con `"remoteCatalog": false` no se descarga ninguna de las dos.

### Cambiado

- **Si trabajas solo con Claude, los subagentes van a Sonnet y no a Opus**, que cuesta el doble. Para que usen otro, pon `subagent` en `models` de tu configuración.
- **Las respuestas de Claude pueden ser el doble de largas** (128.000 tokens, contando lo que piensa) antes de cortarse.
- **Un modelo que falla una y otra vez ya no se prueba en cada paso.** Si un modelo daba un error raro («400 Provider returned error») o contestaba vacío, vipcode pasaba a otro, pero en el paso siguiente volvía a probarlo: en una prueba real, el mejor modelo de Kilo falló 4 o 5 veces en cada tarea, y cada intento cuenta en tus 200 peticiones por hora. Ahora, si otro modelo sí contesta la misma petición, a la segunda vez seguida lo deja en pausa 5 minutos, y más si sigue fallando (hasta una hora); en cuanto contesta bien, vuelve a ser como los demás. Te lo dice, también si es uno de tus favoritos o el fijado con `/model`. Se recuerda entre sesiones, sale en `/models` y en `/limites`, y `/reset-limits` (o elegirlo otra vez con `/model`) lo olvida. Que Claude no quiera contestar a algo por sus filtros no cuenta como un fallo. Si no queda otro modelo se usa igualmente, y si no contesta ninguno no aparta a nadie: puede que el problema sea la petición.

### Corregido

- **Un Claude recién salido ya no queda detrás del anterior.** Mientras LLM Stats no tiene su nota, vipcode usa la de la versión anterior más cercana; antes, Opus 5.6 se habría quedado con la de Opus 5, por debajo de Opus 5.5.
- **Claude conserva lo que ha razonado entre una herramienta y la siguiente.** vipcode le cambiaba el identificador a sus llamadas al devolvérselas, y eso puede invalidar el razonamiento que va detrás.
- **Cuando otro Claude coge el relevo a mitad de una respuesta**, porque el primero la rechaza por sus filtros, ya no se ejecutan las llamadas a herramientas que había empezado el primero, y el gasto cuenta lo de los dos, cada uno a su precio.
- **Una respuesta de Claude cortada porque no le cabe más en el contexto** se trata como cortada: sus llamadas a medias no se ejecutan.
- **Los límites largos dicen lo que son.** OVHcloud contestó que faltaban 888.070 segundos y vipcode decía «límite por minuto → pausa 888070 s». Ahora dice qué límite es según lo que dura (por minuto, por hora, diario, mensual) y en unidades que se entienden («dice que vuelve en 10 días»), también en `/models`. Además, si el proveedor dice que tarda más de una hora sin decir que sea un límite diario, vipcode lo vuelve a probar antes, a los 10 minutos y cada vez más tarde, y ninguna pausa pasa de un día: muchos límites son por IP y se acaban al cambiar de red. Y entiende más formas de decir cuánto falta («try again in 20 seconds», «450ms», «2 hours»), que antes contaban como un minuto.
- **Vuelven los errores de TypeScript y JavaScript después de cada edición.** Desde el 17 de diciembre, quien instalaba o actualizaba vipcode recibía TypeScript 7.1, que cambió por dentro, y vipcode dejaba de ver los errores sin decir nada. Ahora funciona con esa versión, no se pasa solo a otra sin haberla probado y, si aun así no arranca, `/lsp` dice por qué.
- **En `/favoritos`, el espacio marca siempre.** Si lo pulsabas enseguida después de escribir el filtro, en un ordenador cargado o por SSH, se tomaba como parte del filtro y no marcaba nada.

## [0.6.0] - 2026-12-17

### Seguridad

- **El agente ya no cambia la configuración de vipcode del proyecto sin preguntarte.** Escribir en `vipcode.json` o en `.vipcode/config.json` se pregunta siempre, también con `/yolo` o con `edit` en `allow`, porque esa configuración puede hacer que se ejecuten comandos.
- **Escribir donde git ejecuta programas se pregunta siempre, también con `/yolo`, «sí siempre» y las reglas `allow`.** Antes solo se reconocía el `.git` de la carpeta principal escrito tal cual: se escapaban el de un repositorio dentro de otro (`sub/.git/hooks`), el `.git` de un submódulo y la carpeta a la que apunta, `.gitmodules`, las carpetas de hooks (`.husky`, `.githooks` o la que ponga `core.hooksPath`), un enlace a `.git` y las formas de escribirlo que el sistema entiende igual (`.GIT`, `.git.` en Windows, `./`, `..`, barras invertidas, comillas o comodines en un comando). Lo que se escribe ahí lo ejecuta git después, cuando lo usas.
- **Los servidores de lenguaje que pueden ejecutar código de la carpeta no arrancan hasta que confías en ella.** rust-analyzer ejecuta los `build.rs` y las macros del proyecto, pyright y pylsp su entorno de Python, gopls su `go`, ruby-lsp su Gemfile, y otros parecidos: con solo editar un fichero de un proyecto descargado se ejecutaba lo que trajera. Ahora esos, y los que definas en `lsp`, esperan a que confíes en la carpeta con `vipcode trust` (vale también para una carpeta sin configuración de vipcode). El TypeScript que trae vipcode, clangd y los de CSS, HTML, JSON, YAML y bash siguen arrancando solos. vipcode te avisa la primera vez, y `/lsp` y `vipcode doctor` te dicen cuáles no arrancan y por qué.

### Añadido

- **Varios cambios en un fichero, en un solo paso.** Antes, cambiar cinco sitios de un fichero eran cinco llamadas al modelo, y con los cupos gratis cada una cuenta. Ahora el agente puede hacerlos todos de una vez: te pregunta una sola vez enseñando el cambio entero, y si alguno no encaja no se toca nada y le dice cuál ha fallado. Por lo demás funciona como editar un cambio suelto (permisos, `/undo`, los errores del servidor de lenguaje, la codificación del fichero), y los agentes que no editan (`planear`, `profe` o uno tuyo con `edit: false`) tampoco pueden usarla.
- **Avisos cuando no estás mirando.** Si una tarea dura más de 30 s y no has tocado la terminal, vipcode te avisa al terminar; y si se queda esperando tu permiso, también. Usa la notificación de tu terminal (iTerm2, WezTerm, Ghostty, Windows Terminal, kitty, foot, Konsole…) o, si no la reconoce o estás en tmux o screen, el pitido. Si la terminal dice que la tienes delante, no avisa. Se cambia con `"notify"` (`"auto"`, `"bell"` u `"off"`) y `"notifyAfterSeconds"` en tu configuración. El aviso es siempre un texto fijo de vipcode, nunca algo que escriba el modelo.
- **`/commit`: haz un commit sin salir de vipcode.** Confirma lo que tienes preparado en git; si no hay nada, te pregunta si preparar todos los cambios (también los ficheros nuevos que no estén ignorados). La IA propone el mensaje mirando el diff y tus últimos commits, para escribirlo en su mismo estilo e idioma, y tú eliges: hacer el commit, editarlo en la caja de escribir o cancelar. Con `/commit <mensaje>` usa el tuyo sin preguntar a la IA. Del diff no se manda el contenido de los ficheros que suelen guardar claves (`.env`, `*.pem`, `credentials.json`…), y te lo dice. Respeta tus hooks de git, si algo falla te enseña el error, el mensaje no lleva firmas ni «hecho con IA» y nunca hace push. Ojo: `/undo` no deshace un commit (`git reset --soft HEAD~1` sí).
- **vipcode se entera solo de los modelos gratis que desaparecen.** Hasta ahora, cuando un proveedor quitaba un modelo, vipcode lo seguía probando (y perdías tiempo en cada error) hasta que salía una versión nueva sin él. Ahora la vigilancia diaria de vipcode publica cuáles del catálogo ya no existen (los que faltan en la lista de su proveedor dos días distintos), y vipcode descarga esa lista una vez al día en segundo plano, sin retrasar el arranque, y se los salta; en `/models` salen como «retirado». La lista solo puede quitar modelos del catálogo que trae vipcode (nunca añade proveedores, modelos ni direcciones), se ignora entera si algo no cuadra o si quitaría demasiados, y la petición no lleva nada tuyo. Los modelos que hayas puesto tú en tu configuración no se quitan nunca. Para no descargarla: `"remoteCatalog": false`.
- **Hooks: comandos tuyos que se ejecutan solos.** En `hooks` de la configuración puedes pedir que vipcode dé formato a cada fichero que cambia el agente (`afterTool`), pase el linter o las pruebas cuando termina (`onFinish`), le impida usar una herramienta (`beforeTool`) o le cuente algo al empezar (`onStart`). Se filtran por herramienta y por fichero (`"files": "*.ts"`), tienen un tiempo máximo y no reciben tus claves. Si un hook sale con código 2, la herramienta no se usa o el agente sigue trabajando, y en los dos casos el agente ve lo que ha escrito el hook. `/hooks` los enseña. Los que traiga un proyecto solo se usan si confías en la carpeta, y al pedirte confianza se enseña cada comando entero. Ejemplos en el README.
- **Te enteras de cuándo termina lo que el agente deja en segundo plano.** Antes, si unas pruebas largas o un build terminaban (o se caían) nadie lo sabía hasta mirar `/procesos`. Ahora vipcode te avisa con su código de salida (o la señal, si se ha caído) y lo que ha durado, y se lo cuenta al agente con las últimas líneas que escribió: enseguida si está trabajando o, si no, junto con tu próximo mensaje (no se pone a trabajar por su cuenta). `/procesos` enseña también los que han terminado hace poco y cómo acabaron, `vipcode run` dice lo que quedaba en marcha al terminar, y al cerrar vipcode, que los para todos, no sale ningún aviso falso.
- **Cuánto te cuesta Claude, y un tope.** vipcode calcula en dólares (USD) lo que cuesta cada llamada a los modelos de pago con los precios oficiales de Anthropic (entrada, salida y caché), también la de los subagentes y los resúmenes. `/usage` enseña lo gastado en la sesión, lo de hoy y cada modelo; la barra de abajo lo lleva a la vista en cuanto usas uno de pago, y `vipcode run` lo dice al acabar. Con `maxCost` (por sesión) y `maxCostPerDay` (por día) en tu configuración le pones tope: al 80 % te avisa y, al llegar, deja los de pago y sigue con los gratis, o se para y te lo dice si solo tienes favoritos de pago. Un proyecto puede bajar tus topes, pero no subirlos ni cambiar precios. Para un servidor tuyo con `"api": "anthropic"`, pon su precio con `price` en el modelo; si no, sale como «coste desconocido».
- **`vipcode run --json` para scripts y CI.** En la salida normal solo sale JSON, una línea por cada cosa que pasa (texto del modelo, herramientas y su resultado resumido, cambios de modelo, avisos, permisos rechazados, errores) y al final una línea con el resultado: la respuesta, el id de la sesión, los modelos, los tokens, lo que ha tardado y si ha ido bien, se ha cancelado (código 130) o ha fallado. Los avisos para personas van a la salida de errores. No pregunta nada: lo que necesite permiso y no tengas permitido se rechaza, como en `vipcode run` sin terminal.
- **`--resume <id o número>`** (en `vipcode` y en `vipcode run`) retoma una conversación concreta de esta carpeta. El id y el número salen en `vipcode sessions`, en `/sessions` y al acabar `vipcode run`. Si no existe, o es de otra carpeta, te lo dice claramente en vez de empezar otra; las de otra carpeta ya no se abren desde aquí (tampoco con `-s`, que sigue valiendo como antes para las de esta carpeta), para que no se siga en el sitio equivocado lo que se hizo allí.

### Cambiado

- **Los resúmenes y los subagentes ya no gastan el cupo de los mejores modelos.** Antes usaban los mismos que el trabajo principal. Ahora los resúmenes de la conversación van a un modelo rápido, con sitio para todo lo que hay que resumir y con cupo de sobra, y los subagentes a un término medio; los mejores quedan para lo principal (si no queda otro, también los usan). Con `"models": { "summary": "…", "subagent": "…" }` en tu configuración eliges tú cuál hace cada cosa, aunque no esté entre tus favoritos; si está agotado, sigue la rotación. Lo que ponga ahí la configuración de un proyecto no saca nada de tus favoritos ni de tu `/model`. Con `/favoritos` se siguen usando solo los tuyos, en tu orden, y `/usage` dice qué modelo ha hecho el trabajo principal, los subagentes y los resúmenes.

### Corregido

- **Respuestas cortadas por el límite de salida del modelo.** Cuando un modelo llegaba al máximo de texto que puede escribir de una vez, vipcode lo daba por bueno: la respuesta salía cortada sin aviso y una llamada a una herramienta a medias podía fallar o, peor, ejecutarse incompleta (un `write_file` con el fichero a medias). Ahora una llamada cortada no se ejecuta nunca; vipcode te avisa y le pide al modelo que siga donde lo dejó o que lo haga en partes (hasta dos veces, y la segunda puede cogerlo otro modelo). Si sigue cortándose, para y te lo dice, y `vipcode run` termina con error. Lo mismo con Claude.
- **Modelos que escriben las llamadas a herramientas como texto.** Algunos modelos de tu ordenador (qwen2.5-coder por Ollama, por ejemplo) no mandan la llamada aparte: escriben un JSON con `name` y `arguments`, a veces dentro de `<tool_call>` o de un bloque de código, y vipcode lo enseñaba como respuesta sin hacer nada. Ahora, si la respuesta entera es eso y la herramienta existe, la ejecuta como cualquier otra llamada y ese JSON ya no sale en pantalla. Si sobra cualquier otro texto o la herramienta no existe, se enseña tal cual.
- **vipcode ya no pierde intentos con modelos que han desaparecido.** 26 modelos de NVIDIA, OpenRouter, SambaNova, Vercel, UnoRouter, Kilo y LLM7 ya no existían en su proveedor, y vipcode los probaba igual antes de pasar al siguiente. Se han quitado del catálogo; donde había una versión nueva gratis del mismo modelo, se usa esa: Flint 1.1 en OpenRouter y Kilo. También sale de Vercel Ling 3.1 Flash, que es de pago y gastaba tu crédito.
- **Los modelos pequeños ya no se pierden con «/».** Pedían `list_dir` con `/` creyendo que era la carpeta del proyecto (la descripción decía «por defecto la raíz»), y al ver el error se rendían. Ahora las herramientas dicen «por defecto `.`, la carpeta del proyecto» y, si piden una ruta absoluta fuera del proyecto, el error les dice que usen rutas relativas.
- **`/mcp login` con la sesión caducada ya no falla a veces con un error en blanco.** Si la sesión de un servidor MCP ya no se podía renovar, la conexión que seguía abierta intentaba renovarla a la vez que tú iniciabas sesión en el navegador y estropeaba ese inicio de sesión: el servidor rechazaba el código y vipcode enseñaba un error vacío. Ahora esa conexión se cierra mientras inicias sesión y se vuelve a abrir al terminar, y un error sin explicación del servidor dice qué ha pasado (por ejemplo, «el servidor ha rechazado el inicio de sesión sin decir por qué (invalid_grant)»).
- **Los ficheros en UTF-16 ya no parecen binarios.** Los `.reg`, algunos `.ps1`, `.sln`, `.rc` y otros ficheros de Windows y Visual Studio están en UTF-16: el agente no podía leerlos ni editarlos, `grep` no encontraba nada dentro y sobrescribirlos los pasaba a UTF-8. Ahora se leen, se buscan y se editan, y siguen en UTF-16, con su BOM y sus saltos de línea. Las instantáneas de `/undo` guardan los ficheros tal cual aunque el proyecto tenga un `.gitattributes` que convierta los saltos de línea.
- **Los ficheros con saltos de línea de Windows (CRLF) los conservan** cuando el agente añade líneas con `edit_file` o reescribe el fichero entero con `write_file`; antes quedaban mezclados.
- **Un servidor de lenguaje que se cierra ya no puede cerrar vipcode.** Si se caía justo cuando vipcode le iba a pasar un cambio, ese error no lo recogía nadie y, en Linux sobre todo, vipcode se cerraba de golpe. Ahora ese servidor deja de usarse y sigues trabajando.
- **`@` ya no deja vipcode colgado en una carpeta enorme.** Si lo abrías en tu carpeta personal, escribir `@` recorría todo el disco antes de sugerir nada. Ahora los ficheros se buscan en segundo plano, primero los de arriba, sin entrar en carpetas pesadas (`node_modules`, `.git`, cachés, papeleras, `Library` de macOS, `AppData` de Windows, las carpetas que ignora tu `.gitignore`…) y con límite de ficheros, profundidad y tiempo. Las sugerencias van apareciendo mientras escribes y la lista se renueva sola.

## [0.5.0] - 2026-11-09

### Añadido

- **Claude, con tu clave de Anthropic.** `/connect anthropic` (o `ANTHROPIC_API_KEY`) y vipcode trabaja con Claude Opus 5.5, Sonnet 5.5 y Haiku 5.5. Es el único proveedor de pago del catálogo y solo se usa si pones tu clave. vipcode le habla con su API propia, no con la compatible con OpenAI: así usa la caché de prompts, que abarata mucho repetir la conversación en cada paso, y le devuelve su razonamiento entre llamadas a herramientas. Si quieres trabajar solo con uno de sus modelos, elígelo con `/favoritos`. Con `"api": "anthropic"` en `providers` vale también para otro servidor con la misma API.

## [0.4.4] - 2026-11-09

### Corregido

- **El diálogo de permiso ya no puede aprobar lo que rechazas.** Si las teclas llegaban juntas (el ordenador iba cargado, por SSH), ↓ hasta «No» y Enter podían ejecutar el comando de todas formas, y escribir «no» y Enter de golpe también lo aprobaba. Ahora Enter elige la opción a la que has bajado, «no» y «sí» escritos enteros valen, un texto que no es ninguna opción no aprueba nada y una respuesta solo cuenta una vez. Lo mismo para elegir entre las sugerencias de la caja de escribir.
- **`/undo` ya no se lleva tu trabajo.** Volvía todo el proyecto a como estaba antes de ese mensaje: borraba los ficheros que hubieras creado después y deshacía lo que hubieras editado a mano, aunque el agente no los hubiera tocado, y `/redo` no los recuperaba. Ahora `/undo` y `/redo` solo tocan lo que cambió ese mensaje, y si un fichero ha cambiado después, no lo tocan y te lo dicen. También sin git.
- **`/exit` con un mensaje en cola ya no lo manda a la IA al cerrar** (ni al reiniciar tras `/update`): antes llegaba a enviarse, y sus herramientas podían ejecutarse mientras vipcode se cerraba.
- **`vipcode run` en una terminal: un solo Ctrl+C cancela.** El primero no hacía nada visible (y dejaba rechazadas, sin decirlo, las preguntas de permiso siguientes); hacía falta otro. Ahora cancela a la primera, también con una pregunta de permiso delante, y la segunda vez sale ya. Un `vipcode run` cancelado termina con el código 130.
- **La detección de servidores ya no rechaza comandos que sí terminan,** como `npm run test:server`, `npm run migrate:dev`, `docker compose up --abort-on-container-exit`, `vite --mode production build`, `gh pr checks --watch` o un heredoc que mencione `npm start`. Y reconoce más servidores: `bundle exec rails s`, `uv run uvicorn`, `flask --app app run`, `python3.12 -m http.server`, `wrangler dev`, `deno task dev`, `nx serve`, `npm run build:watch`, entre otros.
- **Las pruebas de Spring Boot ya no se cortan por parecer un servidor:** «Started FooTests in 3.2 seconds» ya no cuenta como servidor listo.
- **Windows:** parar un comando que ya ha terminado ya no le manda `taskkill` a su número de proceso, que Windows puede haber dado a otro programa; un comando recién lanzado se para entero también al salir con `/exit`; y cerrar la ventana ya no acaba con un error.

## [0.4.3] - 2026-11-06

### Corregido

- **Un comando que no termina ya no deja a vipcode colgado.** `npm start` podía dejarlo esperando horas: el tiempo máximo no lo cortaba, Esc no lo interrumpía y `/exit` estaba bloqueado, porque se esperaba a que se cerrara la salida del comando y un proceso nieto la mantenía abierta. Ahora cancelar o pasarse de tiempo contesta en el acto con lo que haya escrito, y si un comando ya ha terminado pero algo sigue con su salida abierta, a los 2 s se para. Vale también para `!comando` y para las plantillas.
- **`/exit` y Ctrl+C dos veces siempre salen,** aunque haya una herramienta o un subagente en marcha, también en el modo de texto y en `vipcode run`: cancelan lo que esté en curso, paran todos los comandos y guardan la conversación.
- **No quedan procesos vivos al salir.** En Windows no se llevaba la cuenta de los comandos normales: cerrar vipcode dejaba el servidor de Node en marcha. Ahora hay un registro de todos, en todos los sistemas.

### Cambiado

- **El agente no lanza servidores de desarrollo ni modos «watch».** `npm start`, `ng serve`, `vite`, `docker compose up` sin `-d`, `tail -f` y parecidos se rechazan antes de ejecutarse, también con `background: true`, y el modelo recibe la alternativa (`npm run build`, `ng build`, `mvn package`, `docker compose up -d`…). Los servidores los arrancas tú. Si se escapa uno, se corta cuando lleva 30 s sin escribir y lo último que escribió parece un servidor listo.
- **Los subagentes tienen su propio tiempo máximo:** 15 minutos, cambiable con `subagentTimeoutMs`.

## [0.4.2] - 2026-11-02

### Añadido

- **Modelos favoritos.** `/favoritos` (o `/favoritos add`) abre un menú donde marcas y desmarcas con qué modelos trabajar, y solo se usan esos, también para los subagentes y los resúmenes, para que una tarea compleja no acabe en un modelo flojo. Si se agotan, vipcode espera si vuelven pronto y, si no, para y te dice cuándo vuelven, en vez de pasar a otro; `/favoritos off` usa todos durante esa sesión. También con `favorites` en la configuración.

### Corregido

- **Ya no se pierden teclas al escribir rápido.** Si varias teclas llegaban antes de que la pantalla se volviera a pintar (más fácil en un ordenador lento o al mantener pulsado borrar), algunas se perdían o los borrados no contaban, en la caja de escribir y en los menús, incluido el de pegar una clave.
- **Windows: pulsar Esc justo cuando arranca un comando en segundo plano ya no debería dejarlo en marcha.** El programa podía seguir funcionando aunque se parara la shell que lo lanzaba. Ahora, antes de pararlo, se le da un momento para arrancar.

## [0.4.1] - 2026-11-02

### Seguridad

- **Lo que se aprueba solo ya no sale del proyecto.** Algunos `git diff` y `ls` con la ruta escrita dando un rodeo se aprobaban sin preguntar y podían leer ficheros de fuera, incluidas tus claves. Ahora se pregunta, y lo que se aprueba solo es una lista cerrada de lo que no puede llevar a otro sitio.
- **PowerShell:** lo que va entre paréntesis se ejecuta, así que un comando que los lleve fuera de las comillas se pregunta siempre, también si le habías dicho «sí siempre».
- **Ficheros con secretos:** `.env`, `.ssh`, `.aws`, `.npmrc`, `*.pem`, `*.key` y otros parecidos ya no se leen sin preguntar, ni siquiera con `/yolo`, porque lo que se lee se envía al modelo. `grep` no enseña lo que contienen, y un comando que los nombre no se aprueba solo. Se puede cambiar con `permission.secrets`.

### Corregido

- **`/undo` ya no borra lo que estaba ignorado.** Si el modelo había reescrito el `.gitignore`, `/undo` borraba para siempre lo que ese fichero ignoraba, como tu `.env` o una carpeta de datos.
- **`edit_file` ya no estropea los ficheros que no están en UTF-8.** En uno en Windows-1252, la `ñ` y las tildes de todo el fichero se convertían en `�`. Ahora se leen bien y conservan su codificación. Un fichero binario no se edita.
- **`replace_all: "false"` ya no lo reemplaza todo.** Si un modelo mandaba un `"false"` como texto, contaba como verdadero. Lo mismo pasaba con `ignore_case`.
- **`grep` ya no puede colgar vipcode.** Sin `rg` instalado, una expresión regular mal escrita lo dejaba colgado para siempre, sin que funcionara ni Esc. Ahora busca en otro hilo, y a los 10 s sin avanzar para y dice lo que pasa.

## [0.4.0] - 2026-11-02

### Añadido

- **Comandos en segundo plano.** El agente puede dejar en marcha un servidor o un «watch» y seguir trabajando, mirar lo que escribe y pararlo, en vez de quedarse bloqueado hasta que se acababa el tiempo. Se aprueban como cualquier otro comando, se ven en la barra de abajo y con el nuevo `/procesos` (que también los para), y se paran solos al cerrar vipcode.
- **Comprueba el código antes de darlo por hecho.** Si el modelo cambia código y termina sin haber ejecutado nada, o con la comprobación fallando, se le pide una vez que lo compruebe o lo arregle, o que diga claramente cómo ha quedado. Si le dices que no a un comando, no insiste. Se puede quitar con `verifyCode: false`.
- **Los modelos que se atascan dejan paso a otro.** Si un modelo falla una y otra vez en lo mismo, repite la misma llamada, da vueltas buscando sin avanzar o solo anuncia lo que va a hacer, pasa detrás de los demás unas horas y coge la tarea otro. `/models` lo enseña y `/reset-limits` le da otra oportunidad. Si lo has fijado con `/model`, se respeta.
- **MCP con inicio de sesión.** Los servidores remotos que piden OAuth ya funcionan: `/mcp login <servidor>` abre el navegador, la sesión se recuerda y se renueva sola, y `/mcp logout <servidor>` la olvida.
- **`/usage` y `/bug` cuentan lo que ha pasado en la conversación:** modelos, cambios de modelo, atascos y errores por herramienta. Solo números, sin lo que se ha dicho ni qué ficheros: ayuda a entender un fallo sin enseñar nada tuyo.
- **Un clic en una ruta** de un fichero del proyecto la deja en la caja como `@ruta`.

### Cambiado

- **Menos contexto gastado con muchas skills.** La lista de skills que va en cada petición ya no crece sin límite: con muchas se acortan las descripciones y los nombres siguen todos. Con 84 skills, de unos 5.600 tokens a menos de 2.000 por petición.

## [0.3.6] - 2026-11-02

### Corregido

- **Buscar ya funciona aunque haya carpetas sin permiso.** `grep` y `glob` fallaban enteros con `EPERM: operation not permitted, scandir …` en cuanto se topaban con una carpeta que no se podía leer (en Windows pasa en `AppData\Local\Temp` si abres vipcode en tu carpeta personal). Ahora esas carpetas se saltan, y `AppData`, `.venv` y `__pycache__` ya no se recorren.
- **`grep` busca donde se le dice.** No tenía `path`: si el modelo pedía buscar en una carpeta, se ignoraba y se buscaba en todo el proyecto. Ahora `path` vale para una carpeta o un fichero, y los resultados salen siempre con la ruta desde la raíz.
- **PowerShell: sin CLIXML y sin tildes rotas.** Los errores llegaban como `#< CLIXML <Objs…_x000D__x000A_`, ilegibles para el modelo y para ti, y los errores de sintaxis salían con la página de códigos de la consola (`En l�nea`). Ahora los errores llegan en texto normal y en UTF-8, la sintaxis se comprueba antes de ejecutar y, si en Windows PowerShell 5.1 el comando lleva `&&` o `||`, se le dice al modelo cómo escribirlo.
- **Los modelos escriben comandos de Windows PowerShell 5.1 de verdad.** El prompt dice ahora si es Windows PowerShell 5.1 o PowerShell 7 y qué no existe en la 5.1 (`&&`, `grep`, `tail`, `mkdir -p a/{b,c}`, `-MaxDepth`…).
- **`edit_file` se atasca mucho menos.**
  - Si el modelo copia el texto de `read_file` con los números de línea delante, se quitan.
  - Si lo nuevo ya está justo donde iría el cambio, se le dice que no lo repita, en vez de darle un error.
  - Si el texto no aparece, se le enseña el trozo del fichero que más se parece, con sus números de línea, para que lo copie bien sin otra llamada.
  - Si no había leído el fichero (por ejemplo lo vio con `cat`) y es pequeño, el aviso trae el contenido y ya cuenta como leído.
- **La cuenta `+N −M` de cada cambio es la de verdad.** Al crear un fichero salía siempre como mucho `+40`, porque se contaban las líneas de la vista previa.
- **Los `.ps1` que escribe vipcode en Windows llevan BOM** si tienen tildes: Windows PowerShell 5.1 los leía como ANSI y salía `estÃ¡`.
- **Un comando de varias líneas se ve por su primera línea**, no por otro argumento (salía `Ejecuta RutaVital-Pro` para un `python - <<EOF`).

### Añadido

- **`workdir` en `bash`:** para ejecutar un comando en una subcarpeta. Cada llamada empieza de nuevo en la raíz del proyecto (un `cd` no se conserva), y ahora el modelo lo sabe. Lo que hayas aprobado para la raíz no vale en otra carpeta: se pregunta aparte, y no se puede usar dentro de `.git`.
- **Atascos:** si la misma herramienta falla tres veces sobre lo mismo (por ejemplo, editar el mismo fichero), se le pide al modelo que cambie de estrategia; si sigue atascado después de varios avisos, vipcode para y te dice el último error en vez de gastar los pasos (y tu cupo) en nada.
- **Respuestas que se quedan en «Voy a…»:** si el modelo termina anunciando lo que va a hacer sin llamar a ninguna herramienta, se le pide que lo haga (como mucho dos veces por mensaje).
- **Subagentes incompletos:** si un subagente acaba anunciando lo que iba a hacer o se queda sin pasos, su informe empieza por `[Subagente INCOMPLETO …]`, para que el agente principal no dé por hecha esa parte.
- **Relevo entre modelos:** si a mitad de una tarea contesta otro modelo, recibe una nota con las tareas pendientes y los ficheros ya cambiados. Y si el modelo de la tarea solo se queda sin cupo un rato corto, se le espera (`stickyWaitMs`, 30 s por defecto) en vez de pasarle la tarea a medias a otro.
- **Al llegar al máximo de pasos** se dice qué tareas quedan y cuál fue el último error.
- **El modelo sabe qué es vipcode:** sus /comandos y sus agentes van en el prompt, así que ya no busca por el disco para averiguarlo. Si vipcode se abre en tu carpeta personal, se le avisa de que no es un proyecto.

### Cambiado

- **Menos contexto gastado:** las lecturas enteras de un fichero que se volvió a leer después ya no se mandan otra vez en cada paso (en una sesión, un mismo fichero se leyó 12 veces y todas viajaban en cada petición).
- **Reglas de honestidad en el prompt:** no decir que algo compila o funciona sin haberlo ejecutado; no inventar checksums, `go.sum`, `package-lock.json` ni salidas de comandos; no clonar, descargar ni instalar nada sin pedirlo; marcar una tarea como completada solo después de comprobarla.
- **Mensajes que escribes mientras trabaja:** se le pide que te conteste antes de seguir con la tarea.
- Lo que se espera a que una IA empiece a contestar ya no crece por el prompt de sistema: solo cuentan los tokens que pasan de los primeros 2.000.

## [0.3.5] - 2026-10-31

### Corregido

- Cuando todo un proveedor deja de responder (por ejemplo, el plan gratis de NVIDIA saturado), vipcode ya no espera 40 segundos con cada uno de sus modelos ni enseña un aviso por cada uno: si dos modelos distintos del mismo proveedor no contestan en pocos minutos, pausa el proveedor entero 5 minutos y sigue enseguida con otros. Si solo falla un modelo, sigue pausándose solo ese.

## [0.3.4] - 2026-10-31

### Cambiado

- **Conversaciones largas con modelos de poco contexto.** Cuando la conversación no cabe entera en ningún modelo libre, al que queda con más contexto le llega un resumen de lo anterior y los últimos mensajes tal cual, pero la conversación ya no se sustituye por el resumen: si vuelve un modelo en el que cabe entera, la recibe entera. El resumen se guarda con la sesión y se reutiliza, y cuando hace falta se actualiza solo con lo nuevo, así que no gasta peticiones de más. Si el modelo no devuelve un resumen de verdad (alguno sigue la conversación en vez de resumirla), se le pide otra vez y, si tampoco, vipcode hace uno sencillo con lo que se pidió y se contestó, sin perder nunca el resumen anterior. Se avisa cuando un modelo recibe la versión resumida. `/compact` sí sigue sustituyendo la conversación por el resumen, porque lo pides tú.

### Corregido

- vipcode ya no se queda esperando o falla con «Todos los proveedores están agotados o en pausa» cuando el único modelo en el que cabía la conversación (por ejemplo Gemini) se queda sin cupo y quedan otros más pequeños libres: ahora sigue con ellos.
- `/compact` ya funciona aunque la conversación no quepa en ningún modelo disponible: la resume por trozos.
- vipcode calculaba lo que ocupa la conversación por el número de caracteres, y con código se quedaba corto (en una prueba, 6.500 tokens donde el proveedor contaba 9.400): a un modelo pequeño le podía mandar algo que no le cabía. Ahora ajusta el cálculo con lo que dicen los proveedores en cada respuesta, y lo recuerda para la próxima vez.

## [0.3.3] - 2026-10-31

### Cambiado

- **Licencia: pasa de MIT a AGPL-3.0 (o posterior).** Puedes seguir usando vipcode para lo que quieras, también en el trabajo, y cambiarlo para ti. Quien publique una versión modificada, o la ofrezca como servicio por internet, tiene que publicar también su código con la misma licencia. Las versiones hasta la 0.3.2 siguen siendo MIT. `/help` y `vipcode --help` dicen ahora de quién es, que no tiene garantía y con qué licencia se usa, como pide la AGPL.

### Corregido

- En la interfaz de criaturas, la que sale nueva (al acabar una respuesta o al pincharla) ya no puede llamarse igual que la que había: muy de vez en cuando parecía que no había cambiado.

## [0.3.2] - 2026-10-31

### Añadido

- Más cosas que se pueden pinchar con el ratón en la conversación:
  - **un enlace** se abre en el navegador, también si no cabía en una línea y está partido en dos (solo direcciones web);
  - **un comando** que sale en el texto (por ejemplo `/update` en el aviso de versión nueva, o cualquiera de `/help`) queda escrito en la caja, listo para pulsar Enter;
  - **«y más en CHANGELOG.md»** despliega las novedades enteras ahí mismo, y otro clic las pliega;
  - **«↓ N líneas más»** baja al final de la conversación.

  Abajo sale un aviso de lo que se ha hecho («Abriendo ejemplo.com en el navegador»), que ya no desaparece por falta de sitio.

### Cambiado

- Un modelo saturado (error 503 de «mucha demanda») se deja en pausa 2 minutos, no 30 s: un pico de demanda dura minutos y a los 30 s volvía a fallar. Mientras, vipcode usa otros modelos.
- Con `/new` (o `/clear`) se limpia la pantalla y se ve solo la conversación nueva, con la bienvenida arriba. Al cargar otra con `/sessions` se ve solo esa. Antes, la nueva o la cargada se quedaban debajo de lo anterior.

## [0.3.1] - 2026-10-31

### Arreglado

- Gemini: de su lista de modelos solo se usan los del plan gratis (Flash, Flash-Lite y Gemma). Antes se añadían también los de pago (Pro, Gemini 4 Argon, Omni), las versiones preview y modelos de imágenes, y cuando los Flash se quedaban sin peticiones por minuto vipcode los probaba todos, con un aviso de «no incluido en el plan gratis» o de error por cada uno.
- Cuando un modelo está saturado (error 503), el aviso dice «saturado» y no «error del servidor»: no se ha roto nada, le llegan demasiadas peticiones. vipcode lo deja en pausa 30 s y sigue con otro, como antes.
- El agente ya no mete scripts de varias líneas entre comillas en la línea de comandos (`python3 -c '…'`), que se rompían en cuanto el script llevaba una comilla: los pasa con un heredoc (en PowerShell, con su equivalente).
- Gemini: se quitan Gemini 2.5 Pro, Flash y Flash-Lite. Google ya solo los deja usar a quien los usaba antes, y con una clave nueva contestaban «modelo no disponible». Tampoco se añaden al buscar modelos nuevos.
- Catálogo revisado: había modelos que ya no existen y se probaban igual, con su aviso de error. Se quitan los de NVIDIA (GLM-5.3), Vercel (Laguna S 2.1), Hugging Face (Qwen3 Coder 30B) y LLM7 (MiniMax M2.7); en SambaNova, MiniMax-M3 pasa a ser MiniMax-M3.1-Flash. En ModelScope no quedaba ninguno: ahora tiene los actuales (Qwen3.8, DeepSeek V4.1 Flash, GLM-5.2…), y a partir de ahora se añaden solos los nuevos y se quitan los que desaparecen, lo mismo que en SambaNova, Ollama Cloud y OVHcloud. Vercel suma Ling 3.1 Flash (gratis) y Hugging Face, GLM-5.3 Flash.
- Gemini: los Flash tardaban más de 40 s en empezar a contestar (piensan antes sin mandar nada) y vipcode los daba por colgados («no ha empezado a contestar»). Ahora se les pide pensar en nivel bajo, que los hace mucho más rápidos, y a Gemini se le espera hasta 60 s antes de probar otro.

- Parar un `!comando` con Esc (o porque se pasa de tiempo) paraba solo la shell en macOS y Linux: lo que había lanzado, por ejemplo el servidor de un `!npm run dev`, seguía en marcha, y vipcode se quedaba esperando a que acabara. Ahora se para todo, y la salida dice si se interrumpió o se pasó de tiempo. Lo mismo con los comandos de las plantillas.
- Si se cierra vipcode con un comando en marcha (también cerrando la ventana de la terminal), ese comando y lo que haya lanzado se paran con él.
- Al abrir una versión nueva, las novedades se ven desde su título: en una ventana normal, con el aviso de otra versión o la bienvenida debajo, solo se veía su final.
- MCP: si dos herramientas acababan con el mismo nombre (por ejemplo, de dos servidores con nombres parecidos), o con el de una de vipcode, los proveedores rechazaban todas las peticiones. Ahora la repetida lleva `_2` detrás.
- MCP: un servidor que se cae ya no sale como «conectado» en `/mcp`, y sus herramientas dejan de ofrecerse.
- Servidores de lenguaje: si uno se cae (por ejemplo, porque se queda sin memoria), se vuelve a arrancar la siguiente vez que hace falta (hasta 3 veces); antes ya no había errores de ese lenguaje hasta reiniciar vipcode. Y uno que no llega a arrancar bien ya no se queda encendido.
- Skills: un fichero de más de 20 MB ya no se carga entero en memoria, y un enlace de GitHub cuya carpeta tiene `..` ya no puede salir del repositorio descargado.
- Si `auth.json` está roto (por ejemplo, editado a mano con un error), vipcode avisa al abrirse, y al conectar otra cuenta ya no lo sobrescribe: antes se perdían todas las claves guardadas.
- Con `auth.json` o la configuración rotos, el aviso dice la línea y la columna del error sin citar lo que hay allí: el mensaje de antes podía enseñar en pantalla un trozo de una clave.
- Un error al conectar la primera cuenta al abrir vipcode lo cerraba de golpe; ahora se enseña.

## [0.3.0] - 2026-10-31

### Quitado

- Las interfaces «Clásica» y «Alto contraste», porque no funcionaban bien en todas las terminales. La clásica dejaba trozos repetidos de la caja de escribir en la pantalla al cambiar el tamaño de la ventana, y la de alto contraste se leía peor con fondo claro (por ejemplo, el título de los permisos en amarillo chillón sobre blanco). Quedan la pantalla completa, la compacta, la zen y la de criaturas. Si tenías elegida una de las que se han quitado (o `"fullscreen": false`), vipcode te avisa una vez y usa la pantalla completa.

### Arreglado

- Las respuestas se parten bien cuando no caben: lo que baja de una lista sigue debajo del texto, las citas llevan su raya en todas las líneas, el código partido conserva su sangría, las tablas anchas se reparten el ancho de la pantalla, y ninguna línea partida empieza con un espacio de más.
- Las listas de tareas (`- [x]`) salían con «[x]» repetido y el texto en la línea de abajo.
- Borrar o moverse por un emoji, una bandera o una letra con la tilde aparte la partía por la mitad, dejando un carácter roto en pantalla y en el mensaje.
- En ventanas estrechas, el texto de ayuda de la caja de escribir ocupaba dos o tres líneas; ahora se corta en una.
- La salida de los comandos (y de `!comando`, las búsquedas y `/update`) podía romper alguna letra con tilde o «ñ» cuando llegaba partida entre dos trozos.
- Al leer un fichero, el salto de línea del final contaba como una línea más vacía.
- Si todos los modelos fallaban por un error que no es de límites, vipcode decía que la conversación era demasiado larga y que usaras /compact. Ahora solo lo dice cuando de verdad no cabe, y si no, avisa de que ninguno ha podido contestar. Los avisos de error ya no repiten el código («400 400 …»).
- Las conversaciones, tus claves, la configuración y las carpetas de confianza se guardan de golpe: si vipcode se cierra a mitad de guardar, el fichero de antes sigue entero.
- `/help` con `--plain` enseñaba los atajos del ratón de la pantalla completa.

## [0.2.17] - 2026-10-30

### Cambiado

- Interfaz «Criaturas»: en terminales anchas (120 columnas y 32 filas o más) la criatura sale grande y con más detalle: esquinas redondeadas, luces y sombras y un brillo en los ojos. Si el panel no cabe entero, se quita primero el texto de debajo del dibujo.

### Arreglado

- Interfaz «Criaturas»: en el Terminal del Mac salían rayas entre las filas del dibujo, porque pinta los medios bloques sin llenar todo el alto de la línea. Allí ahora cada píxel se pinta con color de fondo, sin rayas (necesita una ventana de 90 columnas y 28 filas o más).

## [0.2.16] - 2026-10-30

### Añadido

- Interfaz «Criaturas» en `/interfaz`: como la pantalla completa, con un monstruito de píxeles a la derecha. Cada uno se inventa al azar (forma, colores, ojos, boca, orejas, patas y nombre), sale otro al terminar cada respuesta o al pincharlo, y da saltitos mientras vipcode trabaja. De vez en cuando sale uno dorado. En terminales de menos de 70 columnas no se enseña.

## [0.2.15] - 2026-10-30

### Añadido

- `/interfaz` para elegir cómo se ve vipcode, y se guarda para la próxima vez: pantalla completa (la de serie), clásica (la conversación en la terminal normal), compacta (sin espacios ni bordes de más), alto contraste (sin texto atenuado y con colores vivos, también para fondos claros) y zen (lo justo). Al pasar a la clásica o volver de ella se rehace la pantalla y sigue la misma conversación.

## [0.2.14] - 2026-10-30

### Añadido

- Ctrl+F busca en la conversación, sin distinguir mayúsculas ni tildes, resalta lo encontrado y dice cuántas veces sale («3 de 12»).
- Doble clic copia una palabra (también una ruta o una dirección entera) y triple clic, la línea.
- Un clic en una herramienta despliega su salida entera (lo que vio el agente) y otro clic la pliega.
- Barra de desplazamiento a la derecha de la conversación, que se puede pinchar y arrastrar, y Ctrl+Inicio y Ctrl+Fin para ir al principio o al final.

## [0.2.13] - 2026-10-30

### Añadido

- Pantalla completa: la conversación tiene su propio scroll. La rueda del ratón, AvPág y RePág la mueven y la caja de escribir se queda abajo; al escribir vuelves al final. Al salir, la terminal queda como estaba y la conversación, guardada (`vipcode -c`). Con `"fullscreen": false` vuelve el modo de antes.
- Copiar arrastrando: lo que seleccionas con el ratón sobre la conversación se copia solo al portapapeles al soltar, en cualquier terminal (también en la de macOS, que no sabe hacerlo).

### Corregido

- Un comando de varias líneas ya no ocupa media pantalla mientras se ejecuta (ni deja sin sitio al diálogo de permiso): se ve su primera línea.

## [0.2.12] - 2026-10-30

### Añadido

- `/tutorial` (y `vipcode tutorial`): aprende lo básico en 5 pasos (pedir cosas, señalar ficheros con `@`, ejecutar comandos con `!`, deshacer con `/undo` y preguntar al profe) en una carpeta de prácticas, sin tocar tus ficheros. Cada paso avanza solo cuando lo haces. La primera vez que abres vipcode, te lo sugiere.

### Cambiado

- Si una IA no empieza a contestar en unos 40 segundos (algo más con conversaciones largas), vipcode prueba otra en vez de esperar hasta 2 minutos, y recuerda durante unas horas las que suelen tardar para usarlas después de las rápidas. Si ya está escribiendo, se le espera como siempre, y los modelos de tu ordenador no cuentan. Se cambia con `firstResponseMs`.
- En terminales estrechas, la barra de abajo acorta el nombre del modelo antes que quitar de quién es el límite.
- Animación nueva en el README, también con el profe.

## [0.2.11] - 2026-10-30

### Añadido

- `/update` y `vipcode update` enseñan una barra de carga con el paso en el que van. Al terminar, un recuadro te dice que reinicies vipcode para usar la versión nueva (con `vipcode -c` sigues en la misma conversación), y al salir te lo recuerda.
- Después de instalar, `/update` comprueba que la versión instalada es de verdad la nueva.
- «Reiniciar ahora» al terminar `/update`: abre la versión nueva sin salir de la conversación. Mientras se instala no se pueden enviar mensajes, para que no se mezclen las dos versiones.
- `/bug` (y `vipcode bug`) para avisar de un fallo: abre en tu navegador un issue de GitHub con el informe de `/doctor` ya puesto, sin tus claves. No se envía nada hasta que lo revisas y pulsas el botón.
- Cuando quedan pocas peticiones gratis hoy en un proveedor, vipcode te lo dice una vez y te sugiere una cuenta gratis que da muchas más (Cerebras o Groq), si no la tienes.

### Cambiado

- La barra de abajo dice de quién es el límite que enseña: «OpenRouter: quedan 46/50 hoy».

### Corregido

- `/update` ya no vuelve a instalar la versión nueva si ya la habías instalado y solo faltaba reiniciar.

## [0.2.10] - 2026-10-30

### Seguridad

- La pregunta de si confías en una carpeta enseña enteros los comandos y las direcciones que trae su configuración (antes se cortaban los largos), y un nombre con saltos de línea ya no puede fingir otra línea.
- Los caracteres invisibles que cambian cómo se lee un texto (los que ponen un trozo del revés y los de anchura cero) se ven en el diálogo de permisos y en esa pregunta, para que no puedan disfrazar un comando.
- Si la carpeta cambia mientras contestas, su configuración no se usa: se aprueba justo lo que has visto.

### Cambiado

- La pregunta de si confías en una carpeta se entiende mejor: cuenta en palabras sencillas qué haría su configuración (qué programas arrancaría, a dónde mandaría lo que escribes, qué dejaría de preguntarte), y solo lo que cambia respecto a lo que ya tienes.

### Corregido

- El aviso de versión nueva llega como mucho una hora después de publicarse, también si tienes vipcode abierto. Antes podía tardar hasta un día si ya lo habías abierto ese día.
- Al abrir vipcode en tu carpeta personal ya no te pregunta si confías en tu propia configuración (`~/.vipcode`).

## [0.2.9] - 2026-10-30

### Añadido

- `vipcode doctor` (y `/doctor`): comprueba los programas que usa vipcode, tus claves y los proveedores, y dice cómo arreglar lo que falte. Su informe no lleva tus claves, así que se puede pegar en un issue.
- Agente `profe`, para aprender: te explica paso a paso y en palabras sencillas, y te propone los cambios para que los hagas tú (no toca nada).
- En Windows, si falta Git para Windows, vipcode te lo recuerda al abrirlo (una vez al día) con el comando para instalarlo: `winget install Git.Git`.

## [0.2.8] - 2026-10-30

### Añadido

- Al abrir una versión nueva, un recuadro con lo que trae.
- El aviso de versión nueva dice si trae arreglos de seguridad, en rojo, para que no lo dejes para luego.
- `/copiar` copia la última respuesta al portapapeles y `/copiar código`, su último bloque de código, en macOS, Linux y Windows (por SSH, si tu terminal lo permite). Lo copiado no lleva caracteres invisibles que puedan ejecutar algo al pegarlo en una terminal.

### Cambiado

- `/help` y el README explican cómo copiar texto, y `/help` llama a los agentes por su nombre nuevo.

## [0.2.7] - 2026-10-30

### Seguridad

- `git difftool -x` y otras formas de hacer que git ejecute programas ya no se aprueban solas (la regla `git diff*` de serie las dejaba pasar).
- Los comandos de git y `ls` que se aprueban solos ya no pueden leer ficheros de fuera del proyecto, como `git diff /dev/null ~/.ssh/id_rsa`.
- vipcode ya no arranca servidores de lenguaje que traiga el proyecto en `node_modules/.bin`, ni programas de la carpeta del proyecto con el nombre de `rg`, `git` o `powershell` (en Windows se buscaban primero ahí).
- `glob` y `grep` ya no salen de la carpeta del proyecto con patrones como `../**`.
- `AGENTS.md`, agentes, comandos y skills del proyecto que sean enlaces a ficheros de fuera ya no se leen.
- Si un comando no cabe en el diálogo de permiso, se escribe entero justo encima antes de preguntar.
- `webfetch` pregunta siempre antes de entrar en una dirección de tu ordenador o de tu red, también si una página redirige a ella.
- Escribir en `.git` (sus hooks y su configuración) o cambiar la configuración de git se pregunta siempre.
- En un repositorio cuya configuración de git ejecuta programas, ningún comando de git se aprueba solo.
- El registro de depuración (`VIPCODE_DEBUG`) oculta lo que tenga pinta de clave.

### Cambiado

- Los servidores de lenguaje solo se usan si están instalados en tu ordenador.
- Tamaño máximo al leer un fichero (20 MB) y al descargar una página (5 MB).

## [0.2.6] - 2026-10-30

### Seguridad

- Los servidores MCP locales ya no heredan todas tus variables de entorno (claves incluidas): solo lo imprescindible para arrancar y lo que pongas en su `environment`, donde `{env:NOMBRE}` pasa una variable concreta. Gracias a quien lo avisó.
- Los servidores de lenguaje reciben tu entorno sin las variables con pinta de clave.
- «Sí siempre a este comando» ya no deja pasar un comando que escribe en un fichero (`>`) o lleva `$(…)`.
- Al pedir confianza en una carpeta, se dice qué variables tuyas recibiría cada servidor MCP.

### Cambiado

- El README solo trae lo necesario para usar vipcode; lo de desarrollo está en [CONTRIBUTING.md](CONTRIBUTING.md).

## [0.2.5] - 2026-10-29

### Añadido

- Animación de vipcode en el README.

### Corregido

- Las respuestas largas ya no se salen de la terminal ni cortan palabras por la mitad.
- La barra de abajo ya no se corta con modelos de nombre largo.

## [0.2.4] - 2026-10-29

### Añadido

- Windows: los comandos usan el bash de Git para Windows (o PowerShell si no está), Ctrl+V pega imágenes y las pruebas automáticas también se pasan en Windows. `VIPCODE_SHELL` elige otra shell.
- `/limites` (y `vipcode limites`): lo que llevas hoy en cada plan gratis y cuánto te queda. La barra de abajo lo enseña del modelo que estás usando.

### Cambiado

- Los agentes se llaman `programar`, `planear`, `ayudante` y `explorar`. Los nombres de antes siguen valiendo.

### Seguridad

- En macOS y Windows ya no se pueden leer tus claves escribiendo la ruta con otras mayúsculas (`~/.VIPCODE`).

### Corregido

- Al salir, vipcode espera a que terminen los servidores de lenguaje.

## [0.2.3] - 2026-10-29

### Cambiado

- Bienvenida y consejos con un tono más cercano.
- La versión nueva se anuncia en un recuadro verde y se recuerda en la barra de abajo hasta que actualizas.

## [0.2.2] - 2026-10-29

### Añadido

- Al volver a una sesión se ve toda la conversación anterior.
- Cada conversación se guarda también en Markdown en `~/.vipcode/sessions/`.

## [0.2.1] - 2026-10-29

### Seguridad

- La configuración que trae un proyecto no se usa hasta que confías en la carpeta (`vipcode trust`).
- Las herramientas no salen del proyecto por un enlace simbólico.
- Lo que se aprueba solo no puede colar otro comando ni escribir en ficheros.
- El texto que llega de fuera no puede manejar tu terminal.
- vipcode no puede leer ni cambiar sus datos (tus claves) ni modificar su propia instalación.

## [0.2.0] - 2026-10-29

### Añadido

- Primera versión pública: agente de programación para la terminal que usa IAs gratuitas sin claves ni registro y cambia solo de proveedor cuando uno se agota, entre más de 20.
- Inicio de sesión en OpenRouter desde el navegador, ranking de modelos con LLM Stats, `/undo` y `/redo`, sesiones, agentes, comandos y skills propios, servidores MCP y de lenguaje.
- Instalación con `npm install -g vipcode` y `/update` para actualizar.

[Sin publicar]: https://github.com/PabloVip/vipcode/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/PabloVip/vipcode/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/PabloVip/vipcode/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/PabloVip/vipcode/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/PabloVip/vipcode/compare/v0.4.4...v0.5.0
[0.4.4]: https://github.com/PabloVip/vipcode/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/PabloVip/vipcode/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/PabloVip/vipcode/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/PabloVip/vipcode/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/PabloVip/vipcode/compare/v0.3.6...v0.4.0
[0.3.6]: https://github.com/PabloVip/vipcode/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/PabloVip/vipcode/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/PabloVip/vipcode/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/PabloVip/vipcode/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/PabloVip/vipcode/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/PabloVip/vipcode/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/PabloVip/vipcode/compare/v0.2.17...v0.3.0
[0.2.17]: https://github.com/PabloVip/vipcode/compare/v0.2.16...v0.2.17
[0.2.16]: https://github.com/PabloVip/vipcode/compare/v0.2.15...v0.2.16
[0.2.15]: https://github.com/PabloVip/vipcode/compare/v0.2.14...v0.2.15
[0.2.14]: https://github.com/PabloVip/vipcode/compare/v0.2.13...v0.2.14
[0.2.13]: https://github.com/PabloVip/vipcode/compare/v0.2.12...v0.2.13
[0.2.12]: https://github.com/PabloVip/vipcode/compare/v0.2.11...v0.2.12
[0.2.11]: https://github.com/PabloVip/vipcode/compare/v0.2.10...v0.2.11
[0.2.10]: https://github.com/PabloVip/vipcode/compare/v0.2.9...v0.2.10
[0.2.9]: https://github.com/PabloVip/vipcode/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/PabloVip/vipcode/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/PabloVip/vipcode/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/PabloVip/vipcode/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/PabloVip/vipcode/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/PabloVip/vipcode/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/PabloVip/vipcode/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/PabloVip/vipcode/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/PabloVip/vipcode/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/PabloVip/vipcode/releases/tag/v0.2.0
