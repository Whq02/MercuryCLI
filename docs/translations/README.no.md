<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Et terminalbasert miljø for AI-kodeagenter i dine egne git-repositorier (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="nettsted mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm-versjon" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="status for utgivelsesflyt" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="lisens Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub-stjerner" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

En agent leser og redigerer filer, kjører shell-kommandoer, går gjennom tester og debuggere steg for steg og sjekker resultatene. Du velger modelleverandøren, modellen og hva agenten får gjøre. En ny økt får vite hvordan den forrige endte og hva den sist ble bedt om, og leser dine festede regler; `/handoff` avslutter en økt med et notat til den neste og starter den.

![Strukturelt søk som fant 3 kall til console.log etter struktur i 3 filer, og strukturell redigering som skrev dem om til logger.debug i en prøvekjøring og deretter utførte endringen](../media/syntax-search-edit-clean.gif)

Mercury er åpen kildekode under Apache License 2.0. Det samme er SDK-ene [sdk/](../../sdk/) og [sdk-py/](../../sdk-py/).

## Installasjon

Utgivelsesarkiver for Mac med Apple Silicon og Intel, Linux x64 og arm64 samt Windows x64 og arm64 leveres med Node og ripgrep (det eneste du trenger separat, er `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

For å kjøre et Windows-arkiv uten å installere det pakker du det ut og kjører `mercury\mercury.exe` fra PowerShell eller Ledetekst. Arkivet inneholder også `mercury.cmd` og `mercury.ps1`.

Installasjonsadressene fører en omtrentlig telling av skriptforespørsler etter kilde og UTC-dag (fullførte installasjoner telles ikke). Telleren lagrer ingen IP-adresse, user-agent-streng eller informasjonskapsel. Åpne en ny terminal (eller kjør linjen `export PATH=…` som installasjonsskriptet skriver ut) og bekreft installasjonen med `mercury --version`. Kjør `mercury` i et repository. Les [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) og [AGENTS.md](../../AGENTS.md) for `mercury update`, verifisering av utgivelser, krav og bygging fra kildekode.

## Hva som er inkludert

- **Modelleverandører, `/llmhost` og `/localsetup`:** vær innlogget hos alle leverandører samtidig: 24 leverandørfamilier (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), vertene med API-nøkkel og innloggingene som [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) lister opp, eller dine egne lokale/hostede vekter, og bytt modell midt i en chat; nye økter bruker som standard den sist tilkoblede leverandøren. Verter som hver bruker én API-nøkkel, vises i `/model` som `compat/<id>/<model>` så snart nøkkelen er satt i `/logins` eller via den tilhørende miljøvariabelen. Lei eller host vekter med `/llmhost` og `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), koble til Ollama, LM Studio, vLLM eller llama.cpp med `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), og se [docs/ENGINES.md](../ENGINES.md) for innlogginger og ruting.
- **Den daglige arbeidsflyten, Session Manager og crewmates:** interaktiv oppstart åpner startskjermen (New Session, Continue Last Session når det finnes en økthistorikk, Logins/Keys, Session Manager, Boot Menu, som rommer MCPs & Skills og Agents for neste økt, samt Profiles; bruk `/health`, `/schedule` og `/sessions` inne i en chat); kjør parallelle økter via `/concourse` og deleger til crewmates på tvers av leverandører (`Crewmate`) i isolerte `git worktree`-utsjekkinger med leases på prosjektfiler ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI og JSON-RPC-runner:** kjør enkeltstående prompter med `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), eller host multi-turn-økter over stdio med `mercury runner` og TypeScript- og Python-SDK-ene ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme hybrid RAG-prosjekthukommelse:** semantiske BGE-embeddings på 118 MB direkte på enheten (`bge-base-en-v1.5`, inkludert i hvert utgivelsesarkiv og bygget for den aktuelle plattformen) kombinert med BM25-ordrangering, sitatsporing, ordrett festede regler, motsigelsessjekker, overleveringsnotater mellom økter og nettlesergrafen `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST for 57 språk, DAP-debugger og `Eval`-celler:** forankrede redigeringer på tvers av flere filer ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP-navigasjon og refaktoreringer med forhåndsvisning ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), tree-sitter-søk og -omskrivinger for 57 språk ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), stegvis gjennomgang via Debug Adapter Protocol for feilende Python-, JS/TS-, Go- og Rust-tester ([docs/DEBUGGER.md](../DEBUGGER.md)) og persistente Python- og JavaScript-kodeceller med nettleser-samples ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` uten nøkkel og `WebFetch` som markdown:** søker trinnvis gjennom leverandørens eget søk, Brave- eller Tavily-nøkler, offisielle API-er (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG og DuckDuckGo uten nøkkel, og leser offentlige sider som markdown innenfor en grense på 38 000 tegn per kall ([docs/ENGINES.md](../ENGINES.md)).
- **Skrivebordsstyring, Whisper-diktering, Saturn, video og editorintegrasjoner:** skrivebordsstyring med `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), Whisper-diktering på enheten med `/voice` ([docs/VOICE.md](../VOICE.md)), gjentakende eller enkeltstående tidsplaner med `/schedule` ([docs/SATURN.md](../SATURN.md)), MiniMax-videogenerering ([docs/VIDEO.md](../VIDEO.md)) og integrasjoner for VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) og [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) lister opp alle dokumenter ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Slash-kommandoer

`/help` viser de interaktive kommandoene du kan bruke, og `/palette` søker i dem (`MERCURY_SAMPLES=1` gir deg `/samples` under `current work`):

| Område | Kommandoer |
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

| Kommando | Hva den gjør |
| --- | --- |
| `/imagesetup` | Sett opp lokale bilde- og videomodeller. |
| `/llmhost` | Velg en modell å leie fra Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda eller DigitalOcean. Eller kjør den på din egen datamaskin. Eller koble til en eksisterende server. |
| `/cloud` | Kjør dette prosjektets CI eller en Mercury-agent på en Linux-maskin du leier eller eier, og få resultatet tilbake. Modellnøkler og innlogginger forblir på denne datamaskinen. |
| `/restart` | Bytt denne chatten til den installerte Mercury-versjonen (stopper kjørende watch-prosesser og bakgrunnsshell). |
| `/mcp` | Undersøk servere, logg inn, se verktøyene og parameterne til hver server. Koble til på nytt, eller slå en server av/på for denne chatten. |

## Forfatter

Utviklet av **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Rapportere et problem

For en rask rapport (OS, hva du gjorde, hva som feilet, uten health-dump) bruker du [testerskjemaet](https://mercury-cli.ai/report) eller `/bug --short <what you tried>` i Mercury. Kjør `/bug <what happened>` for å forhåndsvise og sende inn en full rapport gjennom din innloggede GitHub CLI (`gh`), eller åpne en issue med utdataene fra `--version`, OS, terminal, steg og `mercury health --json` (`node dist/mercury.mjs health --json` for et kildekodebygg). Rapporter gjerne sikkerhetsproblemer privat via fanen Security i repositoryet ([SECURITY.md](../../SECURITY.md)). For pull requests og kontroller, se [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Lisens

Mercury CLI er lisensiert under Apache License 2.0 (`Apache-2.0`). Se [LICENSE.md](../../LICENSE.md). TypeScript- og Python-SDK-ene er lisensiert under den samme lisensen ([sdk/LICENSE](../../sdk/LICENSE) og [sdk-py/LICENSE](../../sdk-py/LICENSE)).

[Varemerkepolicyen](../../TRADEMARKS.md) dekker bruk av Mercurys navn og varemerker. Medfølgende tredjepartslisenser er listet opp i [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
