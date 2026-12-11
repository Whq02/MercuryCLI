<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  在你自己的 git 仓库中运行 AI 编程智能体的终端原生环境（macOS、Linux、Windows）。
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="网站 mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm 版本" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="发布工作流状态" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="许可证 Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub 星标数" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

智能体读取和编辑文件、运行 shell 命令、单步执行测试和调试器，并检查结果。由你选择模型服务商、模型，以及允许智能体执行哪些操作。新会话会得知上一个会话是如何结束的、最后被要求做什么，并读取你的置顶规则；`/handoff` 会留下一份给下一个会话的笔记来结束当前会话，并启动下一个会话。

![结构化搜索按语法形态在 3 个文件中找到 3 处 console.log 调用，结构化编辑先以试运行方式将它们改写为 logger.debug，随后实际应用改动](../media/syntax-search-edit-clean.gif)

Mercury 基于 Apache License 2.0 开源。[sdk/](../../sdk/) 与 [sdk-py/](../../sdk-py/) 中的 SDK 同样如此。

## 安装

Apple silicon 和 Intel 版 Mac、Linux x64 和 arm64、Windows x64 和 arm64 的发布压缩包均内置 Node 和 ripgrep（唯一需要单独准备的是 `git`）：

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

如果不想安装 Windows 压缩包而直接运行，解压后在 PowerShell 或命令提示符中运行 `mercury\mercury.exe` 即可。压缩包内也包含 `mercury.cmd` 和 `mercury.ps1`。

安装脚本地址会按来源和 UTC 日期记录脚本请求的大致次数（不统计已完成的安装）。计数器不会保存任何 IP 地址、User-Agent 字符串或 Cookie。打开新终端（或运行 shell 安装程序输出的 `export PATH=…` 一行），运行 `mercury --version` 验证安装。在仓库中运行 `mercury`。关于 `mercury update`、发布验证、环境要求与从源码构建，请阅读 [docs/INSTALL.md](../INSTALL.md)、[docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) 和 [AGENTS.md](../../AGENTS.md)。

## 内置功能

- **模型服务商、`/llmhost` 与 `/localsetup`：** 可同时保持所有服务商处于登录状态，包括 24 个服务商系列（OpenAI、Anthropic、Google、DeepSeek、Moonshot、Z.AI、OpenRouter、Hugging Face、xAI、Meta、Mistral、Nous Portal、OpenCode Zen、Qwen、MiniMax、Together AI、Cohere、Groq、Cerebras、Fireworks AI、Melious AI、OrcaRouter、Devin、Amazon Bedrock）、[docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) 列出的密钥主机和登录方式，或你自己的本地/托管模型权重，并可在对话中途切换模型；新会话默认使用你最近连接的服务商。凡是只需单个 API 密钥的主机，在 `/logins` 中或通过对应环境变量设置密钥后，都会以 `compat/<id>/<model>` 的形式出现在 `/model` 中。使用 `/llmhost` 和 `mercury host` 租用或托管模型权重（[docs/LLM-HOST.md](../LLM-HOST.md)），使用 `/localsetup` 连接 Ollama、LM Studio、vLLM 或 llama.cpp（[docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)）；登录与路由详情见 [docs/ENGINES.md](../ENGINES.md)。
- **日常流程、Session Manager 与 crewmate：** 交互式启动会打开主界面（包含 New Session、存在会话历史后出现的 Continue Last Session、Logins/Keys、Session Manager、内含下一个会话所用 MCPs & Skills 与 Agents 的 Boot Menu，以及 Profiles；在对话内可使用 `/health`、`/schedule` 和 `/sessions`）；可在 `/concourse` 上并行运行多个会话，并在隔离的 `git worktree` 工作副本中将任务委派给跨服务商 crewmate（`Crewmate`），配合项目文件租约协同工作（[docs/SESSIONS.md](../SESSIONS.md)、[docs/CREW.md](../CREW.md)）。
- **无头 CLI 与 JSON-RPC 运行器：** 使用 `mercury run "<prompt>"`（`--format text|json|rows`、`--input rows`、`--partial`）运行单次提示词，或借助 `mercury runner` 以及 TypeScript 和 Python SDK 通过 stdio 托管多轮会话（[docs/AUTOMATION.md](../AUTOMATION.md)、[sdk/](../../sdk/)、[sdk-py/](../../sdk-py/)）。
- **Mneme 混合 RAG 项目记忆：** 设备端 118 MB BGE 语义嵌入（`bge-base-en-v1.5`，内置于每个发布压缩包并针对对应平台构建），融合 BM25 词语排序、引用追踪、逐字保留的置顶规则、矛盾检查、会话交接笔记，以及 `/memory page` 浏览器图谱（[docs/MNEME.md](../MNEME.md)、[docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)）。
- **LSP、57 种语言 AST、DAP 调试器与 `Eval` 单元格：** 带锚点的多文件编辑（[docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)）、LSP 导航与可预览的重构（[docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)）、支持 57 种语言的 tree-sitter 搜索与改写（[docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)）、针对失败的 Python、JS/TS、Go 和 Rust 测试的 Debug Adapter Protocol 单步调试（[docs/DEBUGGER.md](../DEBUGGER.md)），以及带浏览器示例的持久化 Python 与 JavaScript 代码单元格（[docs/EVAL.md](../EVAL.md)、[docs/SAMPLES.md](../SAMPLES.md)）。
- **无需密钥的 `WebSearch` 与 Markdown 格式的 `WebFetch`：** 按顺序依次调用服务商原生搜索、Brave 或 Tavily 密钥、官方 API（Stack Exchange、npm、PyPI、crates.io、GitHub、Hacker News、Wikipedia）、SearXNG 以及无需密钥的 DuckDuckGo，并在单次调用 38,000 字符的上限内以 Markdown 形式读取公开页面（[docs/ENGINES.md](../ENGINES.md)）。
- **计算机操作、Whisper 语音、Saturn、视频与编辑器桥接：** 通过 `Computer` 控制桌面（[docs/COMPUTER-USE.md](../COMPUTER-USE.md)）、通过 `/voice` 进行设备端 Whisper 听写（[docs/VOICE.md](../VOICE.md)）、通过 `/schedule` 安排周期性或一次性任务（[docs/SATURN.md](../SATURN.md)）、MiniMax 视频生成（[docs/VIDEO.md](../VIDEO.md)），以及面向 VS Code（`mercury acp`）、[Unity](../UNITY-BRIDGE.md)、[Blender](../BLENDER-BRIDGE.md)、[Godot](../VULCAN-GODOT-TOOLS.md) 和 [Aseprite](../ASEPRITE-BRIDGE.md) 的桥接。

[docs/README.md](../README.md) 列出了全部文档（[docs/TRUST.md](../TRUST.md)、[docs/KIT.md](../KIT.md)、[docs/EXTENSIONS.md](../EXTENSIONS.md)、[docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md)、[docs/APOLLO-MODE.md](../APOLLO-MODE.md)、[docs/DURABILITY.md](../DURABILITY.md)、[docs/COMPATIBILITY.md](../COMPATIBILITY.md)）。

## 斜杠命令

`/help` 显示可用的交互式命令，`/palette` 用于搜索这些命令（设置 `MERCURY_SAMPLES=1` 后，会在 `current work` 下提供 `/samples`）：

| 类别 | 命令 |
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

| 命令 | 作用 |
| --- | --- |
| `/imagesetup` | 设置本地图像和视频模型。 |
| `/llmhost` | 选择要从 Runpod、Vast.ai、Lambda、Hugging Face Inference Endpoints、Hyperstack、Verda 或 DigitalOcean 租用的模型；或在自己的电脑上运行；或连接已有的服务器。 |
| `/cloud` | 在你租用或自有的 Linux 机器上运行本项目的 CI 或 Mercury 智能体，并取回结果。模型密钥和登录信息留在这台电脑上。 |
| `/restart` | 将当前对话切换到已安装的 Mercury 构建版本（会停止正在运行的监视任务和后台 shell）。 |
| `/mcp` | 查看服务器、登录，以及查看每个服务器的工具与参数；也可重新连接，或为当前对话开启/关闭某个服务器。 |

## 作者

由 **Waleed Al Qusous**（[@dubsthedev](https://x.com/dubsthedev)）开发。[GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## 报告问题

如需快速报告（操作系统、你做了什么、哪里出了问题，无需附带健康诊断信息），请使用[测试反馈表单](https://mercury-cli.ai/report)或在 Mercury 中运行 `/bug --short <what you tried>`。运行 `/bug <what happened>` 可通过已登录的 GitHub CLI（`gh`）预览并提交完整报告；也可以直接新建 issue，附上 `--version` 输出、操作系统、终端、复现步骤，以及 `mercury health --json`（源码构建使用 `node dist/mercury.mjs health --json`）。如涉及安全问题，请通过仓库的 Security 标签页私下报告（[SECURITY.md](../../SECURITY.md)）。关于拉取请求和检查项，请查看 [CONTRIBUTING.md](../../CONTRIBUTING.md)。

## 许可证

Mercury CLI 依据 Apache License 2.0（`Apache-2.0`）授权，详见 [LICENSE.md](../../LICENSE.md)。TypeScript 和 Python SDK 同样依据该许可证授权（[sdk/LICENSE](../../sdk/LICENSE) 与 [sdk-py/LICENSE](../../sdk-py/LICENSE)）。

[商标政策](../../TRADEMARKS.md)规范 Mercury 名称与标识的使用。
随附的第三方许可证列在 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) 中。
