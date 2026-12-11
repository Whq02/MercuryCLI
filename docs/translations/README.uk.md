<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Термінальне середовище для ШІ-агентів розробки у ваших власних git-репозиторіях (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="сайт mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="версія npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="статус релізного workflow" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="ліцензія Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="зірки GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Агент читає і редагує файли, виконує shell-команди, покроково проходить тести, працює з налагоджувачами й перевіряє результати. Ви обираєте провайдера моделей, саму модель і те, що агенту дозволено робити. Новій сесії повідомляється, як завершилася попередня і про що її просили востаннє, і вона читає ваші закріплені правила; `/handoff` завершує сесію нотаткою для наступної й запускає її.

![Структурний пошук, який знайшов 3 виклики console.log за структурою у 3 файлах, і структурне редагування, яке переписало їх на logger.debug у пробному режимі, а потім застосувало зміну](../media/syntax-search-edit-clean.gif)

Mercury має відкритий код за ліцензією Apache License 2.0. За тією самою ліцензією поширюються й SDK у [sdk/](../../sdk/) та [sdk-py/](../../sdk-py/).

## Встановлення

Архіви релізів для Mac на Apple silicon та Intel, Linux x64 і arm64, а також Windows x64 і arm64 постачаються з Node і ripgrep (єдине, що потрібно встановити окремо, — це `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Щоб запустити архів для Windows без встановлення, розпакуйте його та виконайте `mercury\mercury.exe` у PowerShell або Командному рядку. В архіві також є `mercury.cmd` і `mercury.ps1`.

Адреси встановлення ведуть приблизний підрахунок запитів скриптів за джерелами та днями UTC (завершені встановлення не враховуються). Лічильник не зберігає IP-адрес, рядків user-agent чи cookie. Відкрийте новий термінал (або виконайте рядок `export PATH=…` із виводу shell-інсталятора) і перевірте `mercury --version`. Запустіть `mercury` у репозиторії. Докладніше про `mercury update`, перевірку релізу, вимоги та збирання з початкового коду читайте в [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) і [AGENTS.md](../../AGENTS.md).

## Що всередині

- **Провайдери моделей, `/llmhost` і `/localsetup`:** тримайте всіх провайдерів підключеними одночасно: 24 сімейства провайдерів (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), хости з API-ключем і способи входу з [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) або власні локальні чи розгорнуті на сервері ваги, і перемикайте моделі прямо в чаті; нові сесії типово використовують останнього підключеного провайдера. Хости, які приймають по одному API-ключу, відображаються в `/model` як `compat/<id>/<model>`, щойно їхній ключ задано в `/logins` або через відповідну змінну середовища. Орендуйте або розгортайте ваги через `/llmhost` і `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), підключайте Ollama, LM Studio, vLLM або llama.cpp через `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), а про способи входу й маршрутизацію див. [docs/ENGINES.md](../ENGINES.md).
- **Повсякденний робочий цикл, Session Manager і crewmates:** інтерактивний запуск відкриває головний екран (New Session, Continue Last Session після появи історії сесій, Logins/Keys, Session Manager, Boot Menu, який містить MCPs & Skills і Agents для наступної сесії, та Profiles; усередині чату використовуйте `/health`, `/schedule` і `/sessions`); запускайте паралельні сесії в `/concourse` і доручайте роботу crewmates від різних провайдерів (`Crewmate`) в ізольованих робочих копіях `git worktree` із тимчасовим блокуванням (lease) файлів проєкту ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI та JSON-RPC-раннер:** запускайте разові промпти командою `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`) або ведіть багатокрокові сесії через stdio за допомогою `mercury runner` та SDK для TypeScript і Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Гібридна RAG-пам’ять проєкту Mneme:** семантичні ембединги BGE на 118 МБ, що працюють на пристрої (`bge-base-en-v1.5`, входять до кожного архіву релізу, зібрані під його платформу), поєднані з ранжуванням слів за BM25, відстеженням цитувань, правилами, закріпленими дослівно, перевірками суперечностей, нотатками передачі контексту між сесіями та графом у браузері `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST для 57 мов, налагоджувач DAP і комірки `Eval`:** правки кількох файлів із якорями ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), навігація LSP та рефакторинги з попереднім переглядом ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), пошук і переписування через tree-sitter для 57 мов ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), покрокове налагодження за Debug Adapter Protocol для невдалих тестів на Python, JS/TS, Go і Rust ([docs/DEBUGGER.md](../DEBUGGER.md)), а також комірки коду на Python і JavaScript зі збереженням стану та прикладами в браузері ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` без ключів і `WebFetch` у markdown:** проходить каскадом через нативний пошук провайдера, ключі Brave або Tavily, офіційні API (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG та DuckDuckGo без ключа, і читає публічні сторінки як markdown у межах ліміту 38 000 символів на виклик ([docs/ENGINES.md](../ENGINES.md)).
- **Керування комп’ютером, голосове введення Whisper, Saturn, відео та мости до редакторів:** керування робочим столом через `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), диктування Whisper на пристрої через `/voice` ([docs/VOICE.md](../VOICE.md)), повторювані або разові завдання за розкладом через `/schedule` ([docs/SATURN.md](../SATURN.md)), генерація відео MiniMax ([docs/VIDEO.md](../VIDEO.md)), а також мости для VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) та [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) містить перелік усіх документів ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Слеш-команди

`/help` показує доступні інтерактивні команди, а `/palette` шукає серед них (`MERCURY_SAMPLES=1` додає `/samples` у розділ `current work`):

| Розділ | Команди |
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

| Команда | Що робить |
| --- | --- |
| `/imagesetup` | Налаштувати локальні моделі для зображень і відео. |
| `/llmhost` | Обрати модель для оренди на Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda або DigitalOcean. Або запустити її на власному комп’ютері. Або підключити наявний сервер. |
| `/cloud` | Запустити CI цього проєкту або агента Mercury на орендованій чи власній Linux-машині й отримати результат назад. Ключі моделей і дані входу залишаються на цьому комп’ютері. |
| `/restart` | Перемкнути цей чат на встановлену збірку Mercury (зупиняє активні процеси відстеження (watch) та фонові shell-процеси). |
| `/mcp` | Переглянути сервери, авторизуватися, побачити інструменти та параметри кожного сервера. Перепідключитися або ввімкнути чи вимкнути сервер для цього чату. |

## Автор

Розробив **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Повідомлення про проблему

Для короткого звіту (ОС, що ви робили, що зламалося, без дампу стану) скористайтеся [формою для тестувальників](https://mercury-cli.ai/report) або `/bug --short <what you tried>` у Mercury. Виконайте `/bug <what happened>`, щоб переглянути й надіслати повний звіт через авторизований GitHub CLI (`gh`) або відкрийте issue, вказавши вивід `--version`, ОС, термінал, кроки та `mercury health --json` (`node dist/mercury.mjs health --json` для збірки з початкового коду). Про проблеми безпеки повідомляйте приватно через вкладку Security репозиторію ([SECURITY.md](../../SECURITY.md)). Щодо pull request-ів і перевірок див. [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Ліцензія

Mercury CLI поширюється за ліцензією Apache License 2.0 (`Apache-2.0`). Див. [LICENSE.md](../../LICENSE.md). TypeScript- та Python-SDK поширюються за тією самою ліцензією ([sdk/LICENSE](../../sdk/LICENSE) та [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Використання назви й торговельних марок Mercury регулюється [політикою торговельних марок](../../TRADEMARKS.md).
Включені сторонні ліцензії перелічено в
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
