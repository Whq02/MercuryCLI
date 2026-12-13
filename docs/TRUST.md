# Workspace trust

Workspace trust gates project hooks, credential helpers, and project MCP
servers until you trust the folder, alongside permission modes and built-in
command safety rules.

Workspace configuration can ask Mercury to run things: hooks, helper commands,
and server configs live in the folder being opened. Until you grant trust for
the directory, nothing a workspace config file asked for gets to execute.

## What a grant is

A trust grant is a per-directory record (`hasTrustDialogAccepted: true`) under
`projects` in `.mercury.json` in the config home, keyed by the directory's
absolute path (`.config.json` instead when the config home holds one). A grant on a directory covers every descendant:
the read side walks ancestors, so trusting a repository root covers its
subfolders and worktrees without extra records.

Within a session, trust only ever transitions from absent to granted.
A granted verdict latches; an absent verdict is recomputed on every
check so a mid-session acceptance is picked up immediately.

The home directory is the one exception: accepting there is remembered for
the home directory alone, because a grant on `$HOME` that covered its
descendants would trust everything, forever.

## When Mercury asks

Interactive boot evaluates trust after onboarding, every time, and shows the
trust dialog whenever the working directory is not already covered by a grant. Permission mode does not change this: bypass
affects tool execution while workspace trust remains required.

The dialog names the directory, says to trust a folder only when you know what
is in it (its settings can run hooks and helper commands and its files can
carry instructions for the model), and states plainly that Mercury reads, edits
and runs files there.
When the directory sits inside a repository, it also states that the grant will
cover the whole repository (the persisted grant root is the project-config
path, the git root when one exists, and that sentence is derived live from the
same owner the write uses so the wording and the grant always match).
Accepting records the grant (for the home directory alone when given there,
with its descendants everywhere else); declining exits Mercury.

## What the gate holds closed

Until trust is granted in an interactive session:

- **No hook runs.** Every hook execution (tool events, session events, extension
  hooks) asks the trust gate first.
- **The file-suggestion command does not run.** A configured `files.suggester`
  command is still a command from workspace config; pre-trust it is skipped and
  the suggestion list stays empty.
- **Project-scope credential helpers do not run.** A `credentials.keyCommand` configured
  in project or project-local settings is declined before trust, and an MCP server `headersHelper` from project or
  local scope is not executed (the server gets no dynamic headers and the
  refusal is logged).
- **Workspace reads wait.** The instruction-file scan warm-up and the
  system-context prefetch are deferred until the verdict.

## What a trusted folder runs, after a change

A grant trusts the folder; your approval covers what its settings say. Mercury
records the content of `.mercury/settings.json`, `.mercury/settings.local.json`
and `.mercury/mcp.json` you approved, per repository and per path in it, in
`project-consent/` under the config home (folder mode 700, files 600). A
worktree and a subfolder belong to their repository, so their own settings
files are held like any other. The first start that finds no record for a
repository seals the settings files from the folder it starts in up to the top
of the repository without asking: a folder trusted before, a fresh home in CI,
the moment you accept the trust card. Settings files elsewhere in the
repository wait for your approval the first time a start reads them. A
`settings.local.json` that git tracks came with a commit, and is held like
`settings.json`.

When a file changes in what it can run or where it sends a request (hooks,
environment values such as a provider's address or `MERCURY_PROVIDER_HEADERS`,
the key command, MCP servers and their approvals, permission rules, commit and
pull request text, and any key Mercury cannot place), the content you approved
keeps applying until you approve the new one, at a start and in the middle of a
session. A change only to `$schema`, `view`, `activity`, `voice`, `context`,
`input`, `turns`, `patience`, `briefs`, `apollo`, `crew`, `memory` or `local`
applies as before: none of these can run a command, send a request somewhere
new, read a file from outside the project into a request, or loosen a
permission. From a project's settings, `memory.embeddingModel` takes only a
model name Mercury carries, `crew.leases.requireOwned` can only turn leases on,
and a project's tips are not shown while its settings wait for you. A change
that only adds `guardrails.deny` or `guardrails.ask` rules applies at once;
removing one waits for you like any other change.

- **At the screen,** a card names each change: the address a key would go to,
  the command that would run, `· a file in this repository` when the command
  names one. `Use these settings` applies them at once.
- **In the middle of a session,** one line says the approved settings keep
  applying; `mercury trust` in another terminal approves, and the session takes
  the approval up at your next message.
- **With no screen** (`mercury run`, the SDK, a daemon seat), one line on
  standard error says what was not applied. `mercury trust` shows the changes
  and asks; `mercury trust --yes` approves where no one is at the terminal.
- **Only you approve.** The approval governs what Mercury itself loads and runs
  from a project. `mercury trust` and the card refuse when they run under a
  Mercury session (a tool shell, a hook, anything a session started), and no
  permission rule, hook or mode answers the card. Other programs on your
  machine that run as you are outside it: they can change any file you can.
  What you set through Mercury yourself is approved as you set it, and the
  next start shows no card for it. That covers what you set with
  `/permissions`, `/config` or the MCP server cards, a rule you grant on a
  permission card (`Yes, and don't ask again`), a project MCP server you allow
  when a session asks, and an approval you gave an MCP server by name when
  Mercury rewrites it to carry the server's definition. Mercury takes these as
  yours when they come from outside every Mercury session, and it does not
  tell your own window from another program that runs as you. A settings file
  changed any other way (an editor, a tool call, a checkout) is held as
  described above.
- **A content you approved before comes back without a card.** Mercury keeps
  the content now approved and remembers the earlier ones by their digest, so
  switching between two branches asks once for each; a commit that restores one
  of them applies it unasked.
- **Instruction files are text the model reads.** A change to `AGENTS.md`,
  `MERCURY.md` or the rules applies at the next start without a question: read
  what you merge.
- **A project instruction file that reaches outside the project waits for
  you.** An `@` line in a project's instruction file that imports a file from
  outside the project's folders, and an instruction file that is a link to a
  file outside them, are not read until you allow them: on the card
  `Allow external instruction file imports?`, which names each file and what
  it brings in, or with `mercury trust`, which lists each link as
  `INSTRUCTION FILE · <file> → <target> · outside this project`. The answer
  is saved for the project. Until then the chat says once that the file was
  not read, with the `mercury trust` remedy. A link into Mercury's config
  folder is never read as project instructions, whatever you answer. The `@`
  lines of your own `MERCURY.md` in Mercury's home are yours and ask nothing.

## Hidden characters in what the model reads

Instruction files (MERCURY.md and what it `@imports`, the rules folders,
AGENTS.md and the other tools' files where they stand in), skills' SKILL.md
files and the settings files are read as written; Mercury never edits or
refuses them. Each one is scanned as it loads for characters a reader cannot
see but a model reads: zero-width spaces and joiners, direction overrides and
marks, soft hyphens, tag characters, variation selectors with nothing to vary,
a byte-order mark inside the text. Emoji sequences, keycaps, subdivision flags
and the joiners inside Arabic and Indic words are not findings. `/health`
carries the row **Hidden characters**: ok when nothing was found, otherwise a
warning naming each file, line, column and class in plain words ("an invisible
character", "a direction override"), with the files left exactly as they were.
The chat gets one warning line at the start of the next turn after such a file
loads, said once until the finding changes; a headless run prints the same line
to stderr. MCP tool definitions are stripped of these characters when a server
lists them; the row says when a server sent them, and that variation selectors
survive the strip.

## Starting folder and file permissions

The starting folder is the directory in which the session begins. A shell
`cd` changes where commands run while leaving that starting folder unchanged. An agent launched
in another folder, including a sibling worktree, has that folder as its own
starting folder.

- **Implement mode** allows ordinary writes and edits inside the starting
  folder. Outside it, Mercury asks for permission; approving the action lets
  it proceed.
- **Default mode** asks for writes and edits in either place unless a
  permission rule already allows them.
- **Sovereign mode** asks nothing for a call it could check: no permission
  card for a file's location, a command, a remote path on Windows, a
  hook's ask, the first act of a session on your screen, or changing or removing a pinned
  memory rule you asked for (which `/memory` records as changed under
  sovereign). It still asks for a call it could not check: one whose
  permission check could not run, or a PowerShell command it could not
  parse. You accept every risk; Flow mode is where
  the guardrails live. Capability gates, explicit deny rules and built-in command safety rules still
  apply, and a refusal is not a card. The model's own questions to you
  (AskUserQuestion, the Apollo review) are not permission cards and still
  appear.
- **Flow mode** runs everything Sovereign runs except five things, which
  ask: `sudo` and any other privilege escalation; git that publishes or
  rewrites history (`git push` in any form, `reset --hard`, `clean -f`,
  `branch -D`, `filter-branch`, and `gh pr merge`, `gh release create` and
  their kin); publishing and deploying (`npm publish`, `docker push`,
  `wrangler deploy`, `terraform apply`, `kubectl apply` and the rest of that
  table); deleting or overwriting a path outside the project, its worktrees,
  this run's scratch and the temp folders (reads are free everywhere); and
  your own ask rules. On Windows, Flow also asks before a path on another
  machine (`\\server\share`), because the request can send your Windows
  sign-in to that server. Your deny rules refuse, as in Default. Each ask is one
  sentence naming which of the five it is ("Flow asks before git push: it
  publishes history."); a yes answers that call, and the card's
  don't-ask-again row saves a rule. A card unanswered for ten minutes is
  withdrawn and the call is refused with a denial the model reads (nobody
  answered within the limit; work that does not depend on the action
  continues). With no host, a call one of the five names is refused with the
  same sentence; everything else runs. Broad dangerous allow rules are set
  aside while Flow is on. An allow rule answers one of the five ahead of the
  ask only if it stood when the session started or you granted it in this
  session; a rule that arrives by a settings change while the session runs
  answers none of the five until the next session.
- **Apollo and dontAsk** keep their existing permission
  behaviour; a folder does not add a separate refusal.

On Windows, a UNC path can send this machine's login to a remote SMB/WebDAV host: shell and file tools ask before opening it, including a share-hosted workspace, unless an explicit path or command rule grants access (in every mode that asks; Sovereign mode does not).

Sensitive files, such as credentials and Mercury configuration, retain their
own permission checks. A hosted runner puts a permission ask to its host;
without an answer, it is not approval. A hostless `mercury run` denies a
call that still needs approval after its rules and mode are applied.

When you remember a Bash or PowerShell approval, the card says what it saves:
`this command` for an exact match or `commands starting with` for the prefix
shown. A command such as `npm exec` that runs what follows is offered whole.

## Bash command permissions

Bash reads a command with a shell parser before deciding whether it may run.
The parsed commands, arguments and redirections are checked against permission
rules, file access and the listed read-only forms. Quoted punctuation and a
quoted heredoc body are treated as data and never parsed as shell commands.

A command whose effect cannot be established asks for approval and names the
construct and a way to make it explicit. This includes a command substitution
feeding a recursive delete, a path supplied at runtime, and syntax the parser
cannot read. An unavailable parser returns an ordinary permission ask instead of
a read-only approval. Sovereign mode may answer that ask; a mode that still asks
needs a host to approve it, and a hostless call is refused. Deny rules still
win over an ask or an allow; file restrictions still apply.

## Commands that never reach the model

Private slash commands run locally in the terminal UI and are never sent to the
model: they never enter the session's conversation, never start a turn, and
never travel on a later turn. The dispatcher handles user-private commands in
the terminal UI, so a session runner's command table never carries them.
`/daemon halt` runs in the terminal UI the same way: it interrupts immediately
even while a turn is running, without routing through a session runner.

## Commands every session refuses

Built-in command safety rules (`wards`) refuse destructive shell commands in
every permission mode, whether or not anyone is watching: the tool call is
refused before any permission question, with a sentence in the tool result that
names the rule and tells the model to surface the refusal instead of rephrasing
around it. The self-daemonizing refusal also points to the Bash tool's
`run_in_background` flag for long commands.
The refused commands cover supply-chain shapes (an auto-confirmed `npx -y`, an
install from a git URL pinned to a commit, `curl … | bash`, a self-daemonizing
`nohup … &`, a crontab, systemd or autostart install, a write of the global
git config, of `core.hooksPath` or into `.git/hooks`) and commands that
destroy a machine (`sudo`, a raw write to a device, a disk format or
repartition, a shutdown or reboot, a fork bomb, and a recursive delete of the
filesystem root, the home directory or a system directory). On macOS and Linux,
the recursive-delete rule refuses `/`, `~`, `$HOME`, `/Users`, `/Users/<name>`,
`/home`, `/home/<name>`, `/root`, `/System`, `/Library`, `/Applications`,
`/Volumes/<name>` and system trees (`/etc`, `/usr`, `/bin`, `/sbin`, `/var`
outside `/var/tmp` and `/var/folders`). On Windows, the same rule refuses drive
roots (`C:\`), your own home, other users' homes and the `Users` root
(`C:\Users`, `C:\Users\<anyone>`), system folders (`C:\Windows`, `C:\Program
Files`, `C:\Program Files (x86)`, `C:\ProgramData` at any depth), and share
roots (`\\server\share`, `//server/share`) across `rm -r`,
`Remove-Item`/`ri`/`rd`/`rmdir`/`del`/`erase` with `-Recurse`, and
`rd`/`rmdir`/`del`/`erase` with `/s`, in either slash direction and any case,
including Git Bash `/c/Users` and `/c/Windows` paths and environment variables
(`$USERPROFILE`, `%USERPROFILE%`, `%SystemDrive%`, `%HOMEDRIVE%`, `%HOMEPATH%`,
`%SystemRoot%`, `%windir%`, `%ProgramFiles%`, `%ProgramFiles(x86)%`,
`%ProgramW6432%`, `%ProgramData%` and their `$env:` forms). On both platforms,
deleting a home or protected root through a PowerShell pipeline
(`Get-ChildItem … | Remove-Item -Recurse`) is refused by the same ward
(`-WhatIf` previews remain allowed). A delete of any kind inside another
user's home is refused by its own ward (`no-other-user-delete`) in every
permission mode, sovereign included: `rm` with or without `-r`, `Remove-Item`,
`del`, `rd`, `find … -delete`, and a pipeline into `Remove-Item`, for
`/Users/<other>`, `/home/<other>`, `C:\Users\<other>` and Git Bash
`/c/Users/<other>` in any spelling; your own home and the folder the session
started in are not that ward's business, and a listing or a read of another
user's folder stays with the ordinary permission check.
In a linked worktree, a delete that reaches through a link to outside the
worktree is refused by its own ward (`no-linked-folder-delete`) in every
permission mode. A worktree's dependency folders are links to the main
checkout's (a junction on Windows when the account may not make a symlink), so
`rm -rf node_modules/` there would empty the main checkout's own. The ward
resolves each operand the way the delete would, and does not look for a slash.
On POSIX and Git Bash the link is followed for a trailing slash, a path
through it (`node_modules/pkg`), a wildcard under it (`node_modules/*`) and
`find -H`/`-L`. PowerShell follows it for a path or wildcard under it, never
for a trailing separator. In cmd, `rd /s` follows it for a trailing backslash,
and `del` always does. A listing piped into a delete is judged the same way.
The refusal names the link, the folder it points to, and the command that
removes only the link: `rm node_modules`, `(Get-Item node_modules).Delete()` or
`rmdir node_modules`.
A Bash command that starts or types a command through another program is
refused by its own ward (`brokered-start`), because what runs there runs
outside the session, where nothing Mercury checks applies. It covers
`osascript` beyond a notification, a dialog or an alert, the clipboard, `say`,
`beep`, the volume and `do shell script`; `open` of a terminal application, of
an application outside `/Applications`, or of a `.command`, `.app`,
`.workflow` or `.shortcut` file; `shortcuts run` and `automator`; a `tmux` or
`screen` command that runs or types; `at`, `batch`, a `launchctl` start,
`systemd-run` and a new terminal window on Linux; on Windows `schtasks`
creating, running or changing a task, `wmic process call create`,
`Invoke-CimMethod` or `Invoke-WmiMethod` creating a `Win32_Process`,
`Register-ScheduledTask` and `Register-ScheduledJob`; inline Python, Perl,
Ruby or Node code that starts a new session; and `ssh` to this machine by any
of its names or addresses. `sh -c`, `expect -c` and `script` are read through
to the command they run. The refusal names the Bash tool's `run_in_background`
flag, the Service tool and asking you. To allow one such command, put it
exactly as written, with no wildcard, in `guardrails.allow` of your own
settings (`Bash(tmux new-session -d ./watch.sh)`); that lifts the refusal for
that command in every mode but Apollo.
Reads stay clear
(`git config --get`, `fdisk -l`, `diskutil list`), so does a recursive delete
inside the project or a scratch directory, and so does a command that only
mentions one of these words inside a quoted string or a heredoc written to a
file (a search pattern, an echo, a commit message). A quoted path
after a delete verb is still the delete, an inline shell string (`bash -c "…"`,
`eval`, `Invoke-Expression`) or a heredoc fed to a shell (`bash <<'EOF'`,
`cat <<EOF | sh`) is read as the commands it runs, and a command split over
several lines with a trailing backslash, pipe or `&&` is read as the one line
the shell runs (a comment never continues a line). The rules read a command's
text as the commands a shell would run, in the forms that reading knows: the
program by its name behind a path, quoting, an assignment or a wrapper (`env`,
`timeout`, `nohup`, `exec`, `xargs`, `find -exec`), the folder a `cd` left,
and paths with `..`, `//`, `~` and `$HOME` resolved. That reading follows many
forms of a command and no reading of text follows them all. A command that
cannot be read that way (an open quote, a
script longer than the parser reads, a program named only at run time) is
judged by its text, and a mention in it of a refused program or target refuses
it with a sentence that says it could not be read. The same
list rides interactive, headless `run`, crew and runner sessions alike, and it never
stands down within a session. `MERCURY_WARDS=warn` lets a refuse-list hit
proceed and leaves one warning row on the transcript naming the ward, the
tool call and the match (shown in the session, recorded on a headless
run's transcript, and kept for a hosted chat or a resume), while project and
builtin rules still deny, even a call that matches both; `MERCURY_WARDS=0`
turns every ward off; project rules in `.mercury/wards.json` add to the list
and never remove from it. On a headless run in a folder that holds no trust
grant those project rules still deny, and the denial says a rule of the folder
denied the call without showing the rule's own name or words.

## Safety floors

Five safety floors hold alongside the permission modes and wards. Each acts
where it recognises its subject:

- Writes to credential stores are refused unless an exact path rule grants them.
- Agent reads of Mercury's own stored credentials are refused.
- Cloud-metadata addresses are refused in `WebFetch` and `Browser`.
- Mercury's running binary and daemon are protected against writes, deletes and kills.
- Writing project instruction files or reading `.env` files asks for approval first.

For a shell command the credential and runtime floors read the command's text
before it runs, in every permission mode, as the commands a shell would run,
so many other spellings of a command are refused like the plain one: for a
read of the credentials, a wildcard, the folder read whole, a `cd` into the
folder first, or a script handed to a nested shell. A line that cannot be read
that way is judged by the words of its text. A write is refused the same way
when its path reaches a credential store through an environment variable (as
a POSIX shell, PowerShell or cmd spells one), a default expansion, or a
Windows device, provider or Cygwin drive spelling. So is a write to a
credential file's name under a leading folder the command computes or leaves
unset (`"$(git rev-parse --show-toplevel)/.npmrc"`), since that folder may
turn out to be your home: write the path itself, or use the Write tool. An
`Edit` allow rule that names the file exactly, in a settings file other than
the project's `.mercury/settings.json` and outside Apollo mode, lifts the
refusal where the path is known.

A command can be written that no reading of its text will recognise, so for a
shell command a floor holds in the forms that reading knows and in no others.
The floors lower the chance of an accident or of a careless instruction and
are not a sandbox: they do not isolate a session from the files and processes
its user can reach. What stands between a session and a secret is the
permission question, in the modes that ask it. Where Mercury keeps the secret
in the system's credential store, it is sealed at rest as well: no file holds
it in the clear. The file Mercury falls back to when that store does not
answer is a plain file.

## Non-interactive sessions

Headless sessions have no trust dialog. In a folder without a recorded trust
grant, `mercury run` proceeds without the project's instructions, hooks,
skills, MCP servers or agent definitions, and the folder's two settings files
(`.mercury/settings.json` and `.mercury/settings.local.json`) do not rule the
run: their allow rules, environment values, memory directory and every other
key wait for the grant. Their deny and ask rules still apply, because a deny
or an ask can only tighten a run, and the words a `guardrails.reasons` entry
gives such a rule are left unsaid. Project-scope API-key helpers do not
execute there either. A trust grant on the folder or an ancestor enables
those project sources, and `--config <file>` hands one launch a settings file
without a grant. The user's own configuration and managed policy still apply.
The run says nothing about the instruction files it left out, and no flag or
command records a grant: accept the trust card in an interactive start in the
folder once, or write the record before the run
([AUTOMATION.md](AUTOMATION.md#project-instructions-need-a-trust-grant) shows
it for a fresh config home).

A project MCP server (one defined in `.mercury/mcp.json`) needs more than the
trust grant: it starts in a headless run, and in `mercury mcp list` and
`mercury mcp get`, only after you approved it on the card an interactive start
in that folder shows, or with `kit.trustProjectServers` set in your user or
local settings. Trusting a folder accepts the settings files it carries; read
them before you trust a folder you did not write. The approval is keyed to
the server's definition as written
(its command, arguments, URL, headers helper and environment variable names,
and the values of the variables a runtime loads its code by, such as `PATH`
and `NODE_OPTIONS`), so a changed definition is asked about again. Until a server is approved, a
run skips it, says so on stderr and in a `notice` row, and continues. The
line tells a server not yet approved from one you declined: for a declined
one it names `mercury mcp trust-reset`, which resets every choice for the
folder's servers so that the next interactive start asks again, or the
`kit.projectOff` entry in your user settings that declines it. In a
folder without a trust grant a run names on stderr how many project servers
and hooks it left out.

A hosted session (a daemon-hosted session, an editor session or another
`mercury runner`) puts a call that needs approval to its host as
`permission/request`. The host answers allow or deny. A host declaring
`holds_asks` holds the ask; otherwise the runner's no-progress limit
applies. In either case a headless runner refuses an ask nobody answers
within its clock (ten minutes in Flow, three in Sovereign; a crewmate's ask
ten minutes in every other mode; a session's own ask in Default, Implement
or Apollo waits for you) and withdraws the ask with `$/cancel_request`
naming the expiry. `MERCURY_PERMISSION_ASK_EXPIRY_MINUTES` replaces every
clock that exists (0 disables them). An oculus session is one you started
from the screen ([SESSIONS.md](SESSIONS.md), Oculus). Its asks have no expiry
in any mode and wait until you answer or end the session.
A chat held for a [paired phone](PHONE.md) can wait for your answer there
without a terminal window. When no one can answer, the daemon declines the
ask. Absence never grants permission.

A push is one of the five Flow asks about: it goes to the host as "Flow
asks before git push: it publishes history." and needs a present user unless
a permission rule pre-authorises it: `Bash(git push *)` in
`guardrails.allow`, or `--allowed-tools "Bash(git push *)"` on a run,
decides the push before any ask. A deny rule refuses it outright; an ask rule
requires approval under that posture. A hostless `mercury run` has no one to
answer, so the push is refused with the same sentence. The session's boot
posture tells the model which calls need a user and whether its rules
pre-authorise a push.

## What managed policy changes

Managed policy settings tighten the hook surface beyond the trust gate:

- `events.disabled` in policy settings disables every hook, managed ones
  included.
- `events.managedOnly` restricts execution to hooks the policy settings
  define. The same posture takes effect when non-managed settings disable all
  hooks while policy does not. Under managed-only, the file-suggestion command
  likewise runs only from policy settings.

Adjacent to workspace trust sits the Sovereign-mode consent:
`guardrails.sovereignConsentSeen` is honoured from the user, flag, and policy
settings sources. The two files that live in the folder, the project settings
and the local settings, are not read for it.

## The permission-posture record

The boot decision writes one composition record into the project config: whether
Sovereign mode (the bypass mode) is armed, what armed it (the Boot Menu's
Sovereign mode row as standing consent, the CLI flag, or the session's own
choice), whether the consent dialog was shown or suppressed, and whether
workspace trust was accepted. A fresh config read alone answers "what permission
posture does this project run under"; `mercury health` and `/health` show it
as the `Sovereign mode` row. While the Boot Menu's `Sovereign mode` row is
on, a small amber warning line sits under it stating that nothing asks or stops
you and every action runs as you. Computer use follows the posture too: with
Sovereign mode on nothing asks, whatever the Boot Menu's `Access type` row
saves; with it off the row decides (`asks` by default)
([COMPUTER-USE.md](COMPUTER-USE.md)).

## Release signatures

Every release archive ships with a detached `.sig` Ed25519 signature over the
archive's name and SHA-256 (verified by `mercury update` before unpacking) and
carries a `manifest.json` with an Ed25519 signature over the release record
(the version, the platform target, the packaging time, the source tree, the
SHA-256 of the runtime bundle and a digest of every other shipped byte). The
signing key is the Mercury release key, id `627b54b734ca0e72`, whose public
half is compiled into every build as its trust roster.

Signing is advisory at boot and in `/health` and the health check: those checks
report the verdict without blocking a boot. It is a gate on an update or
install: `mercury update` and `mercury install` require a `signed` payload
under the Mercury release key in the compiled-in trust roster before staging
or activating the new payload. Every other verdict refuses at `verify`, names
the verdict and recovery, records it locally, and leaves the active installation
untouched. `--allow-unsigned` is the one explicit exception on either command:
it accepts `unsigned` only, never an unknown key, a malformed signature or
tampered bytes, and records the exception in both the result and receipt.
The trust roster is compiled into the verifier and never read from the environment.
For an unexpected refusal, check that roster and the official release, then
report it through the repository's Security tab.
The verdicts are:

- **signed**: a valid signature under the release key; the bytes match what
  was packaged. The launcher says nothing.
- **unsigned**: the manifest carries no signature. Update and install refuse
  it unless `--allow-unsigned` is explicitly passed.
- **unrecognized-key**: a valid signature under a key that is not in this
  build's roster; update and install refuse it, including with `--allow-unsigned`.
- **malformed**: the signing block cannot be decoded; update and install
  refuse it, including with `--allow-unsigned`.
- **tampered**: the bytes differ from what was signed, or the signature does
  not verify; update and install refuse it before staging, including with
  `--allow-unsigned`. Download the release again, and if it repeats report
  it through the repository's Security tab.
An installed payload is never written after install. On macOS the vendored
search binary ships with the linker's own ad-hoc signature; the first search
re-signs a copy of it under the config home (`cache/ripgrep/<digest>/rg`,
keyed by the shipped file's digest) and runs that copy, so the payload stays
byte for byte what was signed: a clean install reads `signed` at every depth,
and `tampered` means the bytes really changed.

How to check:

- `mercury health`: the rows **Artifact signature** (the bundle's bytes) and
  **Payload signature** (`--deep`: the whole payload tree).
- From an extracted archive, the shipped verifier:
  `node mercury/verify-artifact.mjs --deep` prints the verdict and exits
  0 signed · 3 unsigned · 4 unrecognized-key · 5 tampered · 6 malformed.
- A release published without the key is a decision, never an accident: its
  archives end in `-unsigned`, its notes say so at the top, and `mercury
  update` in earlier installs does not pick them up.
