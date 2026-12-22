# Installation, requirements and building from source

Release archives install Mercury on macOS, Linux and Windows with Node 26 LTS and ripgrep bundled alongside the CLI; `git` is the only separate requirement.

## Install

Release archives are available for Apple silicon and Intel Macs, Linux x64
and arm64, and Windows x64 and arm64. Install `git` separately; each archive
includes Node and ripgrep, so a separate Node installation is unnecessary.

Choose one installation method:

```sh
curl -fsSL https://mercury-cli.ai/install | sh     # macOS and Linux (x64 and arm64)
irm https://mercury-cli.ai/install.ps1 | iex        # Windows (x64 and arm64), in PowerShell 7
brew install Whq02/mercury/mercury                 # Homebrew: macOS and Linux x64
npm install -g mercury-tech-cli                    # npm; `bun install -g mercury-tech-cli` is the same package
mise use -g npm:mercury-tech-cli                   # mise, through the npm package
```

The install addresses keep approximate script-request counts by source and UTC
day (completed installs are not counted); the counter stores no IP address, user-agent string
or cookie.

Open a new terminal, or run the `export PATH=…` line the shell installer
prints, then run `mercury --version` to check it and `mercury` from a
repository to start your first session ([SESSIONS.md](SESSIONS.md)). On Windows PowerShell, and
after a Homebrew, npm, bun or mise install, `mercury` works in the same
terminal.

### How the installation methods differ

The shell and PowerShell installers fetch the newest release for your
platform, check its SHA-256 against `SHA256SUMS.txt`, unpack it, and run the
archive's own `mercury install` command.

Homebrew and the npm package are each pinned to a particular release and are
republished after a tag, so they can lag behind the newest release. Homebrew
commands use the full tap name `Whq02/mercury/mercury` (bare `mercury` in
`homebrew-core` is a different program). The npm package, `mercury-tech-cli`,
is a launcher that downloads its pinned release; mise installs that same
package. `mercury install --uninstall` removes the installed release, the command
shim, any managed profile commands and the PATH entry it added, while keeping
your configuration, sessions and profile folders
(also run `npm uninstall -g mercury-tech-cli` if you installed the npm launcher).

Mercury's installation is user-local and does not require administrator
access. You can safely rerun an installation command. If `mercury install`
cannot replace a working build, Mercury puts it back. If a new version fails
its startup check after the switch, Mercury restores the previous version
when there is one. The message says where the install stopped and how to
retry.

### Installation paths

Release versions live under the config home at `~/.mercury/versions/<version>`
(`%USERPROFILE%\.mercury\versions` on Windows). The large files of a release
are kept once in `~/.mercury/store`, and each version that carries one shares
it from there where the file system can share a file, so two versions do not
hold two copies. The store is Mercury's own: an update drops what no kept
version uses, and `mercury install --uninstall` removes it with the versions.
The `mercury` command is installed in `~/.local/bin` on macOS and Linux, or
`%LOCALAPPDATA%\Mercury\bin` on Windows.

`mercury install` adds the command's directory to PATH once: a guarded line
in your shell startup file, or an entry in the Windows user PATH. A new
terminal picks up the change automatically. Cron, a systemd unit and a
command passed to `ssh` start no login shell and may never reach that line:
there, call `~/.local/bin/mercury` by its full path.

### Updates

Mercury 1.1.11 is the last version of this line. It moves this install to the
new Mercury, with every installation method. Mercury looks for the new Mercury
once a day, behind the first screen; once it is published, a start of
`mercury` in a terminal asks "Move to the new Mercury?". Yes downloads the new
Mercury, installs it and closes the window. Later asks again at the next start.
No stays on 1.1.11 and does not ask again. `mercury update` moves without
asking, also after No. A start with a prompt and a command with no person at
it (`mercury run`, a script) never ask and never move. The move ends the old
background daemon, and the new Mercury takes over your settings, your sign-ins
and the phone's door when it starts.

Every profile moves with the first Yes: `mercury2` and your other profile
commands start the new Mercury afterwards. Schedules do not move: a schedule
of Mercury 1.1.11 does not run after the move, and the question and
`mercury update` say how many will not run.

After the move the `mercury` command starts the new Mercury. The npm launcher
and a Homebrew install stay where they are and start the new Mercury too;
remove them with `npm uninstall -g mercury-tech-cli` or
`brew uninstall mercury` when you like. Nix owns a Nix install: update the
flake input or the profile to the new Mercury.

To go back, run `~/.mercury/versions/1.1.11/mercury install --force` (on
Windows, `%USERPROFILE%\.mercury\versions\1.1.11\mercury.cmd install --force`);
`mercury update --help` shows the command for your machine. With
Homebrew or npm, remove `~/.mercury/new-mercury.json` and
`~/.local/bin/mercury` instead. [releases/1.1.11.md](releases/1.1.11.md) says
what the command does.

On 1.0.0-rc.1 or 1.0.0? Run the installer once (`curl -fsSL https://mercury-cli.ai/install | sh`
on macOS and Linux, where `https://mercury-cli.ai/install.sh` serves the same script;
on Windows, `irm https://mercury-cli.ai/install.ps1 | iex`); your settings and sessions
stay. Every `mercury update` refusal also ends with the reinstall command for your
installation method.

`--check` says whether the new Mercury is published, `--status` reports
update status, and `--rollback` returns to the previous version of this line,
which stays on disk.

The npm launcher uses the same release layout as the installers and delegates
each run to the installed command.
`npm i -g mercury-tech-cli@latest` installs and activates the package's release
when it is newer than the installed release; it does not downgrade a newer
installation unless you set `MERCURYCLI_PIN=1`. This also applies when using mise.

Set `MERCURY_UPDATE_NOTICE=0` and Mercury neither looks for the new Mercury
nor asks at a start; `mercury update` still moves.

Install and update requests read the repository's newest-release page, its
public release list and the archives anonymously. You can run them without an account or token. If an anonymous
request is refused, Mercury consults a signed-in GitHub CLI (`gh`).

After an update, Mercury checks whether the command on your PATH points to
the updated installation. If another installation takes precedence, or the
updated command is missing from PATH, it explains the problem and the fix.
`mercury health` reports the same issue.

### Release verification

Before unpacking a release, Mercury checks its archive against
`SHA256SUMS.txt` and verifies the archive's own `.sig` signature against the
Mercury release key in its compiled-in trust roster. It also requires a signed
payload before staging the update. A rejected signature leaves the active
installation unchanged.

Use `--allow-unsigned` to accept an unsigned payload. Mercury still rejects
unknown signing keys, malformed signing blocks and tampered contents. The
command result and its local record both show that you allowed an unsigned
payload.

Release archives are signed. Run `mercury health` to inspect the installed release's signature.

An archive without a release signature is marked unsigned. Install and update refuse it unless you pass `--allow-unsigned`.

[TRUST.md](TRUST.md) explains the verification results and how to
check an archive manually.
[TERMINAL-RUNTIME.md](TERMINAL-RUNTIME.md) covers startup verification.

### Platform notes

Release archives exist for every platform listed above. Any other machine
builds from source.

Intel Mac release archives are available.

## Requirements

Release archives include Node 26 LTS. The launcher, `mercury install` and
`mercury update` use that bundled runtime; `git` is the only separate
requirement for the release itself.

To build from source, you need:

- **Node 26 LTS**, in the supported range `>=26.14.0 <27`. `.node-version`
  pins the patch used for builds and included in release archives.
- **bun 1.4.5** for the build. It is not bundled with releases.
- **git**. On Windows, run PowerShell 7 inside Windows Terminal or the
  VS Code terminal. See
  [INSTALL-WINDOWS-FROM-SOURCE.md](INSTALL-WINDOWS-FROM-SOURCE.md).

Launchers select Node in this order: the explicit `MERCURY_NODE` binary, the
bundled runtime, then a compatible Node installation on PATH. If the runtime
is missing, the launcher reports an error.

### Windows shells

On Windows the Bash tool runs a bash 5. One that is already installed serves
first: Git for Windows ships one, and Mercury finds it through `git`. When
none is installed, or the one found is older than 5 or does not start, the
Bash tool runs the bash that rides every Windows archive: GNU bash 5.3 as the
MSYS2 project packages it, with `ls`, `grep`, `sed`, `find` and the other
programs a command names beside it. Git for Windows is not required.
`MERCURY_GIT_BASH_PATH` names a `bash.exe` to use before any other. A program
named there that does not answer as a bash is passed over, and the first Bash
call of the session tells you once why and which shell serves instead. Name a
`bash.exe` in `MERCURY_GIT_BASH_PATH` or unset it, then restart Mercury.

Release archives also include Mercury's bash-compatible shell engine
(`brush`). It serves when no bash starts, and when you choose it:
`MERCURY_SHELL_ENGINE=brush`, or `brush` in `/config` under Shell engine. It
finds a `.cmd` or `.bat` program such as `npm` by its bare name through
PATHEXT, passes `%VAR%` and `^` to a batch file unchanged, runs a program
named by a relative path after `cd`, and keeps shell state between calls.
`MERCURY_SHELL_ENGINE=system`, or `system` written as the setting, keeps the
Bash tool on a bash alone.

Read the health check's `shell` row to see which shell is active and why: a
bash found on the machine or named by the pin, the bash Mercury ships, or the
bundled engine (armed by the pin or the setting, or because no bash starts).
When no bash starts and the engine does not serve, a session has no shell
tool: its first Bash call tells you once which programs were passed over and
why. Install Git for Windows, set `MERCURY_GIT_BASH_PATH` to a `bash.exe`, or
reinstall Mercury; then restart Mercury.

On macOS and Linux the Bash tool runs the bash Mercury ships (GNU bash 5.3),
whatever your login shell is; the system's own bash serves when that pack is
absent, and the bundled engine when there is no bash. Set
`MERCURY_SHELL_ENGINE=brush`, or choose `brush` in `/config` under Shell
engine, to run the Bash tool on the bundled engine there too, with persistent
shell state.

A source build without the bash pack, the engine pack or Git for Windows
still starts, but the Bash tool is unavailable. The PowerShell tool remains available, and the
`shell` diagnostic explains how to restore Bash support.

## Build from source

Mercury builds with bun and runs on Node 26 LTS. Install [the source-build requirements](#requirements), including bun 1.4.5:

```sh
curl -fsSL https://bun.com/install | bash -s -- bun-v1.4.5           # macOS and Linux
powershell -c "& ([scriptblock]::Create((irm https://bun.com/install.ps1))) -Version 1.4.5"       # Windows, in PowerShell 7
bun --version                                      # 1.4.5
```

Then, in a clone of this repository:

```sh
bun run setup                      # once; bun install + the vendored packs
bun run build.ts                   # writes dist/mercury.mjs + dist/manifest.json
node dist/mercury.mjs --version
node dist/mercury.mjs
node dist/mercury.mjs health --json
```

### Terminal support

The full-screen interface needs a real TTY, but has no minimum terminal size.
The full layout starts at 100 columns by 26 rows; smaller windows use a
compact layout.

Mercury uses 24-bit colour when the terminal advertises support through
`COLORTERM=truecolor` or is recognised as iTerm2, Ghostty, WezTerm, Kitty,
Windows Terminal or VS Code. Over SSH or in a container those names do not
arrive, so Mercury asks the terminal once at the start of a session and uses
24-bit colour when it answers. Other terminals use 256 colours where `TERM`
ends in `-256color` (Apple's Terminal on macOS 15 and earlier among them) and
the 16 basic colours elsewhere.

The health check's Terminal color row reports the detected depth and the reason.
Set `MERCURY_TRUECOLOR=1` for a terminal that supports true colour but does not
advertise it, or `MERCURY_TRUECOLOR=0` to force 256 colours.

### Optional components

`setup` fetches the bundled capability packs: PDF.js, the JSON query engine,
pyright, debugpy, js-debug, extra grammars, the platform's Node and Python
runtimes and brush. It also prepares the bash pack (GNU bash 5.3): fetched on
Windows, built on macOS with the Xcode command line tools and `patch`, and
built on Linux inside the pinned docker image. If a download fails, or a
build's tools are missing, that pack is skipped and the build
and affected tools report the missing component. Running `bun install` alone
produces a build without those packs.

To build voice support, run `setup` with Rust installed. That builds
`native/voice`. Add cmake to build `native/whisper` as well. With Rust
installed, `setup` also builds the desktop driver addon (`native/desktop`) that
the `Computer` tool runs through. With Rust installed,
`setup` also builds the local embedding addon (`native/embed`,
`bun run scripts/vendor/build-native.ts --pack embed`) and fetches the 118 MB
BGE model (`bun run scripts/vendor/fetch-embed-models.ts --default`); without
cargo the pack is skipped, setup says so, and Mneme memory lookup runs word
match only.
Every release archive carries the embedding pack built for its platform;
on Linux and Windows the maths runs a
vectorised kernel, so a Recall by meaning takes about a tenth of a second (a
few hundredths on macOS, which uses Accelerate). If a native build
lacks its tools, setup skips it and the health check reports the missing
addon. The Windows shell engine is compiled on your machine too.

See [Windows shells](#windows-shells) and
[TERMINAL-RUNTIME.md](TERMINAL-RUNTIME.md) for the `brush` shell
engine.

The build writes only to `dist/`. Configuration and sessions live in
`~/.mercury`, or the directory set by `MERCURY_CONFIG_DIR`, and are created on
first run. On Windows, run `node dist\mercury.mjs` directly.

### Installing a source build as a command

`scripts/ops/deploy-runtime.sh` publishes the build to a fresh
`<config home>/runtime/builds/<build>` folder, with the native launcher built
for this machine beside it (this needs a Rust toolchain, `cargo`), and points
`runtime/current` at it (`runtime/dist` is the older name for the same link).
`scripts/ops/deploy-launcher.sh` links `<config home>/bin/mercury` to the
launcher in `runtime/current`. Add that directory to PATH; for zsh:

```sh
echo 'export PATH="$HOME/.mercury/bin:$PATH"' >> ~/.zshrc
```

The command starts the build `runtime/current` names and no other. Node
selection follows the order in [Requirements](#requirements). For a release installation, run `mercury
install` or `mercury update`, which leave source checkouts unchanged; see
[Updates](#updates).

[AGENTS.md](../AGENTS.md) is the short build-and-run guide.
[BUILD-NOTES.md](../BUILD-NOTES.md) covers the build in more detail.
