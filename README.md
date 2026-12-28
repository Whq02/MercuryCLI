<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Whq02/MercuryCLI/v1.1.11/docs/media/wordmark-cli-dark.png">
      <img src="https://raw.githubusercontent.com/Whq02/MercuryCLI/v1.1.11/docs/media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  A terminal-native environment for AI coding agents in your own git repos (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="website mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm version" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="LICENSE.md"><img alt="licence Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.zh-CN.md">简体中文</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.zh-TW.md">繁體中文</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.ko.md">한국어</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.de.md">Deutsch</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.es.md">Español</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.fr.md">Français</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.it.md">Italiano</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.da.md">Dansk</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.ja.md">日本語</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.pl.md">Polski</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.ru.md">Русский</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.bs.md">Bosanski</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.ar.md">العربية</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.no.md">Norsk</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.pt-BR.md">Português (Brasil)</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.th.md">ไทย</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.tr.md">Türkçe</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.uk.md">Українська</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.bn.md">বাংলা</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.el.md">Ελληνικά</a> |
  <a href="https://github.com/Whq02/MercuryCLI/blob/v1.1.11/docs/translations/README.vi.md">Tiếng Việt</a>
</p>

An agent reads and edits files, runs shell commands, steps through tests and debuggers and checks the results. You pick the model provider, the model and what the agent may do. A new session is told how the last one ended. With memory on (`/memory on`), it is also told what the last one was asked, and it reads your pinned rules. `/handoff` ends a session with a note for the next one and starts it.

![The entire Mercury window as a lead and 4 crewmates fix an invoice CSV that is 6 cents high. The crew rail fills up, the 4 crewmates post their findings, and the lead checks the fix and responds with 13 of 13 passing tests.](docs/media/crew-invoice-fix.gif)

Mercury is open source under Apache License 2.0.

## Install

Mercury runs on Apple silicon and Intel Macs, Linux x64 and arm64, and Windows x64 and arm64. The installer downloads Node, Python, the language servers and the debuggers that Mercury uses. Install `git` separately:

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64; Linux needs glibc)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7 or Windows PowerShell 5.1
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux (x64 and arm64)
npm install -g mercury-tech-cli                    # npm; `bun install -g --trust mercury-tech-cli` is the same package
mise use -g github:Whq02/MercuryCLI@2.0.3          # mise, from the GitHub release
```

`npm`, `bun`, `mise` and Homebrew install Mercury 2.0.

To run a Windows archive without installing it, extract it into a new folder and run `mercury\mercury.exe` from PowerShell or Command Prompt. The archive also holds `mercury.cmd`.

The install addresses keep an approximate count of script requests by source and UTC day (it doesn't count completed installs). The counter doesn't keep any IP address, user-agent string or cookie. Open a new terminal. If the terminal still does not find the command, add its folder to your `PATH`. On macOS and Linux, the line is `export PATH="$HOME/.local/bin:$PATH"`. Then verify `mercury --version`. Run `mercury` in a repo. Read [mercury/docs/INSTALL.md](mercury/docs/INSTALL.md) and [mercury/docs/BUILD-FROM-SOURCE.md](mercury/docs/BUILD-FROM-SOURCE.md) for `mercury update`, release verification, requirements and build from source.

## What is inside

- **Model providers, `/llmhost` and `/localsetup`:** keep every provider signed in at once: 24 provider families (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), the key hosts and sign-ins that [mercury/docs/PROVIDERS.md](mercury/docs/PROVIDERS.md) lists, or your own local/hosted weights, and switch models mid-chat. The model you choose with `/model` also becomes the default for new chats. Hosts that take one API key each stand in `/model` as `compat/<id>/<model>` once their key is set in `/logins` or by its variable. Rent or host weights with `/llmhost` and `mercury host` ([mercury/docs/LLM-HOST.md](mercury/docs/LLM-HOST.md)), connect Ollama, LM Studio, vLLM or llama.cpp with `/localsetup` ([mercury/docs/LOCAL-SETUP.md](mercury/docs/LOCAL-SETUP.md)), and see [mercury/docs/PROVIDERS.md](mercury/docs/PROVIDERS.md) and [mercury/docs/MODELS.md](mercury/docs/MODELS.md) for sign-ins and models.
- **The daily loop, Session Manager and crewmates:** interactive launches open the home screen (New Session, Continue Last once session history exists, Logins/Keys, Session Manager, Default Model and Profiles; use `/health`, `/schedule`, and `/sessions` inside a chat); run parallel sessions from the Session Manager and delegate to cross-provider crewmates (`Crewmate`) in isolated `git worktree` checkouts with project file leases ([mercury/docs/SESSIONS.md](mercury/docs/SESSIONS.md), [mercury/docs/CREW.md](mercury/docs/CREW.md)).
- **Headless CLI and JSON-RPC runner:** run one-shot prompts with `mercury run "<prompt>"` (`--format json|rows`, `--input rows`, `--partial`), or host multi-turn sessions over stdio with `mercury runner` ([mercury/docs/AUTOMATION.md](mercury/docs/AUTOMATION.md)).
- **Mneme hybrid RAG project memory:** on-device 118 MB BGE semantic embeddings (`bge-base-en-v1.5`, downloaded by the installer) fused with BM25 word ranking, citation tracking, verbatim pinned rules, contradiction checks, session handoff notes, and the `/memory page` browser page ([mercury/docs/MNEME.md](mercury/docs/MNEME.md)). Memory is off until you type `/memory on`, your stored memory stays, and the agent can search your earlier chats while memory is off.
- **LSP, 57-language AST, DAP debugger and `Eval` cells:** anchored multi-file edits, LSP navigation and previewed refactors ([mercury/docs/LANGUAGE-SERVICE.md](mercury/docs/LANGUAGE-SERVICE.md)), 57-language tree-sitter search and rewrites, Debug Adapter Protocol stepping for failing Python, JS/TS, Go and Rust tests ([mercury/docs/DEBUGGER.md](mercury/docs/DEBUGGER.md)), and persistent Python and JavaScript code cells with browser samples ([mercury/docs/EVAL.md](mercury/docs/EVAL.md), [mercury/docs/SAMPLES.md](mercury/docs/SAMPLES.md)).
- **Keyless `WebSearch` and markdown `WebFetch`:** asks Google, DuckDuckGo and Brave Search through Mercury's own browser (`/browser install`), reads DuckDuckGo's results page without it, and reads public pages as markdown within a 38,000-character call budget ([mercury/docs/MODELS.md](mercury/docs/MODELS.md), [mercury/docs/WEBFETCH.md](mercury/docs/WEBFETCH.md)).
- **Computer use, Whisper voice, Saturn, video and editor bridges:** desktop control with `Computer` ([mercury/docs/COMPUTER-USE.md](mercury/docs/COMPUTER-USE.md)), on-device Whisper dictation with `/voice` ([mercury/docs/VOICE.md](mercury/docs/VOICE.md)), recurring or one-shot schedules with `/schedule` ([mercury/docs/SATURN.md](mercury/docs/SATURN.md)), MiniMax video generation ([mercury/docs/MEDIA.md](mercury/docs/MEDIA.md)), and bridges for VS Code (`mercury bridge install`), Zed and other ACP editors (`mercury acp`) and Blender (the `blender` extension, [mercury/docs/EXTENSIONS.md](mercury/docs/EXTENSIONS.md)).

[mercury/docs/README.md](mercury/docs/README.md) tells which page to read for each subject (see also [mercury/docs/TRUST.md](mercury/docs/TRUST.md), [mercury/docs/KIT.md](mercury/docs/KIT.md), [mercury/docs/EXTENSIONS.md](mercury/docs/EXTENSIONS.md), [mercury/docs/HEALTH-CERTIFICATE.md](mercury/docs/HEALTH-CERTIFICATE.md), [mercury/docs/DURABILITY.md](mercury/docs/DURABILITY.md), [mercury/docs/COMPATIBILITY.md](mercury/docs/COMPATIBILITY.md)).

## Slash commands

`/help` shows you the interactive commands you can use and `/` lists them:

| Domain | Commands |
| --- | --- |
| current work | `/run` `/runs` `/workbench` `/diff` `/goal` `/samples` |
| crew & delegation | `/crewmates` `/crew` `/swarm` `/swarmchat` `/general` `/team` `/whisper` `/daemon` `/schedule` `/seats` |
| session & context | `/clear` `/compact` `/context` `/rewind` `/sessions` `/rename` `/title` `/export` `/copy` `/usage` `/restart` |
| memory & goals | `/memory` |
| model & effort | `/model` `/effort` `/submodels` `/advise` `/codemode` `/caching` `/copyedit` |
| git & review | `/review` `/audit` |
| health & introspection | `/health` `/verify` `/capabilities` `/lsp` |
| config & setup | `/config` `/localsetup` `/llmhost` `/cloud` `/imagesetup` `/permissions` `/hooks` `/mcp` `/extensions` `/skills` `/browser` `/orient` `/keybindings` `/keys` `/vim` `/mouse` `/keysetup` `/voice` |
| appearance & cockpit | `/appearance` `/critter` `/zen` `/browse` |
| account & app | `/logins` `/logout` `/accounts` `/defaultprovider` `/update-notes` `/feedback` `/help` `/exit` |

| Command | What it does |
| --- | --- |
| `/imagesetup` | Set up local image and video models. |
| `/llmhost` | Pick a model to rent from Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda or DigitalOcean. Or run it on your own computer. Or connect an existing server. |
| `/cloud` | Run this project's CI or a Mercury agent on a Linux machine you rent or own, and get the result back. Model keys and sign-ins stay on this computer. |
| `/restart` | Stop this chat. It opens again on the installed version, and all that it started stays stopped. |
| `/mcp` | Inspect servers, log in, see the tools and parameters of each server. Reconnect, or turn a server on/off for this chat. |

## Author

Developed by **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Reporting a problem

For a quick report (OS, what you did, what broke, no health dump) use [the tester form](https://mercury-cli.ai/report) or `/bug --short <what you tried>` in Mercury. Run `/bug <what happened>` to preview and submit a full report using your signed in GitHub CLI (`gh`) or open an issue with your `--version` output, OS, terminal, steps and `mercury health --json`. For security issues, please report privately via the repository's Security tab.

## Licence

Mercury CLI is licensed under the Apache License 2.0 (`Apache-2.0`). See [LICENSE.md](LICENSE.md).

The [trademark policy](TRADEMARKS.md) covers use of the Mercury name and marks.
Bundled third-party licences are listed in
[NOTICE](NOTICE).
