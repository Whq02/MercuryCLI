<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Kendi git depolarınızda yapay zekâ kodlama ajanları için terminal odaklı bir çalışma ortamı (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="mercury-cli.ai web sitesi" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm sürümü" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="sürüm iş akışı durumu" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="Apache-2.0 lisansı" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub yıldızları" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Bir ajan dosyaları okur ve düzenler, shell komutları çalıştırır, testlerde adım adım ilerler, hata ayıklayıcıları kullanır ve sonuçları denetler. Model sağlayıcısını, modeli ve ajanın neler yapabileceğini siz seçersiniz. Yeni bir oturuma, bir öncekinin nasıl bittiği ve ondan en son ne istendiği bildirilir; oturum sabitlenmiş kurallarınızı da okur. `/handoff` bir oturumu sonraki için bir notla bitirir ve sonrakini başlatır.

![Yapısal aramanın 3 dosyada biçimlerine göre 3 console.log çağrısını bulması ve yapısal düzenlemenin bunları önce deneme çalıştırmasında logger.debug olarak yeniden yazıp ardından değişikliği uygulaması](../media/syntax-search-edit-clean.gif)

Mercury, Apache License 2.0 kapsamında açık kaynaklıdır. [sdk/](../../sdk/) ve [sdk-py/](../../sdk-py/) içindeki SDK'lar da aynı lisans kapsamındadır.

## Kurulum

Apple silicon ve Intel Mac'ler, Linux x64 ve arm64 ile Windows x64 ve arm64 sürüm arşivleri Node ve ripgrep ile birlikte gelir (ayrıca kurmanız gereken tek şey `git`'tir):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Bir Windows arşivini kurmadan çalıştırmak için arşivi açın ve PowerShell veya Komut İstemi'nden `mercury\mercury.exe` komutunu çalıştırın. Arşiv ayrıca `mercury.cmd` ve `mercury.ps1` dosyalarını da içerir.

Kurulum adresleri, kaynağa ve UTC gününe göre yaklaşık betik istek sayısını tutar (tamamlanan kurulumlar sayılmaz). Sayaç herhangi bir IP adresi, user-agent dizesi veya çerez saklamaz. Yeni bir terminal açın (ya da shell kurulum betiğinin çıktısındaki `export PATH=…` satırını çalıştırın) ve `mercury --version` ile doğrulayın. Bir depoda `mercury` komutunu çalıştırın. `mercury update`, sürüm doğrulaması, gereksinimler ve kaynaktan derleme için [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) ve [AGENTS.md](../../AGENTS.md) belgelerini okuyun.

## İçinde neler var

- **Model sağlayıcıları, `/llmhost` ve `/localsetup`:** tüm sağlayıcılarda oturumunuzu aynı anda açık tutun — 24 sağlayıcı ailesi (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) içinde listelenen API anahtarıyla çalışan sunucular ve oturum açma yöntemleri ya da kendi yerel veya sunucuda barındırdığınız ağırlıklarınız — ve sohbet ortasında model değiştirin; yeni oturumlar varsayılan olarak en son bağladığınız sağlayıcıyı kullanır. Her biri tek bir API anahtarı alan sunucular, anahtarları `/logins` içinden veya ilgili ortam değişkeniyle ayarlandığında `/model` altında `compat/<id>/<model>` olarak görünür. `/llmhost` ve `mercury host` ile ağırlık kiralayın ya da barındırın ([docs/LLM-HOST.md](../LLM-HOST.md)), `/localsetup` ile Ollama, LM Studio, vLLM veya llama.cpp bağlayın ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)) ve oturum açma ile yönlendirme ayrıntıları için [docs/ENGINES.md](../ENGINES.md) dosyasına bakın.
- **Günlük döngü, Session Manager ve crewmate'ler:** etkileşimli başlatma ana ekranı açar (New Session, oturum geçmişi oluştuktan sonra Continue Last Session, Logins/Keys, Session Manager, sonraki oturum için MCPs & Skills ile Agents'ı barındıran Boot Menu ve Profiles; sohbet içinde `/health`, `/schedule` ve `/sessions` komutlarını kullanın); `/concourse` üzerinde paralel oturumlar çalıştırın ve görevleri proje dosyaları için geçici kilitlere (lease) sahip yalıtılmış `git worktree` kopyalarındaki farklı sağlayıcıları kullanan crewmate'lere (`Crewmate`) devredin ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI ve JSON-RPC runner:** `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`) ile tek seferlik istemler çalıştırın veya `mercury runner` ve TypeScript ile Python SDK'ları üzerinden stdio ile çok turlu oturumlar yürütün ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme hibrit RAG proje belleği:** cihaz üzerinde çalışan 118 MB'lık anlamsal BGE embedding'leri (`bge-base-en-v1.5`, her sürüm arşivinde platformu için derlenmiş olarak paketlenir), BM25 kelime sıralaması, alıntı takibi, kelimesi kelimesine sabitlenmiş kurallar, çelişki denetimleri, oturum devir teslim notları ve `/memory page` tarayıcı grafı ile birleştirilir ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, 57 dil destekli AST, DAP hata ayıklayıcı ve `Eval` hücreleri:** referanslı (anchored) çok dosyalı düzenlemeler ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP gezinmesi ve önizlemeli kod yeniden düzenlemeleri (refactor) ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), 57 dilde tree-sitter araması ve yeniden yazımı ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), başarısız Python, JS/TS, Go ve Rust testleri için Debug Adapter Protocol ile adım adım hata ayıklama ([docs/DEBUGGER.md](../DEBUGGER.md)) ve tarayıcı örnekleriyle durumunu koruyan Python ve JavaScript kod hücreleri ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **Anahtarsız `WebSearch` ve markdown `WebFetch`:** sağlayıcıya özgü arama, Brave veya Tavily anahtarları, resmî API'ler (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG ve anahtarsız DuckDuckGo üzerinden kademeli olarak ilerler ve herkese açık sayfaları çağrı başına 38.000 karakter sınırı içinde markdown olarak okur ([docs/ENGINES.md](../ENGINES.md)).
- **Bilgisayar kullanımı, Whisper ses, Saturn, video ve editör köprüleri:** `Computer` ile masaüstü denetimi ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), `/voice` ile cihaz üzerinde Whisper diktesi ([docs/VOICE.md](../VOICE.md)), `/schedule` ile tekrarlayan veya tek seferlik zamanlamalar ([docs/SATURN.md](../SATURN.md)), MiniMax video üretimi ([docs/VIDEO.md](../VIDEO.md)) ve VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) ile [Aseprite](../ASEPRITE-BRIDGE.md) köprüleri.

[docs/README.md](../README.md) tüm belgeleri listeler ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Slash komutları

`/help` kullanabileceğiniz etkileşimli komutları gösterir, `/palette` ise bunlar arasında arama yapar (`MERCURY_SAMPLES=1`, `current work` altında `/samples` komutunu etkinleştirir):

| Alan | Komutlar |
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

| Komut | Ne yapar |
| --- | --- |
| `/imagesetup` | Yerel görüntü ve video modellerini kurun. |
| `/llmhost` | Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda veya DigitalOcean üzerinden kiralamak için bir model seçin. Ya da kendi bilgisayarınızda çalıştırın. Ya da mevcut bir sunucuya bağlanın. |
| `/cloud` | Kiraladığınız ya da sahibi olduğunuz bir Linux makinesinde bu projenin CI'sini veya bir Mercury ajanını çalıştırın ve sonucu geri alın. Model anahtarları ve oturum açma bilgileri bu bilgisayarda kalır. |
| `/restart` | Bu sohbeti kurulu Mercury derlemesine geçirin (çalışan takip işlemlerini (watch) ve arka plan shell'lerini durdurur). |
| `/mcp` | Sunucuları inceleyin, oturum açın, her sunucunun araçlarını ve parametrelerini görün. Yeniden bağlanın veya bu sohbet için bir sunucuyu açın/kapatın. |

## Geliştirici

**Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)) tarafından geliştirilmiştir. [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Sorun bildirme

Hızlı bir bildirim için (işletim sistemi, ne yaptığınız, neyin bozulduğu; tanılama dökümü olmadan) [test kullanıcıları formunu](https://mercury-cli.ai/report) veya Mercury içinde `/bug --short <what you tried>` komutunu kullanın. Oturumu açık GitHub CLI (`gh`) üzerinden tam bir raporu önizleyip göndermek için `/bug <what happened>` çalıştırın ya da `--version` çıktınız, işletim sistemi, terminal, adımlar ve `mercury health --json` (kaynaktan derleme için `node dist/mercury.mjs health --json`) ile bir sorun (issue) açın. Güvenlik sorunlarını lütfen deponun Security sekmesi üzerinden özel olarak bildirin ([SECURITY.md](../../SECURITY.md)). Pull request'ler ve kontroller için [CONTRIBUTING.md](../../CONTRIBUTING.md) dosyasına bakın.

## Lisans

Mercury CLI, Apache License 2.0 (`Apache-2.0`) kapsamında lisanslanmıştır. Bkz. [LICENSE.md](../../LICENSE.md). TypeScript ve Python SDK'ları aynı lisans kapsamındadır ([sdk/LICENSE](../../sdk/LICENSE) ve [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Mercury adının ve markalarının kullanımı [marka politikası](../../TRADEMARKS.md) kapsamındadır.
Paketlenmiş üçüncü taraf lisansları
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) dosyasında listelenmiştir.
