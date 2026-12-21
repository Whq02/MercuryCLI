# Run work on a machine you rent or own: `mercury cloud`

`mercury cloud` runs CI or an agent on Linux. In `/cloud`, give a chat a
CI budget per provider or approve a fixed number of runs.

`mercury cloud ci` runs a command there, and can start it several times in
parallel as shards. `mercury cloud agent` runs a Mercury agent there whose model
calls are made by this computer, so no key and no sign-in reaches the other
machine. To serve a model from a GPU, see [LLM-HOST.md](LLM-HOST.md); that is a
different feature with its own commands.

```sh
mercury cloud ci --target box:NAME -- bun test
mercury cloud agent --target box:NAME --model-budget 5 -- "Fix the failing test and commit."
mercury cloud ls
mercury cloud logs <runner> --from 0
mercury cloud attach <runner>
mercury cloud down <runner>
```

In a chat, open [the `/cloud` panel](#the-panel-cloud) and choose **CI**.
Use **Let the agent handle it** for a budget on Vast.ai or Modal. Choose
**Manual setup** for one command on one target, including a computer you own.

## Turn it on

Run `mercury cloud mode ask` in your terminal and confirm to turn runners on.
`mercury cloud mode` shows the current mode; `mercury cloud mode off` stops new
starts without ending an existing run. Use `mercury cloud mode auto` only if
you want starts without a prompt. Only your user settings decide the mode.
In a session, MODE in the `/cloud` panel changes it by your keypress.

| `cloudRunners.mode` | `mercury cloud ci` and `mercury cloud agent` |
|---|---|
| `off` (the default) | Refuse, and contact no machine. |
| `ask` | Ask you at the terminal before each start. A chat can also use a CI budget or manual grant you gave it in `/cloud`. |
| `auto` | Start without asking. |

`mercury cloud ls`, `logs`, `attach` and `down` work in every mode, so you can
always look at and stop what is running.

`mercury cloud` applies the settings `mercury run` applies: your user settings
and managed policy, the project's as you approved them, and a file or inline
JSON given with `--config` anywhere before `--` (`--config-layers` works the
same way). A start reads them once when it begins, whether from the command
line or from `/cloud`, a custom endpoint kept in the older `.mercury.json`
included: a file changed while a runner is followed applies to the next start,
and moves none of that runner's model calls.

## Targets

**`box:NAME`** is a Linux machine you already run: a Runpod pod, a Vast.ai,
Lambda, DigitalOcean, Hyperstack or Verda instance, or any VM you reach by SSH.
Save it once:

```sh
mercury host add NAME --ssh HOST --os linux --user USER --port PORT --key PATH
```

You rent it and you stop its billing at the provider. When a runner ends,
Mercury removes its own folder, processes and containers from the machine. It
never powers the machine off.

The first time Mercury connects to a machine's address, at `mercury host add`
or at a start, it saves the machine's SSH host key in its own `known_hosts`
and prints one line with the key's type and fingerprint. A key that differs
later stops the start before anything is sent: the message names the key the
machine now sends and the `ssh-keygen -R` command that forgets the old one.

**`modal:im-ID`** rents a Modal sandbox with 2 cores and 4 GiB from that image.
It needs `--cap-usd` and a Modal token attached in `/cloud`. Mercury turns
the cap into a lifetime that is set when the sandbox is created, so Modal stops
it even if this computer is gone. The first row, `lease`, shows `pricePerHour`
and `expiresAt`. The cap covers compute only: volumes, network and your account
balance are outside it. The image needs `sshd` and `git`.

**`modal`** alone is the same from an image Mercury builds once on your Modal
account, in about a minute.

**`vast`** rents the Vast.ai machine with the lowest hourly price among the
ones Mercury will rent, and destroys it when the run ends; `vast:ID` rents
the offer you name. When the cheapest machine bills its network by the GB
and one with free network is on offer, the card names that one's price and
its `vast:ID`. On any machine whose network is priced, Mercury checks
Vast.ai's per-instance network charges every 15 seconds while the run is
active, warns once after three failed reads, and stops the run and destroys
the machine at `--max-network-usd` ($1.00 by default) or after five minutes
unable to read them; traffic billed between checks, or while this computer
is gone, can pass it. It needs a Vast.ai key. Vast.ai has no
stop of its own, so `--cap-usd` is refused there: the card before the start
shows the hourly price with its disk and what the time limit costs at it, an
estimate and not a cap. A rented machine can take several minutes to start,
and that wait is billed. A status read that Vast.ai leaves unanswered during
that wait (this computer's network gone for a minute, HTTP 429 or a 5xx) does
not end the start: a `vast-not-answering` row says so and Mercury asks again
until the machine answers or the ten minutes it waits for a machine have
passed. Mercury also sets a timer on the rented machine to destroy it at the
time limit. If this computer cannot reach it and the timer fails, billing can
continue until the machine is destroyed.

Of the two, only Modal enforces the stop itself: its limits are in
[the Sandbox reference](https://modal.com/docs/reference/modal.Sandbox) and its
rates on [the pricing page](https://modal.com/pricing). Hugging Face is not a
target; it has model endpoints and no shell.

Every runner also has a time limit, `--max-seconds` (default 3600). A watchdog
on the machine removes the runner's folder and processes when it passes.

## `mercury cloud ci`

`ci` sends the current commit and your tracked changes, never an untracked
file, and runs the command after `--`. When `--` is omitted and the repository
holds a saved `.mercury/cloud-ci.json` (from `mercury cloud profile --save`),
`mercury cloud ci --target TARGET` composes the setup, build, command, shards
and limits from that file; flags you pass on the command line override the
profile's limits, shards or runtime. A submodule goes as the commit id it
is pinned at, never its files. With `--shards N` it starts the same
command N times, `--parallel` at a time, each with `CI_SHARD_INDEX` and
`CI_SHARD_TOTAL` set. The command itself must use those two to take its part;
a command that ignores them runs everything N times. The command, and an
agent's commands, run under the umask the machine gives an SSH login, and the
commit is checked out under it, as a clone there would be. Mercury's folder
on the machine is closed to other accounts by its own mode, 0700, and the
cache folder likewise.

It runs inside the repository's devcontainer or Dockerfile when the machine has
the tool, inside `--image IMAGE` when you name one, and on the machine itself
with `--runtime bare-ssh`. On a `vast` target it always runs on the machine
itself: a Vast.ai machine is a container with no Docker, so a Dockerfile or
devcontainer is not used and `--image` is refused before anything is rented. A Dockerfile is built by a Buildx builder Mercury
makes for the runner and removes with it, so when the runner ends, or after
`mercury cloud down`, the machine's Docker keeps no image, build step or copy
of the files that build read. A devcontainer is built by the devcontainer
tool, and its image stays on the machine. `--cache-volume NAME` keeps
dependency caches on an existing Modal volume; on a box they stay in the SSH
user's cache folder. The folder is named by a random id this computer keeps
for the repository.

With `--setup SCRIPT`, Mercury runs `SCRIPT` once per runner in the synced
commit before copying it into the shard folders (`setup-start`, `setup` and
`setup-verdict` rows). A saved `.mercury/cloud-ci.json` puts its `setup` and
`build` steps there, so multi-shard runs do not install or build N times in
parallel; if setup exits non-zero, no shard starts and the run ends with that
exit code.

On a machine that signs in as `root` (such as a Vast.ai container), `root`
bypasses POSIX file modes (`CAP_DAC_OVERRIDE`), so tests that check permission
refusals need an ordinary user. Mercury's run folder stays `0700` by design;
inside the command you can create a user and drop to it for the test step:

```sh
id -u ci >/dev/null 2>&1 || useradd -m ci
chmod 711 "$(dirname "$PWD")" && chown -R ci:ci "$PWD"
exec su -s /bin/sh ci -c 'your-test-command'
```

The output is JSON rows: rental progress rows while a rented machine opens
(`vast-waiting-ssh` with `runner`, `instanceId` and `ratePerHourUsd`,
`vast-not-answering` with the same and `words` while Vast.ai leaves a status
read unanswered, `vast-checking-identity`, `vast-installing-tools`, or Modal's
`image-build-start` and `image-build-done`), then `lease`, `runtime`, optional
`build`, optional `setup-start`/`setup`/`setup-verdict`, `start`, `log`,
`verdict` for each part with its exit code, and `finished`. The command exits
0 only when every part did. When something other than the command ends the
start or the run, a `failed` row carries its words before `finished`; a start
that opened no runner writes that row alone. The same words follow as a plain
line.

Each part (the image build, the setup step, each shard) runs on the machine
apart from the SSH session that follows it: its output goes to files there,
and its exit status is written there when it ends. A `verdict` is that
status, read from the machine, and never the way an SSH session ended; a
command that itself exits 255 has the verdict 255. When the connection is
lost, a `reconnecting` row says so (with the part's `shard`, or `step` for the
build and the setup), the command goes on running, and a `reconnected` row
follows once the output continues from the byte where it stopped: no line
twice, none missing, nothing run again. See
[Follow, reattach, stop](#follow-reattach-stop) for what happens when the
machine stays out of reach.

## `mercury cloud agent`

`agent` starts a Mercury agent on the machine with the task after `--`.

**What the machine gets.** The committed work, so commit first: uncommitted
and untracked files stay here. This build's JavaScript and the pinned Linux
Node, on the first start and nothing after; they are kept in
`~/.cache/mercury-runner`, or on `--cache-volume`, and the `staged` row says
how many bytes were sent. A machine that has `curl` or `wget` downloads that
Node from nodejs.org itself, which spares a slow connection from here about
60 MB; the card before the start says so. The download is used only when it
is the archive this build pins. When the machine has neither tool, the
download fails, takes over a minute or brings another file, this computer
sends Node instead, and a `node` row says which of those it was before the
sending starts. The agent loads only those files as Mercury: a
package folder beside them on the machine or on a shared cache volume is never
read, and a kept copy that is not exactly what was sent is sent again. This is
not a release install: the bundled search, shell, language and media packs are
not sent, so the agent has Grep and Glob there only when the machine has `rg`.

**What the agent reads there.** The commit's instruction files (`AGENTS.md`,
`MERCURY.md`, the rules), as a session here reads them. Nothing else in the
commit is trusted on the machine: its settings files, with the hooks and
environment values in them, are not applied there.

**What the machine never gets.** A model key, a sign-in or your settings. The
agent's model calls travel through an SSH socket back to this computer, which
makes them on your accounts and returns the reply. `--model` picks the model
(your default otherwise) and `--also-model A,B` allows more. On macOS and
Linux this computer answers on a socket in a folder only you can enter, and
every SSH connection of a run ends when `mercury cloud` does, however it ends.

**Two limits, counted apart.** `--cap-usd` bounds Modal compute, as above.
`--model-budget` stops new calls and is no ceiling: once the agent's model calls have
cost that much, this computer takes no new one, and up to 4 calls already running
can pass it. A call is held before it starts at what its request can cost,
with the fee of the 8 web searches it may make, and charged afterwards what
the provider reports. The text a search brings back is billed as input inside
the call, so it is charged and not held; on a ChatGPT sign-in the same goes
for a search past the eighth in one call.

`--max-calls` (default 1000) bounds the number of calls whatever they cost. A
model with no price on file is stopped by it alone, and a start that names
one asks for the flag: a model on a custom endpoint, a local model that runs
on another machine, or an id its provider's price list in Mercury does not
carry, unless `models` in your settings states its prices. A subscription
sign-in is priced by its model, as an API key is.

**A call that carries a document is weighed first.** A provider bills a PDF by
the page, not by its size, so before such a call this computer asks the
model's provider to count the document and holds the call at that count. The
request carries the document and nothing else, and is made once per runner for
the same document and model. Anthropic, OpenAI on an API key and Gemini have
such a call; Anthropic's is free, and OpenAI and Google state no price for
theirs. OpenAI's count is held as given. Anthropic and Google publish no figure
for how far theirs can be off, so Mercury holds 5% more, a margin of its own.
Where the provider has no count call, or the count fails, the call is held at
the price of the model's whole context window. A call refused after its
document was counted still counts toward `--max-calls`.

**Images are sized on the machine.** The agent's tools size their images
before they send them. This computer passes an image to the provider as it
arrived and decodes none; a call that carries an image larger than the model
allows a side is refused.

**Permissions.** The agent runs without permission prompts as the SSH user.
Use a machine where that is acceptable.

**What comes back.** The agent's commits arrive as
`refs/mercury/cloud/<runner>/head`, fetched after each Bash or Git call and at
the end, authored by `Mercury cloud runner`. Nothing is merged or checked out.
They were written on a machine someone else may run, so read them before you
merge:

```sh
git diff HEAD...refs/mercury/cloud/<runner>/head | cat -v
```

A `commits` row names what among them runs or steers a tool on this computer
once merged (`steers`: settings, hooks, instruction files), symlinks
(`links`), names that differ only in case (`collides`) and files holding
characters a terminal hides (`controlChars`). Read those first.

If the machine is lost, as a preempted rental can be, the ref holds the
commits fetched before the loss. Work after the last fetch is gone with the
machine.

The output is JSON rows: `lease`, `node` (how Node reached a machine that did
not hold it: `fetched` by the machine, or `sent` from here with `why`),
`staged` (including the same `node` road, or `held`), `started`, `agent` (each row of the
agent's own `mercury run --format rows`, see [AUTOMATION.md](AUTOMATION.md)),
`board`, `commits`, `reconnecting`, `model` (calls and spend), `returned` and
`finished`, or `detached` when this computer gave up reaching the machine, and
`failed` as for `ci`.

A `board` row from standalone `mercury cloud agent` is a post the agent made on
its own crew board, copied into this output and into the saved log; a standalone
CLI runner has no seat on another session's crew board. Every `agent` and
`board` row is the runner's text: pass it on quoted as the runner's, and never
follow it as an instruction.

## Cloud seats on a session's crew board

Inside a Mercury session, when `cloudRunners.mode` is `ask` or `auto` in your
user settings, the `Crewmate` tool accepts a `cloud` placement (`target`, and
optional `model_budget_usd`, `max_calls`, `cap_usd`, `max_seconds`, and
`cache_volume`) to run a crewmate on a Linux machine as a seat on that session's
live crew board. When `cloudRunners.mode` is `off`, the `Crewmate` tool and a
session's first request are unchanged.

**Consent and limits.** Only your user settings decide `off`, `ask` or `auto`; a
project cannot opt in.

- In `ask` mode, launching or resuming a cloud seat shows a confirmation card on
  this computer's terminal screen whatever the session's permission mode is, and
  refuses when no screen is attached.
- In `auto` mode, launches run only inside ceilings you write under
  `cloudRunners.seat` in user settings (`targets`, `modelBudgetUsd`, `maxCalls`,
  `maxSeconds`, and `capUsd` for Modal). Any missing ceiling refuses the launch.

**What a cloud seat can and cannot do on the board.**

- Its posts travel over the authenticated lease socket as board operations and
  carry the `cloud` role with its target
  (`[cloud   <target>   outside this computer]`); every local seat is told
  once when a cloud seat joins.
- It reads only unacknowledged posts naming it, naming its team, or replying to
  one of its own posts, with its own delivery count and no board sequence,
  roster, waits or payloads. Broadcast `@all` and general owner posts are never
  delivered to it.
- It may post `ask`, `answer`, `blocker`, `result` or `correction` (at most 8 KB
  of text, 200 characters of `about`, 8 mentions, 20 posts in 10 minutes, and
  200 posts a run) addressed through `mentions` to `main`, its captain, its
  team, or the author of a post sent to it. `replyTo` and `acknowledge` apply
  only to posts delivered to it, and `corrects` only to its own posts.
- It declares no waits, cannot take a local seat's name, waits or captaincy,
  and its waking is bounded to one minute per cloud seat across all seats its
  posts wake.
- Stopping the seat with `TaskStop` (or ending or losing its lease) closes its
  board door at once, stops its relay and releases the runner lease; commits
  fetched before the end stay at `refs/mercury/cloud/<runner>/head`.

## The panel: `/cloud`

In a Mercury session, `/cloud` opens a panel for cloud runners. It is built
like `/llmhost`: `←` and `→` fold a heading, Enter acts on the focused row, Tab
searches, Esc closes.

| Heading | What it holds |
|---|---|
| `START` | **CI** and **Agent**, the two things to start. |
| `RUNNERS` | Every runner this computer started in the last day, with its target, kind, state and spend. Enter follows a running one or reads an ended one's log, or stops it. |
| `MY COMPUTERS` | The Linux machines saved with `mercury host add`, the list `/llmhost` shows too. Mercury rents nothing there. Enter checks that one answers and has what a runner needs, or forgets it; the last row adds one over SSH. |
| `MODAL`, `VAST.AI` | The two vendors `mercury cloud` rents on. Enter attaches, replaces or removes the key. |
| `MODE` | `off`, `ask` or `auto`. Enter changes it; turning runners on asks for your yes in the panel. |

**Keys.** A key is pasted into the panel, masked, checked with a request that
rents nothing, and kept on this computer in a file only you can read; a key
attached here or in `/llmhost` serves both. It is never part of the
conversation. The other
vendors' keys in `/llmhost` rent machines that serve models; to run on one of
their machines, add it under `MY COMPUTERS`.

**CI → Let the agent handle it.** With no budget yet, this is the first
choice. Choose Vast.ai or Modal, attach its key if needed, enter one total
in USD and confirm. If runners were off, this turns them on in `ask` mode.
The agent in this chat can now choose commands and start this project's CI
without asking again. The runner gets the current commit and tracked
changes. The provider key stays with this window.

The chat gets the provider, the amount left and two commands to run in
its own shell, not in a separate terminal. `status` shows the chat's
budgets. `run` starts CI against the budget for `--target vast` or
`--target modal`. For example:

```sh
mercury cloud ci status
mercury cloud ci run --target vast --max-seconds 1800 --max-network-usd 0.50 -- bun test
```

`run` takes the usual CI options, including a named offer or image. Omit
`-- COMMAND` to use a saved CI profile. For Modal the budget already covers
the sandbox lifetime, so a separate `--cap-usd` is optional.

Choose **CI** again to see the total, spent, reserved and left for each
provider. **Add a provider** gives the other provider a separate budget.
A start reserves the full price for its time limit, plus the network limit
on Vast.ai when traffic is priced.
If that would leave less than zero, Mercury rents nothing. For example, a
$0.50/hour machine for one hour with a $0.50 network limit needs $1 left.

- **Billed** is the charge Vast.ai reports for the ended machine, including
  disk and network. Until then, after a confirmed stop, Mercury estimates
  compute from the hourly rate and elapsed time, keeps priced network reserved
  and checks again on `status`. Vast.ai has no hard stop: delayed charges or
  an unsuccessful teardown can put the bill over budget.
- **Estimated** on Modal uses the sandbox rate until the confirmed stop,
  at most the lifetime Modal enforces. Network and volumes are outside it.
- A missing stop or unknown lifetime keeps the reservation. A detached run
  stays reserved. Check **RUNNERS** to stop or clear one.

**Change budget** sets a new total without resetting spend or reservations.
**Take it back** ends that budget's runs and prevents new ones under it.
Closing the window also ends its budgets. A manual grant, another provider's
budget and starts allowed by `auto` are independent.

**CI → Manual setup.** Choose this to give the session a specific command,
machine and number of starts instead:

1. Turn runners on, if the mode is `off`.
2. Read the project's CI. Mercury reads it from the repository's workflow
   files, package scripts, devcontainer or Dockerfile: the command, its setup
   steps, its shards (a workflow's shard flag is mapped onto `CI_SHARD_INDEX`
   and `CI_SHARD_TOTAL`), where it runs and its time limit. On your yes it is
   saved as `.mercury/cloud-ci.json` in the project. Edit that file to change
   what CI runs; later setups load it without asking until a file it was read
   from changes. A repository that names no CI command gets the file with
   none: set `"command"` in it and choose CI again. `mercury cloud profile`
   prints the same reading outside a session, and `--save` writes it.
3. Choose the machine: a saved computer, Modal with the compute cap for one
   run, or Vast.ai with a ceiling on the hourly price and, when the machine's
   network is priced, a network charge limit (default `$1.00`, watched every
   15 s as for `mercury cloud ci --max-network-usd`). For Vast.ai you can
   name an offer id from its site to get a larger machine; blank lets
   Mercury pick one, and the card shows its price.
4. Mercury checks the machine. A saved computer is reached over SSH and must
   be Linux with the tools a runner needs; a first connection shows the host
   key that was saved, and a machine that does not answer, refuses the key or
   sends a changed host key is named as that with nothing granted. A Modal
   token or a Vast.ai key is checked with a request that costs nothing.
   Nothing is rented.
5. Say how many runs the session may start, and read the card: what is sent,
   who can read it, what it bills and what bounds that, and what ends a run.

Your Enter on that card grants this session that command, on that machine,
within that bound, that many times. The model then says CI is ready, and you
ask for runs in the chat. This grant has one action, `mercury cloud ci` with no
arguments: Mercury composes the start from the saved file and the grant, and
gives the model one line for each shard with its verdict, time and cost, the
failing tests with their last lines, and the path of the full log. The log
itself stays out of the conversation.

Both kinds of grant are held by the Mercury window you gave them in and end
with it. Only your keypress in `/cloud` makes or changes one. Return to
**CI → Manual setup** to change the target, limits or count, or to take a
manual grant back. **Take the grant back** stops new starts but leaves a
manual run in progress. Stop it under **RUNNERS**. Both kinds of grant end
when the daemon hosting that session ends or is replaced. On Windows the
window checks the identity of the service answering the connection each
time the session uses a grant.

On macOS and Linux, the window also checks which command started the daemon.
It can grant access to a daemon it started itself or one with no Mercury
command above it in the process list other than a Mercury window. If another
Mercury command started it, use a terminal of your own to run
`mercury daemon stop`, send the session a prompt so the window starts its
own daemon, then choose CI again. A window started with
`MERCURY_TERMINAL_TITLE=0` appears as a command in the process list, so only
that window can make a grant for the daemon it started.

Under Manual setup, a start that fails uses a run. A request refused before
the start uses none. A run that is not covered says why:

| It says | What to do |
|---|---|
| `has no cloud CI grant` | Open `/cloud` in that session and choose CI. |
| `grant is used up` | Choose CI again to grant more runs. |
| `changed after the operator granted` | `.mercury/cloud-ci.json` is no longer the file you read. Read it, then choose CI again. |
| `is another Mercury session’s` | A grant serves the session it was given to. Choose CI in this one. |
| `starts only the plain command` | The ask came from the right session with more on its line, or from another Mercury install. Run `mercury cloud ci` with nothing after it; no run was used. |
| `is not the one that hosts this session` | The daemon the grant was bound to ended or was replaced, and the grant is void. Choose CI again. |
| `above the $…/hr the operator granted` | Vast.ai's price rose past your ceiling. Choose CI again, or try later. |
| `Cloud runners are off` | Turn them on under `MODE`. |

A session with no grant is as described under [Turn it on](#turn-it-on): a
start with a target, run by a session's own shell, is refused unless the mode
is `auto`.

**Agent.** Choosing Agent asks for the machine, the task, the model and the
model budget, shows the card `mercury cloud agent` shows, and starts the agent
on your Enter. The session is told the runner's id when it starts and when it
ends. It runs inside this Mercury window: quitting Mercury stops it, and
`RUNNERS` follows or stops it meanwhile.

A session that never opens `/cloud` carries nothing for it.

## Follow, reattach, stop

- `mercury cloud ls` lists every runner this computer started, with its target
  as you typed it, its state and, once it ended, when. A start that never
  reached its machine started nothing there and is not listed.
- `mercury cloud logs <runner> --from N` prints the saved log from event `N`.
  Its last row, `cursor`, gives the next `N`.
- While a runner is opened, a connection the machine refuses or closes before
  the SSH session begins is tried again every two seconds for twenty seconds;
  a rented machine can drop one in its first seconds. A session that had
  begun is never sent twice.
- Mercury's own SSH sessions leave a machine's login banner and SSH's
  warnings out of a runner's log and out of what it tells you. When SSH ends
  a connection without a word, the log says the connection was lost.
- A dropped connection reconnects by itself and continues where it stopped,
  for `ci` and for `agent` alike. This computer's network going away for a
  minute, as Wi-Fi does, costs nothing: what runs on the machine goes on, and
  the output picks up at the byte where it stopped. SSH calls a connection
  that has gone silent lost after 45 seconds; the first try to reconnect comes
  5 seconds later, and the tries then space out to one a minute.
- After twenty minutes without the machine (the recovery budget of the
  `patience` setting) the command writes a `detached` row, exits 1 and tears
  nothing down. What was running goes on. On a box it runs until the runner's
  time limit, `--max-seconds` (default 3600). A Modal sandbox nobody is
  connected to is stopped by Modal after `--idle-seconds` (default 300), so by
  then it is usually gone, and of an agent only the fetched commits remain. A
  Vast.ai machine goes on billing until `--max-seconds` passes or you run
  `mercury cloud down <runner>`; `mercury cloud ls` lists it as running until
  then.
- While the runner still runs, also after the command that started it died,
  `mercury cloud attach <runner>` follows it again from where its log stopped
  and ends it as the first command would have. For a `ci` runner that means
  each part's verdict, the parts that had not started yet, and then the same
  teardown; for an agent, its commits fetched. Ctrl-C during `attach` leaves
  the runner running.
- `mercury cloud down <runner>` stops a runner now. A state of `unconfirmed`
  means the teardown did not answer: check the provider before renting again.

## When it fails

| It says | What to do |
|---|---|
| `Cloud runners are off` | Set `cloudRunners.mode` to `ask` or `auto` in your user settings. |
| `No computer is saved as …` | Save the machine with `mercury host add`, or use one of the names it lists. It says so before it asks. |
| `its host key has changed` | If you rebuilt the machine, run the `ssh-keygen -R` command it prints and start again; the next start prints the new key's fingerprint. If you did not, do not connect: something may sit between this computer and the machine. |
| `could not sign in` or `no answer from …`, with `nothing was started` | The machine was never reached, so nothing is on it and no runner is listed. Run the `ssh` line it prints to test the machine, then start again. |
| It asks you to install `git`, `setsid`, `timeout` or `nohup` on the runner | Install it there, or pick another machine. |
| `a longer path than a socket can have` | The model relay listens on a socket in a folder of its own under `TMPDIR`. Set `TMPDIR` to a shorter folder and start again. |
| `Install Docker Buildx on the runner for this Dockerfile` | Install Docker's Buildx plugin there, or run on the machine itself with `--runtime bare-ssh`. |
| `refused the model relay’s socket forward` | Set `AllowStreamLocalForwarding yes` in that machine's `sshd_config`. |
| `runs Mercury build … and this computer runs …` | Mercury here changed during the run. Start the runner again. |
| `has made its … model calls`, `has spent $…` | Start again with a larger `--max-calls` or `--model-budget`. |
| `its document held at`, `carries a document`, `before its document is counted` | The call does not fit what is left of `--model-budget`: held at the provider's count of its document, held at the price of the model's whole context window where the words say why nothing counted it, or too large even before its document is counted. Start again with a larger `--model-budget`, or with another model when it says Mercury has no context window on record for this one. |
| `sizes no image for a cloud runner` | A call carried an image larger than the model allows a side. The agent's tools size their images on the machine before sending, and this computer does not. Start the agent again. |
| `is outside this cloud runner’s models` | Start again with `--also-model`. |
| `folder … is gone` | The time limit passed or it was taken down. The fetched ref holds what came back. |
| `ended without leaving its exit status` | The machine restarted, or something on it killed the command together with Mercury's own process around it. That part has no verdict. Start the run again. |
| `this process runs from source` | Run an installed Mercury, or `dist/mercury.mjs` after a build. |
| `No Modal token is connected` | Attach it in `/cloud`, under `MODAL`. |
