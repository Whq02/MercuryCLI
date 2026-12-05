# Local models: `/localsetup`

`/localsetup` opens on the models you can run here, grouped by where they come
from, the way `/model` lists models by provider. The cursor opens on the row of
the model you are using when the list holds it, and at the top otherwise. Arrow
keys move, Enter acts on the row under the cursor, `→` and `←` fold a group, and
typing searches. Escape clears a search, then keeps your current model and
closes.

The line above the groups is this machine: its memory, the share models may use
(on a Mac, Metal's working-set limit; on Linux with an NVIDIA GPU, that GPU's
memory; elsewhere, all of it), what is free now, the newest llama.cpp found and
whether Ollama is installed. A fit Mercury works out from the file is measured
against that share; the other fits keep the share they had before (three
quarters of a Mac's memory). What is free at the moment never changes a fit,
and a row that does not fit says what it was measured against.

- **RUNNING HERE**: models a server on this machine is serving now. Enter on a
  row proves it with one turn and selects it; on a server `/localsetup` started,
  it can also stop it.
- **BANK**: GGUF models already on this drive, with their size, whether they
  fit and at what context. GGUF files under the Bank folder that the Bank has
  not registered are listed too. **Another folder** chooses where the Bank
  lives; `/llmhost` uses the same Bank, so its list moves with it.
- **HUGGING FACE**: pinned GGUF models that fit this machine, and a search. Type
  a repository id such as `author/model-GGUF` to list its files, or a name to
  find repositories. `/localsetup author/model-GGUF` opens with that search. If
  Hugging Face does not answer, the heading says so.
- **OLLAMA**: models on the Ollama server. Enter on the heading runs Ollama's
  own steps (below).
- **TENSORFOLD** (macOS and Linux): `/tensorfold`'s own starting points. Enter
  on a row opens `/tensorfold` with that model; Enter on the heading opens
  `/tensorfold`. To serve MLX, NVFP4 or EXL3 checkpoints, share a model on your
  local network, or rent a GPU pod for TensorFold (on Windows x64, Mercury's
  `llama.cpp` adapter serves three GGUF models until TensorFold ships for
  Windows), see [TENSORFOLD.md](TENSORFOLD.md).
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
  the pull asks first, with its size and the Bank folder.
- **the engine**: the first llama.cpp that knows the file's architecture and
  pre-tokenizer, looked for in this order: a `llama-server` you named, Mercury's
  own folder (`~/.local/share/mercury-host/runtime/llama.cpp`), `PATH`, then
  Homebrew. If none of them is known to load the file, because it is too old or
  does not say its build, the line says what it found and asks. The first choice
  fetches llama.cpp's pinned release (macOS on Apple silicon, Windows x64) into
  Mercury's own folder, checked by size and sha256 before it is used. A
  `llama-server` already in that folder is kept beside the new one, under a name
  that carries its build and commit or its date, and the choice says so. The
  others take a `llama-server` you name (checked with `--version` first) or use
  one Mercury cannot check. On Linux it says which build to install for your
  GPU. The build named is the first tagged llama.cpp release that holds the
  name; a build made between two release tags is judged by the later one, so it
  can be called too old when it already knows the name.
- **the window**: for `qwen4exp` files, on whichever llama.cpp loads them,
  Mercury works the fit out from the file itself: the weights, both attention
  caches, the recurrent state, the compute buffer and the vision projector, with
  1 GiB to spare. The model gets the window it was trained for when the machine
  can hold it, with an 8-bit or 4-bit cache where full precision does not fit,
  and the line says which; smaller windows are offered beside it. Other files
  keep the largest fitting 32k, 64k or 128k rung (256k only when you pin it in
  `/config`), and the row says the larger windows are worked out for `qwen4exp`
  only.
- **start it**: the server listens only on `127.0.0.1:8080`, and an occupied
  port is not replaced. When less memory is free than the window needs, the
  line says how much it needs and how much is free, and the start goes on while
  the system makes room from other apps. When the engine's `--help` lists the
  flags, the server sleeps after 15 minutes idle and gives its memory back, and
  starts with the sampling the file's own keys give. A model's draft head is
  loaded only where the fit holds it. If llama.cpp answers "Compute error",
  Mercury stops the server it started and starts it again after 20, 40 and 60
  seconds. If it still fails, the line says what the window you picked needs
  and that memory must be freed for it, and names the next smaller window for
  you to choose; nothing starts a smaller window on its own.
- **prove it**: one turn that reads `notes.txt` with a tool. A model that
  answers without calling the tool stays selectable, and the line says Mercury's
  tools may not work with it. The model is then selected as
  `local/<GGUF filename without .gguf>`.

The server remains running as the `local-gguf` project service, for later
Mercury sessions too; the **Service** tool shows its logs or stops it. Escape
before the end stops only the server this screen started and goes back to the
list. If a later turn meets "Compute error", Mercury restarts the server it
started and sends the turn once more; a server Mercury did not start is not
touched, and the turn says so.

Downloads use the Bank's Hugging Face downloader, pinned to the repository
revision and selected files. The downloader uses the Python your project
folder picks, as a version manager such as pyenv or asdf reads it there, and
builds its environment from Mercury's own folder `~/.local/share/mercury-host`
with that Python in its isolated mode, so no file in your project folder is
taken for one of Python's own modules. Interrupted downloads remain in the Bank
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

`MERCURY_LOCAL_PROBE_TARGETS` controls discovery; `none` disables it. A custom
probe list must include the GGUF server to rediscover it after setup. Without
a custom list, Mercury remembers servers started by `/localsetup` and the
addresses you typed. Discovery shows a model only while its server answers.
