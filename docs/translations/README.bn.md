<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  আপনার নিজের git রিপোজিটরিতে AI কোডিং এজেন্ট চালানোর টার্মিনাল-নেটিভ পরিবেশ (macOS, Linux, Windows)।
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="ওয়েবসাইট mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm সংস্করণ" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="রিলিজ ওয়ার্কফ্লো অবস্থা" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="লাইসেন্স Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub স্টার" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

এজেন্ট ফাইল পড়ে ও সম্পাদনা করে, shell কমান্ড চালায়, টেস্ট ও ডিবাগারে ধাপে ধাপে এগোয় এবং ফলাফল যাচাই করে। মডেল প্রোভাইডার, মডেল এবং এজেন্ট কী করতে পারবে, তা আপনি বেছে নেন। নতুন সেশনকে জানানো হয় আগের সেশন কীভাবে শেষ হয়েছিল এবং তাকে শেষবার কী করতে বলা হয়েছিল, আর সে আপনার পিন করা নিয়মগুলো পড়ে নেয়; `/handoff` পরের সেশনের জন্য একটি নোট রেখে সেশন শেষ করে এবং পরের সেশনটি শুরু করে।

![কাঠামোগত সার্চ 3টি ফাইলে গঠন দেখে 3টি console.log কল খুঁজে বের করেছে, এবং কাঠামোগত সম্পাদনা প্রথমে ড্রাই রানে সেগুলোকে logger.debug-এ রূপান্তর করে দেখেছে এবং পরে পরিবর্তনটি প্রয়োগ করেছে](../media/syntax-search-edit-clean.gif)

Mercury Apache License 2.0-এর অধীনে ওপেন সোর্স। [sdk/](../../sdk/) ও [sdk-py/](../../sdk-py/)-এর SDK গুলোও তা-ই।

## ইনস্টল

Apple silicon ও Intel Mac, Linux x64 ও arm64, এবং Windows x64 ও arm64-এর রিলিজ আর্কাইভে Node ও ripgrep অন্তর্ভুক্ত থাকে (আলাদা করে শুধু `git` লাগে):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

ইনস্টল না করে Windows আর্কাইভ চালাতে চাইলে সেটি extract করে PowerShell বা Command Prompt থেকে `mercury\mercury.exe` চালান। আর্কাইভটিতে `mercury.cmd` ও `mercury.ps1`-ও আছে।

ইনস্টলের ঠিকানাগুলো উৎস ও UTC দিন অনুযায়ী স্ক্রিপ্ট অনুরোধের আনুমানিক সংখ্যা রাখে (সম্পন্ন ইনস্টল গোনা হয় না)। কাউন্টার কোনো IP ঠিকানা, user-agent স্ট্রিং বা cookie সংরক্ষণ করে না। একটি নতুন টার্মিনাল খুলুন (অথবা shell ইনস্টলারের আউটপুটে দেখানো `export PATH=…` লাইনটি চালান) এবং `mercury --version` দিয়ে যাচাই করুন। কোনো রিপোজিটরিতে `mercury` চালান। `mercury update`, রিলিজ যাচাই, পূর্বশর্ত এবং সোর্স থেকে বিল্ডের জন্য [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) ও [AGENTS.md](../../AGENTS.md) পড়ুন।

## ভেতরে কী আছে

- **মডেল প্রোভাইডার, `/llmhost` ও `/localsetup`:** সব প্রোভাইডারে একসঙ্গে সাইন ইন করে রাখুন: 24টি প্রোভাইডার পরিবার (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts)-এ তালিকাভুক্ত কী হোস্ট ও সাইন-ইন, অথবা আপনার নিজের স্থানীয় বা হোস্ট করা মডেল ওয়েট, এবং চ্যাটের মাঝখানেই মডেল বদলান; নতুন সেশন ডিফল্টভাবে আপনার সর্বশেষ সংযুক্ত প্রোভাইডার ব্যবহার করে। যেসব হোস্ট একটি করে API কী নেয়, `/logins`-এ বা তাদের ভেরিয়েবলের মাধ্যমে কী সেট করলে সেগুলো `/model`-এ `compat/<id>/<model>` হিসেবে দেখা যায়। `/llmhost` ও `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)) দিয়ে মডেল ওয়েট ভাড়া নিন বা হোস্ট করুন, `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)) দিয়ে Ollama, LM Studio, vLLM বা llama.cpp সংযুক্ত করুন এবং সাইন-ইন ও রাউটিংয়ের জন্য [docs/ENGINES.md](../ENGINES.md) দেখুন।
- **দৈনন্দিন কাজের ধারা, Session Manager ও crewmate:** ইন্টারঅ্যাকটিভভাবে চালু করলে হোম স্ক্রিন খোলে (New Session, সেশনের ইতিহাস থাকলে Continue Last Session, Logins/Keys, Session Manager, Boot Menu—যাতে পরের সেশনের জন্য MCPs & Skills ও Agents থাকে—এবং Profiles; চ্যাটের ভেতর থেকে `/health`, `/schedule` ও `/sessions` ব্যবহার করুন); `/concourse`-এ সমান্তরাল সেশন চালান এবং পৃথক `git worktree` চেকআউটে প্রকল্পের ফাইল লিজসহ বিভিন্ন প্রোভাইডারের crewmate-দের (`Crewmate`) হাতে কাজ অর্পণ করুন ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md))।
- **হেডলেস CLI ও JSON-RPC runner:** `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`) দিয়ে একবারের প্রম্পট চালান, অথবা `mercury runner` এবং TypeScript ও Python SDK ব্যবহার করে stdio-র মাধ্যমে একাধিক টার্নের সেশন হোস্ট করুন ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/))।
- **Mneme হাইব্রিড RAG প্রকল্প মেমরি:** ডিভাইসে চলা 118 MB-এর BGE semantic embedding (`bge-base-en-v1.5`, প্রতিটি রিলিজ আর্কাইভে বান্ডল করা এবং সংশ্লিষ্ট প্ল্যাটফর্মের জন্য তৈরি), যার সঙ্গে যুক্ত আছে BM25 শব্দ র‍্যাংকিং, উদ্ধৃতি ট্র্যাকিং, হুবহু পিন করা নিয়ম, অসঙ্গতি যাচাই, সেশনের হ্যান্ডঅফ নোট এবং `/memory page` ব্রাউজার গ্রাফ ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md))।
- **LSP, 57টি ভাষার AST, DAP ডিবাগার ও `Eval` সেল:** অ্যাঙ্কর-করা একাধিক ফাইলের সম্পাদনা ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP নেভিগেশন ও প্রিভিউসহ রিফ্যাক্টর ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), 57টি ভাষায় tree-sitter সার্চ ও রিরাইট ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), ব্যর্থ Python, JS/TS, Go ও Rust টেস্টে Debug Adapter Protocol দিয়ে ধাপে ধাপে ডিবাগিং ([docs/DEBUGGER.md](../DEBUGGER.md)) এবং ব্রাউজার নমুনাসহ স্থায়ী Python ও JavaScript কোড সেল ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md))।
- **কী ছাড়া `WebSearch` ও markdown `WebFetch`:** পর্যায়ক্রমে প্রোভাইডারের নিজস্ব সার্চ, Brave বা Tavily কী, অফিশিয়াল API (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG ও কী ছাড়া DuckDuckGo ব্যবহার করে সার্চ করে এবং 38,000 অক্ষরের কল বাজেটের মধ্যে পাবলিক পেজ markdown আকারে পড়ে ([docs/ENGINES.md](../ENGINES.md))।
- **কম্পিউটার ব্যবহার, Whisper ভয়েস, Saturn, ভিডিও ও এডিটর ব্রিজ:** `Computer` দিয়ে ডেস্কটপ নিয়ন্ত্রণ ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), `/voice` দিয়ে ডিভাইসেই Whisper ডিক্টেশন ([docs/VOICE.md](../VOICE.md)), `/schedule` দিয়ে পুনরাবৃত্ত বা একবারের শিডিউল ([docs/SATURN.md](../SATURN.md)), MiniMax ভিডিও তৈরি ([docs/VIDEO.md](../VIDEO.md)), এবং VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) ও [Aseprite](../ASEPRITE-BRIDGE.md)-এর জন্য ব্রিজ।

[docs/README.md](../README.md)-এ সব নথির তালিকা আছে ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md))।

## স্ল্যাশ কমান্ড

`/help` আপনার ব্যবহারযোগ্য ইন্টারঅ্যাকটিভ কমান্ডগুলো দেখায় এবং `/palette` সেগুলোতে সার্চ করে (`MERCURY_SAMPLES=1` সেট করলে `current work`-এর অধীনে `/samples` পাওয়া যায়):

| বিভাগ | কমান্ড |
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

| কমান্ড | কী করে |
| --- | --- |
| `/imagesetup` | স্থানীয় ছবি ও ভিডিও মডেল সেট আপ করুন। |
| `/llmhost` | Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda বা DigitalOcean থেকে ভাড়া নেওয়ার জন্য একটি মডেল বেছে নিন। অথবা নিজের কম্পিউটারে চালান। অথবা বিদ্যমান কোনো সার্ভারে সংযুক্ত হন। |
| `/cloud` | আপনার ভাড়া নেওয়া বা নিজের কোনো Linux মেশিনে এই প্রকল্পের CI অথবা একটি Mercury এজেন্ট চালান এবং ফলাফল ফেরত পান। মডেল কী ও সাইন-ইন এই কম্পিউটারেই থাকে। |
| `/restart` | এই চ্যাটটি ইনস্টল করা Mercury বিল্ডে সুইচ করুন (চলমান watch ও ব্যাকগ্রাউন্ড shell থেমে যাবে)। |
| `/mcp` | সার্ভার পরীক্ষা করুন, সাইন ইন করুন এবং প্রতিটি সার্ভারের টুল ও প্যারামিটার দেখুন। পুনরায় সংযুক্ত হন, অথবা এই চ্যাটের জন্য কোনো সার্ভার চালু বা বন্ধ করুন। |

## নির্মাতা

**Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)) তৈরি করেছেন। [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## সমস্যা জানানো

দ্রুত প্রতিবেদনের জন্য (OS, আপনি কী করেছেন, কী কাজ করছে না, কোনো হেলথ ডাম্প ছাড়া) [টেস্টার ফর্ম](https://mercury-cli.ai/report) অথবা Mercury-র ভেতরে `/bug --short <what you tried>` ব্যবহার করুন। সাইন-ইন করা GitHub CLI (`gh`) দিয়ে পূর্ণ প্রতিবেদন প্রিভিউ দেখে জমা দিতে `/bug <what happened>` চালান, অথবা আপনার `--version` আউটপুট, OS, টার্মিনাল, ধাপগুলো এবং `mercury health --json` (সোর্স বিল্ডের জন্য `node dist/mercury.mjs health --json`) সহ একটি issue খুলুন। নিরাপত্তা সংক্রান্ত সমস্যা অনুগ্রহ করে রিপোজিটরির Security ট্যাবের মাধ্যমে ব্যক্তিগতভাবে জানান ([SECURITY.md](../../SECURITY.md))। pull request ও যাচাই প্রক্রিয়ার জন্য [CONTRIBUTING.md](../../CONTRIBUTING.md) দেখুন।

## লাইসেন্স

Mercury CLI Apache License 2.0 (`Apache-2.0`)-এর অধীনে লাইসেন্সপ্রাপ্ত। [LICENSE.md](../../LICENSE.md) দেখুন। TypeScript ও Python SDK গুলোও একই লাইসেন্সের অধীনে লাইসেন্সপ্রাপ্ত ([sdk/LICENSE](../../sdk/LICENSE) ও [sdk-py/LICENSE](../../sdk-py/LICENSE))।

Mercury-এর নাম ও চিহ্নের ব্যবহার [ট্রেডমার্ক নীতি](../../TRADEMARKS.md)-র আওতাভুক্ত।
বান্ডল করা তৃতীয়-পক্ষের লাইসেন্সগুলো [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)-এ তালিকাভুক্ত।
