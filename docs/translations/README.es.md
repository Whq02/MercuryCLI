<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Un entorno nativo de terminal para agentes de programación con IA en tus propios repositorios git (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="sitio web mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="versión de npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="estado del flujo de publicación" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licencia Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="estrellas en GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
</p>

<p align="center">
  <a href="../../README.md">English</a> |
  <a href="README.zh-CN.md">简体中文</a> |
  <a href="README.zh-TW.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.pt-BR.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.el.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

Un agente lee y edita archivos, ejecuta comandos de shell, recorre pruebas y depuradores paso a paso, y comprueba los resultados. Tú eliges el proveedor del modelo, el modelo y lo que el agente puede hacer. Una sesión nueva sabe cómo terminó la anterior y qué fue lo último que se le pidió, y lee tus reglas fijadas; `/handoff` cierra una sesión con una nota para la siguiente y la inicia.

![Búsqueda estructural que encontró 3 llamadas a console.log por su estructura en 3 archivos y edición estructural que las reescribió como logger.debug en una ejecución de prueba y luego aplicó el cambio](../media/syntax-search-edit-clean.gif)

Mercury es de código abierto bajo la Apache License 2.0. También lo son los SDK [sdk/](../../sdk/) y [sdk-py/](../../sdk-py/).

## Instalación

Los paquetes de release para Mac con Apple Silicon e Intel, Linux x64 y arm64, y Windows x64 y arm64 incluyen Node y ripgrep (lo único que necesitas aparte es `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Para ejecutar un archivo comprimido de Windows sin instalarlo, descomprímelo y ejecuta `mercury\mercury.exe` desde PowerShell o el Símbolo del sistema. El paquete también contiene `mercury.cmd` y `mercury.ps1`.

Las direcciones de instalación llevan un recuento aproximado de solicitudes de script por origen y por día UTC (no cuentan las instalaciones completadas). El contador no guarda ninguna dirección IP, cadena de user-agent ni cookie. Abre una terminal nueva (o ejecuta la línea `export PATH=…` que imprime el instalador de shell) y comprueba la instalación con `mercury --version`. Ejecuta `mercury` en un repositorio. Consulta [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) y [AGENTS.md](../../AGENTS.md) para ver `mercury update`, la verificación de releases, los requisitos y la compilación desde el código fuente.

## Qué incluye

- **Proveedores de modelos, `/llmhost` y `/localsetup`:** mantén iniciada la sesión en todos los proveedores a la vez: 24 familias de proveedores (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), los hosts con clave de API e inicios de sesión que enumera [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), o tus propios pesos locales o alojados, y cambia de modelo en medio del chat; las sesiones nuevas usan por defecto el proveedor conectado más recientemente. Los hosts que utilizan una clave de API cada uno aparecen en `/model` como `compat/<id>/<model>` una vez definida su clave en `/logins` o mediante su variable de entorno. Alquila o aloja pesos con `/llmhost` y `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), conecta Ollama, LM Studio, vLLM o llama.cpp con `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), y consulta [docs/ENGINES.md](../ENGINES.md) sobre inicios de sesión y enrutamiento.
- **El flujo diario, Session Manager y crewmates:** al iniciar en modo interactivo se abre la pantalla de inicio (New Session, Continue Last Session cuando ya existe historial de sesiones, Logins/Keys, Session Manager, Boot Menu, que agrupa MCPs & Skills y Agents para la siguiente sesión, y Profiles; usa `/health`, `/schedule` y `/sessions` dentro de un chat); ejecuta sesiones en paralelo en `/concourse` y delega en crewmates de distintos proveedores (`Crewmate`) en copias de `git worktree` aisladas con reservas de archivos del proyecto ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **CLI headless y runner JSON-RPC:** ejecuta prompts puntuales con `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), o aloja sesiones de varios turnos sobre stdio con `mercury runner` y los SDK de TypeScript y Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Memoria de proyecto RAG híbrida Mneme:** embeddings semánticos BGE de 118 MB en el propio dispositivo (`bge-base-en-v1.5`, incluido en cada paquete de release y compilado para su plataforma) combinados con ranking de palabras BM25, seguimiento de citas, reglas fijadas literalmente, comprobaciones de contradicciones, notas de traspaso entre sesiones y el grafo en el navegador de `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST de 57 lenguajes, depurador DAP y celdas `Eval`:** ediciones ancladas en varios archivos ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), navegación LSP y refactorizaciones con vista previa ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), búsqueda y reescritura con tree-sitter en 57 lenguajes ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), depuración paso a paso mediante Debug Adapter Protocol para pruebas fallidas de Python, JS/TS, Go y Rust ([docs/DEBUGGER.md](../DEBUGGER.md)), y celdas de código persistentes de Python y JavaScript con ejemplos en el navegador ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` sin clave y `WebFetch` en markdown:** funciona en cascada mediante la búsqueda nativa del proveedor, claves de Brave o Tavily, API oficiales (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG y DuckDuckGo sin clave, y lee páginas públicas en markdown dentro de un límite de 38.000 caracteres por llamada ([docs/ENGINES.md](../ENGINES.md)).
- **Control del escritorio, voz con Whisper, Saturn, vídeo e integraciones con editores:** control del escritorio con `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), dictado con Whisper en el propio dispositivo mediante `/voice` ([docs/VOICE.md](../VOICE.md)), tareas programadas recurrentes o puntuales con `/schedule` ([docs/SATURN.md](../SATURN.md)), generación de vídeo con MiniMax ([docs/VIDEO.md](../VIDEO.md)), e integraciones para VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) y [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) enumera todos los documentos ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Comandos slash

`/help` muestra los comandos interactivos que puedes usar y `/palette` los busca (`MERCURY_SAMPLES=1` añade `/samples` en `current work`):

| Categoría | Comandos |
| --- | --- |
| current work | `/run` `/runs` `/workbench` `/diff` `/goal` |
| crew & delegation | `/agents` `/crewmates` `/crew` `/swarm` `/swarmchat` `/general` `/team` `/whisper` `/daemon` `/schedule` `/seats` `/kill` `/unkill` |
| session & context | `/clear` `/compact` `/context` `/rewind` `/sessions` `/concourse` `/rename` `/title` `/export` `/copy` `/usage` `/restart` |
| memory & goals | `/memory` |
| model & effort | `/model` `/effort` `/submodels` `/advise` `/codemode` `/caching` `/copyedit` |
| git & review | `/review` `/audit` |
| health & introspection | `/health` `/verify` `/trace` `/capabilities` `/lsp` |
| config & setup | `/config` `/jev` `/localsetup` `/llmhost` `/cloud` `/imagesetup` `/permissions` `/hooks` `/mcp` `/extensions` `/skills` `/browser` `/orient` `/keybindings` `/keys` `/vim` `/mouse` `/keysetup` `/bootmenu` `/voice` |
| appearance & cockpit | `/appearance` `/critter` `/palette` `/zen` `/browse` |
| account & app | `/logins` `/logout` `/accounts` `/defaultprovider` `/update-notes` `/feedback` `/help` `/exit` |

| Comando | Qué hace |
| --- | --- |
| `/imagesetup` | Configura modelos locales de imagen y vídeo. |
| `/llmhost` | Elige un modelo para alquilar en Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda o DigitalOcean. O ejecútalo en tu propio equipo. O conecta un servidor existente. |
| `/cloud` | Ejecuta el CI de este proyecto o un agente de Mercury en una máquina Linux que alquiles o sea tuya, y recibe el resultado de vuelta. Las claves de modelos y los inicios de sesión se quedan en este equipo. |
| `/restart` | Cambia este chat a la compilación de Mercury instalada (detiene los procesos en modo watch y los shells en segundo plano). |
| `/mcp` | Inspecciona los servidores, inicia sesión y consulta las herramientas y parámetros de cada servidor. Reconecta o activa y desactiva un servidor para este chat. |

## Autor

Desarrollado por **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Informar de un problema

Para un informe rápido (sistema operativo, qué hiciste, qué falló, sin volcado de diagnóstico) usa [el formulario para testers](https://mercury-cli.ai/report) o `/bug --short <what you tried>` en Mercury. Ejecuta `/bug <what happened>` para previsualizar y enviar un informe completo usando tu GitHub CLI (`gh`) con sesión iniciada, o abre un issue con la salida de `--version`, sistema operativo, terminal, pasos y `mercury health --json` (`node dist/mercury.mjs health --json` para una compilación desde el código fuente). Para problemas de seguridad, informa en privado a través de la pestaña Security del repositorio ([SECURITY.md](../../SECURITY.md)). Para pull requests y comprobaciones, consulta [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licencia

Mercury CLI se distribuye bajo la Apache License 2.0 (`Apache-2.0`). Consulta [LICENSE.md](../../LICENSE.md). Los SDK de TypeScript y Python se distribuyen bajo la misma licencia ([sdk/LICENSE](../../sdk/LICENSE) y [sdk-py/LICENSE](../../sdk-py/LICENSE)).

La [política de marcas](../../TRADEMARKS.md) regula el uso del nombre y de las marcas de Mercury. Las licencias de terceros incluidas se enumeran en [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
