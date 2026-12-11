<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Um ambiente nativo de terminal para agentes de programação com IA nos seus próprios repositórios git (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="site mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="versão no npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="status do fluxo de release" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licença Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="estrelas no GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Um agente lê e edita arquivos, executa comandos de shell, percorre testes e depuradores passo a passo e verifica os resultados. Você escolhe o provedor do modelo, o modelo e o que o agente pode fazer. Uma nova sessão fica sabendo como a anterior terminou e qual foi o último pedido feito a ela, e lê as suas regras fixadas; `/handoff` encerra uma sessão com uma nota para a seguinte e a inicia.

![Busca estrutural que encontrou 3 chamadas a console.log pela estrutura em 3 arquivos e edição estrutural que as reescreveu para logger.debug em modo de simulação e depois aplicou a alteração](../media/syntax-search-edit-clean.gif)

O Mercury é de código aberto sob a Apache License 2.0. O mesmo vale para os SDKs [sdk/](../../sdk/) e [sdk-py/](../../sdk-py/).

## Instalação

Os pacotes de release para Macs com Apple Silicon e Intel, Linux x64 e arm64 e Windows x64 e arm64 já vêm com Node e ripgrep (a única coisa necessária separadamente é o `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Para executar um pacote compactado do Windows sem instalá-lo, extraia-o e execute `mercury\mercury.exe` no PowerShell ou no Prompt de Comando. O pacote também contém `mercury.cmd` e `mercury.ps1`.

Os endereços de instalação mantêm uma contagem aproximada de requisições de script por origem e por dia UTC (não contam instalações concluídas). O contador não guarda endereço IP, string de user-agent nem cookie. Abra um terminal novo (ou execute a linha `export PATH=…` exibida pelo instalador de shell) e verifique a instalação com `mercury --version`. Execute `mercury` em um repositório. Leia [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) e [AGENTS.md](../../AGENTS.md) para ver `mercury update`, verificação de releases, requisitos e compilação a partir do código-fonte.

## O que inclui

- **Provedores de modelos, `/llmhost` e `/localsetup`:** mantenha todos os provedores conectados ao mesmo tempo: 24 famílias de provedores (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), os hosts com chave de API e logins listados em [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), ou os seus próprios pesos locais ou hospedados, e troque de modelo no meio do chat; novas sessões usam por padrão o provedor conectado mais recentemente. Hosts que usam uma chave de API cada aparecem em `/model` como `compat/<id>/<model>` assim que a chave é definida em `/logins` ou pela respectiva variável de ambiente. Alugue ou hospede pesos com `/llmhost` e `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), conecte Ollama, LM Studio, vLLM ou llama.cpp com `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)) e consulte [docs/ENGINES.md](../ENGINES.md) para logins e roteamento.
- **O fluxo diário, Session Manager e crewmates:** inicializações interativas abrem a tela inicial (New Session, Continue Last Session assim que houver histórico de sessões, Logins/Keys, Session Manager, Boot Menu, que reúne MCPs & Skills e Agents para a próxima sessão, e Profiles; use `/health`, `/schedule` e `/sessions` dentro de um chat); execute sessões paralelas em `/concourse` e delegue a crewmates de diferentes provedores (`Crewmate`) em checkouts isolados de `git worktree` com reservas de arquivos do projeto ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **CLI headless e runner JSON-RPC:** execute prompts pontuais com `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), ou hospede sessões de vários turnos sobre stdio com `mercury runner` e os SDKs de TypeScript e Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Memória de projeto RAG híbrida do Mneme:** embeddings semânticos BGE de 118 MB no próprio dispositivo (`bge-base-en-v1.5`, incluído em cada pacote de release e compilado para a sua plataforma) combinados com ranking de palavras BM25, rastreamento de citações, regras fixadas literalmente, verificações de contradição, notas de handoff de sessão e o grafo no navegador `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST de 57 linguagens, depurador DAP e células `Eval`:** edições ancoradas em vários arquivos ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), navegação LSP e refatorações com pré-visualização ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), busca e reescrita com tree-sitter em 57 linguagens ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), depuração passo a passo via Debug Adapter Protocol para testes que falham em Python, JS/TS, Go e Rust ([docs/DEBUGGER.md](../DEBUGGER.md)) e células de código persistentes em Python e JavaScript com exemplos no navegador ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` sem chave e `WebFetch` em markdown:** percorre em cascata a busca nativa do provedor, chaves do Brave ou do Tavily, APIs oficiais (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG e DuckDuckGo sem chave, e lê páginas públicas em markdown dentro de um limite de 38.000 caracteres por chamada ([docs/ENGINES.md](../ENGINES.md)).
- **Controle de desktop, voz com Whisper, Saturn, vídeo e integrações com editores:** controle de desktop com `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), ditado com Whisper no próprio dispositivo via `/voice` ([docs/VOICE.md](../VOICE.md)), agendamentos recorrentes ou únicos com `/schedule` ([docs/SATURN.md](../SATURN.md)), geração de vídeo MiniMax ([docs/VIDEO.md](../VIDEO.md)) e integrações para VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) e [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) lista todos os documentos ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Comandos slash

`/help` mostra os comandos interativos que você pode usar e `/palette` pesquisa neles (`MERCURY_SAMPLES=1` libera `/samples` em `current work`):

| Categoria | Comandos |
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

| Comando | O que faz |
| --- | --- |
| `/imagesetup` | Configure modelos locais de imagem e vídeo. |
| `/llmhost` | Escolha um modelo para alugar em Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda ou DigitalOcean. Ou execute-o no seu próprio computador. Ou conecte um servidor existente. |
| `/cloud` | Execute o CI deste projeto ou um agente do Mercury em uma máquina Linux que você aluga ou possui e receba o resultado de volta. As chaves de modelos e os logins ficam neste computador. |
| `/restart` | Troque este chat para a compilação instalada do Mercury (interrompe processos em modo watch e shells em segundo plano). |
| `/mcp` | Inspecione servidores, faça login e veja as ferramentas e parâmetros de cada servidor. Reconecte ou ative e desative um servidor para este chat. |

## Autor

Desenvolvido por **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Informar um problema

Para um relato rápido (sistema operacional, o que você fez, o que quebrou, sem dump de diagnóstico), use [o formulário para testers](https://mercury-cli.ai/report) ou `/bug --short <what you tried>` no Mercury. Execute `/bug <what happened>` para visualizar e enviar um relatório completo usando a sua GitHub CLI (`gh`) conectada, ou abra uma issue com a saída de `--version`, sistema operacional, terminal, passos e `mercury health --json` (`node dist/mercury.mjs health --json` para uma compilação a partir do código-fonte). Para problemas de segurança, reporte de forma privada pela aba Security do repositório ([SECURITY.md](../../SECURITY.md)). Para pull requests e verificações, consulte [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licença

O Mercury CLI é licenciado sob a Apache License 2.0 (`Apache-2.0`). Veja [LICENSE.md](../../LICENSE.md). Os SDKs de TypeScript e Python são licenciados sob a mesma licença ([sdk/LICENSE](../../sdk/LICENSE) e [sdk-py/LICENSE](../../sdk-py/LICENSE)).

A [política de marcas](../../TRADEMARKS.md) rege o uso do nome e das marcas do Mercury. As licenças de terceiros incluídas estão listadas em [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
