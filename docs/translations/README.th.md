<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  สภาพแวดล้อมแบบเนทีฟบนเทอร์มินัลสำหรับเอเจนต์เขียนโค้ด AI ในรีโพซิทอรี git ของคุณเอง (macOS, Linux, Windows)
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="เว็บไซต์ mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="เวอร์ชัน npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="สถานะเวิร์กโฟลว์รีลีส" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="ใบอนุญาต Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="ดาว GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

เอเจนต์อ่านและแก้ไขไฟล์ รันคำสั่ง shell ไล่การทำงานทีละขั้นในการทดสอบและดีบักเกอร์ และตรวจสอบผลลัพธ์ คุณเป็นผู้เลือกผู้ให้บริการโมเดล โมเดล และสิ่งที่เอเจนต์ได้รับอนุญาตให้ทำ เซสชันใหม่จะได้รับแจ้งว่าเซสชันก่อนหน้าจบลงอย่างไรและถูกขอให้ทำอะไรเป็นครั้งสุดท้าย และจะอ่านกฎที่คุณปักหมุดไว้ ส่วน `/handoff` จะปิดเซสชันพร้อมโน้ตสำหรับเซสชันถัดไปแล้วเริ่มเซสชันนั้น

![การค้นหาเชิงโครงสร้างพบการเรียก console.log 3 จุดตามรูปแบบใน 3 ไฟล์ และการแก้ไขเชิงโครงสร้างเขียนจุดเหล่านั้นใหม่เป็น logger.debug ในโหมดทดลองรันแล้วจึงแก้ไขจริง](../media/syntax-search-edit-clean.gif)

Mercury เป็นซอฟต์แวร์โอเพนซอร์สภายใต้ Apache License 2.0 เช่นเดียวกับ SDK ใน [sdk/](../../sdk/) และ [sdk-py/](../../sdk-py/)

## การติดตั้ง

ไฟล์ archive ของรีลีสสำหรับ Mac (Apple silicon และ Intel) Linux (x64 และ arm64) และ Windows (x64 และ arm64) มาพร้อม Node และ ripgrep ในตัว (สิ่งเดียวที่ต้องมีแยกต่างหากคือ `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

หากต้องการรัน archive ของ Windows โดยไม่ต้องติดตั้ง ให้แตกไฟล์แล้วรัน `mercury\mercury.exe` จาก PowerShell หรือ Command Prompt ใน archive ยังมี `mercury.cmd` และ `mercury.ps1` รวมอยู่ด้วย

URL สำหรับติดตั้งจะเก็บจำนวนคำขอสคริปต์โดยประมาณแยกตามแหล่งที่มาและวันที่ตามเวลา UTC (ไม่ได้นับการติดตั้งที่เสร็จสมบูรณ์) ตัวนับไม่เก็บที่อยู่ IP สตริง user-agent หรือ cookie เปิดเทอร์มินัลใหม่ (หรือรันบรรทัด `export PATH=…` จากข้อความที่ตัวติดตั้ง shell แสดง) แล้วตรวจสอบด้วย `mercury --version` จากนั้นรัน `mercury` ในรีโพซิทอรี อ่าน [docs/INSTALL.md](../INSTALL.md) [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) และ [AGENTS.md](../../AGENTS.md) สำหรับ `mercury update` การตรวจสอบรีลีส ข้อกำหนดเบื้องต้น และการบิลด์จากซอร์ส

## ภายในมีอะไรบ้าง

- **ผู้ให้บริการโมเดล `/llmhost` และ `/localsetup`:** คงการลงชื่อเข้าใช้ของผู้ให้บริการทุกรายไว้พร้อมกันได้: ผู้ให้บริการ 24 ตระกูล (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock) โฮสต์ที่ใช้คีย์ API และการลงชื่อเข้าใช้ที่ระบุไว้ใน [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) หรือไฟล์ weights ของโมเดลในเครื่องหรือที่โฮสต์ไว้เอง และสลับโมเดลได้กลางแชท โดยเซสชันใหม่จะใช้ผู้ให้บริการที่คุณเชื่อมต่อล่าสุดเป็นค่าเริ่มต้น โฮสต์แต่ละรายที่รับคีย์ API หนึ่งคีย์จะปรากฏใน `/model` เป็น `compat/<id>/<model>` เมื่อตั้งคีย์ไว้ใน `/logins` หรือผ่านตัวแปรสภาพแวดล้อมที่เกี่ยวข้อง เช่าหรือโฮสต์ไฟล์ weights ของโมเดลด้วย `/llmhost` และ `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)) เชื่อมต่อ Ollama, LM Studio, vLLM หรือ llama.cpp ด้วย `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)) และดู [docs/ENGINES.md](../ENGINES.md) สำหรับการลงชื่อเข้าใช้และการกำหนดเส้นทาง (routing)
- **วงจรการทำงานประจำวัน Session Manager และ crewmates:** การเปิดใช้งานแบบโต้ตอบจะแสดงหน้าจอหลัก (New Session, Continue Last Session เมื่อมีประวัติเซสชันแล้ว, Logins/Keys, Session Manager, Boot Menu ซึ่งเก็บ MCPs & Skills และ Agents สำหรับเซสชันถัดไป และ Profiles โดยใช้ `/health` `/schedule` และ `/sessions` ได้ภายในแชท) รันเซสชันขนานบน `/concourse` และมอบหมายงานให้ crewmates ข้ามผู้ให้บริการ (`Crewmate`) ใน checkout ของ `git worktree` ที่แยกกันพร้อม file lease ของโปรเจกต์ ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md))
- **CLI แบบ headless และตัวรัน JSON-RPC:** รัน prompt แบบครั้งเดียวด้วย `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`) หรือโฮสต์เซสชันแบบหลายเทิร์นผ่าน stdio ด้วย `mercury runner` และ SDK ของ TypeScript กับ Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/))
- **หน่วยความจำโปรเจกต์แบบ hybrid RAG ของ Mneme:** semantic embedding ของ BGE ขนาด 118 MB ที่รันบนอุปกรณ์ (`bge-base-en-v1.5` รวมอยู่ในทุก archive ของรีลีสและบิลด์สำหรับแพลตฟอร์มนั้น) ผสานกับการจัดอันดับคำแบบ BM25 การติดตาม citation กฎที่ปักหมุดไว้ตรงตามต้นฉบับ การตรวจความขัดแย้ง โน้ตส่งต่อระหว่างเซสชัน และกราฟเบราว์เซอร์ `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md))
- **LSP, AST 57 ภาษา, DAP debugger และเซลล์ `Eval`:** การแก้ไขหลายไฟล์แบบมีจุดยึด ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)) การนำทางและการ refactor แบบดูตัวอย่างก่อนด้วย LSP ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)) การค้นหาและเขียนโค้ดใหม่ด้วย tree-sitter ใน 57 ภาษา ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)) การดีบักทีละขั้นผ่าน Debug Adapter Protocol สำหรับเทสต์ Python, JS/TS, Go และ Rust ที่ล้มเหลว ([docs/DEBUGGER.md](../DEBUGGER.md)) และเซลล์โค้ด Python กับ JavaScript ที่คงสถานะไว้พร้อมตัวอย่างบนเบราว์เซอร์ ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md))
- **`WebSearch` ที่ไม่ต้องใช้คีย์ และ `WebFetch` แบบ markdown:** ไล่ลำดับค้นหาผ่าน provider-native search คีย์ Brave หรือ Tavily API อย่างเป็นทางการ (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia) SearXNG และ DuckDuckGo ที่ไม่ต้องใช้คีย์ และอ่านหน้าสาธารณะเป็น markdown ภายในขีดจำกัด 38,000 ตัวอักษรต่อการเรียกหนึ่งครั้ง ([docs/ENGINES.md](../ENGINES.md))
- **การควบคุมคอมพิวเตอร์, เสียง Whisper, Saturn, วิดีโอ และบริดจ์ของ editor:** ควบคุมเดสก์ท็อปด้วย `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)) ป้อนข้อความด้วยเสียงผ่าน Whisper บนอุปกรณ์ด้วย `/voice` ([docs/VOICE.md](../VOICE.md)) ตั้งตารางเวลาแบบทำซ้ำหรือครั้งเดียวด้วย `/schedule` ([docs/SATURN.md](../SATURN.md)) สร้างวิดีโอด้วย MiniMax ([docs/VIDEO.md](../VIDEO.md)) และบริดจ์สำหรับ VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) และ [Aseprite](../ASEPRITE-BRIDGE.md)

[docs/README.md](../README.md) แสดงรายการเอกสารทั้งหมด ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md))

## คำสั่ง slash

`/help` แสดงคำสั่งโต้ตอบที่คุณใช้งานได้ และ `/palette` ใช้ค้นหาคำสั่งเหล่านั้น (`MERCURY_SAMPLES=1` จะเพิ่ม `/samples` ไว้ใต้ `current work`):

| หมวด | คำสั่ง |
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

| คำสั่ง | การทำงาน |
| --- | --- |
| `/imagesetup` | ตั้งค่าโมเดลภาพและวิดีโอในเครื่อง |
| `/llmhost` | เลือกโมเดลที่จะเช่าจาก Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda หรือ DigitalOcean หรือรันบนคอมพิวเตอร์ของคุณเอง หรือเชื่อมต่อเซิร์ฟเวอร์ที่มีอยู่แล้ว |
| `/cloud` | รัน CI ของโปรเจกต์นี้หรือเอเจนต์ Mercury บนเครื่อง Linux ที่คุณเช่าหรือเป็นเจ้าของ แล้วรับผลลัพธ์กลับมา คีย์โมเดลและการลงชื่อเข้าใช้จะอยู่บนคอมพิวเตอร์เครื่องนี้ |
| `/restart` | เปลี่ยนแชทนี้ไปใช้บิลด์ Mercury ที่ติดตั้งไว้ (จะหยุด watch และ background shell ที่กำลังรันอยู่) |
| `/mcp` | ตรวจสอบเซิร์ฟเวอร์ ลงชื่อเข้าใช้ ดูเครื่องมือและพารามิเตอร์ของแต่ละเซิร์ฟเวอร์ เชื่อมต่อใหม่ หรือเปิด/ปิดเซิร์ฟเวอร์สำหรับแชทนี้ |

## ผู้พัฒนา

พัฒนาโดย **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)) [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## การรายงานปัญหา

สำหรับรายงานแบบรวดเร็ว (ระบบปฏิบัติการ สิ่งที่คุณทำ สิ่งที่พัง ไม่ต้องมี health dump) ให้ใช้ [แบบฟอร์มสำหรับผู้ทดสอบ](https://mercury-cli.ai/report) หรือ `/bug --short <what you tried>` ใน Mercury รัน `/bug <what happened>` เพื่อดูตัวอย่างและส่งรายงานฉบับเต็มผ่าน GitHub CLI (`gh`) ที่ลงชื่อเข้าใช้ไว้ หรือเปิด issue พร้อมผลลัพธ์ `--version` ระบบปฏิบัติการ เทอร์มินัล ขั้นตอน และ `mercury health --json` (`node dist/mercury.mjs health --json` สำหรับบิลด์จากซอร์ส) สำหรับปัญหาด้านความปลอดภัย โปรดรายงานแบบส่วนตัวผ่านแท็บ Security ของรีโพซิทอรี ([SECURITY.md](../../SECURITY.md)) สำหรับ pull request และการตรวจสอบ ให้ดูที่ [CONTRIBUTING.md](../../CONTRIBUTING.md)

## ใบอนุญาต

Mercury CLI เผยแพร่ภายใต้สัญญาอนุญาต Apache License 2.0 (`Apache-2.0`) ดูรายละเอียดใน [LICENSE.md](../../LICENSE.md) โดย SDK ของ TypeScript และ Python อยู่ภายใต้สัญญาอนุญาตเดียวกัน ([sdk/LICENSE](../../sdk/LICENSE) และ [sdk-py/LICENSE](../../sdk-py/LICENSE))

[นโยบายเครื่องหมายการค้า](../../TRADEMARKS.md) ครอบคลุมการใช้ชื่อและเครื่องหมายของ Mercury
ใบอนุญาตของบุคคลที่สามที่รวมมาแสดงอยู่ใน [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)
