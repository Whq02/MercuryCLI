<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center" dir="rtl">
  بيئة أصيلة في الطرفية لوكلاء البرمجة بالذكاء الاصطناعي داخل مستودعات git الخاصة بك (macOS و Linux و Windows).
</p>

<p align="center" dir="ltr">
  <a href="https://mercury-cli.ai"><img alt="الموقع mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="إصدار npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="حالة سير عمل الإصدار" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="ترخيص Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="نجوم GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
</p>

<p align="center" dir="ltr">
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

<div dir="rtl">

يقرأ الوكيل الملفات ويعدّلها، ويشغّل أوامر shell، ويتتبّع الاختبارات ومصحّحات الأخطاء خطوة بخطوة، ويتحقق من النتائج. أنت تختار مزوّد النموذج، والنموذج نفسه، وما يُسمح للوكيل بفعله. وتُخبَر الجلسة الجديدة كيف انتهت الجلسة السابقة وما آخر ما طُلب منها، وتقرأ قواعدك المثبّتة؛ وينهي `/handoff` الجلسة بملاحظة للجلسة التالية ثم يبدؤها.

![بحث هيكلي عثر على 3 استدعاءات لـ console.log حسب شكلها في 3 ملفات، وتعديل هيكلي أعاد كتابتها إلى logger.debug في تشغيل تجريبي ثم طبّق التغيير](../media/syntax-search-edit-clean.gif)

Mercury مفتوح المصدر بموجب Apache License 2.0. وكذلك حزمتا SDK في [sdk/](../../sdk/) و [sdk-py/](../../sdk-py/).

## التثبيت

تأتي أرشيفات الإصدارات لأجهزة Mac بشريحة Apple silicon ومعالج Intel، و Linux بمعماريتي x64 و arm64، و Windows بمعماريتي x64 و arm64 مرفقةً بـ Node و ripgrep (والشيء الوحيد الذي تحتاج إليه بشكل منفصل هو `git`):

<div dir="ltr">

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

</div>

لتشغيل أرشيف Windows دون تثبيته، فكّ ضغطه وشغّل `mercury\mercury.exe` من PowerShell أو Command Prompt. ويضم الأرشيف أيضًا `mercury.cmd` و `mercury.ps1`.

تحتفظ عناوين التثبيت بعدد تقريبي لطلبات السكربتات حسب المصدر واليوم بتوقيت UTC (ولا تُحتسب عمليات التثبيت المكتملة). ولا يحتفظ العدّاد بأي عنوان IP أو سلسلة user-agent أو ملف تعريف ارتباط (cookie). افتح طرفية جديدة (أو شغّل سطر `export PATH=…` الذي يطبعه مثبّت shell)، وتحقق من التثبيت عبر `mercury --version`. شغّل `mercury` داخل مستودع. راجع [docs/INSTALL.md](../INSTALL.md) و [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) و [AGENTS.md](../../AGENTS.md) للاطلاع على `mercury update` والتحقق من الإصدارات والمتطلبات والبناء من المصدر.

## ما بداخل Mercury

- **مزوّدو النماذج و `/llmhost` و `/localsetup`:** احتفظ بتسجيل الدخول لدى جميع المزوّدين في وقت واحد: 24 عائلة مزوّدين (OpenAI، Anthropic، Google، DeepSeek، Moonshot، Z.AI، OpenRouter، Hugging Face، xAI، Meta، Mistral، Nous Portal، OpenCode Zen، Qwen، MiniMax، Together AI، Cohere، Groq، Cerebras، Fireworks AI، Melious AI، OrcaRouter، Devin، Amazon Bedrock)، وجهات الاستضافة بمفتاح API وتسجيلات الدخول التي يسردها [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts)، أو أوزان نماذجك المحلية أو المستضافة، وبدّل النماذج أثناء المحادثة؛ وتستخدم الجلسات الجديدة افتراضيًا أحدث مزوّد ربطته. وتظهر جهات الاستضافة التي يأخذ كلٌّ منها مفتاح API واحدًا في `/model` بصيغة `compat/<id>/<model>` فور ضبط مفتاحها في `/logins` أو عبر متغيّر البيئة الخاص به. استأجِر أوزان النماذج أو استضفها عبر `/llmhost` و `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md))، واربط Ollama أو LM Studio أو vLLM أو llama.cpp عبر `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md))، وراجع [docs/ENGINES.md](../ENGINES.md) للاطلاع على تسجيلات الدخول والتوجيه.
- **سير العمل اليومي و Session Manager و crewmates:** يفتح التشغيل التفاعلي الشاشة الرئيسية (New Session، و Continue Last Session فور توفّر سجلّ جلسات، و Logins/Keys، و Session Manager، و Boot Menu الذي يضم MCPs & Skills و Agents للجلسة التالية، و Profiles؛ واستخدم `/health` و `/schedule` و `/sessions` داخل المحادثة)؛ وشغّل جلسات متوازية عبر `/concourse`، وفوّض العمل إلى crewmates من مزوّدين مختلفين (`Crewmate`) في نسخ `git worktree` معزولة مع حجز ملفات المشروع ([docs/SESSIONS.md](../SESSIONS.md)، [docs/CREW.md](../CREW.md)).
- **سطر الأوامر بلا واجهة و JSON-RPC runner:** شغّل موجّهات لمرة واحدة بأمر `mercury run "<prompt>"` (`--format text|json|rows` و `--input rows` و `--partial`)، أو استضف جلسات متعددة الجولات عبر stdio باستخدام `mercury runner` وحزمتي SDK للغتي TypeScript و Python ([docs/AUTOMATION.md](../AUTOMATION.md)، [sdk/](../../sdk/)، [sdk-py/](../../sdk-py/)).
- **ذاكرة المشروع بتقنية RAG الهجينة في Mneme:** تضمينات دلالية على الجهاز بنموذج BGE بحجم 118 MB (`bge-base-en-v1.5`، مرفق في كل أرشيف إصدار ومبني لمنصته) مدمجة مع ترتيب الكلمات بـ BM25، وتتبّع الاستشهادات، وقواعد مثبّتة بنصّها الحرفي، وفحوص التناقض، وملاحظات تسليم الجلسات، والرسم البياني في المتصفح عبر `/memory page` ([docs/MNEME.md](../MNEME.md)، [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP و AST لـ 57 لغة ومصحّح DAP وخلايا `Eval`:** تعديلات متعددة الملفات مرتبطة بمرساة ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md))، وتنقّل عبر LSP وإعادة هيكلة مع معاينة مسبقة ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md))، وبحث وإعادة كتابة عبر tree-sitter لـ 57 لغة ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md))، وتتبّع خطوة بخطوة عبر Debug Adapter Protocol لاختبارات Python و JS/TS و Go و Rust الفاشلة ([docs/DEBUGGER.md](../DEBUGGER.md))، وخلايا شيفرة تحتفظ بحالتها لـ Python و JavaScript مع عينات المتصفح ([docs/EVAL.md](../EVAL.md)، [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` بلا مفاتيح و `WebFetch` بصيغة markdown:** يتدرّج عبر البحث الأصلي لدى المزوّد، ومفاتيح Brave أو Tavily، وواجهات API الرسمية (Stack Exchange و npm و PyPI و crates.io و GitHub و Hacker News و Wikipedia)، و SearXNG و DuckDuckGo بلا مفاتيح، ويقرأ الصفحات العامة بصيغة markdown ضمن حدّ 38,000 حرف لكل استدعاء ([docs/ENGINES.md](../ENGINES.md)).
- **استخدام الحاسوب وصوت Whisper و Saturn والفيديو وجسور المحررات:** تحكّم بسطح المكتب عبر `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md))، وإملاء صوتي على الجهاز عبر Whisper باستخدام `/voice` ([docs/VOICE.md](../VOICE.md))، ومهام مجدولة متكررة أو لمرة واحدة عبر `/schedule` ([docs/SATURN.md](../SATURN.md))، وتوليد الفيديو عبر MiniMax ([docs/VIDEO.md](../VIDEO.md))، وجسور لـ VS Code (`mercury acp`) و [Unity](../UNITY-BRIDGE.md) و [Blender](../BLENDER-BRIDGE.md) و [Godot](../VULCAN-GODOT-TOOLS.md) و [Aseprite](../ASEPRITE-BRIDGE.md).

يسرد [docs/README.md](../README.md) جميع المستندات ([docs/TRUST.md](../TRUST.md)، [docs/KIT.md](../KIT.md)، [docs/EXTENSIONS.md](../EXTENSIONS.md)، [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md)، [docs/APOLLO-MODE.md](../APOLLO-MODE.md)، [docs/DURABILITY.md](../DURABILITY.md)، [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## أوامر الشرطة المائلة

يعرض لك `/help` الأوامر التفاعلية التي يمكنك استخدامها، ويبحث فيها `/palette` (يمنحك `MERCURY_SAMPLES=1` الأمر `/samples` ضمن `current work`):

| الفئة | الأوامر |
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

| الأمر | وظيفته |
| --- | --- |
| `/imagesetup` | إعداد نماذج الصور والفيديو المحلية. |
| `/llmhost` | اختر نموذجًا لاستئجاره من Runpod أو Vast.ai أو Lambda أو Hugging Face Inference Endpoints أو Hyperstack أو Verda أو DigitalOcean. أو شغّله على حاسوبك الخاص. أو اتصل بخادم موجود. |
| `/cloud` | شغّل CI الخاص بهذا المشروع أو وكيل Mercury على جهاز Linux تستأجره أو تملكه، واحصل على النتيجة. تبقى مفاتيح النماذج وتسجيلات الدخول على هذا الحاسوب. |
| `/restart` | حوّل هذه المحادثة إلى بناء Mercury المثبَّت (يُوقف عمليات المراقبة وجلسات shell الخلفية الجارية). |
| `/mcp` | افحص الخوادم، وسجّل الدخول، واطّلع على أدوات كل خادم ومعاملاته. أعد الاتصال، أو فعّل خادمًا أو عطّله لهذه المحادثة. |

## المطوّر

طوّره **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## الإبلاغ عن مشكلة

لإرسال تقرير سريع (نظام التشغيل، وما فعلته، وما تعطّل، دون بيانات فحص الصحة) استخدم [نموذج المختبِرين](https://mercury-cli.ai/report) أو `/bug --short <what you tried>` داخل Mercury. شغّل `/bug <what happened>` لمعاينة تقرير كامل وإرساله عبر حسابك المسجّل في GitHub CLI (`gh`)، أو افتح بلاغ مشكلة (issue) مرفقًا به مخرجات `--version` ونظام التشغيل والطرفية والخطوات ومخرجات `mercury health --json` (أو `node dist/mercury.mjs health --json` في حالة البناء من المصدر). أمّا مشكلات الأمان، فيُرجى الإبلاغ عنها بشكل خاص عبر تبويب Security في المستودع ([SECURITY.md](../../SECURITY.md)). ولطلبات السحب والفحوص، راجع [CONTRIBUTING.md](../../CONTRIBUTING.md).

## الترخيص

يُرخَّص Mercury CLI بموجب Apache License 2.0 (`Apache-2.0`). راجع [LICENSE.md](../../LICENSE.md). وتُرخَّص حزمتا SDK للغتي TypeScript و Python بموجب الترخيص نفسه ([sdk/LICENSE](../../sdk/LICENSE) و [sdk-py/LICENSE](../../sdk-py/LICENSE)).

تغطّي [سياسة العلامات التجارية](../../TRADEMARKS.md) استخدام اسم Mercury وعلاماته.
وتُدرج تراخيص الأطراف الثالثة المرفقة في [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).

</div>
