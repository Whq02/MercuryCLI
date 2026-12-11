<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Eine für das Terminal entwickelte Umgebung für KI-Coding-Agenten in deinen eigenen Git-Repositories (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="Website mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm-Version" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="Status des Release-Workflows" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="Lizenz Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub-Sterne" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Ein Agent liest und bearbeitet Dateien, führt Shell-Befehle aus, durchläuft Tests und Debugger Schritt für Schritt und prüft die Ergebnisse. Du wählst den Modellanbieter, das Modell und was der Agent tun darf. Eine neue Session erfährt, wie die letzte endete und worum sie zuletzt gebeten wurde, und liest deine angehefteten Regeln; `/handoff` beendet eine Session mit einer Notiz für die nächste und startet diese.

![Strukturelle Suche, die 3 console.log-Aufrufe anhand ihrer Struktur in 3 Dateien fand, und strukturelle Bearbeitung, die sie in einem Probelauf zu logger.debug umschrieb und die Änderung dann anwendete](../media/syntax-search-edit-clean.gif)

Mercury ist Open Source unter der Apache License 2.0. Das gilt ebenso für die SDKs in [sdk/](../../sdk/) und [sdk-py/](../../sdk-py/).

## Installation

Die Release-Archive für Macs mit Apple Silicon und Intel, Linux x64 und arm64 sowie Windows x64 und arm64 enthalten Node und ripgrep (nur `git` wird separat benötigt):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Um ein Windows-Archiv ohne Installation auszuführen, entpacke es und starte `mercury\mercury.exe` in PowerShell oder der Eingabeaufforderung. Das Archiv enthält außerdem `mercury.cmd` und `mercury.ps1`.

Die Installationsadressen zählen Skriptanfragen grob nach Quelle und UTC-Tag (abgeschlossene Installationen werden nicht gezählt). Der Zähler speichert keine IP-Adresse, keinen User-Agent-String und kein Cookie. Öffne ein neues Terminal (oder führe die Zeile `export PATH=…` aus der Ausgabe des Shell-Installers aus) und überprüfe `mercury --version`. Starte `mercury` in einem Repository. In [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) und [AGENTS.md](../../AGENTS.md) findest du Hinweise zu `mercury update`, der Überprüfung von Releases, Voraussetzungen und dem Build aus dem Quellcode.

## Was steckt drin

- **Modellanbieter, `/llmhost` und `/localsetup`:** Bleibe bei allen Anbietern gleichzeitig angemeldet: 24 Anbieterfamilien (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), die in [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) aufgeführten API-Key-Hosts und Anmeldungen oder deine eigenen lokalen bzw. gehosteten Modellgewichte, und wechsle Modelle mitten im Chat; neue Sessions nutzen standardmäßig den zuletzt verbundenen Anbieter. Hosts, die jeweils einen API-Schlüssel nutzen, erscheinen in `/model` als `compat/<id>/<model>`, sobald ihr Schlüssel in `/logins` oder über die zugehörige Umgebungsvariable gesetzt ist. Miete oder hoste Gewichte mit `/llmhost` und `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), verbinde Ollama, LM Studio, vLLM oder llama.cpp mit `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)) und siehe [docs/ENGINES.md](../ENGINES.md) zu Anmeldungen und Routing.
- **Der tägliche Ablauf, Session Manager und Crewmates:** Interaktive Starts öffnen den Startbildschirm (New Session, Continue Last Session, sobald ein Session-Verlauf vorliegt, Logins/Keys, Session Manager, Boot Menu, das MCPs & Skills und Agents für die nächste Session bereithält, sowie Profiles; nutze `/health`, `/schedule` und `/sessions` im Chat); führe parallele Sessions über `/concourse` aus und delegiere an anbieterübergreifende Crewmates (`Crewmate`) in isolierten `git worktree`-Checkouts mit projektbezogenen Datei-Leases ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless-CLI und JSON-RPC-Runner:** Führe einzelne Prompts mit `mercury run "<prompt>"` aus (`--format text|json|rows`, `--input rows`, `--partial`) oder hoste Multi-Turn-Sessions über stdio mit `mercury runner` sowie den TypeScript- und Python-SDKs ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme-Hybrid-RAG-Projektgedächtnis:** Lokale, 118 MB große semantische BGE-Embeddings (`bge-base-en-v1.5`, in jedem Release-Archiv enthalten und für die jeweilige Plattform gebaut), kombiniert mit BM25-Wortranking, Zitationsverfolgung, wortgetreu angehefteten Regeln, Widerspruchsprüfungen, Session-Übergabenotizen und dem Browser-Graphen `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST für 57 Sprachen, DAP-Debugger und `Eval`-Zellen:** Verankerte Bearbeitungen über mehrere Dateien ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP-Navigation und Refactorings mit Vorschau ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), Suche und Rewrites mit tree-sitter für 57 Sprachen ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), schrittweises Debuggen über das Debug Adapter Protocol für fehlschlagende Python-, JS/TS-, Go- und Rust-Tests ([docs/DEBUGGER.md](../DEBUGGER.md)) sowie persistente Python- und JavaScript-Code-Zellen mit Browser-Samples ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` ohne API-Schlüssel und `WebFetch` als Markdown:** Durchläuft stufenweise die native Suche des Anbieters, Brave- oder Tavily-Schlüssel, offizielle APIs (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG und DuckDuckGo ohne API-Schlüssel und liest öffentliche Seiten als Markdown innerhalb eines Budgets von 38.000 Zeichen pro Aufruf ([docs/ENGINES.md](../ENGINES.md)).
- **Desktop-Steuerung, Whisper-Spracheingabe, Saturn, Video und Editor-Anbindungen:** Desktop-Steuerung mit `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), lokales Whisper-Diktat mit `/voice` ([docs/VOICE.md](../VOICE.md)), wiederkehrende oder einmalige Zeitpläne mit `/schedule` ([docs/SATURN.md](../SATURN.md)), MiniMax-Videogenerierung ([docs/VIDEO.md](../VIDEO.md)) sowie Anbindungen für VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) und [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) listet alle Dokumente auf ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Slash-Befehle

`/help` zeigt die verfügbaren interaktiven Befehle an und `/palette` durchsucht sie (`MERCURY_SAMPLES=1` fügt `/samples` unter `current work` hinzu):

| Bereich | Befehle |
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

| Befehl | Funktion |
| --- | --- |
| `/imagesetup` | Lokale Bild- und Videomodelle einrichten. |
| `/llmhost` | Ein Modell zum Mieten bei Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda oder DigitalOcean auswählen. Oder auf dem eigenen Computer ausführen. Oder einen bestehenden Server verbinden. |
| `/cloud` | Die CI dieses Projekts oder einen Mercury-Agenten auf einem Linux-Rechner ausführen, den du mietest oder besitzt, und das Ergebnis zurückerhalten. Modellschlüssel und Anmeldungen bleiben auf diesem Computer. |
| `/restart` | Diesen Chat auf den installierten Mercury-Build umstellen (beendet laufende Watch-Prozesse und Hintergrund-Shells). |
| `/mcp` | Server prüfen, anmelden, die Tools und Parameter jedes Servers anzeigen. Neu verbinden oder einen Server für diesen Chat ein- oder ausschalten. |

## Autor

Entwickelt von **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Ein Problem melden

Für eine kurze Meldung (Betriebssystem, was du gemacht hast, was nicht funktioniert hat, ohne Health-Dump) nutze [das Tester-Formular](https://mercury-cli.ai/report) oder `/bug --short <what you tried>` in Mercury. Führe `/bug <what happened>` aus, um einen vollständigen Bericht vorab anzusehen und über deine angemeldete GitHub CLI (`gh`) einzureichen, oder öffne ein Issue mit der Ausgabe von `--version`, Betriebssystem, Terminal, den Schritten und `mercury health --json` (`node dist/mercury.mjs health --json` bei einem Build aus dem Quellcode). Sicherheitsprobleme melde bitte vertraulich über den Security-Tab des Repositorys ([SECURITY.md](../../SECURITY.md)). Informationen zu Pull Requests und Prüfungen findest du in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Lizenz

Mercury CLI ist unter der Apache License 2.0 (`Apache-2.0`) lizenziert. Siehe [LICENSE.md](../../LICENSE.md). Die TypeScript- und Python-SDKs stehen unter derselben Lizenz ([sdk/LICENSE](../../sdk/LICENSE) und [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Die [Markenrichtlinie](../../TRADEMARKS.md) regelt die Nutzung des Namens und der Marken von Mercury. Mitgelieferte Drittanbieterlizenzen sind in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) aufgeführt.
