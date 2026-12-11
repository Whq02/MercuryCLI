<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Терминальная среда для ИИ-агентов разработки в ваших собственных git-репозиториях (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="сайт mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="версия npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="статус релизного workflow" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="лицензия Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="звёзды GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Агент читает и редактирует файлы, выполняет shell-команды, пошагово проходит тесты, работает с отладчиками и проверяет результаты. Вы выбираете провайдера моделей, саму модель и то, что агенту разрешено делать. Новой сессии сообщается, как завершилась предыдущая и о чём её просили в последний раз, и она читает ваши закреплённые правила; `/handoff` завершает сессию заметкой для следующей и запускает её.

![Структурный поиск, который нашёл 3 вызова console.log по структуре в 3 файлах, и структурное редактирование, которое переписало их на logger.debug в пробном режиме, а затем применило изменение](../media/syntax-search-edit-clean.gif)

Mercury распространяется с открытым исходным кодом по лицензии Apache License 2.0. Под той же лицензией выходят и SDK в [sdk/](../../sdk/) и [sdk-py/](../../sdk-py/).

## Установка

Архивы релизов для Mac на Apple silicon и Intel, Linux x64 и arm64, а также Windows x64 и arm64 поставляются вместе с Node и ripgrep (единственное, что нужно установить отдельно, — это `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Чтобы запустить архив для Windows без установки, распакуйте его и выполните `mercury\mercury.exe` в PowerShell или Командной строке. В архиве также есть `mercury.cmd` и `mercury.ps1`.

Адреса установки ведут приблизительный подсчёт запросов скриптов по источникам и дням UTC (завершённые установки не учитываются). Счётчик не сохраняет IP-адреса, строки user-agent и cookie. Откройте новый терминал (или выполните строку `export PATH=…` из вывода shell-установщика) и проверьте `mercury --version`. Запустите `mercury` в репозитории. Подробнее о `mercury update`, проверке релизов, требованиях и сборке из исходников читайте в [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) и [AGENTS.md](../../AGENTS.md).

## Что внутри

- **Провайдеры моделей, `/llmhost` и `/localsetup`:** держите всех провайдеров подключёнными одновременно: 24 семейства провайдеров (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), хосты с API-ключом и способы входа из [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) или собственные локальные и развёрнутые на сервере веса, и переключайте модели прямо в чате; новые сессии по умолчанию используют последнего подключённого провайдера. Хосты, принимающие по одному API-ключу, отображаются в `/model` как `compat/<id>/<model>`, как только их ключ задан в `/logins` или через соответствующую переменную окружения. Арендуйте или разворачивайте веса через `/llmhost` и `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), подключайте Ollama, LM Studio, vLLM или llama.cpp через `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), а подробности о способах входа и маршрутизации см. в [docs/ENGINES.md](../ENGINES.md).
- **Повседневный рабочий цикл, Session Manager и crewmates:** интерактивный запуск открывает главный экран (New Session, Continue Last Session после появления истории сессий, Logins/Keys, Session Manager, Boot Menu, содержащий MCPs & Skills и Agents для следующей сессии, и Profiles; внутри чата используйте `/health`, `/schedule` и `/sessions`); запускайте параллельные сессии в `/concourse` и делегируйте задачи crewmates от разных провайдеров (`Crewmate`) в изолированных рабочих копиях `git worktree` с временными блокировками (lease) файлов проекта ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI и JSON-RPC-раннер:** запускайте разовые промпты командой `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`) или ведите многошаговые сессии через stdio с помощью `mercury runner` и SDK для TypeScript и Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Гибридная RAG-память проекта Mneme:** семантические эмбеддинги BGE на 118 МБ, работающие на устройстве (`bge-base-en-v1.5`, входят в каждый архив релиза, собраны под его платформу), объединённые с ранжированием слов по BM25, отслеживанием цитирований, правилами, закреплёнными дословно, проверками противоречий, заметками о передаче контекста между сессиями и графом в браузере `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST для 57 языков, отладчик DAP и ячейки `Eval`:** правки нескольких файлов с якорями ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), навигация LSP и рефакторинги с предпросмотром ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), поиск и переписывание через tree-sitter для 57 языков ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), пошаговая отладка по Debug Adapter Protocol для падающих тестов на Python, JS/TS, Go и Rust ([docs/DEBUGGER.md](../DEBUGGER.md)), а также сохраняющие состояние ячейки кода на Python и JavaScript с примерами в браузере ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` без ключей и `WebFetch` в markdown:** проходит каскадом через собственный поиск провайдера, ключи Brave или Tavily, официальные API (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG и DuckDuckGo без ключа, а также читает публичные страницы как markdown в пределах лимита 38 000 символов на вызов ([docs/ENGINES.md](../ENGINES.md)).
- **Управление компьютером, голосовой ввод Whisper, Saturn, видео и мосты к редакторам:** управление рабочим столом через `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), диктовка Whisper на устройстве через `/voice` ([docs/VOICE.md](../VOICE.md)), повторяющиеся или разовые задачи по расписанию через `/schedule` ([docs/SATURN.md](../SATURN.md)), генерация видео MiniMax ([docs/VIDEO.md](../VIDEO.md)), а также мосты для VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) и [Aseprite](../ASEPRITE-BRIDGE.md).

В [docs/README.md](../README.md) перечислены все документы ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Слеш-команды

`/help` показывает доступные интерактивные команды, а `/palette` выполняет поиск по ним (`MERCURY_SAMPLES=1` добавляет `/samples` в раздел `current work`):

| Раздел | Команды |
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

| Команда | Что делает |
| --- | --- |
| `/imagesetup` | Настроить локальные модели для изображений и видео. |
| `/llmhost` | Выбрать модель для аренды на Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda или DigitalOcean. Или запустить её на своём компьютере. Или подключить существующий сервер. |
| `/cloud` | Запустить CI этого проекта или агента Mercury на арендованной или собственной Linux-машине и получить результат обратно. Ключи моделей и данные входа остаются на этом компьютере. |
| `/restart` | Переключить этот чат на установленную сборку Mercury (останавливает активные процессы отслеживания (watch) и фоновые shell-процессы). |
| `/mcp` | Проверить серверы, авторизоваться, посмотреть инструменты и параметры каждого сервера. Переподключиться либо включить или отключить сервер для этого чата. |

## Автор

Разработал **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Сообщение о проблеме

Для короткого отчёта (ОС, что вы делали, что сломалось, без дампа состояния) используйте [форму для тестировщиков](https://mercury-cli.ai/report) или `/bug --short <what you tried>` в Mercury. Выполните `/bug <what happened>`, чтобы просмотреть и отправить полный отчёт через авторизованный GitHub CLI (`gh`), или откройте issue, указав вывод `--version`, ОС, терминал, шаги и `mercury health --json` (`node dist/mercury.mjs health --json` для сборки из исходников). О проблемах безопасности сообщайте приватно через вкладку Security репозитория ([SECURITY.md](../../SECURITY.md)). О пул-реквестах и проверках читайте в [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Лицензия

Mercury CLI распространяется по лицензии Apache License 2.0 (`Apache-2.0`). См. [LICENSE.md](../../LICENSE.md). TypeScript- и Python-SDK распространяются по той же лицензии ([sdk/LICENSE](../../sdk/LICENSE) и [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Использование названия и товарных знаков Mercury регулируется [политикой товарных знаков](../../TRADEMARKS.md).
Включённые в поставку лицензии сторонних компонентов перечислены в
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
