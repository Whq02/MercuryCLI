<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Et terminalbaseret miljø til AI-kodeagenter i dine egne git-repositories (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="websted mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm-version" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="status for release-workflow" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licens Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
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

En agent læser og redigerer filer, kører shell-kommandoer, gennemgår tests og debuggere trin for trin og kontrollerer resultaterne. Du vælger modeludbyderen, modellen og hvad agenten må gøre. En ny session får at vide, hvordan den forrige sluttede, og hvad den sidst blev bedt om, og læser dine fastgjorte regler; `/handoff` afslutter en session med en note til den næste og starter den.

![Strukturel søgning, der fandt 3 kald til console.log ud fra deres struktur i 3 filer, og strukturel redigering, der omskrev dem til logger.debug i en prøvekørsel og derefter foretog ændringen](../media/syntax-search-edit-clean.gif)

Mercury er open source under Apache License 2.0. Det er SDK'erne [sdk/](../../sdk/) og [sdk-py/](../../sdk-py/) også.

## Installation

Releasearkiver til Apple Silicon- og Intel-Macs, Linux x64 og arm64 samt Windows x64 og arm64 leveres med Node og ripgrep (det eneste, du skal have separat, er `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

For at køre et Windows-arkiv uden at installere det skal du pakke det ud og køre `mercury\mercury.exe` fra PowerShell eller Kommandoprompt. Arkivet indeholder også `mercury.cmd` og `mercury.ps1`.

Installationsadresserne fører en omtrentlig optælling af scriptanmodninger efter kilde og UTC-dag (gennemførte installationer tælles ikke). Tælleren gemmer ingen IP-adresse, user-agent-streng eller cookie. Åbn en ny terminal (eller kør linjen `export PATH=…` fra installationsscriptets output), og kontrollér `mercury --version`. Kør `mercury` i et repository. Læs [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) og [AGENTS.md](../../AGENTS.md) om `mercury update`, verificering af releases, krav og build fra kildekoden.

## Hvad der følger med

- **Modeludbydere, `/llmhost` og `/localsetup`:** vær logget ind hos alle udbydere samtidig: 24 udbyderfamilier (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), de værter med API-nøgle og logins, som [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) oplister, eller dine egne lokale/hostede vægte, og skift model midt i en chat; nye sessioner bruger som standard den udbyder, du senest har forbundet. Værter, der hver bruger én API-nøgle, vises i `/model` som `compat/<id>/<model>`, så snart nøglen er sat i `/logins` eller via den tilhørende miljøvariabel. Lej eller host vægte med `/llmhost` og `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), forbind til Ollama, LM Studio, vLLM eller llama.cpp med `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), og læs mere om logins og routing i [docs/ENGINES.md](../ENGINES.md).
- **Den daglige arbejdsgang, Session Manager og crewmates:** interaktiv opstart åbner startskærmen (New Session, Continue Last Session (når der findes en sessionshistorik), Logins/Keys, Session Manager, Boot Menu, som rummer MCPs & Skills og Agents til næste session, samt Profiles; brug `/health`, `/schedule` og `/sessions` i en chat); kør parallelle sessioner via `/concourse` og delegér til crewmates på tværs af udbydere (`Crewmate`) i isolerede `git worktree`-checkouts med leases på projektfiler ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI og JSON-RPC-runner:** kør enkeltstående prompts med `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), eller host multi-turn-sessioner over stdio med `mercury runner` og TypeScript- og Python-SDK'erne ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme hybrid RAG-projekthukommelse:** semantiske BGE-embeddings på 118 MB direkte på enheden (`bge-base-en-v1.5`, medleveret i hvert releasearkiv og bygget til den pågældende platform) kombineret med BM25-ordrangering, citatsporing, ordret fastgjorte regler, modsigelsestjek, overleveringsnoter mellem sessioner og browsergrafen `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST for 57 sprog, DAP-debugger og `Eval`-celler:** forankrede redigeringer på tværs af flere filer ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP-navigation og refaktoreringer med forhåndsvisning ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), tree-sitter-søgning og -omskrivninger for 57 sprog ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), trinvis gennemgang via Debug Adapter Protocol for fejlende Python-, JS/TS-, Go- og Rust-tests ([docs/DEBUGGER.md](../DEBUGGER.md)) samt persistente Python- og JavaScript-kodeceller med browser-samples ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` uden nøgle og `WebFetch` som markdown:** søger trinvist gennem udbyderens egen søgning, Brave- eller Tavily-nøgler, officielle API'er (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG og DuckDuckGo uden nøgle, og læser offentlige sider som markdown inden for et budget på 38.000 tegn pr. kald ([docs/ENGINES.md](../ENGINES.md)).
- **Desktopstyring, Whisper-stemmeindtastning, Saturn, video og editorintegrationer:** desktopstyring med `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), Whisper-diktat på enheden med `/voice` ([docs/VOICE.md](../VOICE.md)), gentagne eller enkeltstående tidsplaner med `/schedule` ([docs/SATURN.md](../SATURN.md)), MiniMax-videogenerering ([docs/VIDEO.md](../VIDEO.md)) samt integrationer til VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) og [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) oplister alle dokumenter ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Slash-kommandoer

`/help` viser de interaktive kommandoer, du kan bruge, og `/palette` søger i dem (`MERCURY_SAMPLES=1` giver dig `/samples` under `current work`):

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

| Kommando | Hvad den gør |
| --- | --- |
| `/imagesetup` | Opsæt lokale billed- og videomodeller. |
| `/llmhost` | Vælg en model at leje hos Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda eller DigitalOcean. Eller kør den på din egen computer. Eller forbind til en eksisterende server. |
| `/cloud` | Kør dette projekts CI eller en Mercury-agent på en Linux-maskine, du lejer eller ejer, og få resultatet tilbage. Modelnøgler og logins bliver på denne computer. |
| `/restart` | Skift denne chat til det installerede Mercury-build (stopper kørende watch-processer og baggrunds-shells). |
| `/mcp` | Undersøg servere, log ind, se hver servers værktøjer og parametre. Forbind igen, eller slå en server til/fra for denne chat. |

## Forfatter

Udviklet af **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Rapporter et problem

Til en hurtig rapport (OS, hvad du gjorde, hvad der fejlede, intet health-dump) bruger du [testerformularen](https://mercury-cli.ai/report) eller `/bug --short <what you tried>` i Mercury. Kør `/bug <what happened>` for at forhåndsvise og indsende en fuld rapport via din GitHub CLI (`gh`), når du er logget ind, eller åbn et issue med dit `--version`-output, OS, terminal, trin og `mercury health --json` (`node dist/mercury.mjs health --json` for et build fra kildekoden). Rapporter venligst sikkerhedsproblemer privat via fanen Security i repositoryet ([SECURITY.md](../../SECURITY.md)). Læs om pull requests og tjek i [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licens

Mercury CLI er licenseret under Apache License 2.0 (`Apache-2.0`). Se [LICENSE.md](../../LICENSE.md). TypeScript- og Python-SDK'erne er licenseret under den samme licens ([sdk/LICENSE](../../sdk/LICENSE) og [sdk-py/LICENSE](../../sdk-py/LICENSE)).

[Varemærkepolitikken](../../TRADEMARKS.md) dækker brugen af Mercurys navn og varemærker. Medfølgende tredjepartslicenser er opført i [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
