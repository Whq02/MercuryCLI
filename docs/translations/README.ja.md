<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  自分の git リポジトリで AI コーディングエージェントを動かすための、ターミナルネイティブな環境（macOS、Linux、Windows）。
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="ウェブサイト mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm バージョン" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="リリースワークフローの状態" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="ライセンス Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub スター数" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

エージェントはファイルを読み書きし、シェルコマンドを実行し、テストやデバッガーをステップ実行して結果を確認します。モデルプロバイダー、モデル、そしてエージェントに許可する操作は自分で選べます。新しいセッションには、前のセッションがどう終わったかと最後に何を依頼されたかが伝えられ、ピン留めルールも読み込まれます。`/handoff` は次のセッションへのメモを残してセッションを終了し、次のセッションを開始します。

![構造検索が 3 つのファイルから 3 件の console.log 呼び出しを構文の形で検出し、構造編集がドライランで logger.debug に書き換えてから変更を適用する様子](../media/syntax-search-edit-clean.gif)

Mercury は Apache License 2.0 のもとでオープンソースとして公開されています。[sdk/](../../sdk/) と [sdk-py/](../../sdk-py/) の SDK も同様です。

## インストール

Apple silicon および Intel Mac、Linux の x64 および arm64、Windows の x64 および arm64 向けリリースアーカイブには Node と ripgrep が同梱されています（別途必要なのは `git` だけです）：

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Windows アーカイブをインストールせずに実行するには、展開して PowerShell またはコマンドプロンプトから `mercury\mercury.exe` を実行します。アーカイブには `mercury.cmd` と `mercury.ps1` も含まれています。

インストール用の URL では、取得元と UTC の日付ごとにスクリプトへのリクエスト件数をおおよそ記録します（完了したインストール数は記録しません）。カウンターには IP アドレス、User-Agent 文字列、Cookie は一切保存されません。新しいターミナルを開き（またはシェルインストーラーが出力した `export PATH=…` の行を実行し）、`mercury --version` で確認してください。リポジトリ内で `mercury` を実行します。`mercury update`、リリースの検証、動作要件、ソースからのビルドについては、[docs/INSTALL.md](../INSTALL.md)、[docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md)、[AGENTS.md](../../AGENTS.md) を参照してください。

## 機能一覧

- **モデルプロバイダー、`/llmhost`、`/localsetup`：** すべてのプロバイダーに同時にサインインした状態を維持できます。対象は 24 のプロバイダーファミリー（OpenAI、Anthropic、Google、DeepSeek、Moonshot、Z.AI、OpenRouter、Hugging Face、xAI、Meta、Mistral、Nous Portal、OpenCode Zen、Qwen、MiniMax、Together AI、Cohere、Groq、Cerebras、Fireworks AI、Melious AI、OrcaRouter、Devin、Amazon Bedrock）、[docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) に記載のキーホストとサインイン、あるいは独自のローカル／ホスト済みモデルウェイトで、チャットの途中でモデルを切り替えられます。新しいセッションでは、直近で接続したプロバイダーが既定になります。単一の API キーを使うホストは、`/logins` または対応する環境変数でキーを設定すると、`/model` に `compat/<id>/<model>` として表示されます。`/llmhost` と `mercury host`（[docs/LLM-HOST.md](../LLM-HOST.md)）でモデルウェイトをレンタルまたはホストし、`/localsetup`（[docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)）で Ollama、LM Studio、vLLM、llama.cpp に接続します。サインインとルーティングについては [docs/ENGINES.md](../ENGINES.md) を参照してください。
- **日常の作業の流れ、Session Manager、crewmate：** 対話モードで起動するとホーム画面が開きます（New Session、セッション履歴ができた後の Continue Last Session、Logins/Keys、Session Manager、次のセッション用の MCPs & Skills と Agents を収める Boot Menu、Profiles。チャット内では `/health`、`/schedule`、`/sessions` を使います）。`/concourse` で複数セッションを並列実行し、分離された `git worktree` のチェックアウトとプロジェクトファイルのリースを使って、プロバイダーをまたぐ crewmate（`Crewmate`）に作業を委任できます（[docs/SESSIONS.md](../SESSIONS.md)、[docs/CREW.md](../CREW.md)）。
- **ヘッドレス CLI と JSON-RPC ランナー：** `mercury run "<prompt>"`（`--format text|json|rows`、`--input rows`、`--partial`）で単発のプロンプトを実行するか、`mercury runner` と TypeScript／Python SDK を使って stdio 経由で複数ターンのセッションをホストします（[docs/AUTOMATION.md](../AUTOMATION.md)、[sdk/](../../sdk/)、[sdk-py/](../../sdk-py/)）。
- **Mneme ハイブリッド RAG プロジェクトメモリ：** デバイス上で動作する 118 MB の BGE セマンティック埋め込み（`bge-base-en-v1.5`、すべてのリリースアーカイブに同梱、各プラットフォーム向けにビルド済み）に、BM25 単語ランキング、引用の追跡、原文のままのピン留めルール、矛盾チェック、セッションの引き継ぎメモ、`/memory page` のブラウザーグラフを組み合わせています（[docs/MNEME.md](../MNEME.md)、[docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)）。
- **LSP、57 言語対応 AST、DAP デバッガー、`Eval` セル：** アンカー付きの複数ファイル編集（[docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)）、LSP によるコード移動とプレビュー付きリファクタリング（[docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)）、57 言語対応の tree-sitter による検索と書き換え（[docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)）、失敗した Python、JS/TS、Go、Rust テストの Debug Adapter Protocol によるステップ実行（[docs/DEBUGGER.md](../DEBUGGER.md)）、そしてブラウザーサンプル付きの、状態を保持する Python・JavaScript コードセル（[docs/EVAL.md](../EVAL.md)、[docs/SAMPLES.md](../SAMPLES.md)）を備えています。
- **キー不要の `WebSearch` と Markdown 形式の `WebFetch`：** プロバイダー提供のネイティブ検索、Brave または Tavily のキー、公式 API（Stack Exchange、npm、PyPI、crates.io、GitHub、Hacker News、Wikipedia）、SearXNG、キー不要の DuckDuckGo を順にたどり、1 回の呼び出しあたり 38,000 文字の上限内で公開ページを Markdown として読み込みます（[docs/ENGINES.md](../ENGINES.md)）。
- **コンピューター操作、Whisper 音声入力、Saturn、動画、エディターブリッジ：** `Computer` によるデスクトップ操作（[docs/COMPUTER-USE.md](../COMPUTER-USE.md)）、`/voice` によるデバイス上での Whisper 音声入力（[docs/VOICE.md](../VOICE.md)）、`/schedule` による定期または単発のスケジュール実行（[docs/SATURN.md](../SATURN.md)）、MiniMax による動画生成（[docs/VIDEO.md](../VIDEO.md)）、そして VS Code（`mercury acp`）、[Unity](../UNITY-BRIDGE.md)、[Blender](../BLENDER-BRIDGE.md)、[Godot](../VULCAN-GODOT-TOOLS.md)、[Aseprite](../ASEPRITE-BRIDGE.md) 向けのブリッジを備えています。

すべてのドキュメントは [docs/README.md](../README.md) に一覧があります（[docs/TRUST.md](../TRUST.md)、[docs/KIT.md](../KIT.md)、[docs/EXTENSIONS.md](../EXTENSIONS.md)、[docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md)、[docs/APOLLO-MODE.md](../APOLLO-MODE.md)、[docs/DURABILITY.md](../DURABILITY.md)、[docs/COMPATIBILITY.md](../COMPATIBILITY.md)）。

## スラッシュコマンド

`/help` で使える対話型コマンドを確認でき、`/palette` で検索できます（`MERCURY_SAMPLES=1` を設定すると、`current work` の下に `/samples` が追加されます）：

| 分類 | コマンド |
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

| コマンド | 機能 |
| --- | --- |
| `/imagesetup` | ローカルの画像・動画モデルを設定します。 |
| `/llmhost` | Runpod、Vast.ai、Lambda、Hugging Face Inference Endpoints、Hyperstack、Verda、DigitalOcean からレンタルするモデルを選びます。あるいは自分のコンピューターで実行するか、既存のサーバーに接続します。 |
| `/cloud` | レンタルまたは所有する Linux マシン上でこのプロジェクトの CI または Mercury エージェントを実行し、結果を受け取ります。モデルのキーとサインイン情報はこのコンピューターにとどまります。 |
| `/restart` | 現在のチャットをインストール済みの Mercury ビルドに切り替えます（実行中の監視プロセスやバックグラウンドシェルは停止します）。 |
| `/mcp` | サーバーを確認し、サインインして、各サーバーのツールとパラメーターを参照します。再接続や、このチャットでのサーバーのオン／オフも行えます。 |

## 作者

**Waleed Al Qusous**（[@dubsthedev](https://x.com/dubsthedev)）が開発しています。[GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## 問題の報告

手早く報告する場合（OS、行った操作、発生した不具合のみでヘルスチェックのダンプ不要）は、[テスター用フォーム](https://mercury-cli.ai/report)を使うか、Mercury 内で `/bug --short <what you tried>` を実行してください。詳細な報告は、`/bug <what happened>` を実行してプレビューのうえサインイン済みの GitHub CLI（`gh`）から送信するか、`--version` の出力、OS、ターミナル、手順、および `mercury health --json`（ソースビルドの場合は `node dist/mercury.mjs health --json`）を添えて issue を作成してください。セキュリティに関する問題は、リポジトリの Security タブから非公開で報告してください（[SECURITY.md](../../SECURITY.md)）。プルリクエストやチェックについては [CONTRIBUTING.md](../../CONTRIBUTING.md) を確認してください。

## ライセンス

Mercury CLI は Apache License 2.0（`Apache-2.0`）のもとでライセンスされています。[LICENSE.md](../../LICENSE.md) を参照してください。TypeScript と Python の SDK も同じライセンスのもとで提供されています（[sdk/LICENSE](../../sdk/LICENSE) および [sdk-py/LICENSE](../../sdk-py/LICENSE)）。

Mercury の名称および商標の使用には[商標ポリシー](../../TRADEMARKS.md)が適用されます。
同梱されているサードパーティのライセンスは [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) に記載されています。
