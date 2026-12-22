# Terminal runtime

<!-- answers: How the built product boots, where deployed copies live, `mercury update` and `/restart` onto a newly installed build, and how a broken boot recovers. -->

How the built product boots, where deployed copies live, how updates land,
and how a broken boot recovers.

The build that produces the artifact is `BUILD-NOTES.md`; this page is the
running side.

## One bundle, several routes

`dist/mercury.mjs` runs on Node (one owned supported range; the entry gate
refuses anything else on every route). Every launcher picks that Node in one
order, first hit wins: `MERCURY_NODE` (an explicit binary), the vendored
runtime beside the bundle (`vendor/node/bin/node`; `vendor\node\node.exe` on
Windows, included in every release archive and in a source build once `bun run
setup` fetched the pack), then a PATH `node`. A
`MERCURY_NODE` naming a missing file refuses, an unsupported Node
is refused by name and range, and no rung at all prints all three. The
runtime spawns its own children through the Node it runs on, and the whole
session runs on the Node the launcher picks. The same bundle serves every route:
`--version`; the language-service sidecars and the TCP bridge; `daemon`
(background workers); `runner` (a hosted session over JSON-RPC 2.0 on
stdio); `acp` (the editor protocol, with a runner child per session); and
the command estate (interactive boot, `run`, `update`, `install`,
`health`, and the rest). On interactive boots the
crash handlers are armed before any route does async work.

## The deployed runtime

A source copy is installed by deploying its build; the launcher does not boot
the repository's `dist/` directly:

- `bash scripts/ops/deploy-runtime.sh` publishes the build under
  `<config-home>/runtime`.
  Every build lands in a fresh folder of its own,
  `runtime/builds/<tree>-<bundle>`, and two pointers name the active one:
  `runtime/current` (what the launcher and the daemon read) and
  `runtime/dist` (the older name, kept as the same link). A pointer is
  switched by one atomic rename. A folder that a running daemon or session
  lives in is not moved or renamed, and it is removed only by a later deploy
  that finds nothing running from it. A daemon keeps serving
  the build it was started from until its last session has exited; a
  session started after the deploy runs on the new build's daemon. Manual
  rollback: point `runtime/current` (and `runtime/dist`) at an older
  `builds/` folder (`cd <config-home>/runtime && ln -sfn builds/<older>
  current && ln -sfn builds/<older> dist`); nothing boots an older build on
  its own. A `runtime/dist` that is still a real folder from the earlier
  layout is left exactly where it is while a daemon runs from it and
  becomes the link once that daemon is gone; `runtime/current` names the
  new build from the first deploy on. Each build folder carries the native
  launcher built for this machine as `mercury`, so a build and its launcher
  never drift apart; building it needs a Rust toolchain (`cargo`).
- `bash scripts/ops/deploy-launcher.sh` links `<config-home>/bin/mercury` to
  `runtime/current/mercury`; put that directory on your `PATH`.

The launcher is the one the release archives carry. It boots the
`mercury.mjs` beside it, so `<config-home>/bin/mercury` starts the build
`runtime/current` names, on the Node it resolves the same way a release
install does (`MERCURY_NODE`, the vendored `vendor/node` beside the deployed
bundle, then a PATH node; when no rung answers, a refusal card names all
three and exits 127).

A config home that belongs to another tool (`~/.codex`, `~/.gemini`,
`~/.copilot`, `~/.cursor`, `~/.kiro`, `~/.cline`, `~/.continue`, `~/.qwen`,
`~/.pi`, `~/.omp`, `~/.config/opencode`, `~/.config/amp`, `~/.config/goose`,
or a folder inside one) is treated as another tool's directory:
Mercury never signs in or bills through its login and writes no identity
into it; the accounts board shows it for information only.

On an interactive boot the enter screen plays while Mercury loads (release
archives carry it as `splash.mjs` + `splash-core.mjs`); `run`, help and
version runs and non-TTY invocations skip it, and `MERCURY_SPLASH=off` skips
it always. The POSIX launcher leaves it to the runtime with the one-shot
marker `MERCURY_SPLASH_DELEGATED`: the runtime starts the splash as its own
child, loads its session code while the splash holds the terminal, and
touches the terminal only once the splash has exited. A splash that plays by
itself, with no card to choose from, says so to the runtime as it starts, and
the runtime then starts the session while it plays, up to the first draw,
which waits for the splash to exit. What is typed while such a splash plays
is handed to the runtime as the splash exits and stands in the composer; Enter
ends the sweep early and Ctrl+C cancels the launch. A signal the runtime
receives meanwhile goes to the splash first, and a runtime that exits early,
or that has an error to print, ends the splash and puts the terminal back
first. On Windows `mercury.cmd` and `mercury-launch.ps1`
hand the launch to `mercury.exe` beside them, which leaves the splash to the
runtime in the same way; a script whose `mercury.exe` cannot start runs the
splash itself before the runtime.

The native POSIX launcher can paint the first frame itself, before Node
starts. The splash saves the rows of its first frame that are the same
whatever session there is to continue as `launch-frame` in the config home,
with a record of what the frame was made from: the build beside it, the
terminal size, the folder, and each environment variable, file and config
field it read. On the next launch the launcher paints those rows when every
recorded input still reads the same, and paints nothing otherwise; it says
which in the one-shot marker `MERCURY_LAUNCH_FRAME`. A guard process puts
the terminal back if the runtime stops before it answers. The splash then
paints its own first frame over the launcher's rows, and replaces or removes
a saved frame that does not match it. A direct `node dist/mercury.mjs` start takes the POSIX
road: the runtime runs the same asset itself (found beside the bundle first,
where the build copies the pair, then in the source tree), so the boot that
follows is the same on every road. A direct start with
any argument boots straight, and a boot whose launcher ran the splash is never
splashed twice.

The handover is the splash's exit code, and nothing else: `0` hands over
inside a held alternate screen (the runtime takes the buffer over without
re-entering it), `20` hands over with the screen restored, `130` is a cancel
(the boot stands down), and any other code indicates an abnormal exit, in which
case the terminal is restored in one bounded write (synchronized output closed,
alternate scroll off, the alternate screen left, the cursor shown, the
background handed back) and the boot goes on plain. A handover arms the one-shot marker
`MERCURY_SPLASH_HANDOFF`; the runtime then reads the enter-screen choice
(`splash-action.json` under the config home, matched to the launch's own id)
and deletes both, so no child ever inherits them. The launchers parse nothing
the splash writes.

## The release install (the versioned layout)

Release archives use a user-local, versioned layout that requires no
developer tools:

```
<config-home>/versions/<version>/ # a complete release payload each
<config-home>/versions/current.txt # ONE line: the active version
<config-home>/versions/previous.txt # ONE line: the last active version
<config-home>/versions/.update.lock/ # single-update mutex
<config-home>/store/ # the large files of the payloads, each kept once
```

plus one stable `mercury` shim in a conventional user-local bin directory
(`~/.local/bin`, or `%LOCALAPPDATA%\Mercury\bin` on Windows)
that resolves `current.txt` at every run. Updates and rollbacks switch the
pointer file by atomic rename, leaving the shim unchanged; manual recovery is editing
`current.txt`. Your settings and sessions live in the config home outside
this root; install, update, rollback, and uninstall change neither.

Every payload carries its own Node runtime under `vendor/node`, and the
manifest records it (version, platform, the archive digest, the shipped
binary's digest): install and update refuse a payload whose declared runtime
is missing, every `--version` smoke runs on the payload's own runtime (verifying
that the shipped runtime runs before the update is activated), and deep
verification (`mercury health --deep`, the shipped
`verify-artifact.mjs --deep`) recomputes the binary's digest. `mercury
update --status` and `mercury health` name the runtime in use: the vendored
one, an explicit `MERCURY_NODE`, or a system node.

If you unpacked a release archive yourself, run `./mercury/mercury install`
through that archive's launcher to install the release into `~/.mercury/versions/`
and add the command directory to your `PATH` once (a guarded line in your shell's
startup file, or the user `PATH` on Windows), without administrator access.
`--dry-run` previews the installation (naming the bundled runtime and the
`PATH` change it would make), `--uninstall` removes managed binaries and profile
commands only while keeping your configuration, sessions and profile folders,
and `--force` replaces an
existing non-Mercury `mercury` file in the bin directory after backing it up as
`mercury.bak` (without `--force`, an existing file from another program is
left untouched and refused). Pass `--json` on any verb for JSON output.

## `mercury update`

In Mercury 1.1.11, the last version of this line, `mercury update` moves the
install to the new Mercury: it downloads the new Mercury's archive, checks its
checksum and its signature, and runs its installer. `--check` says whether
the new Mercury is published. [INSTALL.md](INSTALL.md) describes the move and
the way back. The rest of this section describes the update inside this line.
It applies to `--status` and `--rollback`, and to `mercury update` only
when a newer 1.1 release is listed.

`mercury update` (alias `upgrade`) reads the configured repository's GitHub Releases over one
of two roads: anonymously over HTTPS (no account, no sign-in, no token: the
repository's newest-release page first, its release list when that page does
not settle it), or through your
signed-in GitHub CLI (`gh`), consulted only when the anonymous request is refused (a
private channel or an exhausted anonymous rate limit). GitHub's anonymous request limit is reported in one
line with its reset time in minutes; every answer names the road that read
the channel, and the receipt records it. Flags:
`--check`, `--status`, `--rollback`, `--json`; stdout carries the result,
stderr the progress; exit 0 includes "already current", 1 is operational
failure, 2 is usage.

`mercury update` manages the versioned layout that `mercury install` and the install
scripts create. In a Homebrew installation (under `Cellar/mercury/`), running
`mercury update` asks `` "This Mercury was installed by Homebrew. Run `brew
upgrade Whq02/mercury/mercury` now? [y/N]" ``. Entering `y` runs that
command with its output streamed live, then checks the installed
version through the `mercury` on `PATH` and prints `updated: <from> →
<to>`, or reports that the version is unchanged when Homebrew's formula has not
updated yet. Entering `n` (or pressing Enter) leaves the installation untouched (exit 1); `--yes`
skips the prompt; `--json` requires `--yes` and writes the command's output to
stderr. `--rollback` declines in a Homebrew install. A
bundle running directly from `node_modules/mercury-tech-cli` follows the same prompt
with `npm update -g mercury-tech-cli`. Because `mercury-tech-cli` downloads the Mercury release into
`~/.mercury/versions/` on its first run and launches it from there, `mercury
update` updates that installed release directly through Mercury's own update
channel, while `npm i -g mercury-tech-cli@latest` installs and activates the
package's release when it is newer than the installed release, without
downgrading a newer installation ([INSTALL.md](INSTALL.md) names the pin that
allows one; the same applies through mise). Every `mercury update` refusal ends with the reinstall
command for your installation method (a `--json` refusal carries
`reinstallCommand`), and a refused `mercury update --rollback` leaves the
managed command shims unchanged. When the `mercury` on `PATH` is the npm wrapper,
`--check`, `--status` and the health check report `"installed through
npm's wrapper, updated through Mercury's own channel"` and the health check's
Command on PATH row requires no `PATH` change. `--check` compares the
newest release against the running version on every channel and ends with the
update command that applies (`mercury update` runs Homebrew's upgrade, or `run mercury
update to install it` on the versioned layout); `--status` reports how
Mercury was installed. A source checkout (a bundle built with `bun run
build.ts` inside its repository) is not managed by the release channel: `--check` and `--status` report
`` a source checkout at <checkout> — rebuild it with `git pull && bun run build.ts` ``,
and `mercury update` and `--rollback` refuse before
downloading or writing anything. On Windows, the PowerShell installer and `.zip`
archive create a versioned layout that `mercury update` updates in place. After
updating a managed installation, if another `mercury` binary precedes the
updated command on `PATH` (or if the bin directory is missing from `PATH`),
Mercury prints the conflicting path and how to fix it; the health check's
Command on PATH row reports the same check.

After switching the active version pointer, `mercury update` and `--rollback`
update the background daemon: the update command asks the daemon to switch to the newly installed version and
prints the result on the `background daemon:` line: `moved to v… — new sessions
run on it`; `v… takes new sessions; daemon v… keeps its N live sessions until
they finish` (a new background daemon starts on the new version for new
sessions while the old daemon finishes any running sessions and exits when they
end); `moves to v… when its N live sessions finish`; `already on v…`; `none running in this home — the next
session here starts one on v…`; or `` could not be moved — <why>;
`mercury daemon stop` ends it and the next session starts one on v… ``. A sign-in
or sign-out in Logins reaches the sessions the old daemon still runs as well.
The final line notes that any open Mercury terminal window continues running on the build
it started with until you close and reopen it: existing sessions keep running,
and at its next daemon check the open window shows a notice that a newer
version is installed. `--json` reports the same two fields:
`daemon: { state, line }` (state one of `moved`, `moving`,
`when-idle`, `current`, `absent`, `stop`, `unknown`) and `openWindows`.
`mercury daemon restart` makes the same move by hand: the running daemon
re-executes itself on the installed build now if it is idle, or once its live
sessions finish. In `mercury daemon status`, pre-booted runners in the warm
pool are listed as `warm runner · pre-booted, unclaimed` (and summarized on the
`warm:` line) and are never counted as live sessions.

A session keeps the build its runner started on. Within a minute of an install,
a live session on an older build says so once per installed build in its chat,
including after `/clear`: `A newer Mercury
build is installed (<tree>). This chat still uses <tree>. /restart switches to
it; watches and background shells will stop and be listed.` `/restart` in that chat
names the Monitor watches and background shells that will end, stops its own
runner, moves the background daemon to the installed build if needed, then
resumes the session on that build. The resumed chat, its next turn and
its receipts get one line naming the build and every watch and background shell
the restart ended. If the daemon move fails, the command reports the failure
and tries to resume the session on the available daemon. `/restart` asks you
to wait for a running turn to finish. It leaves an already-current session
unchanged and refuses a source run with no runtime manifest. A runner found dead with its daemon
after the installed build changed is recorded as ended around an update.
Its cause remains unknown.

Activation runs in this order:

1. single-update lock;
2. download + checksum verify (same-release `SHA256SUMS.txt`) + archive signature verify (`.sig`);
3. extract → layout judgement;
4. embedded-version equality (manifest + a staged `--version` smoke);
5. stage into `versions/<v>` without touching the active version;
6. atomic pointer switch, previous retained;
7. post-switch smoke (failure restores the pointer automatically).

Every refusal leaves the active installation untouched and names its
recovery. Output lines never carry GitHub access material.

A once-a-day update notice performs the same lookup after the first screen
paint (the repository's newest-release page first, its release list when that
page does not settle it or has not answered in five seconds), stays silent on network errors, and
shows one notice (`"vX.Y.Z available — mercury update"`) that clears
automatically once the installed version overtakes it.
The notice names a release newer than the running
build: the release found is compared against the managed install's
pointer, and a build running ahead of its pointer shows nothing. The home screen reads the same cache and shows
`"vX.Y.Z available · mercury update"` in its bottom-right corner
once per newer release: the cache records the version shown on the home screen,
so the notice does not repeat for that version on later launches and reappears
only for the next release. In the compact layout
the notice sits on the last row to the left of the key-map hint. The check
sends nothing about the machine or the operator; `MERCURY_UPDATE_NOTICE=0`
disables the check, the cache and both notices.

## Boot recovery

- **The boot beacon.** The splash records
  each interactive handoff in `<config-home>/boot-attempts.json` before
  the runtime takes the terminal, and the runtime clears the file once interactive startup
  completes. If Mercury fails to start three times in a row, `mercury health`
  and `mercury update` report the repeated startup failures and suggest
  `mercury update --rollback`. Reads are validated and fail-soft so the
  beacon never blocks startup.
- **Loud crash surface.** A rejection escaping `main()`, or a module-load
  failure reaching the process handlers, restores the terminal, prints a
  card (cause · consequence · next step · how to report), and exits 1.
  A stranded launcher alternate screen is released early on non-takeover
  exits.
- **Journaled operations.** Interrupted durable operations (multi-file
  change sets among them) reconcile deterministically at the next boot
  through the operation journal (see
  [CHANGE-TRANSACTIONS.md](CHANGE-TRANSACTIONS.md)). A journal file the
  build cannot decode never blocks the others: it is left in place and the
  boot's recovery line names it as needing attention until it is removed.
  A journal file whose record names a different operation than its file
  name is treated the same way, and compaction removes a file only under
  its own name.
- **Provenance at boot.** Packaged launchers run the shipped
  `verify-artifact.mjs` on interactive boots (warn-only, never blocking); `/health` reports the same
  verification from inside the bundle.

## The shell engine

The Bash tool runs commands through a shell engine. On macOS and Linux the
default is the bash Mercury ships (GNU bash 5.3), spawning a fresh child per
command where the working directory carries from call to call and everything
else resets; `system` is that road's name in the setting. When the shipped
bash is absent or does not start, the system's own bash runs the command,
whatever its version, and when no bash starts the bundled engine does. On
those two systems the Bash tool never runs a command in zsh and never hands
one to it, whatever `$SHELL` names.
On Windows the default is a bash 5 too: one
that is installed first (Git for Windows ships one, found through `git`, or
the `bash.exe` that `MERCURY_GIT_BASH_PATH` names), then the bash that rides
every Windows archive, and the bundled engine when no bash starts. An
installed bash older than 5 does not count: the shipped one serves.
In both modes, the Bash tool tracks its own shell working directory across
calls: a `cd` inside a Bash command moves where subsequent shell commands run
without changing the session's starting folder.

The shipped bash is built from the GNU release tarball and its official
patches, pinned with their digests in `vendor/bash.lock.json`, and rides every
macOS and Linux archive at `dist/vendor/bash/<platform>/` with its licence
text (`COPYING`, GPL-3.0-or-later) and a `SOURCE` note naming the tarball, the
patches and the build's flags. Mercury starts it as a separate program. It
links nothing outside the operating system: the macOS binary uses the system's
own libraries and the Linux binary is static. A command starts from the
environment Mercury was started with: `PATH` first, and `SHELL` as
the launcher had it (`$BASH` names the shell that runs; a program that starts
`$SHELL` itself, as an editor's `!` command does, starts your own shell). No
command is a login shell. Your bash login files are read once a session, in
one login run that has no input and is ended after ten seconds, and the
aliases, functions and options they define are carried to each command: from
`~/.bash_profile` (or `~/.bash_login`, or `~/.profile`) and from `~/.bashrc`,
whether or not `~/.bashrc` exists. Every function is carried, whatever its
name, and an alias under `set -o posix` too. One option is not: `extglob` is
off when a command starts, whatever the files set, because Mercury reads a
command's words without it; a function whose patterns need it switches it on
in its own body. What your login shell's files export is carried as well,
where the environment Mercury was started with lacks it. Your login shell is
the one `SHELL` names when that is bash or zsh, else the account's own; any
other shell counts as bash here. Where it is bash, that same login run reads
what the files export. Where it is zsh, Mercury starts zsh once a session as
an interactive login shell, in a run with no input and no terminal that is
ended after ten seconds, only to print its environment: `~/.zshenv`,
`~/.zprofile`, `~/.zshrc` and `~/.zlogin` are read, `~/.zlogout` is not, and
no command of the Bash tool runs in zsh. A variable Mercury was started with
keeps its value; `PATH` keeps its own folders first, in their order, and
gains the folders the files add after them. Never carried: what the shell
keeps for itself (`SHLVL`, `PWD`, `OLDPWD`, `_`, `PS1` and the other prompt
variables, `HISTFILE` and the other history variables, `SHELLOPTS`,
`BASHOPTS`, `BASH_*`, `ZSH_*`), and what Mercury scrubs from a command's
environment or sets there itself (`EDITOR`, `PAGER`, `NO_COLOR` and the
like, where the launcher set none). So a Mercury started from a terminal,
which holds these values already, hands a command the same environment as
before, and one started by an editor, cron, an ssh one-liner or the daemon
gains what the files export. On Windows the variables the bash login files
export are carried by the same rule to the commands a bash runs; a `.cmd` the
tool starts through cmd.exe, and the PowerShell tool, get the environment
Mercury was started with.
A background job a login file starts in that run, under `nohup` too, is ended
when the run ends. An `ssh-agent` the files start (`eval "$(ssh-agent -s)"`)
is kept for the session when Mercury was started with no `SSH_AUTH_SOCK`: the
`SSH_AUTH_SOCK` and `SSH_AGENT_PID` the files export are carried, a command
reaches the agent, and Mercury ends it when the session ends, by an exit or
by a signal it can handle. When Mercury was started with `SSH_AUTH_SOCK` set,
commands keep that agent, and the one the files started is ended when the run
ends, by the pid they export in `SSH_AGENT_PID`; an agent that was already
running is left alone. On Windows Mercury ends no agent. A
`~/.bashrc` that returns early for a shell that is not interactive carries
nothing written below that line. A login file that ends the shell, hands it
to another program or runs past the ten seconds carries nothing; commands
then run without it, and the session says so. A file that hands the shell
over to zsh (`exec zsh -l`) carries what it defines once it hands over only
in an interactive shell (`case $- in *i*) exec zsh -l ;; esac`). A zsh file
that ends the shell, hands it over or runs past the ten seconds carries
nothing of what it exports, and the session says so in a line of its own;
since that read is an interactive shell, the way out there is to run such a
line only where a terminal is attached (`if [[ -t 0 ]]; then … fi`). The
login run
begins in the first lines of the process that runs a session (a headless
`mercury run`, or the runner a screen's session is served by), once its
settings are read and before it takes its tool list, unless its arguments
already leave the Bash tool out (`--toolset` without it, `--block-tools`
with it). Nothing waits for it there; the
first request that carries the Bash tool waits for that same run, so the Bash
tool's description says there that no call carries your profile; the first
result of the Bash tool has one line with the reason and what to change; and
the health check's Bash tool shell row warns with the same reason and fix. A
health check run outside a session takes a login run of its own to read this,
with the read of zsh's files where the login shell is zsh, and keeps no file
and no agent of it; asked for another row alone (`mercury health --only
<id>`), it starts no login shell. Of what is written for zsh only the
variables its files export are carried: no alias, function or option of
`~/.zshrc` reaches a command. The session's shell line names the shell that runs
and its version. A `bash` the command starts by name, or a script that begins
`#!/usr/bin/env bash`, runs whichever bash PATH finds, which on a Mac is the
system's 3.2 unless a newer one stands earlier on PATH.

Two roads that once put a command in front of another shell start Mercury's
own. In an editor that lends its terminal, Mercury asks the editor for its
shell by path, with `-c` and one line as the arguments; before the first
command of a session it asks once for that shell on a harmless line, and an
editor that errors or does not print the answer within ten seconds is passed
over for the session: commands run in the local shell and the first result
says so. A command whose request for a terminal the editor does not answer
within thirty seconds is not run again in the local shell: the result is an
error that says the command may be running in the editor's terminal. When a
command ends, Mercury reads the terminal's output until the editor reports the
exit with it or the output has stood still for a second, three seconds at
most; the result says so when the output was still growing then, and when the
editor reports that it truncated the output. A command in the editor's
terminal reads no standard input, as in the local shell.

On macOS and Linux a `MERCURY_SHELL_PREFIX` wrapper is handed one
line, every word of it quoted with single quotes alone, so whichever shell the
wrapper runs reads that line and no word of the command. The line starts
`/bin/sh` on a few words that start Mercury's shell on the command where its
path can be run and, where it cannot (the wrapper went into a container or to
another host), the `bash` on `PATH` there; with no bash there the command
fails with a line that says so. A hook under the wrapper is handed one quoted
line too, which starts `/bin/sh` on the hook, so the wrapper's shell reads no
word of it. On Windows the wrapper is handed the command's
line itself, as before, and the shell it starts reads that line. A command
that starts zsh itself (`zsh -c '…'`) is asked about: Mercury does not read
the script zsh will run.

The bash of the Windows archives is GNU bash 5.3 as the MSYS2 project packages
it, with the MSYS2 runtime (`msys-2.0.dll`) and the programs a command names
(`ls`, `cat`, `grep`, `sed`, `find` and the like): nineteen packages, each
pinned with its size and digest in `vendor/bash.lock.json` beside its source
package, and laid out at `dist/vendor/bash/<platform>/` with the licence
texts under `licenses/`, `NOTICES.json` and a `SOURCE` note naming where each
binary and source package is. The same x86_64 programs serve Windows on Arm.
Mercury puts the folder of those programs first on the PATH of a command that
runs in the shipped bash.

The optional **brush** engine is a vendored Rust bash-compatible shell (MIT),
shipped as an upstream release binary per platform at
`dist/vendor/brush/<platform>/` and verified against
`vendor/brush.lock.json` (on Windows, where upstream publishes no binary,
it is compiled from the published crate at the same version). When enabled, one
long-lived brush process serves the main conversation and a separate process serves
each crewmate: variables, functions, aliases and options persist between
calls for their owner (state set by one crewmate is isolated from other crewmates and
the main conversation, and a crewmate's shell process exits when the crewmate finishes), and
the same shell runs on every OS without requiring Git for Windows. A session
of the engine starts from one login run of the engine itself: the aliases,
functions and options `~/.profile` defines are carried into it. On
Windows it finds a `.cmd` or `.bat` program such as `npm` or `npx` by its
bare name through PATHEXT, passes `%VAR%` and `^` to a batch file unchanged,
and runs a program named by a relative path after a `cd`.

A call the long-lived process cannot take runs in a process of its own: a
Monitor watch, a `run_in_background` command, and a command with
`inherit_session_env`. That process is the shipped bash on macOS and Linux,
and on Windows the installed bash 5 when one is found, else the shipped one;
on a Windows box where no bash starts it is the engine itself.

The sessions have a ceiling: the `shell.sessions` setting (a whole
number, 8 by default: the main conversation plus seven crewmates), the
`MERCURY_SHELL_ENGINE_SESSIONS` env pin over it, and the `/config` row
**Shell engine sessions** beside **Shell engine**. The main conversation
never waits for a session; a crewmate that needs one while the crewmates'
share is full waits for a release (a crewmate ending releases its own), the
wait shown on its row and bounded by the call's timeout, and never shares
another's. A ceiling of 1 leaves no session for crewmates: their engine
calls are refused at once with the reason, and a `run_in_background` call
still runs, in a process of its own.

The engine is a child process. A command that hangs is killed by the tool's
timeout and the session respawns with the working directory restored, the
model told the earlier state was lost; a stop from you while a command
runs ends that command and resets the session, and the result says so; a
message typed while a command runs is queued and delivered when the command
ends.

Select it with the **Shell engine** row in `/config` (setting `shell.engine`:
`system` | `brush`) or the `MERCURY_SHELL_ENGINE=brush` env pin, which
outranks the setting; on every platform a bash stays the default. A `brush`
choice whose pack is absent degrades to the default road and the `health` row
names why, never falling back silently. `system` written as the setting's
value or as the env pin means a bash and never the engine: on a Windows box
with no installed bash 5 and no bash pack the Bash tool then leaves the
roster; the `/config` row's `system` is the default, which lets the engine
serve where no bash starts. The `health` report's **Bash tool shell** row
(check id `shell`) says which shell runs, its version and why (a bash found on
the machine or named by the pin, the bash Mercury ships, the engine because
no bash starts, or the engine selected by the setting or env pin), names what
was passed over, and warns when the engine is the last road or the install
carries no bash pack; its **Shell engine** row
(`iface-shell-engine`) says the same from the engine's side. Once a session
has settled on a shell, the **Bash tool shell** row of `/capabilities` says
what the health row says, with the same fix. The Bash tool's own description
always states which engine is live, and the command parser and permission
rules judge the command text identically on either engine.

A command's exit code decides how its result reads. A non-zero exit is a
failure named by its code, except for the lookups and comparisons whose
exit of 1 is an answer: `grep`, `rg`, `find`, `pgrep`, `diff`, `cmp`, `test`,
`[`, `which` and `command -v`, judged by the last stage of a pipeline after any
leading variable assignments or `env`. Where the shell reports what ran last,
an exit of 1 that an earlier command left is a failure and not that lookup's
answer. A lookup's own result is not an error; it carries the answer
and the code (`no matches found (exit code 1)`,
`no process matched (exit code 1)`, `files differ (exit
code 1)`, `condition is false (exit code 1)`), and an exit of 2 or more
stays a failure.

## Diagnostics

`mercury health` renders the report
card; `health --json` and `--deep` are the machine and thorough forms, and
`health --fix` walks the guided remediations. Presentation resolves at
ingress, so piped invocations never mount the interactive renderer.
