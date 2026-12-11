<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Terminalsko okruženje za AI programerske agente u vašim vlastitim git repozitorijima (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="web stranica mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="npm verzija" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="status workflowa za izdanja" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licenca Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="GitHub zvjezdice" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Agent čita i uređuje datoteke, izvršava shell naredbe, prolazi korak po korak kroz testove, koristi debuggere te provjerava rezultate. Vi birate dobavljača modela, model i šta agent smije raditi. Nova sesija saznaje kako je prethodna završila i šta je od nje posljednje traženo, te čita vaša zakačena pravila; `/handoff` završava sesiju bilješkom za sljedeću i pokreće je.

![Strukturna pretraga koja je pronašla 3 poziva console.log po strukturi u 3 datoteke i strukturno uređivanje koje ih je prepisalo u logger.debug u probnom režimu, a zatim primijenilo promjenu](../media/syntax-search-edit-clean.gif)

Mercury je otvorenog koda pod licencom Apache License 2.0. Pod istom licencom su i SDK-ovi u [sdk/](../../sdk/) i [sdk-py/](../../sdk-py/).

## Instalacija

Arhive izdanja za Mac računare s Apple silicon i Intel čipovima, Linux x64 i arm64 te Windows x64 i arm64 dolaze s Node-om i ripgrep-om (jedino što vam treba zasebno je `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Da biste pokrenuli Windows arhivu bez instalacije, raspakujte je i pokrenite `mercury\mercury.exe` iz PowerShell-a ili Command Prompt-a. Arhiva sadrži i `mercury.cmd` i `mercury.ps1`.

Adrese za instalaciju čuvaju približan broj zahtjeva za skriptama po izvoru i UTC danu (završene instalacije se ne broje). Brojač ne čuva IP adresu, user-agent string niti kolačić. Otvorite novi terminal (ili pokrenite liniju `export PATH=…` iz ispisa shell instalera) i provjerite `mercury --version`. Pokrenite `mercury` u repozitoriju. Pročitajte [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) i [AGENTS.md](../../AGENTS.md) za `mercury update`, provjeru izdanja, zahtjeve i izgradnju iz izvornog koda.

## Šta sadrži

- **Dobavljači modela, `/llmhost` i `/localsetup`:** budite istovremeno prijavljeni kod svih dobavljača: 24 porodice dobavljača (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), hostove s API ključem i načine prijave koje navodi [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), ili vlastite lokalne odnosno hostovane težine, i mijenjajte modele usred razgovora; nove sesije podrazumijevano koriste dobavljača kojeg ste posljednjeg povezali. Hostovi koji primaju po jedan API ključ prikazuju se u `/model` kao `compat/<id>/<model>` čim se njihov ključ postavi u `/logins` ili preko odgovarajuće varijable okruženja. Iznajmite ili hostujte težine pomoću `/llmhost` i `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), povežite Ollama, LM Studio, vLLM ili llama.cpp pomoću `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), a za prijavu i usmjeravanje pogledajte [docs/ENGINES.md](../ENGINES.md).
- **Svakodnevni tok rada, Session Manager i crewmate-ovi:** interaktivno pokretanje otvara početni ekran (New Session, Continue Last Session kada postoji historija sesija, Logins/Keys, Session Manager, Boot Menu koji sadrži MCPs & Skills i Agents za sljedeću sesiju, te Profiles; unutar razgovora koristite `/health`, `/schedule` i `/sessions`); pokrećite paralelne sesije na `/concourse` i delegirajte zadatke crewmate-ovima kod različitih dobavljača (`Crewmate`) u izolovanim `git worktree` kopijama s privremenim zaključavanjem (lease) datoteka projekta ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI i JSON-RPC runner:** pokrećite jednokratne promptove pomoću `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), ili hostujte sesije u više koraka preko stdio-a pomoću `mercury runner` i TypeScript i Python SDK-ova ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mneme hibridna RAG memorija projekta:** semantički embeddinzi BGE od 118 MB na uređaju (`bge-base-en-v1.5`, uključeni u svaku arhivu izdanja i izgrađeni za njenu platformu) spojeni s rangiranjem riječi po BM25, praćenjem citata, pravilima zakačenim doslovno, provjerama proturječnosti, bilješkama za predaju konteksta između sesija i grafom u pregledniku `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST za 57 jezika, DAP debugger i `Eval` ćelije:** izmjene više datoteka sa sidrima ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), LSP navigacija i refaktorisanja s pretpregledom ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), tree-sitter pretraga i prepisivanje za 57 jezika ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), debugiranje korak po korak preko Debug Adapter Protocol-a za neuspjele testove u Pythonu, JS/TS-u, Go-u i Rustu ([docs/DEBUGGER.md](../DEBUGGER.md)), te ćelije koda u Pythonu i JavaScriptu koje čuvaju stanje, s primjerima u pregledniku ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` bez ključa i `WebFetch` u markdownu:** prolazi kaskadom kroz nativnu pretragu dobavljača, ključeve Brave ili Tavily, zvanične API-je (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG i DuckDuckGo bez ključa, te čita javne stranice kao markdown unutar ograničenja od 38.000 znakova po pozivu ([docs/ENGINES.md](../ENGINES.md)).
- **Upravljanje računarom, Whisper glas, Saturn, video i mostovi za editore:** upravljanje desktopom pomoću `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), Whisper diktiranje na uređaju pomoću `/voice` ([docs/VOICE.md](../VOICE.md)), ponavljajući ili jednokratni zakazani zadaci pomoću `/schedule` ([docs/SATURN.md](../SATURN.md)), MiniMax generisanje videa ([docs/VIDEO.md](../VIDEO.md)), te mostovi za VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) i [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) navodi sve dokumente ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Slash naredbe

`/help` prikazuje interaktivne naredbe koje možete koristiti, a `/palette` ih pretražuje (`MERCURY_SAMPLES=1` dodaje `/samples` pod `current work`):

| Oblast | Naredbe |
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

| Naredba | Šta radi |
| --- | --- |
| `/imagesetup` | Podesite lokalne modele za slike i video. |
| `/llmhost` | Odaberite model za iznajmljivanje od dobavljača Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda ili DigitalOcean. Ili ga pokrenite na vlastitom računaru. Ili povežite postojeći server. |
| `/cloud` | Pokrenite CI ovog projekta ili Mercury agenta na Linux mašini koju iznajmljujete ili posjedujete i dobijte rezultat nazad. Ključevi modela i prijave ostaju na ovom računaru. |
| `/restart` | Prebacite ovaj razgovor na instaliranu verziju Mercury-ja (zaustavlja aktivne procese praćenja (watch) i pozadinske shell procese). |
| `/mcp` | Pregledajte servere, prijavite se, pogledajte alate i parametre svakog servera. Ponovo se povežite ili uključite/isključite server za ovaj razgovor. |

## Autor

Razvio **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Prijavljivanje problema

Za brz izvještaj (OS, šta ste radili, šta se pokvarilo, bez dijagnostičkog ispisa) koristite [formular za testere](https://mercury-cli.ai/report) ili `/bug --short <what you tried>` u Mercury-ju. Pokrenite `/bug <what happened>` kako biste pregledali i poslali puni izvještaj preko autorizovanog GitHub CLI-ja (`gh`), ili otvorite issue uz ispis `--version`, OS, terminal, korake i `mercury health --json` (`node dist/mercury.mjs health --json` za izgradnju iz izvornog koda). Sigurnosne probleme prijavite privatno preko kartice Security u repozitoriju ([SECURITY.md](../../SECURITY.md)). Za pull request-ove i provjere pogledajte [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licenca

Mercury CLI je licenciran pod licencom Apache License 2.0 (`Apache-2.0`). Pogledajte [LICENSE.md](../../LICENSE.md). TypeScript i Python SDK-ovi licencirani su pod istom licencom ([sdk/LICENSE](../../sdk/LICENSE) i [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Upotreba imena i zaštitnih znakova Mercury-ja uređena je [politikom zaštitnih znakova](../../TRADEMARKS.md).
Ugrađene licence trećih strana navedene su u
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
