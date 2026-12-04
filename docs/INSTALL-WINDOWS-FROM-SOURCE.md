# Mercury on Windows: install from source

The release route on Windows is one line in PowerShell 7 (`irm … | iex` in the
README's Install section) and needs Git and nothing else. To run an extracted
release archive without installing it, use `mercury\mercury.exe` in PowerShell
or Command Prompt; `mercury.cmd` and `mercury.ps1` are beside it.

This page is the other route: building Mercury from source on
a Windows machine, for an agent (or a person) with a terminal and no release
archive. Follow it top to bottom. Every step has a check; do not move to the
next step until the check passes. Nothing here needs admin rights unless the
installer you pick asks for them.

Time: about 15 minutes, most of it downloads. The packs built with Rust in
step 7 add about 15 more, most of it the shell engine.

---

## 0. What you are building

Mercury is one JavaScript file (`dist\mercury.mjs`) that Node runs. (A
release archive carries its own Node beside that file and needs only Git;
this page builds from source, which needs Node and bun too.) You will:

1. install three tools (Git, Node, bun),
2. clone the repository,
3. run `bun run setup` (or the individual install and pack steps) and `bun run build.ts` to produce `dist\mercury.mjs`,
4. run it.

Mercury keeps its settings and sessions in `%USERPROFILE%\.mercury`
(`C:\Users\<you>\.mercury`). The build never writes there; the first run
creates it.
---

## 1. Open the right terminal

Two different things: the **host** and the **shell**. Windows Terminal is the
host: the full interface is designed for it (the VS Code integrated terminal
also qualifies). A host that does not meet the profile shows a
terminal-check card first, and its first row (`1`, Continue anyway)
starts the full interface. The card names what is missing; continuing does
not select a reduced presentation, and Mercury keeps the answer for that kind
of window, so the next start there goes straight in.
PowerShell 7 (`pwsh`) is the shell to run inside that host. Not `cmd.exe`,
not the old blue "Windows PowerShell 5". Every command below is PowerShell.

Check:

```powershell
$PSVersionTable.PSVersion
```

Expect a version starting with `7`. If it starts with `5`, install PowerShell 7:

```powershell
winget install --id Microsoft.PowerShell --source winget
```

then close the terminal and open **PowerShell 7** as a Windows Terminal
profile (Windows Terminal lists it in its new-tab menu once installed; the
Start-menu "PowerShell 7" entry opens a standalone console, which works but
meets the terminal-check card first). Run the check again.
There is no minimum terminal size. Small windows use a compact layout and
prioritize the input; enlarging the window restores the hidden detail. The
full interface starts at 100 columns and 26 rows. Maximised is fine.

One more thing: the console must use the UTF-8 code page, or the interface's
box-drawing renders as garbage (`ΓöÇ`-style on code page 437; accented-letter
salad on 850, depending on the console's default). Mercury sets it itself on every
interactive start (the release launcher and the bundle both do), so normally
there is nothing to do. If the box-drawing still renders wrong, set both code pages by hand (chcp without an argument reports only the input page):

```powershell
chcp 65001
```

(Or set 65001 as the default in Windows Terminal's profile settings.)

---

## 2. Install Git

Check:

```powershell
git --version
```

If that prints a version, skip to step 3. If it says the command is not
recognised:

```powershell
winget install --id Git.Git --source winget
```

Close the terminal, open a new one, run the check again.

Git for Windows also installs `bash.exe`, and the Bash tool runs under it
when it is a bash 5, with nothing to set. A release archive carries a bash of
its own for a machine that has none (GNU bash 5.3 as the MSYS2 project
packages it, with `ls`, `grep`, `sed` and the other programs a command names),
and its bash-compatible shell engine (brush, built from its published crate),
which serves when no bash starts or when you choose it. Where the engine
serves, it finds a `.cmd` or `.bat` program such as
`npm` by its bare name through PATHEXT, passes `%VAR%` and `^` to a batch
file unchanged, and runs a program named by a relative path after a `cd`.
The `health` report's
**Bash tool shell** row (check id `shell`) says which of the three runs, its
version and why. A source build gets the bash pack once step 7 fetches it and
the engine once step 7 builds it; until then the Bash tool runs under
`bash.exe` when Git for Windows is present. Without any of the three (no Git
for Windows, no bash pack and no engine pack), Mercury still starts, but the
Bash tool is missing from the model's tool list (the PowerShell tool stays),
the **Bash tool shell** row warns, and a notice at the start of a session
names the ways out: install Git for Windows; set `MERCURY_GIT_BASH_PATH` to
your `bash.exe` when Git is installed somewhere Mercury does not look; or
fetch the bash pack or build the engine (step 7).
`$env:MERCURY_SHELL_ENGINE = "system"` (or the `shell.engine` setting written
as `system`) keeps the Bash tool on a bash alone; the `/config` row
**Shell engine** shows `system` for the default, which lets the engine serve
where no bash starts.
A `MERCURY_GIT_BASH_PATH` that points at a file that does not exist stops
Mercury at start with a message saying so; fix the path. One that names a
program which does not answer as a bash is passed over: the first Bash call
of the session tells you once why and which shell serves instead.
---

## 3. Install Node 24

Mercury runs on Node **24.x** (at least **24.20.0** and below 25). The floor matters on Windows specifically: 24.20.0 is the first
Node 24 that carries the fix for nodejs/node#56645, and below it a headless
`run` command that dispatched any tool aborts at exit with 0xC0000409. The exact
patch the project builds with is written in the repository file
`.node-version` (currently `24.22.1`); any 24.20.0 or newer 24.x works.

Check:

```powershell
node --version
```

Expect `v24.20.0` or a newer 24. If Node is missing, the major version is
not 24, or the patch is below 24.20.0:

```powershell
winget install --id OpenJS.NodeJS.LTS --source winget
```

(The `.LTS` id matters: the plain `OpenJS.NodeJS` id installs the current
major, which the project's `engines` field refuses.) Close the terminal, open
a new one, run the check again. If winget installed
a version other than 24, install the LTS-24 build from
<https://nodejs.org/en/download> instead (pick "Windows Installer (.msi)",
64-bit, version 24).

The `health` report you will meet in step 9 reads this same policy:
its **Node & ripgrep** row (check id `runtime`) shows which Node it runs on
(the vendored runtime beside the build, an explicit `MERCURY_NODE`, or the
PATH Node it found) against the supported range, and when its fix line says to install Node
24.20.0 or newer it means this floor: the nodejs/node#56645 exit abort is
what it is protecting you from. On a Node below the floor you rarely get
that far: every `node dist\mercury.mjs` route, `health` included, refuses at
boot with the same sentence and exits non-zero, so an "unsupported Node"
message anywhere is always this step's fix.

---

## 4. Install bun 1.4.4

bun is the build tool. Mercury builds with **1.4.4**.

Check:

```powershell
bun --version
```

Expect `1.4.4`. If bun is missing or prints a different version:

```powershell
& ([scriptblock]::Create((irm https://bun.com/install.ps1))) -Version 1.4.4
```

Close the terminal, open a new one, run the check again.

---

## 5. Clone the repository

Pick a folder path you can type easily (`C:\src` is a good choice). Spaces
in the path are fine.

```powershell
mkdir C:\src -Force | Out-Null
cd C:\src
git clone https://github.com/Whq02/MercuryCLI.git mercury
cd C:\src\mercury
```

Check:

```powershell
git rev-parse --short HEAD
Test-Path build.ts
```

Expect a short hash on the first line and `True` on the second.

---

## 6. Install the dependencies (or run `bun run setup`)

To run `bun install` and every vendored fetch and native build from step 7 in
one command, run:

```powershell
bun run setup
```

`bun run setup` runs `bun install`, downloads the PDF library and the eight
fetched packs in step 7, and builds the native addons (`native/voice`, `native/whisper`,
`native/desktop` and `native/embed`) plus the default embedding model whenever
Rust (`cargo`, and `cmake` for `native/whisper`) is installed, skipping any
pack whose toolchain is absent. `native/whisper` also needs LLVM's libclang;
without it the other three packs are still built and `bun run setup` stops
before it fetches the embedding model (step 7 says why). On Windows, compile
the `brush` shell engine separately with
`bun run scripts/vendor/build-brush.ts` when Rust is installed.

If you prefer to run the steps one at a time, start with `bun install`:

```powershell
bun install --frozen-lockfile
```

This downloads the JavaScript packages and the bundled `ripgrep` search
binary. It can take a few minutes. It must finish with no red error block.

Check:

```powershell
Test-Path node_modules
```

Expect `True`.

If it fails with a network error, run the same command again to resume.
If it fails with anything about `lockfile`, you are on the wrong bun version;
go back to step 4.

Then fetch the pinned PDF library. Unlike the packs in step 7 it is not
optional: the build in step 8 reads it and stops with a missing
`vendor\pdfjs\extracted\.vendor-manifest.json` until this has run.

```powershell
bun run scripts/vendor/fetch-pdfjs.ts
```

---

## 7. Fetch the optional language packs

If you already ran `bun run setup` in step 6, only `bun run scripts/vendor/build-brush.ts`
remains here (upstream publishes no Windows binary for `brush`, so it is compiled
from its crate). Otherwise, these eight commands download pinned, hash-verified
helpers: the Python language server, the Python debugger, the Node/TypeScript
debug adapter, extra tree-sitter grammars for the structural code tools,
the Windows Node runtime (the official `win-x64` build, vendored beside
the bundle so a release archive made from this build needs no Node
install), the Python runtime the Python debugger runs on (without it
the debugger uses a `python3` on PATH and the build records
`degraded: python-runtime`), and the bash pack (nineteen MSYS2 packages
and one source package, 17 MB of downloads, laid out as `vendor\bash\win-x64`
in 23 MB; without it the Bash tool
runs an installed bash 5, then the engine, and the build records
`degraded: shell-bash`). Mercury builds and runs **without** them (the build prints a
warning naming what was skipped, and the affected tools say so honestly
at runtime), but a full install has them.

```powershell
bun run scripts/vendor/fetch-pyright.ts
bun run scripts/vendor/fetch-debugpy.ts
bun run scripts/vendor/fetch-js-debug.ts
bun run scripts/vendor/fetch-grammars.ts
bun run scripts/vendor/fetch-json-query.ts
bun run scripts/vendor/fetch-node.ts
bun run scripts/vendor/fetch-python.ts
bun run scripts/vendor/fetch-bash-win.ts
```

Four more packs are built from source, each with a Rust toolchain
installed (https://rustup.rs, the MSVC toolchain): the voice capture addon
(`bun run scripts/vendor/build-native.ts --pack voice`), the on-device
transcriber addon (`bun run scripts/vendor/build-native.ts --pack whisper`,
which also needs cmake and LLVM's libclang beside cargo:
`winget install Kitware.CMake` and `winget install LLVM.LLVM`; the build looks
for `C:\Program Files\LLVM\bin\libclang.dll`, where LLVM's installer puts it,
or for the file `LIBCLANG_PATH` names), the shell engine
(`bun run scripts/vendor/build-brush.ts`; upstream publishes no Windows
binary, so the engine is compiled from its published crate and the first build
takes several minutes), and the local semantic memory embedding addon and
118 MB `bge-base-en-v1.5` model
(`bun run scripts/vendor/build-native.ts --pack embed` and
`bun run scripts/vendor/fetch-embed-models.ts --default`; without them, Mneme
memory lookup runs word match only). Without cargo, or without cmake for the
transcriber, each says so and skips: Mercury runs without voice input, voice
takes go to a remote transcriber, memory runs word match only, and the Bash tool
keeps Git for Windows' bash (the health check names each remedy). Without
libclang the transcriber does not skip: `build-native.ts` falls back to the
bindings whisper-rs ships, which are generated for Linux, cargo stops at
`whisper-rs-sys` with `error[E0080]` on their size checks, and the transcriber
is not built. A run with no `--pack` still builds the other three, and
`bun run setup` stops after that step, before it fetches the embedding model.
A release
archive always carries the engine, the embedding pack and the model; only a
source build without cargo lacks them. On Windows the embedding pack runs a
vectorised maths kernel, so a Recall by meaning takes about a tenth of a
second.

Build the desktop driver for the Computer tool with the same Rust toolchain
(cargo) before step 8:

```powershell
bun run scripts/vendor/build-native.ts --pack desktop
```

Without this pack, the Computer tool is unavailable.

Each should end without an error. `fetch-debugpy` unpacks the wheel with the
first extractor it finds (`unzip`, `python3`, `tar.exe` on Windows 10 1803 and
later, `python`, `py -3`), so a stock Windows box needs nothing
extra. If every candidate is missing, the fetch says so, the build records
`degraded: python-debugger`, and everything else still works. If a fetch
fails on a download, retry it once; if it still fails, continue, as nothing
below depends on it.
---

## 8. Build

```powershell
bun run build.ts
```

Takes about a minute. The last lines list the outputs.

Check:

```powershell
Test-Path dist\mercury.mjs
Test-Path dist\manifest.json
```

Expect `True` and `True`. If `manifest.json` is missing the build was
degraded: read the build output for the first line containing `error` and
fix that before continuing.

---

## 9. Run it

Version check (no interface, safe anywhere):

```powershell
node dist\mercury.mjs --version
```

Health check (prints a JSON report and is the single most useful thing
to paste when asking for help):

```powershell
node dist\mercury.mjs health --json
```

Redirecting the output to a file (`> health.json`) is fine: a piped run is
not an interactive terminal, so the terminal-profile row reads as
environmental and the verdict is unaffected. To run a single check, name it:
`node dist\mercury.mjs health --only <check-id>` (the ids are the `id` fields
in the JSON).

On Windows, the built-in recursive-delete ward ([TRUST.md](TRUST.md)) refuses
deletes of drive roots (`C:\`), your own or other users' homes (`C:\Users`,
`C:\Users\<name>`, `%USERPROFILE%`), system folders (`C:\Windows`, `C:\Program
Files`, `C:\Program Files (x86)`, `C:\ProgramData`), and share roots
(`\\server\share`, `//server/share`) across `rm -r`, `Remove-Item -Recurse`,
`rd /s` and PowerShell `Get-ChildItem | Remove-Item -Recurse` pipelines in
every slash, Git Bash (`/c/…`) and environment-variable spelling.

On Windows the process sweep reads every process through the system's own
management interface (no third-party module): the real executable path, the
arguments, the birth time and token, and the session; for the rows that name
Mercury or that Mercury's own records name, it also reads the owning account
and the terminal facts (whether a console window is attached, and whether that
logon session is still connected). A process whose console host is alive reads
as having a live terminal; one with no console does not, whatever its session;
when the console cannot be read, a connected interactive session counts as
live and a disconnected one leaves the read unknown. An unknown read is never
permission to end anything, and a failed table is reported as incomplete.
Ending a process re-checks its pid, birth,
executable and account against what was reviewed, refuses a process that is
not the current user's or whose terminal is live or unknown, re-reads all of
that once more immediately before acting, and then ends that one process,
never a tree and never by a parent relation, forcibly only when the polite
stop is impossible: Windows lets a polite stop reach only a process with a
window, so a console-less one is reported as needing the forced stop, and a
stop whose receipt is lost is reported as unknown. Nothing here ends a process
on its own; the health check's action decides, on request.

Start Mercury in an interactive terminal; a small window uses the compact layout:

```powershell
node dist\mercury.mjs
```

The first run asks you to choose a theme, then to sign in to a model
provider. Type `/logins` later to add or change providers, and `/accounts`
to see them. Type `/exit` to leave.

To attach a screenshot, copy it and press **alt+v** in the chat (on Windows
the terminal owns ctrl+v, and an image-only clipboard gives it nothing to
paste); Mercury also says so when you come back to it with an image on the
clipboard. Dragging an image file onto the window attaches it too. A big
screenshot is shrunk to the model provider's limits, never refused for its
size; `node dist\mercury.mjs health --json` names the image processor in
its `iface-image-processor` row.

Where you land: every start with no explicit journey lands on the home screen
(New Session · Continue Last Session, once session history exists ·
Logins/Keys · Session Manager · Boot Menu, where MCPs & Skills and
Agents live for the next session · Profiles; inside a chat, use `/health`,
`/schedule`, and `/sessions`) whether Mercury was started as
`node dist\mercury.mjs` or through the `mercury` launcher of a release
install. Starting with a prompt argument, `--continue`, or `--resume` goes
straight into the chat. Inside the chat, shift+← walks back to the Session
Manager and the home screen at any time; with `--chat` (or the Session Manager
switched off) shift+← goes to the home screen directly.

A source build started this way paints the launch splash first (the
circuit-trace animation before the home screen), just as a release
install's `mercury` launcher does: the build copies the splash beside
`dist\mercury.mjs`, and a bare `node dist\mercury.mjs` runs it before the
home screen. `$env:MERCURY_SPLASH = "off"` skips it on both roads; a start with any
argument (a prompt, `--continue`, a verb) goes straight to its destination.

### A prompt from a script

PowerShell resolves `mercury` through `mercury.ps1`, beside `mercury.cmd`
and the Git Bash entry in `%LOCALAPPDATA%\Mercury\bin`. It passes the
command line straight to the Node runtime, so `%NAME%`, line breaks and
other characters arrive intact. A source build started as
`node dist\mercury.mjs run "<prompt>"` uses the same argument handling.

```powershell
mercury run --format rows "Line one`nLine two with %NAME% kept"
```

If PowerShell blocks `mercury.ps1`, allow local scripts with
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
`mercury.cmd` keeps working meanwhile; organisation or session policies
may take precedence over the change.

From cmd.exe, `%NAME%` is expanded and a line break ends the command.
Give a prompt on standard input to carry its bytes unchanged:

```bat
mercury run --format rows - < prompt.txt
```

A bare `mercury`, `mercury health` and the other verbs work through the
entry for your shell. From Git Bash, `mercury run "<prompt>"` and arguments
carrying `%`, `^`, `&`, `|`, `<`, `>`, `"` or a line break go straight to
Node; a bare `mercury` opens the enter screen as before.

---

## 10. Make a `mercury` command (optional)

So you can type `mercury` from any folder. Add this to your PowerShell
profile:

```powershell
if (-not (Test-Path $PROFILE)) { New-Item -ItemType File -Path $PROFILE -Force | Out-Null }
Add-Content $PROFILE 'function mercury { node C:\src\mercury\dist\mercury.mjs @args }'
. $PROFILE
```

Check:

```powershell
mercury --version
```

---

## 11. Updating later

```powershell
cd C:\src\mercury
git pull
bun install --frozen-lockfile
bun run build.ts
```

If `git pull` complains about local changes you did not make, run
`git status` and paste the output when asking for help; do not force
anything.
---

## When something goes wrong

For a quick report (OS, what you tried, what broke, no health dump required),
run `/bug --short <what you tried>` inside Mercury or open
[mercury-cli.ai/report](https://mercury-cli.ai/report). For a full report,
collect these four things and send them:

1. `node dist\mercury.mjs health --json` output (or the error it prints),
2. `node --version`, `bun --version`, `git --version`,
3. the exact command you ran and the full text it printed,
4. a screenshot if the problem is on the screen.

Common cases:

| You see | It means | Do |
|---|---|---|
| `'bun' is not recognized` | terminal opened before bun was installed | close the terminal, open a new one |
| `The engine "node" is incompatible` or a Node version error | wrong Node major | step 3 (must be 24.x) |
| `bun run build.ts` stops with `ENOENT` naming `vendor\pdfjs\extracted\.vendor-manifest.json` | the PDF library was not fetched | run `bun run scripts/vendor/fetch-pdfjs.ts` (step 6), then build again |
| `dist\manifest.json` lists names under `degraded` | a vendor fetch was skipped or failed (the build itself still succeeds and prints `BUILD OK`) | re-run `bun run setup` or the fetch it names (step 7), then build again |
| compact controls or clipped detail | the window has little space | enlarge it to show more; the input and exit keys remain available |
| an immediate exit that names `mercury run` | stdout is not a terminal (piped or redirected), which Mercury reads as a headless run | run from an interactive Windows Terminal window, or pass a prompt for a headless run |
| a "Bash tool absent" notice, or the `health` **Bash tool shell** row warns | neither `bash.exe` nor the shell engine serves: Git for Windows is missing or not where Mercury looks, and this source build has no engine pack (a release archive always carries one) or `MERCURY_SHELL_ENGINE=system` turned the engine off | step 2, or set `MERCURY_GIT_BASH_PATH` to your `bash.exe`, or build the engine (step 7), or unset `MERCURY_SHELL_ENGINE` |
| Mercury stops at start naming `MERCURY_GIT_BASH_PATH` | that variable points at a file that does not exist | fix or remove the variable |
