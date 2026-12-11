<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  在你自己的 git 儲存庫中執行 AI 程式設計代理人的終端機原生環境（macOS、Linux、Windows）。
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="網站 mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm 版本" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="發行工作流程狀態" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="授權 Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub 星星數" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

代理人會讀取與編輯檔案、執行 shell 指令、單步執行測試與偵錯器，並檢查結果。由你選擇模型供應商、模型，以及允許代理人進行哪些操作。新的工作階段會得知上一個工作階段如何結束、最後被要求做什麼，並讀取你的釘選規則；`/handoff` 會留下一份給下一個工作階段的筆記來結束目前的工作階段，並啟動下一個工作階段。

![結構搜尋依語法形態在 3 個檔案中找到 3 處 console.log 呼叫，結構編輯先以試執行方式將它們改寫為 logger.debug，再實際套用變更](../media/syntax-search-edit-clean.gif)

Mercury 採 Apache License 2.0 開源授權。[sdk/](../../sdk/) 與 [sdk-py/](../../sdk-py/) 中的 SDK 亦同。

## 安裝

Apple silicon 與 Intel 版 Mac、Linux x64 與 arm64、Windows x64 與 arm64 的發行壓縮檔皆內建 Node 與 ripgrep（唯一需要另行準備的是 `git`）：

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

若不想安裝 Windows 壓縮檔而直接執行，解壓縮後在 PowerShell 或命令提示字元中執行 `mercury\mercury.exe` 即可。壓縮檔內也包含 `mercury.cmd` 與 `mercury.ps1`。

安裝網址會依來源與 UTC 日期記錄指令碼請求的大致次數（不計算已完成的安裝）。計數器不會保留任何 IP 位址、User-Agent 字串或 Cookie。開啟新的終端機（或執行 shell 安裝程式印出的 `export PATH=…` 一行），執行 `mercury --version` 確認安裝。在儲存庫中執行 `mercury`。關於 `mercury update`、發行版本驗證、環境需求與從原始碼建置，請閱讀 [docs/INSTALL.md](../INSTALL.md)、[docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) 與 [AGENTS.md](../../AGENTS.md)。

## 內建功能

- **模型供應商、`/llmhost` 與 `/localsetup`：** 可同時保持全部供應商處於登入狀態，包含 24 個供應商系列（OpenAI、Anthropic、Google、DeepSeek、Moonshot、Z.AI、OpenRouter、Hugging Face、xAI、Meta、Mistral、Nous Portal、OpenCode Zen、Qwen、MiniMax、Together AI、Cohere、Groq、Cerebras、Fireworks AI、Melious AI、OrcaRouter、Devin、Amazon Bedrock）、[docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) 列出的金鑰主機與登入方式，或你自己的本機／代管模型權重，並可在對話中途切換模型；新工作階段預設使用你最近連線的供應商。凡是只需單一 API 金鑰的主機，在 `/logins` 中或透過對應環境變數設定金鑰後，都會以 `compat/<id>/<model>` 的形式出現在 `/model` 中。使用 `/llmhost` 與 `mercury host` 租用或代管模型權重（[docs/LLM-HOST.md](../LLM-HOST.md)），使用 `/localsetup` 連接 Ollama、LM Studio、vLLM 或 llama.cpp（[docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)）；登入與路由詳情請見 [docs/ENGINES.md](../ENGINES.md)。
- **日常流程、Session Manager 與 crewmate：** 互動式啟動會開啟主畫面（包含 New Session、有工作階段紀錄後才會出現的 Continue Last Session、Logins/Keys、Session Manager、內含下一個工作階段所用 MCPs & Skills 與 Agents 的 Boot Menu，以及 Profiles；在對話中可使用 `/health`、`/schedule` 與 `/sessions`）；可在 `/concourse` 上平行執行多個工作階段，並在隔離的 `git worktree` 檢出副本中將工作委派給跨供應商 crewmate（`Crewmate`），搭配專案檔案租約協同作業（[docs/SESSIONS.md](../SESSIONS.md)、[docs/CREW.md](../CREW.md)）。
- **無頭 CLI 與 JSON-RPC runner：** 使用 `mercury run "<prompt>"`（`--format text|json|rows`、`--input rows`、`--partial`）執行單次提示詞，或透過 `mercury runner` 及 TypeScript 與 Python SDK 經由 stdio 代管多輪工作階段（[docs/AUTOMATION.md](../AUTOMATION.md)、[sdk/](../../sdk/)、[sdk-py/](../../sdk-py/)）。
- **Mneme 混合 RAG 專案記憶：** 裝置端 118 MB BGE 語意嵌入（`bge-base-en-v1.5`，內建於每個發行壓縮檔並針對對應平台建置），結合 BM25 詞彙排序、引用追蹤、逐字保留的釘選規則、矛盾檢查、工作階段交接筆記，以及 `/memory page` 瀏覽器圖譜（[docs/MNEME.md](../MNEME.md)、[docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)）。
- **LSP、57 種語言 AST、DAP 偵錯器與 `Eval` 儲存格：** 帶錨點的多檔案編輯（[docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)）、LSP 導覽與可預覽的重構（[docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)）、支援 57 種語言的 tree-sitter 搜尋與改寫（[docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)）、針對失敗 Python、JS/TS、Go 與 Rust 測試的 Debug Adapter Protocol 單步偵錯（[docs/DEBUGGER.md](../DEBUGGER.md)），以及附帶瀏覽器範例、可保留狀態的 Python 與 JavaScript 程式碼儲存格（[docs/EVAL.md](../EVAL.md)、[docs/SAMPLES.md](../SAMPLES.md)）。
- **無需金鑰的 `WebSearch` 與 Markdown 格式的 `WebFetch`：** 依序遞補嘗試供應商原生搜尋、Brave 或 Tavily 金鑰、官方 API（Stack Exchange、npm、PyPI、crates.io、GitHub、Hacker News、Wikipedia）、SearXNG 與無需金鑰的 DuckDuckGo，並在單次呼叫 38,000 字元的上限內以 Markdown 格式讀取公開頁面（[docs/ENGINES.md](../ENGINES.md)）。
- **電腦操作、Whisper 語音、Saturn、影片與編輯器橋接：** 透過 `Computer` 控制桌面（[docs/COMPUTER-USE.md](../COMPUTER-USE.md)）、透過 `/voice` 進行裝置端 Whisper 聽寫（[docs/VOICE.md](../VOICE.md)）、透過 `/schedule` 安排週期性或一次性排程（[docs/SATURN.md](../SATURN.md)）、MiniMax 影片生成（[docs/VIDEO.md](../VIDEO.md)），以及針對 VS Code（`mercury acp`）、[Unity](../UNITY-BRIDGE.md)、[Blender](../BLENDER-BRIDGE.md)、[Godot](../VULCAN-GODOT-TOOLS.md) 與 [Aseprite](../ASEPRITE-BRIDGE.md) 的橋接。

[docs/README.md](../README.md) 列出了所有文件（[docs/TRUST.md](../TRUST.md)、[docs/KIT.md](../KIT.md)、[docs/EXTENSIONS.md](../EXTENSIONS.md)、[docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md)、[docs/APOLLO-MODE.md](../APOLLO-MODE.md)、[docs/DURABILITY.md](../DURABILITY.md)、[docs/COMPATIBILITY.md](../COMPATIBILITY.md)）。

## 斜線指令

`/help` 會顯示可用的互動式指令，`/palette` 用來搜尋這些指令（設定 `MERCURY_SAMPLES=1` 後，會在 `current work` 下提供 `/samples`）：

| 類別 | 指令 |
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

| 指令 | 功能 |
| --- | --- |
| `/imagesetup` | 設定本機影像與影片模型。 |
| `/llmhost` | 選擇要從 Runpod、Vast.ai、Lambda、Hugging Face Inference Endpoints、Hyperstack、Verda 或 DigitalOcean 租用的模型；或在自己的電腦上執行；或連接既有的伺服器。 |
| `/cloud` | 在你租用或自有的 Linux 機器上執行此專案的 CI 或 Mercury 代理人，並取回結果。模型金鑰與登入資訊留在這台電腦上。 |
| `/restart` | 將此對話切換至已安裝的 Mercury 建置版本（會停止執行中的監看任務與背景 shell）。 |
| `/mcp` | 檢視伺服器、登入，並查看每個伺服器的工具與參數；也可重新連線，或為此對話開啟／關閉伺服器。 |

## 作者

由 **Waleed Al Qusous**（[@dubsthedev](https://x.com/dubsthedev)）開發。[GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## 回報問題

若要快速回報（作業系統、你做了什麼、哪裡出錯，無需附上健康診斷資訊），請使用[測試回報表單](https://mercury-cli.ai/report)或在 Mercury 中執行 `/bug --short <what you tried>`。執行 `/bug <what happened>` 可透過已登入的 GitHub CLI（`gh`）預覽並提交完整報告；也可以直接開立 issue，附上 `--version` 輸出、作業系統、終端機、重現步驟，以及 `mercury health --json`（原始碼建置請用 `node dist/mercury.mjs health --json`）。若有安全問題，請透過儲存庫的 Security 分頁私下回報（[SECURITY.md](../../SECURITY.md)）。關於 Pull Request 與檢查事項，請見 [CONTRIBUTING.md](../../CONTRIBUTING.md)。

## 授權

Mercury CLI 依 Apache License 2.0（`Apache-2.0`）授權，參見 [LICENSE.md](../../LICENSE.md)。TypeScript 與 Python SDK 亦採相同授權（[sdk/LICENSE](../../sdk/LICENSE) 與 [sdk-py/LICENSE](../../sdk-py/LICENSE)）。

[商標政策](../../TRADEMARKS.md)涵蓋 Mercury 名稱與標誌的使用。
隨附的第三方授權列於 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。
