<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  내 git 저장소에서 AI 코딩 에이전트를 실행하는 터미널 네이티브 환경(macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="웹사이트 mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm 버전" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="릴리스 워크플로 상태" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="라이선스 Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub 스타" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

에이전트는 파일을 읽고 수정하며, 셸 명령을 실행하고, 테스트와 디버거를 단계별로 실행해 결과를 확인합니다. 모델 제공자, 모델, 그리고 에이전트에게 허용할 작업 범위는 사용자가 선택합니다. 새 세션은 이전 세션이 어떻게 끝났는지와 마지막으로 무엇을 요청받았는지를 전달받고, 사용자의 고정 규칙을 읽습니다. `/handoff`는 다음 세션을 위한 노트를 남기며 세션을 끝내고 다음 세션을 시작합니다.

![구조 검색이 3개 파일에서 구문 형태를 기준으로 console.log 호출 3건을 찾고, 구조 편집이 드라이런에서 logger.debug로 다시 쓴 뒤 실제 변경을 적용하는 모습](../media/syntax-search-edit-clean.gif)

Mercury는 Apache License 2.0에 따른 오픈 소스입니다. [sdk/](../../sdk/)와 [sdk-py/](../../sdk-py/)의 SDK도 마찬가지입니다.

## 설치

Apple silicon 및 Intel Mac, Linux x64 및 arm64, Windows x64 및 arm64용 릴리스 아카이브에는 Node와 ripgrep이 포함되어 있습니다(따로 필요한 것은 `git`뿐입니다):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Windows 아카이브를 설치하지 않고 실행하려면 압축을 푼 뒤 PowerShell이나 명령 프롬프트에서 `mercury\mercury.exe`를 실행합니다. 아카이브에는 `mercury.cmd`와 `mercury.ps1`도 들어 있습니다.

설치 URL은 출처별, UTC 날짜별로 스크립트 요청 횟수를 대략적으로 집계합니다(완료된 설치 수는 집계하지 않습니다). 카운터는 IP 주소, user-agent 문자열, 쿠키를 저장하지 않습니다. 새 터미널을 연 뒤(또는 셸 설치 프로그램이 출력한 `export PATH=…` 줄을 실행한 뒤) `mercury --version`으로 확인합니다. 저장소에서 `mercury`를 실행합니다. `mercury update`, 릴리스 검증, 요구 사항, 소스에서 빌드하는 방법은 [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md), [AGENTS.md](../../AGENTS.md)를 참조합니다.

## 내부 구성

- **모델 제공자, `/llmhost`와 `/localsetup`:** 모든 제공자에 동시에 로그인해 둘 수 있습니다. 24개 제공자 계열(OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts)에 나열된 키 호스트와 로그인, 또는 직접 보유한 로컬·호스팅 모델 가중치를 사용할 수 있으며 채팅 도중에도 모델을 바꿀 수 있습니다. 새 세션은 기본으로 가장 최근에 연결한 제공자를 사용합니다. 각각 단일 API 키를 사용하는 호스트는 `/logins`나 해당 환경 변수로 키를 설정하면 `/model`에 `compat/<id>/<model>`로 표시됩니다. `/llmhost`와 `mercury host`([docs/LLM-HOST.md](../LLM-HOST.md))로 모델 가중치를 임대하거나 호스팅하고, `/localsetup`([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md))으로 Ollama, LM Studio, vLLM, llama.cpp를 연결합니다. 로그인과 라우팅은 [docs/ENGINES.md](../ENGINES.md)를 참조합니다.
- **일상 작업 흐름, Session Manager, crewmate:** 대화형으로 실행하면 홈 화면이 열립니다(New Session, 세션 기록이 생긴 뒤 나타나는 Continue Last Session, Logins/Keys, Session Manager, 다음 세션용 MCPs & Skills와 Agents를 담은 Boot Menu, Profiles. 채팅 안에서는 `/health`, `/schedule`, `/sessions`를 사용합니다). `/concourse`에서 여러 세션을 병렬로 실행하고, 격리된 `git worktree` 체크아웃과 프로젝트 파일 리스를 사용해 서로 다른 제공자의 crewmate(`Crewmate`)에게 작업을 위임합니다([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **헤드리스 CLI와 JSON-RPC 러너:** `mercury run "<prompt>"`(`--format text|json|rows`, `--input rows`, `--partial`)로 단발성 프롬프트를 실행하거나, `mercury runner` 및 TypeScript·Python SDK로 stdio를 통해 멀티 턴 세션을 호스팅합니다([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme 하이브리드 RAG 프로젝트 메모리:** 기기 내에서 실행되는 118 MB BGE 시맨틱 임베딩(`bge-base-en-v1.5`, 모든 릴리스 아카이브에 각 플랫폼용으로 빌드되어 함께 번들됨)을 BM25 단어 순위, 인용 추적, 원문 그대로의 고정 규칙, 모순 검사, 세션 인계 노트, `/memory page` 브라우저 그래프와 결합합니다([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, 57개 언어 AST, DAP 디버거, `Eval` 셀:** 앵커 기반 다중 파일 편집([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP 탐색 및 미리보기로 확인하는 리팩터링([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), 57개 언어 tree-sitter 검색과 재작성([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), 실패한 Python, JS/TS, Go, Rust 테스트를 위한 Debug Adapter Protocol 단계별 실행([docs/DEBUGGER.md](../DEBUGGER.md)), 그리고 브라우저 샘플을 갖춘 상태가 유지되는 Python·JavaScript 코드 셀([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md))을 제공합니다.
- **키 없이 사용하는 `WebSearch`와 마크다운 `WebFetch`:** 제공자 기본 검색, Brave 또는 Tavily 키, 공식 API(Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG, 키가 필요 없는 DuckDuckGo 순서로 검색하고, 호출당 38,000자 한도 안에서 공개 페이지를 마크다운으로 읽습니다([docs/ENGINES.md](../ENGINES.md)).
- **컴퓨터 제어, Whisper 음성, Saturn, 동영상, 에디터 브리지:** `Computer`를 통한 데스크톱 제어([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), `/voice`를 통한 기기 내 Whisper 받아쓰기([docs/VOICE.md](../VOICE.md)), `/schedule`을 통한 반복 또는 일회성 예약([docs/SATURN.md](../SATURN.md)), MiniMax 동영상 생성([docs/VIDEO.md](../VIDEO.md)), 그리고 VS Code(`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md), [Aseprite](../ASEPRITE-BRIDGE.md)용 브리지를 제공합니다.

모든 문서 목록은 [docs/README.md](../README.md)에 있습니다([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## 슬래시 명령

`/help`는 사용할 수 있는 대화형 명령을 보여 주며, `/palette`로 이를 검색할 수 있습니다(`MERCURY_SAMPLES=1`을 설정하면 `current work` 아래에 `/samples`가 추가됩니다):

| 영역 | 명령 |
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

| 명령 | 기능 |
| --- | --- |
| `/imagesetup` | 로컬 이미지 및 동영상 모델을 설정합니다. |
| `/llmhost` | Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda 또는 DigitalOcean에서 임대할 모델을 고릅니다. 또는 사용자의 컴퓨터에서 실행하거나 기존 서버를 연결합니다. |
| `/cloud` | 임대하거나 직접 보유한 Linux 머신에서 이 프로젝트의 CI나 Mercury 에이전트를 실행하고 결과를 받아옵니다. 모델 키와 로그인 정보는 이 컴퓨터에 남습니다. |
| `/restart` | 이 채팅을 설치된 Mercury 빌드로 전환합니다(실행 중인 watch와 백그라운드 셸은 중지됩니다). |
| `/mcp` | 서버를 점검하고 로그인하며 각 서버의 도구와 매개변수를 확인합니다. 다시 연결하거나 이 채팅에서 서버를 켜고 끕니다. |

## 제작자

**Waleed Al Qusous**([@dubsthedev](https://x.com/dubsthedev))가 개발했습니다. [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## 문제 보고하기

간단한 보고(OS, 수행한 작업, 문제가 발생한 부분만 포함하며 헬스 덤프 불필요)는 [테스터 양식](https://mercury-cli.ai/report)이나 Mercury 안의 `/bug --short <what you tried>`를 사용합니다. 로그인된 GitHub CLI(`gh`)로 전체 보고서를 미리 보고 제출하려면 `/bug <what happened>`를 실행합니다. 또는 `--version` 출력, OS, 터미널, 재현 단계, `mercury health --json`(소스 빌드는 `node dist/mercury.mjs health --json`)을 첨부해 이슈를 열 수도 있습니다. 보안 문제는 저장소의 Security 탭을 통해 비공개로 보고해 주세요([SECURITY.md](../../SECURITY.md)). 풀 리퀘스트와 검사 절차는 [CONTRIBUTING.md](../../CONTRIBUTING.md)를 확인합니다.

## 라이선스

Mercury CLI는 Apache License 2.0(`Apache-2.0`)에 따라 라이선스가 부여됩니다. [LICENSE.md](../../LICENSE.md)를 참조합니다. TypeScript 및 Python SDK에도 같은 라이선스가 적용됩니다([sdk/LICENSE](../../sdk/LICENSE) 및 [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Mercury 이름과 표장의 사용에는 [상표 정책](../../TRADEMARKS.md)이 적용됩니다.
번들로 포함된 제3자 라이선스는 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)에 나열되어 있습니다.
