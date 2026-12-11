<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Un ambiente nativo per terminale dedicato agli agenti di programmazione con IA nei tuoi repository git (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="sito web mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="versione npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="stato del workflow di rilascio" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licenza Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="stelle GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Un agente legge e modifica i file, esegue comandi di shell, avanza passo passo nei test e nei debugger e verifica i risultati. Scegli tu il provider del modello, il modello e cosa può fare l'agente. Una nuova sessione sa come è terminata la precedente e qual è stata la sua ultima richiesta, e legge le tue regole fissate; `/handoff` chiude una sessione con una nota per la successiva e la avvia.

![Ricerca strutturale che ha trovato 3 chiamate a console.log in base alla struttura in 3 file e modifica strutturale che le ha riscritte in logger.debug in modalità dry run per poi applicare la modifica](../media/syntax-search-edit-clean.gif)

Mercury è open source con la Apache License 2.0. Lo sono anche gli SDK [sdk/](../../sdk/) e [sdk-py/](../../sdk-py/).

## Installazione

Gli archivi di release per Mac con Apple silicon e Intel, Linux x64 e arm64, e Windows x64 e arm64 includono Node e ripgrep (l'unica cosa che serve separatamente è `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Per eseguire un archivio Windows senza installarlo, estrailo ed esegui `mercury\mercury.exe` da PowerShell o dal Prompt dei comandi. L'archivio contiene anche `mercury.cmd` e `mercury.ps1`.

Gli indirizzi di installazione tengono un conteggio approssimativo delle richieste di script per origine e per giorno UTC (non contano le installazioni completate). Il contatore non conserva indirizzi IP, stringhe user-agent né cookie. Apri un nuovo terminale (oppure esegui la riga `export PATH=…` stampata dall'installer shell) e verifica con `mercury --version`. Esegui `mercury` in un repository. Leggi [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) e [AGENTS.md](../../AGENTS.md) per `mercury update`, la verifica delle release, i requisiti e la compilazione dal codice sorgente.

## Cosa contiene

- **Provider di modelli, `/llmhost` e `/localsetup`:** mantieni attivo l'accesso a tutti i provider contemporaneamente: 24 famiglie di provider (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), gli host con chiave API e gli accessi elencati in [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), oppure i tuoi pesi locali o in hosting, e cambia modello nel corso di una chat; le nuove sessioni usano per impostazione predefinita il provider collegato più di recente. Gli host che richiedono una singola chiave API compaiono in `/model` come `compat/<id>/<model>` una volta impostata la chiave in `/logins` o tramite la relativa variabile d'ambiente. Noleggia o ospita pesi con `/llmhost` e `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), collega Ollama, LM Studio, vLLM o llama.cpp con `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)) e consulta [docs/ENGINES.md](../ENGINES.md) per accessi e routing.
- **Il flusso quotidiano, Session Manager e crewmate:** l'avvio interattivo apre la schermata iniziale (New Session, Continue Last Session una volta presente una cronologia di sessioni, Logins/Keys, Session Manager, Boot Menu, che raccoglie MCPs & Skills e Agents per la sessione successiva, e Profiles; usa `/health`, `/schedule` e `/sessions` in una chat); esegui sessioni parallele su `/concourse` e delega a crewmate multi-provider (`Crewmate`) in checkout isolati di `git worktree` con prenotazioni dei file di progetto ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **CLI headless e runner JSON-RPC:** esegui prompt singoli con `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), oppure gestisci sessioni multi-turno su stdio con `mercury runner` e gli SDK TypeScript e Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Memoria di progetto RAG ibrida Mneme:** embedding semantici BGE da 118 MB eseguiti in locale (`bge-base-en-v1.5`, incluso in ogni archivio di release e compilato per la relativa piattaforma) uniti al ranking delle parole BM25, tracciamento delle citazioni, regole fissate alla lettera, verifica delle contraddizioni, note di handoff tra sessioni e il grafo nel browser `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST per 57 linguaggi, debugger DAP e celle `Eval`:** modifiche ancorate su più file ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), navigazione LSP e refactoring con anteprima ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), ricerca e riscrittura con tree-sitter in 57 linguaggi ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), esecuzione passo passo tramite Debug Adapter Protocol per test falliti in Python, JS/TS, Go e Rust ([docs/DEBUGGER.md](../DEBUGGER.md)) e celle di codice Python e JavaScript persistenti con esempi nel browser ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` senza chiave e `WebFetch` in markdown:** procede in cascata attraverso la ricerca nativa del provider, le chiavi Brave o Tavily, le API ufficiali (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG e DuckDuckGo senza chiave, e legge le pagine pubbliche in markdown entro un limite di 38.000 caratteri per chiamata ([docs/ENGINES.md](../ENGINES.md)).
- **Controllo del desktop, dettatura Whisper, Saturn, video e bridge per editor:** controllo del desktop con `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), dettatura Whisper in locale con `/voice` ([docs/VOICE.md](../VOICE.md)), pianificazioni ricorrenti o singole con `/schedule` ([docs/SATURN.md](../SATURN.md)), generazione video MiniMax ([docs/VIDEO.md](../VIDEO.md)) e bridge per VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) e [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) elenca tutti i documenti ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Comandi slash

`/help` mostra i comandi interattivi che puoi usare e `/palette` li cerca (`MERCURY_SAMPLES=1` aggiunge `/samples` sotto `current work`):

| Categoria | Comandi |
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

| Comando | Cosa fa |
| --- | --- |
| `/imagesetup` | Configura i modelli locali per immagini e video. |
| `/llmhost` | Scegli un modello da noleggiare su Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda o DigitalOcean. Oppure eseguilo sul tuo computer. Oppure collega un server esistente. |
| `/cloud` | Esegui la CI di questo progetto o un agente Mercury su una macchina Linux che noleggi o possiedi e recupera il risultato. Le chiavi dei modelli e gli accessi restano su questo computer. |
| `/restart` | Sposta questa chat sulla build di Mercury installata (ferma i processi watch in esecuzione e le shell in background). |
| `/mcp` | Ispeziona i server, accedi, visualizza gli strumenti e i parametri di ciascun server. Riconnetti oppure attiva o disattiva un server per questa chat. |

## Autore

Sviluppato da **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Segnalare un problema

Per una segnalazione rapida (sistema operativo, cosa hai fatto, cosa non ha funzionato, senza dump diagnostico) usa [il modulo per i tester](https://mercury-cli.ai/report) oppure `/bug --short <what you tried>` in Mercury. Esegui `/bug <what happened>` per vedere l'anteprima e inviare una segnalazione completa tramite la GitHub CLI (`gh`) con cui hai effettuato l'accesso, oppure apri una issue con l'output di `--version`, sistema operativo, terminale, passaggi e `mercury health --json` (`node dist/mercury.mjs health --json` per una build dal codice sorgente). Segnala eventuali problemi di sicurezza in privato tramite la scheda Security del repository ([SECURITY.md](../../SECURITY.md)). Per pull request e controlli, consulta [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licenza

Mercury CLI è distribuito con la Apache License 2.0 (`Apache-2.0`). Vedi [LICENSE.md](../../LICENSE.md). Gli SDK TypeScript e Python sono distribuiti con la stessa licenza ([sdk/LICENSE](../../sdk/LICENSE) e [sdk-py/LICENSE](../../sdk-py/LICENSE)).

La [politica sui marchi](../../TRADEMARKS.md) disciplina l'uso del nome e dei marchi Mercury. Le licenze di terze parti incluse sono elencate in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
