<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Un environnement natif pour le terminal destiné aux agents de développement IA dans vos propres dépôts git (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="site web mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="version npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="statut du workflow de publication" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="licence Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="étoiles GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Un agent lit et modifie des fichiers, exécute des commandes shell, parcourt pas à pas les tests et les débogueurs, puis vérifie les résultats. Vous choisissez le fournisseur de modèles, le modèle et ce que l'agent est autorisé à faire. Une nouvelle session apprend comment la précédente s'est terminée et ce qui lui a été demandé en dernier, et lit vos règles épinglées ; `/handoff` clôt une session avec une note pour la suivante et la démarre.

![Recherche structurelle qui a trouvé 3 appels à console.log d'après leur forme dans 3 fichiers, et édition structurelle qui les a réécrits en logger.debug lors d'un essai à blanc avant d'appliquer la modification](../media/syntax-search-edit-clean.gif)

Mercury est open source sous licence Apache 2.0. Il en va de même pour les SDK [sdk/](../../sdk/) et [sdk-py/](../../sdk-py/).

## Installation

Les archives de release pour Mac à puce Apple et Mac Intel, Linux x64 et arm64, et Windows x64 et arm64 incluent Node et ripgrep (le seul outil à installer séparément est `git`) :

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Pour exécuter une archive Windows sans l'installer, extrayez-la et lancez `mercury\mercury.exe` depuis PowerShell ou l'Invite de commandes. L'archive contient aussi `mercury.cmd` et `mercury.ps1`.

Les adresses d'installation tiennent un décompte approximatif des requêtes de script par source et par jour UTC (elles ne comptent pas les installations terminées). Le compteur ne conserve ni adresse IP, ni chaîne user-agent, ni cookie. Ouvrez un nouveau terminal (ou exécutez la ligne `export PATH=…` affichée par l'installateur shell), puis vérifiez l'installation avec `mercury --version`. Lancez `mercury` dans un dépôt. Consultez [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) et [AGENTS.md](../../AGENTS.md) pour `mercury update`, la vérification des releases, les prérequis et la compilation depuis les sources.

## Ce qui est inclus

- **Fournisseurs de modèles, `/llmhost` et `/localsetup` :** restez connecté à tous vos fournisseurs en même temps : 24 familles de fournisseurs (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), les hôtes à clé API et connexions répertoriés dans [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), ou vos propres poids locaux ou hébergés, et changez de modèle en cours de conversation ; les nouvelles sessions utilisent par défaut le fournisseur connecté en dernier. Les hôtes qui prennent chacun une clé API apparaissent dans `/model` sous la forme `compat/<id>/<model>` une fois leur clé définie dans `/logins` ou via sa variable d'environnement. Louez ou hébergez des poids avec `/llmhost` et `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), connectez Ollama, LM Studio, vLLM ou llama.cpp avec `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), et consultez [docs/ENGINES.md](../ENGINES.md) pour les connexions et le routage.
- **Le flux quotidien, Session Manager et crewmates :** le lancement interactif ouvre l'écran d'accueil (New Session, Continue Last Session dès qu'un historique de sessions existe, Logins/Keys, Session Manager, Boot Menu, qui regroupe MCPs & Skills et Agents pour la session suivante, et Profiles ; utilisez `/health`, `/schedule` et `/sessions` dans une conversation) ; lancez des sessions parallèles sur `/concourse` et déléguez à des crewmates multi-fournisseurs (`Crewmate`) dans des copies de travail `git worktree` isolées avec des baux sur les fichiers du projet ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **CLI headless et runner JSON-RPC :** exécutez des prompts ponctuels avec `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), ou hébergez des sessions multi-tours sur stdio avec `mercury runner` et les SDK TypeScript et Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Mémoire de projet RAG hybride Mneme :** embeddings sémantiques BGE locaux de 118 Mo (`bge-base-en-v1.5`, inclus dans chaque archive de release et compilé pour sa plateforme) fusionnés avec le classement par mots BM25, suivi des citations, règles épinglées mot pour mot, contrôles de contradiction, notes de passation de session et graphe `/memory page` dans le navigateur ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST pour 57 langages, débogueur DAP et cellules `Eval` :** modifications ancrées sur plusieurs fichiers ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), navigation LSP et refactorisations avec aperçu ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), recherche et réécriture tree-sitter pour 57 langages ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), exécution pas à pas via le Debug Adapter Protocol pour les tests Python, JS/TS, Go et Rust en échec ([docs/DEBUGGER.md](../DEBUGGER.md)), et cellules de code Python et JavaScript persistantes avec exemples dans le navigateur ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` sans clé et `WebFetch` en markdown :** fonctionne en cascade via la recherche native du fournisseur, les clés Brave ou Tavily, les API officielles (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG et DuckDuckGo sans clé, et lit les pages publiques en markdown dans une limite de 38 000 caractères par appel ([docs/ENGINES.md](../ENGINES.md)).
- **Contrôle du bureau, voix Whisper, Saturn, vidéo et passerelles vers les éditeurs :** contrôle du bureau avec `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), dictée Whisper locale avec `/voice` ([docs/VOICE.md](../VOICE.md)), planifications récurrentes ou ponctuelles avec `/schedule` ([docs/SATURN.md](../SATURN.md)), génération de vidéos MiniMax ([docs/VIDEO.md](../VIDEO.md)), et passerelles pour VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) et [Aseprite](../ASEPRITE-BRIDGE.md).

[docs/README.md](../README.md) répertorie chaque document ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Commandes slash

`/help` affiche les commandes interactives utilisables et `/palette` permet d'y effectuer une recherche (`MERCURY_SAMPLES=1` ajoute `/samples` sous `current work`) :

| Domaine | Commandes |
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

| Commande | Ce qu'elle fait |
| --- | --- |
| `/imagesetup` | Configurer les modèles locaux d'image et de vidéo. |
| `/llmhost` | Choisir un modèle à louer chez Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda ou DigitalOcean. Ou l'exécuter sur votre propre ordinateur. Ou connecter un serveur existant. |
| `/cloud` | Exécuter la CI de ce projet ou un agent Mercury sur une machine Linux que vous louez ou possédez, et récupérer le résultat. Les clés de modèles et les connexions restent sur cet ordinateur. |
| `/restart` | Basculer cette conversation sur la version de Mercury installée (arrête les watches en cours et les shells d'arrière-plan). |
| `/mcp` | Inspecter les serveurs, se connecter, consulter les outils et paramètres de chaque serveur. Se reconnecter, ou activer ou désactiver un serveur pour cette conversation. |

## Auteur

Développé par **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Signaler un problème

Pour un signalement rapide (système d'exploitation, ce que vous avez fait, ce qui a échoué, sans dump de diagnostic), utilisez [le formulaire pour testeurs](https://mercury-cli.ai/report) ou `/bug --short <what you tried>` dans Mercury. Exécutez `/bug <what happened>` pour prévisualiser et soumettre un rapport complet via votre GitHub CLI (`gh`) connectée, ou ouvrez une issue avec la sortie de `--version`, votre système d'exploitation, votre terminal, les étapes et `mercury health --json` (`node dist/mercury.mjs health --json` pour une compilation depuis les sources). Pour les problèmes de sécurité, veuillez effectuer un signalement privé via l'onglet Security du dépôt ([SECURITY.md](../../SECURITY.md)). Pour les pull requests et les vérifications, consultez [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Licence

Mercury CLI est placé sous la licence Apache 2.0 (`Apache-2.0`). Voir [LICENSE.md](../../LICENSE.md). Les SDK TypeScript et Python sont placés sous la même licence ([sdk/LICENSE](../../sdk/LICENSE) et [sdk-py/LICENSE](../../sdk-py/LICENSE)).

La [politique de marque](../../TRADEMARKS.md) régit l'usage du nom et des marques Mercury. Les licences tierces incluses sont listées dans [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
