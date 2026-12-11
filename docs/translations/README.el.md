<h1 align="center">
  <a href="https://mercury-cli.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="../media/wordmark-cli-dark.png">
      <img src="../media/wordmark-cli-light.png" alt="Mercury CLI" width="420">
    </picture>
  </a>
</h1>

<p align="center">
  Εγγενές περιβάλλον τερματικού για πράκτορες AI προγραμματισμού μέσα στα δικά σας αποθετήρια git (macOS, Linux, Windows).
</p>

<p align="center">
  <a href="https://mercury-cli.ai"><img alt="ιστότοπος mercury-cli.ai" src="https://img.shields.io/badge/website-mercury--cli.ai-4d7ae2?style=flat"></a>
  <a href="https://www.npmjs.com/package/mercury-tech-cli"><img alt="έκδοση npm" src="https://img.shields.io/npm/v/mercury-tech-cli?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI/actions/workflows/private-release.yml"><img alt="κατάσταση ροής εκδόσεων" src="https://img.shields.io/github/actions/workflow/status/Whq02/MercuryCLI/private-release.yml?style=flat&label=release"></a>
  <a href="../../LICENSE.md"><img alt="άδεια χρήσης Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat"></a>
  <a href="https://github.com/Whq02/MercuryCLI"><img alt="αστέρια GitHub" src="https://img.shields.io/github/stars/Whq02/MercuryCLI?style=flat"></a>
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

Ο πράκτορας διαβάζει και επεξεργάζεται αρχεία, εκτελεί εντολές shell, εκτελεί βήμα προς βήμα δοκιμές, χρησιμοποιεί αποσφαλματωτές και ελέγχει τα αποτελέσματα. Εσείς επιλέγετε τον πάροχο μοντέλων, το μοντέλο και τι επιτρέπεται να κάνει ο πράκτορας. Μια νέα συνεδρία ενημερώνεται για το πώς τελείωσε η προηγούμενη και τι της ζητήθηκε τελευταία, και διαβάζει τους καρφιτσωμένους κανόνες σας· το `/handoff` κλείνει μια συνεδρία με μια σημείωση για την επόμενη και την ξεκινά.

![Δομική αναζήτηση που εντόπισε 3 κλήσεις console.log με βάση τη μορφή τους σε 3 αρχεία και δομική επεξεργασία που τις ξανάγραψε ως logger.debug σε δοκιμαστική εκτέλεση και έπειτα εφάρμοσε την αλλαγή](../media/syntax-search-edit-clean.gif)

Το Mercury είναι ανοιχτού κώδικα υπό την Apache License 2.0. Το ίδιο ισχύει και για τα SDK στα [sdk/](../../sdk/) και [sdk-py/](../../sdk-py/).

## Εγκατάσταση

Τα συμπιεσμένα αρχεία έκδοσης για Mac με Apple silicon και Intel, Linux x64 και arm64, καθώς και Windows x64 και arm64 περιλαμβάνουν Node και ripgrep (το μόνο που χρειάζεστε ξεχωριστά είναι το `git`):

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

Για να εκτελέσετε ένα συμπιεσμένο αρχείο των Windows χωρίς να το εγκαταστήσετε, αποσυμπιέστε το και εκτελέστε `mercury\mercury.exe` από το PowerShell ή τη Γραμμή εντολών (Command Prompt). Το πακέτο περιέχει επίσης τα `mercury.cmd` και `mercury.ps1`.

Οι διευθύνσεις εγκατάστασης τηρούν προσεγγιστική μέτρηση των αιτημάτων script ανά πηγή και ημέρα UTC (δεν μετρώνται οι ολοκληρωμένες εγκαταστάσεις). Ο μετρητής δεν αποθηκεύει διεύθυνση IP, συμβολοσειρά user-agent ή cookie. Ανοίξτε ένα νέο τερματικό (ή εκτελέστε τη γραμμή `export PATH=…` από την έξοδο του script εγκατάστασης) και επαληθεύστε με `mercury --version`. Εκτελέστε `mercury` μέσα σε ένα αποθετήριο. Διαβάστε τα [docs/INSTALL.md](../INSTALL.md), [docs/INSTALL-WINDOWS-FROM-SOURCE.md](../INSTALL-WINDOWS-FROM-SOURCE.md) και [AGENTS.md](../../AGENTS.md) για το `mercury update`, την επαλήθευση εκδόσεων, τις απαιτήσεις και τη μεταγλώττιση από τον πηγαίο κώδικα.

## Τι περιλαμβάνει

- **Πάροχοι μοντέλων, `/llmhost` και `/localsetup`:** κρατήστε όλους τους παρόχους συνδεδεμένους ταυτόχρονα — 24 οικογένειες παρόχων (OpenAI, Anthropic, Google, DeepSeek, Moonshot, Z.AI, OpenRouter, Hugging Face, xAI, Meta, Mistral, Nous Portal, OpenCode Zen, Qwen, MiniMax, Together AI, Cohere, Groq, Cerebras, Fireworks AI, Melious AI, OrcaRouter, Devin, Amazon Bedrock), τις υπηρεσίες φιλοξενίας με κλειδί API και τις συνδέσεις που παραθέτει το [docs/ENGINES.md](../ENGINES.md#built-in-key-hosts), ή τα δικά σας τοπικά ή φιλοξενούμενα βάρη — και αλλάζετε μοντέλα μέσα στη συνομιλία· οι νέες συνεδρίες χρησιμοποιούν εξ ορισμού τον πάροχο που συνδέσατε πιο πρόσφατα. Οι υπηρεσίες φιλοξενίας που δέχονται από ένα κλειδί API εμφανίζονται στο `/model` ως `compat/<id>/<model>` μόλις οριστεί το κλειδί τους στο `/logins` ή μέσω της μεταβλητής περιβάλλοντός τους. Νοικιάστε ή φιλοξενήστε βάρη με τα `/llmhost` και `mercury host` ([docs/LLM-HOST.md](../LLM-HOST.md)), συνδέστε τα Ollama, LM Studio, vLLM ή llama.cpp με το `/localsetup` ([docs/LOCAL-SETUP.md](../LOCAL-SETUP.md)), και δείτε το [docs/ENGINES.md](../ENGINES.md) για συνδέσεις και δρομολόγηση.
- **Η καθημερινή ροή, Session Manager και crewmates:** η διαδραστική εκκίνηση ανοίγει την αρχική οθόνη (New Session, Continue Last Session μόλις υπάρξει ιστορικό συνεδριών, Logins/Keys, Session Manager, Boot Menu, που περιέχει τα MCPs & Skills και Agents για την επόμενη συνεδρία, και Profiles· μέσα στη συνομιλία χρησιμοποιήστε τα `/health`, `/schedule` και `/sessions`)· εκτελέστε παράλληλες συνεδρίες στο `/concourse` και αναθέστε εργασία σε crewmates διαφορετικών παρόχων (`Crewmate`) σε απομονωμένα αντίγραφα εργασίας `git worktree` με προσωρινά κλειδώματα (leases) αρχείων έργου ([docs/SESSIONS.md](../SESSIONS.md), [docs/CREW.md](../CREW.md)).
- **Headless CLI και JSON-RPC runner:** εκτελέστε μεμονωμένα prompts με το `mercury run "<prompt>"` (`--format text|json|rows`, `--input rows`, `--partial`), ή φιλοξενήστε συνεδρίες πολλών βημάτων μέσω stdio με το `mercury runner` και τα SDK TypeScript και Python ([docs/AUTOMATION.md](../AUTOMATION.md), [sdk/](../../sdk/), [sdk-py/](../../sdk-py/)).
- **Υβριδική μνήμη έργου RAG Mneme:** σημασιολογικά embeddings BGE 118 MB που εκτελούνται στη συσκευή (`bge-base-en-v1.5`, περιλαμβάνονται σε κάθε πακέτο έκδοσης, μεταγλωττισμένα για την πλατφόρμα του), σε συνδυασμό με κατάταξη λέξεων BM25, παρακολούθηση αναφορών, καρφιτσωμένους κανόνες αυτολεξεί, ελέγχους αντιφάσεων, σημειώσεις παράδοσης πλαισίου μεταξύ συνεδριών και το γράφημα στον browser `/memory page` ([docs/MNEME.md](../MNEME.md), [docs/MEMORY-FINDINGS.md](../MEMORY-FINDINGS.md)).
- **LSP, AST για 57 γλώσσες, αποσφαλματωτής DAP και κελιά `Eval`:** αγκυρωμένες επεξεργασίες πολλών αρχείων ([docs/CHANGE-TRANSACTIONS.md](../CHANGE-TRANSACTIONS.md)), πλοήγηση LSP και αναδιαρθρώσεις κώδικα με προεπισκόπηση ([docs/LANGUAGE-SERVICE.md](../LANGUAGE-SERVICE.md)), αναζήτηση και επανεγγραφή με tree-sitter σε 57 γλώσσες ([docs/STRUCTURAL-PATTERNS.md](../STRUCTURAL-PATTERNS.md)), βηματική εκτέλεση μέσω Debug Adapter Protocol για αποτυχημένες δοκιμές σε Python, JS/TS, Go και Rust ([docs/DEBUGGER.md](../DEBUGGER.md)), καθώς και κελιά κώδικα σε Python και JavaScript που διατηρούν την κατάστασή τους, με παραδείγματα στον browser ([docs/EVAL.md](../EVAL.md), [docs/SAMPLES.md](../SAMPLES.md)).
- **`WebSearch` χωρίς κλειδιά και `WebFetch` σε markdown:** περνά διαδοχικά από την εγγενή αναζήτηση του παρόχου, κλειδιά Brave ή Tavily, επίσημα API (Stack Exchange, npm, PyPI, crates.io, GitHub, Hacker News, Wikipedia), SearXNG και DuckDuckGo χωρίς κλειδί, και διαβάζει δημόσιες σελίδες ως markdown εντός ορίου 38.000 χαρακτήρων ανά κλήση ([docs/ENGINES.md](../ENGINES.md)).
- **Έλεγχος υπολογιστή, φωνητική είσοδος Whisper, Saturn, βίντεο και γέφυρες για editors:** έλεγχος επιφάνειας εργασίας με το `Computer` ([docs/COMPUTER-USE.md](../COMPUTER-USE.md)), υπαγόρευση Whisper στη συσκευή με το `/voice` ([docs/VOICE.md](../VOICE.md)), επαναλαμβανόμενα ή εφάπαξ χρονοπρογράμματα με το `/schedule` ([docs/SATURN.md](../SATURN.md)), δημιουργία βίντεο MiniMax ([docs/VIDEO.md](../VIDEO.md)), καθώς και γέφυρες για VS Code (`mercury acp`), [Unity](../UNITY-BRIDGE.md), [Blender](../BLENDER-BRIDGE.md), [Godot](../VULCAN-GODOT-TOOLS.md) και [Aseprite](../ASEPRITE-BRIDGE.md).

Το [docs/README.md](../README.md) παραθέτει όλα τα έγγραφα ([docs/TRUST.md](../TRUST.md), [docs/KIT.md](../KIT.md), [docs/EXTENSIONS.md](../EXTENSIONS.md), [docs/HEALTH-CERTIFICATE.md](../HEALTH-CERTIFICATE.md), [docs/APOLLO-MODE.md](../APOLLO-MODE.md), [docs/DURABILITY.md](../DURABILITY.md), [docs/COMPATIBILITY.md](../COMPATIBILITY.md)).

## Εντολές slash

Το `/help` εμφανίζει τις διαδραστικές εντολές που μπορείτε να χρησιμοποιήσετε και το `/palette` κάνει αναζήτηση σε αυτές (το `MERCURY_SAMPLES=1` προσθέτει το `/samples` στην ενότητα `current work`):

| Ενότητα | Εντολές |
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

| Εντολή | Τι κάνει |
| --- | --- |
| `/imagesetup` | Ρυθμίστε τοπικά μοντέλα εικόνας και βίντεο. |
| `/llmhost` | Επιλέξτε ένα μοντέλο για ενοικίαση από τα Runpod, Vast.ai, Lambda, Hugging Face Inference Endpoints, Hyperstack, Verda ή DigitalOcean. Ή εκτελέστε το στον δικό σας υπολογιστή. Ή συνδέστε έναν υπάρχοντα διακομιστή. |
| `/cloud` | Εκτελέστε το CI αυτού του έργου ή έναν πράκτορα Mercury σε ένα μηχάνημα Linux που νοικιάζετε ή σας ανήκει και λάβετε πίσω το αποτέλεσμα. Τα κλειδιά μοντέλων και οι συνδέσεις παραμένουν σε αυτόν τον υπολογιστή. |
| `/restart` | Μεταφέρετε αυτή τη συνομιλία στην εγκατεστημένη έκδοση του Mercury (σταματά τις ενεργές διεργασίες παρακολούθησης (watches) και τα shell παρασκηνίου). |
| `/mcp` | Ελέγξτε διακομιστές, συνδεθείτε, δείτε τα εργαλεία και τις παραμέτρους κάθε διακομιστή. Επανασυνδεθείτε ή ενεργοποιήστε/απενεργοποιήστε έναν διακομιστή για αυτή τη συνομιλία. |

## Δημιουργός

Ανάπτυξη από τον **Waleed Al Qusous** ([@dubsthedev](https://x.com/dubsthedev)). [GitHub](https://github.com/Whq02) · [mercury-cli.ai](https://mercury-cli.ai)

## Αναφορά προβλήματος

Για γρήγορη αναφορά (λειτουργικό σύστημα, τι κάνατε, τι χάλασε, χωρίς αποτύπωση διαγνωστικών) χρησιμοποιήστε [τη φόρμα δοκιμαστών](https://mercury-cli.ai/report) ή το `/bug --short <what you tried>` μέσα στο Mercury. Εκτελέστε `/bug <what happened>` για προεπισκόπηση και υποβολή πλήρους αναφοράς μέσω του GitHub CLI (`gh`) στο οποίο έχετε συνδεθεί, ή ανοίξτε ένα ζήτημα (issue) με την έξοδο του `--version`, το λειτουργικό σύστημα, το τερματικό, τα βήματα και το `mercury health --json` (`node dist/mercury.mjs health --json` για μεταγλώττιση από τον πηγαίο κώδικα). Για προβλήματα ασφαλείας, αναφέρετέ τα ιδιωτικά μέσω της καρτέλας Security του αποθετηρίου ([SECURITY.md](../../SECURITY.md)). Για pull requests και ελέγχους, δείτε το [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Άδεια χρήσης

Το Mercury CLI διατίθεται υπό την Apache License 2.0 (`Apache-2.0`). Δείτε το [LICENSE.md](../../LICENSE.md). Τα SDK TypeScript και Python διατίθενται υπό την ίδια άδεια ([sdk/LICENSE](../../sdk/LICENSE) και [sdk-py/LICENSE](../../sdk-py/LICENSE)).

Η χρήση του ονόματος και των σημάτων του Mercury καλύπτεται από την [πολιτική εμπορικών σημάτων](../../TRADEMARKS.md).
Οι ενσωματωμένες άδειες τρίτων αναγράφονται στο
[THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
