# Local models: `/localsetup`

`/localsetup` opens on the models you can run here, grouped by where they come
from, the way `/model` lists models by provider. The cursor opens on the row of
the model you are using when the list holds it, and at the top otherwise. Arrow
keys move, Enter acts on the row under the cursor, `→` and `←` fold a group, and
typing searches. Escape clears a search, then keeps your current model and
closes.

The line above the groups is this machine: its memory, the share models may use,
what is free now, the llama.cpp that Enter takes first (a `llama-server` you
named, then Mercury's own folder, `PATH`, Homebrew) and whether Ollama is
installed. On a Mac the share is Metal's working-set limit. Elsewhere it is the
memory of the device that llama.cpp serves on, by its own list of devices: a
graphics card less a tenth of its memory (1 GiB at most), or all the memory
where it lists no card or no llama.cpp is found. A file larger than that
share reads `does not fit` before anything is asked. Off the Mac, no file is
refused for its size until a llama.cpp is found, and a file that llama.cpp
keeps partly off a card is left for it to answer. A row that does not fit says
what it needs and what it was measured against.

- **RUNNING HERE**: models a server on this machine is serving now. Enter on a
  row proves it with one turn and selects it; on a server `/localsetup` started,
  it can also stop it. A model a server lists by its GGUF file's path (a
  llama.cpp server started with no alias) is named by the file,
  `local/<GGUF filename without .gguf>`; the full path still selects it, and two
  models that would share a name keep their full paths. Asking for the shared
  name is answered with how many models carry it, that the full path selects
  one, and the paths.
- **BANK**: GGUF models already on this drive, with their size, whether they
  fit and at what context. GGUF files under the Bank folder that the Bank has
  not registered are listed too. **Another folder** chooses where the Bank
  lives; `/llmhost` uses the same Bank, so its list moves with it.
- **HUGGING FACE**: pinned GGUF models that fit this machine, and a search. Type
  a repository id such as `author/model-GGUF` to list its files, or a name to
  find repositories. `/localsetup author/model-GGUF` opens with that search.
  While a search is out the heading reads `reading…`; a repository's files can
  take ten seconds or more, since each file's header is read. If Hugging Face
  does not answer, the heading says so.
- **OLLAMA**: models on the Ollama server. Enter on the heading runs Ollama's
  own steps (below).
- **A SERVER ALREADY RUNNING**: Enter, then type a server's address. Mercury
  asks it what it serves and remembers the address, never a key. A remembered
  address that stops answering says so on its row; Enter on it forgets it.

A model that does not fit stays in the list, dimmed, with what it needs; Enter
on it says so and the list stays. A file that holds only a model's draft head,
and none of the model's own layers, is not listed, in the Bank or on Hugging
Face: llama.cpp serves it only beside its model.

## After Enter on a GGUF row

The rest of the setup follows on one screen, a line each, and stops only where
there is a real choice:

- **the model**: a Bank model is checked against the Bank's checksums. A
  Hugging Face pick whose files are already under the Bank folder is checked
  against Hugging Face's sha256 and registered with no second download. Otherwise
  the pull asks first, with its size and the Bank folder; before it asks, the
  llama.cpp chosen is asked about the file from its header alone, so a file
  that does not fit says so with nothing downloaded.
- **the engine**: the first llama.cpp that knows the file's architecture and
  pre-tokenizer, looked for in this order: a `llama-server` you named, Mercury's
  own folder (`~/.local/share/mercury-host/runtime/llama.cpp`; on Windows
  `%LOCALAPPDATA%\Mercury\host\runtime\llama.cpp`), `PATH`, then
  Homebrew. If none of them is known to load the file, because it is too old or
  does not say its build, the line says what it found and asks. The first choice
  fetches llama.cpp's pinned release for this machine (macOS, Windows and
  Linux, on x64 and ARM) into Mercury's own folder, checked by size and sha256
  before it is used. A `llama-server` already in that folder is kept beside the
  new one, under a name that carries its build and commit or its date, and the
  choice says so. The others take a `llama-server` you name (checked with
  `--version` first) or use one Mercury cannot check. Where no release build
  can start on the machine the first choice says which llama.cpp to install or
  build instead. The build named is the first tagged llama.cpp release that
  holds the name; a build made between two release tags is judged by the later
  one, so it can be called too old when it already knows the name.
- **the window**: for every architecture, the llama.cpp chosen says what each
  line needs: the window the model was trained for and the powers of two under
  it down to 32k, at full precision, with an 8-bit cache and with a 4-bit
  cache. The lines that fit are offered, and each says what it takes of the
  share for models. Where llama.cpp serves from the machine's own memory, only
  the lines that the memory free now can start are offered; when none can, the
  smallest is shown and its start is refused. A `qwen4exp` file opens on its
  largest window, with the line it had before last; any other file opens on
  the line it had before (the largest fitting 32k, 64k or 128k rung at full
  precision; 256k only when you pin it in `/config`), with the larger windows
  under it. Where only one line fits, it is taken without a question. The
  answers are kept in `local-setup/fit-projections.json` in Mercury's config
  home, by file, llama.cpp and device: the list asks nothing, shows the fit of
  a row already answered, and reads `↵ works out what fits` on the others
  (`↵ fetches llama.cpp, then works out what fits` where no llama.cpp is found
  and a release exists for the machine). A llama.cpp that gives no such answer
  leaves the file on the line it had before.
- **start it**: the server listens only on `127.0.0.1:8080`, and an occupied
  port is not replaced. When less memory is free than the window needs, the
  start is refused and nothing is started: the line says how much it needs, how
  much is free and how much more to free. On macOS the start is also refused
  while the system reports critical memory pressure. A llama.cpp that serves on
  a graphics card is not held against the machine's free memory. The prompt
  cache is sized from what is left free, in 256 MiB steps up to 1 GiB. When the
  engine's `--help` lists the flags, the server sleeps after 15 minutes idle
  and gives its memory back, and starts with the sampling the file's own keys
  give. A model's draft head is loaded only where the fit holds it. If
  llama.cpp answers "Compute error", Mercury stops the server it started and
  starts it again after 20, 40 and 60 seconds, each time only if the memory
  free then still holds it. If it still fails, the line says what the window
  you picked needs and that memory must be freed for it, and names the next
  smaller window for you to choose; nothing starts a smaller window on its own.
- **prove it**: one turn that reads `notes.txt` with a tool. A model that
  answers without calling the tool stays selectable, and the line says Mercury's
  tools may not work with it. The model is then selected as
  `local/<GGUF filename without .gguf>`.

The server remains running as the `local-gguf` project service, for later
Mercury sessions too; the **Service** tool shows its logs or stops it. It runs
from Mercury's own folder and not the project's, so the project folder can be
renamed or removed while it serves. Escape
before the end stops only the server this screen started and goes back to the
list. If a later turn meets "Compute error", Mercury stops the server it
started, starts it again after 20 seconds and sends the turn once more. Where
the memory free then does not hold the server, it stays stopped and the turn
says how much to free. A server Mercury did not start is not touched, and the
turn says so.

Downloads use the Bank's Hugging Face downloader, pinned to the repository
revision and selected files. On macOS and Linux the downloader makes its
environment in Mercury's own folder `~/.local/share/mercury-host` with the
first `python3` on your PATH that can make a virtual environment, started from
that folder in Python's isolated mode, so no file in your project folder is
taken for one of Python's own modules. An environment already there that works
is kept. Where no `python3` on PATH can make one, the pull stops and says
which Python failed at `-m venv` and what it said. On Windows the downloader
uses the `python` on PATH. Interrupted downloads remain in the Bank
and resume on the next pull. File sizes and hashes must match the repository
manifest before the model starts. Gated repositories use your Hugging Face
sign-in from `/logins huggingface`; accept the repository's access terms
first.

## Ollama's steps

Enter on the **OLLAMA** heading runs the Ollama setup, one step at a time; each
step says what it will run, Enter runs it, `s` skips it, and Escape stops:

- Discover Ollama, LM Studio, vLLM or llama.cpp. An existing compatible server
  can supply a model without installing anything.
- If needed, find or install Ollama, then start it. Each command asks first;
  commands needing administrator access say so.
- Choose an installed model or a listed Ollama pull. Sizes and memory fit are
  shown before the pull; its progress updates in the dialog.
- Set the chosen model's window from its cache geometry and available model memory,
  the largest of 32k, 64k and 128k that fits (256k only when you pin it in
  `/config`), then select it and prove it with one turn that reads a file with
  a tool.

The window setting is the same one used by `/config` → Local model window and
the model picker's `w` key. Ollama retains its own model store and server
settings. A server started through the Ollama path remains running after the
dialog closes.

`MERCURY_LOCAL_PROBE_TARGETS` controls discovery; `none` disables it. While it
is set, `/localsetup` does not reach Hugging Face: the group reads
`Hugging Face search is off while MERCURY_LOCAL_PROBE_TARGETS is set`. A custom
probe list must include the GGUF server to rediscover it after setup. Without
a custom list, Mercury remembers servers started by `/localsetup` and the
addresses you typed. Discovery shows a model only while its server answers.

## Mercury's engine in `/model`

Mercury has a local engine of its own: a `llama.cpp` server (`llama-server`,
build `b11829` or newer) that it starts on this machine (Metal, CUDA, Vulkan, or
CPU) and serves on `127.0.0.1` only. Its models are rows of **LOCAL MODELS** in
`/model`, four pinned GGUF checkpoints kept in the Hugging Face cache
(`$HF_HUB_CACHE`, `$HUGGINGFACE_HUB_CACHE`, `$HF_HOME/hub`,
`$XDG_CACHE_HOME/huggingface/hub`, or `~/.cache/huggingface/hub`):

- **`Qwen3.5 4B`**: `unsloth/Qwen3.5-4B-GGUF` · `Qwen3.5-4B-Q4_K_M.gguf` (`2.7 GB`).
- **`Qwen3.5 2B`**: `unsloth/Qwen3.5-2B-GGUF` · `Qwen3.5-2B-Q4_K_M.gguf` (`1.3 GB`). It also backs the `2B (Mercury's engine)` helper model.
- **`Qwen3.8 27B`**: `unsloth/Qwen3.8-27B-GGUF` · `Qwen3.8-27B-UD-Q4_K_M.gguf` (`16.6 GB`).
- **`Nemotron Lightning`**: `unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF` · `NVIDIA-Nemotron-3.5-Lightning-30B-A3B-UD-Q4_K_M.gguf` (`25.3 GB`); Mercury has not qualified it on its engine, and its row is listed once the file is in the cache.

A row shows its state (`↓ 2.7 GB`, `on disk`, `pulling 41%`, `starting`,
`serving`, `current`, `refused`, `does not fit`, or `GPU + CPU` or
`CPU · slow` where the model does not sit whole on a graphics card) and its
memory. Its card
shows the `window` strip (`←→` changes the context window; it opens at the
window last served, else at the largest window that sits whole on the graphics
processor and has the free memory to start now, else at 32k), `engine`
(`served by Mercury's engine on this machine`), `weights`
(`<gguf repo> · <file> (<quant>)`) and, under `will run`, the engine's pull and
serve commands. Nothing downloads or starts until you press `↵`, which pulls
the checkpoint, serves it and switches the session to it; `s` stops what
Mercury started. A model the engine serves is listed once, on that row; an
engine started outside Mercury, from a terminal with the card's own serve
command, is that row too, marked `started outside Mercury`, and Mercury
switches to it but does not stop or restart it.

On a machine with a graphics card of its own, a model that does not fit the
graphics card whole is placed partly on it when at least half of the model
fits the graphics card's usable memory and the machine's memory holds the
rest. The row then reads `GPU + CPU`, and the `device` line of the row's card
says how much goes on the graphics card. Mercury starts llama.cpp with
`--fit on`, `--fit-target` and `--fit-ctx`, and llama.cpp decides how many
layers go there; the `serving` line of `mercury --local-engine serve` names
the placement and the layers on the graphics card, and the engine's own
`/health` answer carries them as `placement` and `gpu_layers`. A window
that sits whole on the graphics card always ranks above a `GPU + CPU` one when
Mercury picks the window to open on. A model less than half of which fits
the graphics card runs on the processor and reads `CPU · slow`, and it never
opens above 32k. Where less memory is free than a start needs, the `now` line
of the row's card says what is needed, what is free and how much more to
free, and the start is refused until that much is free.

While `llama.cpp` is absent, an `install llama.cpp` row
(`llama.cpp release b13082 · checksum verified`) stands first. `↵` on it
downloads the pinned release's build for this machine from
`github.com/ggml-org/llama.cpp` (macOS, Windows and Linux, on x64 and ARM;
beside an NVIDIA card the CUDA build and its CUDA runtime, else the Vulkan
build where a Vulkan device is found, else the CPU build), checks its size and
SHA-256 digest, then unpacks it into
`~/.local/share/mercury-host/runtime/llama.cpp/build/bin`, or on Windows
`%LOCALAPPDATA%\Mercury\host\runtime\llama.cpp\build\bin`. A `llama-server.exe`
that an earlier Mercury left in `~\.local\share\mercury-host` on Windows is
still found.

On Linux a release build is fetched only where the machine's glibc
(`getconf GNU_LIBC_VERSION`) is at least what that build's files need; the
first build in that order the machine can start is the one fetched. Where it
can start none, nothing is downloaded and the row reads, for example,
`needs a llama-server built from the tag b13082 on PATH, or in <folder> ·
llama.cpp b13082 needs glibc 2.38 on linux arm64 and this machine has glibc
2.36 · then /model again`. Where llama.cpp publishes no build for the machine
the row says the engine needs a `llama-server` in that folder or on `PATH`.

Linux on ARM with glibc under 2.38 has no release build that starts: build
`llama-server` in a clone of the pinned tag with
`cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 -DBUILD_SHARED_LIBS=OFF`
and `cmake --build build --target llama-server -j`, and put
`build/bin/llama-server` on `PATH`. The line was read on Debian 12 with gcc 12
and needs a CPU whose `/proc/cpuinfo` lists `asimddp` and `asimdhp`.

A `llama-server` that cannot start is refused with
`<path> does not start on this machine (<the loader's first line>)`, which
names a missing library such as `libgomp.so.1`. An older build is refused with
`<path> is build <N>; Mercury's engine needs llama.cpp b11829 or newer`.
A build that does not state a release number (one built from a source archive
or a shallow clone says build 0, 1 or 2) is taken when its `--help` lists
every flag the engine passes, and is otherwise refused with
`<path> does not take <flag>, which Mercury's engine passes`.

A pull downloads the GGUF with HTTP `Range` resume and verifies its pinned
SHA-256 digest. The engine translates the `reasoning_effort` and
`thinking_budget` of each request into `chat_template_kwargs.enable_thinking`
and `thinking_budget_tokens`, and the chat feed names who serves
(`Mercury's engine serves <name> · <window> on 127.0.0.1:<port> · this session's model`).
The served model is recorded in `<config home>/local-engine/served.json`; the
window a model was last served at is kept in
`<config home>/local-engine/remembered.json`, so a stopped model opens at that
window. The engine stays up as a project service after the session that
started it has ended. It runs from Mercury's own folder and not the project's,
so the project folder can be renamed or removed while it serves.

## The helper model

In `/config`, `Helper model` (default `off`) runs a small local model for
Mercury's own background jobs on every road, a cloud session's as much as a
local one's (off, those jobs ride the main model at `low` effort;
[ENGINES.md](ENGINES.md#the-runtimes)):
`titles and summaries ✓ · the judge ✓ · compaction ✗ · a small model can drop details`.
Below it in `/config`, `Helper model for compaction` (default
`off · a small model can drop details`) opts session compaction into the helper
model when turned on. When `Helper model for compaction` is on, compaction folds
on the helper's own serving process when its window holds the history, unless
the session's seated model is already a serving local model whose window holds
the history (in which case the seated local model folds it); compaction never
cold-starts a helper server.

`Helper model` has four choices:

- **`off`** (default): background jobs use the session's own model at `low`
  effort (automatic titles and bare `/rename` use a cheaper model offered by
  the same provider when one is listed, otherwise the session's own model at
  `low` effort).
- **`2B (Mercury's engine)`**: serves
  `unsloth/Qwen3.5-2B-GGUF` (`local/qwen3.5-2b`) at a `32k` window on Mercury's
  engine as a separate `mercury-engine-helper` session service on its own free
  loopback port. Requires the 2B checkpoint on disk (`pull the 2B in /model`).
- **`4B (llama.cpp)`**: serves a banked Qwen3.5 4B
  GGUF checkpoint on `llama-server` as the `mercury-helper` session service on
  its own free port (`pull it first · /localsetup` when not in the Bank).
- **`the session's local model`**: reuses the session's active local model.
  The 2B and the 4B run on a separate server process, so helper calls never
  evict the main session's prompt cache.

Each size shows the memory it takes here, worked out by the rule
`/model` sizes a model with and marked as an estimate (for example
`~2.7 GiB · estimate` for the 2B). A size the machine cannot hold reads
`does not fit` and is offered no pull or install.

Choosing a size in `/config` only writes the setting; until the helper serves,
the line under the row reads `starts with the next small job` with the size's
memory estimate ahead of the jobs line.
The helper starts when a session opens with the setting on, or with the first
small job that selects it; jobs run on the session's own model while it loads
and ride it once it serves. Before any start of the 2B, a session reads the
helper's own record (`local-engine/helper.json` in Mercury's config home): a 2B
already serving there, loading included, is adopted and used, and a start
happens only when nothing live serves the helper name, so two sessions never
restart it over each other (two starts in the same instant can each spawn one;
the extra one ends with its own session). The 4B (`mercury-helper`) reads no
record before a start: it is found once it serves, through
`local-setup/gguf-servers.json`. The helper is a session-lifecycle service
owned by the session that started it and ends with that session when it ends
in order (`/exit`, the window closing, Ctrl-C, the daemon ending the session)
on every platform; a session that adopted a 2B it did not start leaves it
serving. A session cut off outright (a kill or a crash) leaves its helper
serving until a later session's small job adopts it or, once it has stopped,
starts it again; such a helper is adopted but owned by no session, so it ends
only when stopped by hand (the `Service` tool's `stop` of
`mercury-engine-helper` in the starter's project, or the process itself).
Discovery probes the 2B's port from its own record. The 4B is remembered in
`local-setup/gguf-servers.json` by the llama.cpp road and probed from there.

When a helper model is enabled, `/health` adds a `Helper model` row
(`helper-model`): the chosen helper, its server address or
`starting when first needed`, and
`titles and summaries ✓ · the judge ✓ · compaction ✗ · a small model can drop details`
(or `warn` with fix `/config → Helper model` when unavailable). A start the
engine refused is kept beside the helper's record
(`local-engine/helper-failure.json`) while the session that met it runs, so the
row gives the refusal in every window until a start succeeds.

## The local prompt profile

When a session or a crewmate runs on a local model (`local/<model>` on
Mercury's engine, `llama.cpp`, Ollama, LM Studio or vLLM), Mercury applies the
local prompt profile:

- **Compact system prompt and core tools:** Mercury replaces the full cloud
  system prompt with a shorter local prompt and sends full JSON schemas for the
  core tools only (`Bash` or `PowerShell`, `Read`, `Edit`, `Write`, `Glob`,
  `Grep`, `ToolSearch`, and `StructuredOutput` when requested), with concise
  parameter descriptions. All other tools wait behind `ToolSearch` on a
  `"Deferred tools:"` list (with `Crewmate`, `Skill`, `Test`, `LspRead`,
  `AstSearch`, `Eval` and `ChangeSet` keeping their one-line purpose and the
  remaining tools listed by name, except tools marked `alwaysLoad`).
- **Prompt caching:** The initial git status, session lineage, startup memory
  and scratchpad path stay out of the system message. On Ollama, `ToolSearch`
  describes new tools in its result so the server can reuse the earlier
  conversation. The same applies to a new chat with thinking off on recent
  llama.cpp servers using Qwen ChatML with JSON calls inside `<tool_call>`.
  On other llama.cpp setups the new tool joins the initial list instead,
  which can make the server read part of the conversation again.
- **Server-aware tool batching:** On local servers that handle parallel tool
  calls, the prompt instructs the model to batch independent reads and pair an
  edit with its verification check in one message; on `llama.cpp` (Mercury's
  engine included), it instructs the model to make one tool call per message.

The local prompt profile is on by default (`MERCURY_LOCAL_PROMPT_PROFILE`). Set
`MERCURY_LOCAL_PROMPT_PROFILE=0` in your environment to turn it off and send
the full cloud system prompt and tool roster to local models. While the profile
is on, the Boot Menu's `Light local prompt` (off by default) gives a local
model a light prompt in place of the local rules, in the sessions started
after the choice, their crewmates included.
