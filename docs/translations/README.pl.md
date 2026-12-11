<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Natywne środowisko terminalowe dla agentów AI do programowania w twoich własnych repozytoriach git (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="strona mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="wersja npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="status workflow wydań" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licencja Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="gwiazdki GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Agent czyta i edytuje pliki, uruchamia polecenia powłoki, przechodzi krok po kroku przez testy, korzysta z debuggerów oraz sprawdza wyniki. Ty wybierasz dostawcę modeli, model i to, co agent może robić. Nowa sesja dowiaduje się, jak zakończyła się poprzednia i o co ją ostatnio poproszono, oraz odczytuje twoje przypięte reguły; `/handoff` kończy sesję notatką dla następnej i ją uruchamia.

![Wyszukiwanie strukturalne, które znalazło 3 wywołania console.log według struktury w 3 plikach, oraz edycja strukturalna, która przepisała je na logger.debug w trybie próbnym, a następnie wprowadziła zmianę](../media/syntax-search-edit-clean.gif)

Mercury jest oprogramowaniem open source na licencji Apache License 2.0. Na tej samej licencji udostępniane są również zestawy SDK w [sdk/](../../sdk/) i [sdk-py/](../../sdk-py/).

## Instalacja

Archiwa wydań dla komputerów Mac z procesorami Apple silicon i Intel, dla Linuksa x64 i arm64 oraz dla Windows x64 i arm64 zawierają Node i ripgrep (jedynym elementem potrzebnym osobno jest `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Aby uruchomić archiwum dla Windows bez jego instalowania, rozpakuj je i uruchom `mercury\mercury.exe` z PowerShella albo Wiersza polecenia. Archiwum zawiera też pliki `mercury.cmd` i `mercury.ps1`.

Adresy instalacji w przybliżeniu zliczają żądania skryptów według źródła i dnia UTC (zakończone instalacje nie są liczone). Licznik nie zapisuje adresu IP, ciągu user-agent ani plików cookie. Otwórz nowy terminal (albo uruchom wiersz `export PATH=…` wypisany przez skrypt instalacyjny) i sprawdź `mercury --version`. Uruchom `mercury` w repozytorium. Informacje o `mercury update`, weryfikacji wydań, wymaganiach i budowaniu ze źródeł znajdziesz w [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) oraz [AGENTS.md](../../AGENTS.md).

## Co zawiera

- **Dostawcy modeli, `/llmhost` i `/localsetup`:** bądź jednocześnie zalogowany u wszystkich dostawców — 24 rodziny dostawców (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), hosty z kluczem API i sposoby logowania wymienione w [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts) albo własne lokalne bądź hostowane wagi — i zmieniaj modele w trakcie czatu; nowe sesje domyślnie korzystają z ostatnio połączonego dostawcy. Hosty przyjmujące po jednym kluczu API pojawiają się w `/model` jako `compat/<id>/<model>`, gdy tylko ich klucz zostanie ustawiony w `/logins` lub przez odpowiednią zmienną środowiskową. Wynajmuj lub hostuj wagi przez `/llmhost` i `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), podłączaj Ollama, LM Studio, vLLM lub llama.cpp przez `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), a szczegóły logowania i routingu sprawdź w [docs/ENGINES.md](../ENGINES.md).
- **Codzienny przepływ pracy, Session Manager i crewmates:** interaktywne uruchomienie otwiera ekran główny (New Session, Continue Last Session po utworzeniu historii sesji, Logins/Keys, Session Manager, Boot Menu zawierające MCPs & Skills oraz Agents dla kolejnej sesji, a także Profiles; w czacie używaj `/health`, `/schedule` i `/sessions`); uruchamiaj równoległe sesje w `/concourse` i deleguj zadania crewmate'om od różnych dostawców (`Crewmate`) w izolowanych kopiach roboczych `git worktree` z czasowymi blokadami (lease) plików projektu ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI i runner JSON-RPC:** uruchamiaj jednorazowe prompty przez `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`) albo hostuj wieloturowe sesje przez stdio za pomocą `mercury runner` oraz SDK dla TypeScript i Pythona ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme — hybrydowa pamięć projektu RAG:** działające lokalnie semantyczne embeddingi BGE o rozmiarze 118 MB (`bge-base-en-v1.5`, dołączone do każdego archiwum wydania i zbudowane dla jego platformy) połączone z rankingiem słów BM25, śledzeniem cytowań, regułami przypiętymi dosłownie, kontrolami sprzeczności, notatkami przekazania kontekstu między sesjami oraz grafem w przeglądarce `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST dla 57 języków, debugger DAP i komórki `Eval`:** zakotwiczone edycje wielu plików ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), nawigacja LSP i refaktoryzacje z podglądem ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), wyszukiwanie i przepisywanie tree-sitter dla 57 języków ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), krokowe debugowanie przez Debug Adapter Protocol dla nieudanych testów w Pythonie, JS/TS, Go i Rust ([docs/DEBUGGER.md](../DEBUGGER.md)) oraz komórki kodu w Pythonie i JavaScripcie zachowujące stan z przykładami w przeglądarce ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` bez klucza i `WebFetch` w markdownie:** przechodzi kaskadowo przez natywne wyszukiwanie dostawcy, klucze Brave lub Tavily, oficjalne API (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG oraz DuckDuckGo bez klucza, a publiczne strony pobiera w formacie markdown w limicie 38 000 znaków na wywołanie ([docs/ENGINES.md](../ENGINES.md)).
- **Sterowanie komputerem, głos Whisper, Saturn, wideo i mostki do edytorów:** sterowanie pulpitem za pomocą `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), lokalne dyktowanie Whisper przez `/voice` ([docs/VOICE.md](../VOICE.md)), cykliczne lub jednorazowe zadania harmonogramu przez `/schedule` ([docs/SATURN.md](../SATURN.md)), generowanie wideo MiniMax ([docs/VIDEO.md](../VIDEO.md)) oraz mostki dla VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) i [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) zawiera wykaz wszystkich dokumentów ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Polecenia slash

`/help` pokazuje dostępne polecenia interaktywne, a `/palette` je wyszukuje (`MERCURY_SAMPLES=1` udostępnia `/samples` w sekcji `current work`):

| Obszar | Polecenia |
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

| Polecenie | Co robi |
| --- | --- |
| `/imagesetup` | Skonfiguruj lokalne modele do obrazów i wideo. |
| `/llmhost` | Wybierz model do wynajęcia w Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda lub DigitalOcean. Albo uruchom go na własnym komputerze. Albo podłącz istniejący serwer. |
| `/cloud` | Uruchom CI tego projektu lub agenta Mercury na maszynie z Linuksem, którą wynajmujesz lub posiadasz, i odbierz wynik. Klucze modeli i dane logowania pozostają na tym komputerze. |
| `/restart` | Przełącz ten czat na zainstalowaną kompilację Mercury (zatrzymuje działające procesy obserwujące (watch) i powłoki w tle). |
| `/mcp` | Przeglądaj serwery, zaloguj się, sprawdź narzędzia i parametry każdego serwera. Połącz ponownie albo włącz lub wyłącz serwer dla tego czatu. |

## Autor

Autor: **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Zgłaszanie problemu

Aby wysłać krótkie zgłoszenie (system operacyjny, wykonane czynności, co przestało działać, bez zrzutu stanu), użyj [formularza testera](https://mercury-cli.ai/report) albo `/bug --short <what you tried>` w Mercury. Uruchom `/bug <what happened>`, aby podejrzeć i wysłać pełne zgłoszenie przez uwierzytelniony GitHub CLI (`gh`), albo otwórz zgłoszenie (issue), podając wynik `--version`, system operacyjny, terminal, kroki i `mercury health --json` (`node dist/mercury.mjs health --json` dla kompilacji ze źródeł). Problemy bezpieczeństwa zgłaszaj prywatnie przez zakładkę Security repozytorium ([SECURITY.md](../../SECURITY.md)). Informacje o pull requestach i kontrolach znajdziesz w [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licencja

Mercury CLI jest udostępniany na licencji Apache License 2.0 (`Apache-2.0`). Zobacz [LICENSE.md](../../LICENSE.md). Zestawy SDK dla TypeScript i Pythona są objęte tą samą licencją ([sdk/LICENSE](../../sdk/LICENSE) i [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Korzystanie z nazwy i znaków towarowych Mercury określa [polityka znaku towarowego](../../TRADEMARKS.md).
Dołączone licencje innych podmiotów są wymienione w
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
