# The crew

Every Mercury session can delegate work to crewmates through the `Crewmate`
tool, tracked live in `/crewmates` and `/runs` and reachable by id or name.

## The crew view

`/crewmates` opens the Crew view: the focused session's crewmates live,
name, model, status, tokens, elapsed, one row each. Crewmates follow the
session's permission mode. `↵` opens a crewmate's row in its own view, `m`
makes a crewmate's chat the main one, `c` clears a settled row, `r` resumes
a stopped row, `x` twice stops a running row, and `p` parks or resumes the
crew at the next safe point. While the list is open, the mouse wheel and
`PageUp`/`PageDown` scroll the crewmates list while the chat behind it stays
still; a click selects a row, and a second click on the selected row or a
double click opens it as `↵` does. Esc or a
click on the chat outside the Crew view closes it; from an opened row, either
returns to the list first. The same keys close the `/runs` board. Closing a
view does not stop its work.

A [cloud crewmate](CLOUD-RUNNERS.md#cloud-seats-on-a-sessions-crew-board)
shows its model usage beside the local crewmates. Each reply updates the
context size and the running totals for input, output and cached tokens.
The row keeps the figures and elapsed time when the work ends. Where the
view shows a cost, it is the model cost, not the rental.

With a crewmate opened in its view, the slash commands that are about one
agent act on that crewmate (when none is opened but one is pinned as the
main chat, on the pinned one); the status row says `viewing <name>` while a
view is open and `main chat: <name>` when none is open and one is pinned.
`/model` and `/effort` show and change its model and effort (a running
crewmate switches at its next turn, a finished one at its next resume; the
status row's chip keeps the running model and effort and appends
`→ <model> · <effort> next turn` while a change waits), `/compact` compacts
its transcript (at its next turn, or when it resumes), and `/context` and
`/usage` show its numbers; the model-picker key and the command palette's
model row open that crewmate's picker too, and the thinking key changes nothing
there: a crewmate's thinking stays as it was spawned, `/effort` sets its effort,
and the key is Mercury Lead's. The main chat's model, effort and
transcript do not move; a `/model` typed in the instant a crewmate's resume
starts applies after that run. Every other command (`/help`, `/crewmates`,
`/config`, `/exit` and the rest) runs for the whole session and its
receipt says so. Mercury Lead in the rail (Tab from an empty prompt, then `↵`,
or a click on the row) returns the commands to the main chat; Esc interrupts a
running crewmate and returns from an idle one.

## The spawn switch

Every session carries one switch, Crewmates, set in the boot
menu's Agents section for the sessions started after the choice and sticky for
each session. With crewmates off, the Crewmate tool is absent from that
session's roster and every road that would spawn
one from inside the session (the tool, a skill that forks,
the fleet tools) answers one receipt:
"crewmates are off for this session — /crewmates on, or the boot menu's Agents section".
The Session Manager itself
keeps launching sessions; the switch is per focused session.

Inside a session, `/crewmates on|off` prints its
two-line receipt in the chat at once (or the boot
menu opened there flips the switch) at the session's next turn boundary: the tool
leaves or rejoins the roster, a receipt says so, reasoning restarts on the
next turn, and a spawn already running finishes. Flipped while no turn runs,
the switch moves at once. Flipped while a turn runs, the receipt says the
switch applies when this turn ends, and the session's runner moves it at that
turn's end, before any line waiting for the next turn, so the next turn's
launches already read it. A line sent after the flip, while the
same turn still runs, waits for the turn's end too and runs with the switched
roster. `/crewmates` alone opens the crew view; the health
check's "Crewmates" row reads the switch with its source.

Beside the switch sits one global setting, "Crewmates while
backgrounded", off by default: the same row in the boot menu's Agents section
and in `/config`, one switch wherever it is flipped. It decides whether a
session you have left in the background may launch crewmates
when its brief says so. Off, a backgrounded session works single-handed and
waits for your visit or the one crewmates-allowed grant, and its launch
refusal names this row as the third road. On, it launches as a focused session
does, under its own Crewmates switch, which still rules first,
and its own permission mode, and a session started while the setting is on
carries the Crewmate tool from its first request. The
crewmates-allowed grant is unaffected. [SESSIONS.md](SESSIONS.md) describes
focus and backgrounded sessions.

## Starting a crewmate

A crewmate starts through the Crewmate tool, with a name or without one. A named
crewmate takes more work through ResumeCrewmate addressed to its name, running
or finished, and notes through a CrewBoard post that names it while it runs; an unnamed one works
its prompt once and returns its report, and is reached afterwards by the id
its launch receipt names. The model is the one the launch names, or the
configured crewmate default from `/config`. A resume keeps the crewmate's recorded model and effort unless the
`ResumeCrewmate` call names `model` or `effort` for a finished crewmate. When a
Crewmate call names the parent's own model family, its crewmate keeps the
parent's exact model. A different family keeps
that family's preferred model; an exact model id keeps its explicit choice.
The launch receipt names the crewmate's engine and model on every provider,
the Anthropic route included.

The model that launches a crewmate reads what you can see: the page
`mercury://models` lists the providers the operator is signed into and the
models each reaches, read live (reporting the same selectable model count as
`/model` and `/logins` alongside any unavailable rows and their reasons), and
`mercury://models/known` lists the models this build knows from its pin
tables, marked as known instead of live. A family word (`grok`, `glm`,
`kimi`, `deepseek`, `muse`, `mistral`) runs that family's newest live row;
when the provider is signed in but its model list cannot be read, the word
runs the family's pinned default (xAI: Grok 4.7) and the launch receipt says
so. An exact id of a signed-in family runs when the live list names it, or,
when the list cannot be read, when this build knows it. When an id is on
neither page, the Crewmate tool tells the model to look at the provider's
published models page (listed in `mercury://models`) with `WebSearch` and to
ask you for the model id with `AskUserQuestion`; web text does not launch a
model. Only a provider with no sign-in refuses a launch outright, naming
`/logins`. A launch does not move to another provider on its own.

A Crewmate call may name the directory its crewmate works in with `cwd`: an
absolute directory that exists. Starting outside the session's starting
folder asks for ordinary permission: yes launches the crewmate there, no
leaves it unlaunched. Sovereign mode does not ask. The crewmate's shell,
file tools and environment section start there, and that directory is its
own single starting folder. A missing directory is
refused before anything is launched. With `isolation: "worktree"` the
temporary worktree is cut from that directory's repository at the commit that
directory's checkout is on (the branch the lead works in, not a remote's
copy of it, with nothing fetched) or, with `worktree_at`, frozen at the named
commit; and the crewmate runs in the worktree. Several crewmates launched
together each get their own worktree, cut one after another. A crewmate's
worktree starts with its parent checkout's `node_modules` and each
`vendor/<pack>` the checkout ignores, so the crewmate builds and runs the
checks there without an install. On a filesystem that can clone (APFS on
macOS, a Linux filesystem with reflinks) each is the worktree's own copy,
sharing disk space until one side writes, so what a crewmate installs or
builds there reaches neither the checkout nor another crewmate; elsewhere,
and for a directory named in `workspace.worktree.symlinkDirectories`, each is
a link to the checkout's copy (on Windows a junction, where the account may
not make a symlink), hidden from git through the clone's exclude
file. On such a filesystem the worktree also starts with everything else the
checkout holds that git ignores (build output, caches, generated files,
`.env` files), each its own copy. Build output comes from the checkout as it
stood while the worktree holds the commit. Four things stay behind: Mercury's
own folders and instruction files, a folder that holds a `pyvenv.cfg` or a
`CMakeCache.txt`, a folder that is another git worktree, and whatever a
Read deny rule matches where it lies in the checkout; inside a dependency
folder the last two stand as links to the checkout's, so a rule answers there
as it did. An ignored link that points out of the checkout comes as the link
it is. A worktree frozen with `worktree_at`, cut at another commit than the
checkout's, made sparse by `workspace.worktree.sparsePaths`, or made in a
repository that holds your home directory starts with the dependency folders
only. A crewmate continued by a later
message wakes in the directory it was launched in: the launch records the
directory beside the transcript and the continuation reads it back; a
recorded directory that no longer exists puts the continuation in the
session's own directory, and the message's receipt says so, naming the
directory that is gone. The same note accompanies an automatic resume and
queued guidance, and the continued crewmate receives it in its own prompt.

A copy takes about a second for every hundred thousand files of what git
ignores on a Mac and one to four on Linux, where the machine's `cp` makes it
with reflinks; ignored files and folders scattered among tracked ones cost
about a third of a second a thousand on a Mac and about half a second on
Linux. It takes about 300 bytes of disk a file on APFS and under a kilobyte
on XFS; on btrfs about a kilobyte, and a file of two kilobytes or less is
copied whole. A crewmate starts at once and its first tool call waits for its
copy. On a Mac
one copy is made at a time, in calls of a few thousand entries, so crewmates
launched together have their copies ready one after another and nothing else
on the disk waits on a copy, unless one folder holds tens of thousands of
files directly in it (about half a second for fifty thousand such files). To
keep the links instead, name a folder in
`workspace.worktree.symlinkDirectories`, or set `MERCURY_WORKTREE_CLONE=off`
in the environment to keep them all.

A crewmate's worktree and folder stay where they are after it ends, and the
session gets a reminder naming each leftover worktree by its path. One
cleanup runs by itself: a crewmate's leftover
worktree that is at least seven days old and in which nothing would be lost
(no uncommitted change, and every commit already on a remote) is removed.
Before Mercury removes a worktree on Windows it unlinks the junctions it made
there, so that nothing of the main checkout is removed through them; a
worktree with a junction that cannot be unlinked is kept, and the reason is
said.

### Folding worktrees back

Isolated worktrees can be merged back through the fold queue instead of by hand.
On a `Crewmate` launch with `isolation: "worktree"`, `merge_back: true` folds
the finished lane onto the branch it was cut from, and `merge_back: false` keeps
the worktree even when `fold.auto` is on in `settings.json`. The launch's
`merge_back` parameter takes precedence over `fold.auto`; with neither set, the
worktree is kept. A lane cut from a checkout with no branch (detached HEAD, or
frozen with `worktree_at`) is skipped by `fold.auto`; asked with
`merge_back: true`, it answers `no_target` with its work captured on
`mercury/lane/<laneId>`.

In a session worktree started with `EnterWorktree`, `ExitWorktree` with
`action: "merge"` folds the worktree's commits and uncommitted changes onto the
branch the session entered from. When the fold lands, the worktree is removed
and the session returns to its original directory only if the worktree holds
nothing beyond what was captured; if files or commits appeared after capture (or
the worktree could not be read), the worktree is kept (`worktreeKept: true`),
the session stays in it, and the result names what it holds so you can fold
again. When the fold does not land, nothing moves on the target branch, the
session stays in the worktree, and the result's verdict says why and what to do
next. The session's abort signal stops that fold anywhere before it publishes,
a fold waiting its turn included: it is set aside with nothing moved and says
the session stopped it, unless the fold ahead of it has already taken it into
its landing; then it lands with that fold and says so. A fold whose publish has
begun finishes.

The queue lives under the repository's `.git` common directory at
`mercury-fold/queue.sqlite` and runs folds one at a time away from your working
checkout. Every fold returns a verdict in one of three states:

- `landed`: the target branch advanced by fast-forward or a single merge commit
  with parents `(target, lane)` (not a squash). A landed crewmate worktree
  stays on its branch at the landed commit.
- `set_aside`: the target branch did not move (verification failed or timed out,
  diagnostics reported errors, conflicts remained, reconciliation failed, a
  change reached outside leases, the target checkout overlapped or moved, there
  was no target branch, the lane was unreadable, or the fold was interrupted).
- `merge_blocked`: a landing path is leased by another holder or carries another
  lane's unlanded work.

On every verdict except `landed` (`no_target` included), the lane's captured
commits and uncommitted changes are saved on the lane branch
`mercury/lane/<laneId>` (an earlier capture is kept as
`mercury/lane/<laneId>.<sha12>`), and the lane's worktree is put back as it
stood (a live conflict excepted). To get a set-aside lane's work back, fix what
the verdict names in the lane's worktree and fold again (through
`ResumeCrewmate` or `ExitWorktree` with `action: "merge"`), or inspect,
cherry-pick or merge `mercury/lane/<laneId>` directly with git.

When a lane carries an older copy of a file that the target branch has since
replaced, that older copy is left out so the target's newer version stands, and
the verdict says so. If a lane deliberately reverted another lane's commit it
carried, a plain fold lands the revert while strict leases refuse it as outside
the lane's leases. When a lane carries another lane's unlanded work, the fold
stops with `merge_blocked`, naming the lanes it waits on and the call that folds
it again; when the landing that brings that work lands, its verdict names the
waiting lane and the call to fold it again. The queue does not re-queue waiting
lanes automatically.

The fold merges with git's own merge and needs git 2.30 or later. On git 2.43
and later it reads the target's merge attributes. A `merge=<name>` attribute
then runs its driver from the repository's shared git folder with no work
tree: a driver that needs the checkout (a script named by a relative path, or
a git command that needs a work tree) fails there, git counts the file as a
conflict, and the fold stops with it. On git 2.38 to 2.42 a path both sides
changed that carries a merge attribute is refused and no driver runs; the
sentence says to update git to 2.43 or later or to merge the target into the
lane by hand. On git 2.30 to 2.37 a merge lands only where it is proved equal
to git's own; a rename that meets the other side's change, a file added to a
folder the other side renamed, a merge attribute, a link or a submodule
changed on both sides, or a file beside a folder is refused in one sentence
that names the path and says to update git to 2.38 or later (2.43 for a merge
attribute). Below git 2.30 the fold is refused at its start, naming both
versions.

Without `fold.verifyCmd`, a fold can find a file that uses two lanes' changes
even when neither lane edited that file. For example, if `total.ts` imports
`price.ts` and `tax.ts`, the fold can check a test that imports `total.ts`,
directly or through other files.
The result names the shared dependency and reports gaps in the search.
See [What was checked](CHANGE-TRANSACTIONS.md#what-was-checked).

When `fold.verifyCmd` is set ([SETTINGS.md](SETTINGS.md#fold-queue)), up to
`fold.batchSize` (default `5`; `1` verifies one lane at a time) waiting lanes
are merged in order and verified together in a single command run; if a batch
fails or times out, the queue bisects it, sets the failing lane aside and lands
the rest. The command's full output is written to
`mercury-fold/verify/<laneId>.log` under the repository's `.git` common
directory. The command leads its own process group within
`fold.verifyTimeoutSeconds` (default `1800`), so child processes it leaves
running are ended when it exits, times out or is stopped by the session. Any
file or commit changed in a lane's worktree while verification ran does not land
and is kept at `refs/mercury-fold/verify/<laneId>`.

For a crewmate fold, the queue reads the lane's observed diagnostics record once
at the lane's turn for the files that land, as the lane left them; no language
server is queried and no root is opened. Observed diagnostics apply only when
the candidate tree is the lane's own files (fast-forward or disjoint merge); a
line-merged or reconciled candidate, or a batch tip, reports diagnostics as not
taken. With no `fold.verifyCmd`, clean diagnostics read `diagnostics_clean`
(not `verified`), an error in a changed file sets the lane aside with reason
`diagnostics` and lists the files in `paths`, nothing checked reads
`unverified`, and lanes are judged alone without batching. With
`fold.verifyCmd`, the command decides (pass, fail or timeout), and the
`diagnostics`, `checked` and `unchecked` counts ride beside its result. Observed
diagnostics do not catch breakage in files the lane did not touch, and do not
apply to an `ExitWorktree` merge of a session worktree.

With `fold.autoReconcile` on (default `true`), a text conflict launches one
foreground crewmate in the lane's worktree under strict leases on the conflicted
files alone (without the `Crewmate` tool), handed each conflict's line ranges
and both sides' changed symbols, and lands its result only through verification.
Non-text conflicts are not handed to a reconciler. What a reconciler wrote in a
round that did not land is kept at `refs/mercury-fold/reconcile/<laneId>`. When
`fold.autoReconcile` is off or reconciliation fails, the conflict stays live in
the lane's worktree: enter the worktree (`EnterWorktree`), resolve it with `Git`
(`conflicts` and `resolve`), and fold again with `ExitWorktree`
`action: "merge"`.

If a Mercury process ends in the middle of a fold, the next session started in
that repository settles the unfinished fold before its first turn, once the
folder is trusted: an interactive start waits for the trust prompt's yes, and a
headless run in a folder never trusted leaves it to the next fold or trusted
start there. It clears the stale lock, keeps the lane's work, and queues a
notice naming each lane and where it landed or why it did not. A queue row that
names a worktree, file, commit or branch that is not the repository's own is
set aside, and nothing it names is touched. A row whose lane worktree has since
been removed is still settled: the target checkout is put back and its index
lock released, and nothing is done where the worktree was. If the fold had
captured nothing of that lane, the notice says its worktree is gone and nothing
of the lane was captured. The fold's own checkouts and merges run no git hooks.
A write a shell program computes while it runs is not stopped by a lease; an
isolated worktree and the fold's out-of-lease refusal cover it.

Limits of the fold queue:

- On Windows, a bash `fold.verifyCmd` ends its MSYS process group when it
  exits (falling back to parent-link tree termination if no group id was
  reported); on Unix, `SIGKILL` of Mercury leaves the verify group running, and
  a child that calls `setsid` outlives it.
- Between releasing the lane's leases and granting the reconciler's leases,
  another holder can take a conflicted path; a directory lease is released whole
  for the reconciler round.
- If capture is refused (unmerged paths in the lane or a nested git repository),
  the worktree is left untouched and no new ref is created; the lane's work
  remains where it was.
- The reconciler receives each conflict's line ranges and both sides' changed
  symbols, without structural conflict entities.
- A reconciler round has no timer of its own: it ends when the crewmate finishes
  or the session stops it.
- Bisecting a batch that hangs can spend several `fold.verifyTimeoutSeconds`
  limits before isolating the hanging lane.
- A landing does not ask waiting lanes again; it names them and the call that
  folds them again.
- On git older than 2.38, line merges run per file without rename awareness.
- A waiting `ExitWorktree` merge shows its queue position only where a seat-wait
  channel is attached, which the main session does not have.
- After a set-aside or blocked crewmate fold, the lane keeps its leases; folding
  its worktree from the main session through `ExitWorktree` is refused as leased
  elsewhere until those leases are released.

### Structured results

A crewmate ends its work by calling `StructuredOutput` once; the caller gets
its prose report and a checked result. With no custom schema, the result is the
built-in outcome (`outcome` as `done`, `partial` or `blocked`; `summary`;
`findings`; `unresolved`; `checks`; and `recommendedNextAction`).

`output_schema` on the `Crewmate` call, or `outputSchema` in an agent
definition file, replaces the built-in outcome; the call's schema takes
precedence. A schema passed on the call takes the call's `schema_mode`, or
`strict` when the call names none; an agent file's `schemaMode` applies to that
file's own `outputSchema` and to the built-in outcome, not to a schema the
caller passes. `strict` fails the launch when no conforming call arrives after
two repair turns; `permissive` returns the prose with status `missing` or
`invalid`.

Every run yields: a resumed or woken crewmate calls `StructuredOutput` again
when its new work is done. A run that ends with no conforming call is asked
again, at most twice; under the built-in outcome, repair turns run only when
the run used a tool and the crewmate is not parked on a wait. A repair ask
tells the crewmate whether its report already stands; when none does, under the
built-in outcome the summary it gives is the report. In the last repair turn,
every request that still asks for the call names the tool where the provider
and model allow it (after a stream fault, empty reply, schema-refused call,
nudge or context overflow), until an outcome call is accepted, a new message
sends the crewmate on, or the schema has refused three outcome calls in that
turn: the request after the third names no tool and the ask is given up. A
repair turn changes the outcome, not the report.

The report is the crewmate's own words in its last response, with any words it
wrote beside an earlier attempt at the `StructuredOutput` call carried ahead of
them (a call the schema refused, or a call followed by a closing reply;
repeated identical text is kept once). A crewmate that wrote none is reported
by its outcome's `summary`, and one with neither falls back to any provider
road notes of that response (for the caller and `?child=report`), else
narration promoted from earlier in the stretch.

A value that differs from one member of an enum only by letter case is taken as
that member (`"Done"` becomes `done`); an exact member is unchanged; an enum
whose members differ only by case is left alone and the value is refused. The
same rule applies to a main session's `--schema`
([AUTOMATION.md](AUTOMATION.md)).

The checked result is written beside the transcript as `<agentId>.json`. One
field of it is read with `mercury://agent/<id>/<json-pointer>`, rooted at the
checked data: `mercury://agent/<id>/summary`,
`mercury://agent/<id>/findings/0`, and `mercury://agent/<id>/` for all of it.
Every such read states in its summary line the status (`valid`, `repaired`,
`missing` or `invalid`), whose contract it was and the route; when a later run
yielded no conforming result, it also states when the kept outcome was accepted
and how the latest run ended. `repair`, `road` and `run` are top-level fields
of the file itself, read as a file. `mercury://agent/<id>?child=report` returns
the report handed to the caller, whole (reading the contract source and launch
model from the sidecar): a report longer than 16,000 characters reaches the
caller cut at a line or a word, with the `Inspect` call on that reference that
reads the rest. A one-shot crewmate's result ends with one line naming
`mercury://agent/<id>/<json-pointer>` when a typed result was written.

In `<agentId>.json`, `road` names the engine that answered: the launch model,
or the backup engine (`engine.backups`) that took the turn, on whichever road
it runs on. `repair.finalTurn` speaks of the last request that asked for the
call, stating whether it forced the tool choice and, when it did not, why: the
road or model cannot be made to; the provider refused the named choice and
answered without it (remembered for that route and model for the process); the
provider refused the request with the choice and again without it; the request
sent again was not answered; the crewmate reached its turn limit and the
closing request can call no tool; or the ask was given up after the schema
refused three outcome calls in the last repair turn.

On a Claude model that supports structured outputs on the Anthropic road, the
call's arguments are constrained by the provider; elsewhere Mercury checks them
itself. A provider that refuses the strict-arguments flag or a forced tool
choice costs one extra request and does not fail a crewmate.

On screen, a default crewmate's built-in outcome is drawn as its close note
(`close note — …`, with no `StructuredOutput` tool row); a `mercury-scout`
crewmate, and any crewmate launched with change receipts off
(`MERCURY_CHANGE_RECEIPTS=0`), draws nothing for the outcome, and when such a
crewmate wrote no prose of its own its `summary` is drawn as its answer. Which
of the two applies is decided once when the crewmate is launched and stored in
its sidecar. A custom schema keeps its tool row.

Other session-wide behaviour that rides with structured results:

- A crewmate's report and its hook `answer` join a response's blocks across
  record rows, including with no contract.
- An operator turn typed after a tool round that ended there is carried across
  a compaction fold in every session.
- Provider-synthesised notes (unavailable model list, cut or filtered response,
  or a tool call the road refused) are left out of a crewmate's hook `answer`
  while staying readable to the caller and `?child=report` when nothing else is
  present.
- `crewmate.end` reports `failed` for a run that ended on a provider error row
  or a loop stop ([HOOKS.md](HOOKS.md#events)).
- On the Meta road, a closing turn carries `auto` as its tool choice.

Limits of structured results:

- A crewmate that reaches its turn limit cannot yield: where the closing turn
  carries no tools it can call no tool, and where the closing turn carries
  `auto` (Z.AI, Devin, Meta) the call is cut unrun and the result file records
  `invalid` with the turn-limit cut as its issues.
- A crash or runner restart between an accepted `StructuredOutput` call and the
  end of teardown leaves no `<agentId>.json` file.
- `run.ended` has three values; a launch paused at a usage limit reads `failed`
  there.
- Automatic resend without a forced tool choice fires only when the provider
  refusal is classified as `invalid_request` or a generic 4xx status other than
  401 and 429; refusals classified otherwise are not resent.
- Strict argument constraints are sent on the Anthropic road only.
- A sidecar written before this build carries no drawing choice and falls back
  to the viewing session's rule.
- An image-refusal retry or an active `Checkpoint` settle warning can still ask
  `turn.answer` twice in one stretch.
- A run that did not complete keeps narration ahead of the outcome's summary in
  its report.
- A crewmate that settled on another road and is resumed with a model override
  onto the Gemini plan sign-in receives its resume message inside the call's
  result.

## Stop, resume and usage limits

When a crewmate finishes, its completion notice row in the chat carries the
timestamp when the crewmate finished (`completedAt`) as its row clock. If the
notice is delivered to the parent turn a minute or more after completion, the
row appends `· delivered HH:MM:SS` as a second clock; deliveries within a
minute show the finish clock alone.

Esc in the chat interrupts the chat's own turn and nothing else: the crewmates the turn launched keep running on
their own controllers, and the interrupted turn's receipt says how many. To
stop one, open the Crew view (or the `/runs` board), select it and press `x`
twice within two seconds (the first press names the crewmate the second
press stops). The stop reaches every kind of row the same way: a crewmate's
controller aborts and its running tool ends with it, a background shell is
killed. The receipt is the runner's own word: applied once the row has left
`running`, or refused with the reason (an id the registry no longer holds, a
row that had already settled, or a loop that did not end within the runner's
settle budget), and a refusal is painted under the rows. `p` parks every
crewmate and the chat at its next safe point (a stream or a tool in flight
finishes first) and resumes them.

Stop and resume work the same for every crewmate. A stopped crewmate keeps
its history: its row reads `stopped` with the reason and its transcript
stands on disk (each written row chained to the last row actually written to
the file, skipping dropped attachments or empty-content rows); `r` on its row
continues it from where it was, the work
before the stop in its context, and the row may be pressed after it has left
the list. ResumeCrewmate to a stopped or finished crewmate takes the same road:
addressed by its name or id, it resumes from its transcript with the message
as its next turn, and the answer names the new row and how it had ended.
Every stop, resume and failure reaches the main agent as a notification of
its own kind, a stop or resume from the crew view included. The main agent's own door is the TaskStop tool, which takes a
task id, a crewmate's agent id (the id its launch receipt gave) or a launch
name.

A crewmate whose turn ends on a provider's refusal of an image it was sent
carries on once on its own: the image goes to it as `[image]` with a line
saying so, and a second refusal ends the turn as it would have. A crewmate
that hits a usage limit pauses instead of being marked failed: its row reads paused with the
reset time the provider stated, and it starts again by itself at that time,
or as soon as you log in on another account, with the same model. If the
provider refuses it again for the rest of a usage window it states is spent
(Anthropic, a ChatGPT subscription and Z.AI state one), or for longer than the
recovery budget (`patience.recoveryBudgetMinutes`), it pauses again until that
reset, however near; if it asks only a short wait, its row says it retried once
and a message resumes it.


## Messages

The lead and a crewmate reach each other through CrewBoard and ResumeCrewmate.
A CrewBoard post that names a running crewmate, by the id its launch receipt
names or by the name its launch gave it, reaches it at its next tool boundary,
else at the end of its turn; a post that names a finished crewmate gives it a
turn. A crewmate reaches the lead with a post to `@main`, which starts a turn
for an idle lead.

ResumeCrewmate gives a crewmate more work by the same id or name. A completed,
failed or stopped crewmate resumes from its transcript in the background;
for a running one nothing is resumed: the message is posted to it on the crew
board, where its chat row names the crewmate (`@name`), and it reads it at its
next tool boundary. With `interrupt: true` the lead cuts the running turn
instead and the message starts the crewmate's next turn: the crewmate reads
`[Request cut off: interrupted by the lead]`, and the lead gets no stopped
notice for its own cut, only the completion notice of the turn it started. A
crewmate you stop or interrupt yourself still reads
`[Request interrupted by user]` and stays held: a board post does not wake
it, and you or the lead resume it. A crewmate settles as
completed only when no post that names it is waiting at the end of its turn,
so a post that names it while it worked starts its next turn in the same seat
before the completion notice reaches the main agent. When a stopped crewmate is
resumed, consecutive user records are merged on the Anthropic wire while
resume text stays separate from tool results. A crewmate launched with an output
schema keeps its StructuredOutput tool on the resumed turn. A name two
launches carried reaches the newest.

### Typed payloads and observed records

`ResumeCrewmate`, `CrewBoard` posts and `Crewmate` launches
(where records follow the prompt) accept a `payloads` field: up to 8 typed
records, 8 KB each and 24 KB together, each written as one JSON object in text
(`{"schema":1,"kind":…}`). The six kinds are `changed_symbols`, `test_results`,
`diagnostics`, `lease_handoff`, `merge_verdict` and `cited_source`.

A record an agent writes arrives marked `declared`. Only Mercury marks a record
`observed`, and an input that sets `origin`, `source` or `agent` is refused. A
malformed record, an unknown kind or another schema number refuses the whole
call in words that name the field and the kind's fields, and nothing is sent or
stored. A record head (`[test_results observed …`) or the legend
`records Mercury observed` in any letter case or spacing, and an `<envelope`
tag in any case, are delivered marked `(prose)`; line breaks inside fields of a
written record are folded onto one row so they cannot start a new line.

`{"schema":1,"from":"<a crewmate's id or name, self or main>"}` (with an
optional `kinds` list) passes on the records Mercury observed of that agent's
work in this run of Mercury, including `cited_source` records
(`{"schema":1,"from":"…","kinds":["cited_source"]}`). When passed on, a
citation whose file has changed or gone since says `(the file has changed since
these lines were taken)` with `changedSince: true` while still showing the
lines as taken. Passed-on records arrive still marked `observed`, under a line
that names the agent. When Mercury holds no observed records for that agent
(including after a restart, when finished crewmates' records remain as text in
their result files), the pass-on is refused.

A crewmate's result carries the records Mercury observed of its work:

- `changed_symbols`: symbols changed in each file with signatures and line
  ranges (`L6-10`), compared against the file before the crewmate's first write
  or against the committed copy (named as `since`).
- `test_results`: `Test` tool runs with counts, command, pre-run tree digest
  and each failing test.
- `diagnostics`: language-server errors for changed files (counting a server
  report only when it is at least as new as the file) and every changed file
  with no fresh report (`no language-server report for …`); when no server
  reported on any changed file, no `diagnostics` record is emitted.
- `lease_handoff`: atomic lease transfers.
- `merge_verdict`: the fold queue's verdict.
- `cited_source`: lines the report cites as `path:line`, read back by Mercury
  and attached only where the citing agent's own `Read` would run without
  asking, judged on both the path as written and the real path it links to (at
  teardown using the crewmate's own permission context, or its launcher's when
  the run ended before it had one); under a posture that answers its own asks
  (`sovereign`) an ask does not hold a citation back, while a deny always does.
  Otherwise the citation is shown `unresolved` with the reason, and nothing
  asks.

Every record Mercury derives is bounded to fit within 8 KB (with room reserved
for the agent stamp) alongside per-kind caps (32 files, 48 symbols per file, 20
failures, 40 errors, 12 citations of 12 lines), counting whatever it omits
(`omittedFiles`, `omittedSymbols`, `omittedFailures`, `omittedErrors`,
`omittedUnchecked`, `omittedConflicts`, `omittedPaths`, `omittedLines`,
`omittedCitations`). When a crewmate produces more than 8 records,
`merge_verdict`, `changed_symbols` and `test_results` stay while
`lease_handoff` and `cited_source` drop first.

The result's checks line states what stands behind each claimed check:
`observed`, `failed`, `skipped`, `stale, written after it passed: <files>` when
the crewmate wrote after the check passed, and `declared, no record` when
nothing was recorded. A test run that did not pass (failing or erroring tests,
a non-zero exit with no failing case, or a `no-match`, `zero-run` or
`uncollected` verdict) outranks a later passing run of another selection, while
running the same selection again and passing replaces it. A pass is dated from
the moment its run started, so a file written while the tests ran makes it
`stale`.
Limits of typed payloads and observed records:

- After a restart the observed ledger is empty, so passing on a finished
  crewmate's records by `from` is refused in the new process.
- A file changed only through a shell command has no write receipt: it is
  absent from `changed_symbols` and does not mark a check `stale` (compare the
  test record's `tree` digest instead).
- A file changed only through `Structure` apply, `Git` resolve or
  `NotebookEdit` has no first-write copy and is compared against the committed
  copy (`since`).
- In bare mode no language-server write hook runs, so every changed file is
  compared against the committed copy.
- Unity bridge test records carry no owner and no tree digest.
- C files are listed with their sha256 and no parsed symbols.

## Live crew board

Every crewmate is on the crew board, with the CrewBoard tool. The Swarm row in `/config` (`swarm.enabled` in your user `settings.json`, on by default) and `/swarm` only show or hide Crew chat messages, the board's messages in the chat: `/swarm off` hides them for this session and says the board stays on, `/swarm on` shows them again, and `/swarm status` says which it is. Resumed sessions keep their choice. Headless and SDK sessions follow the same default.

The CrewBoard definition takes context in every session: a lead on a hosted model carries it in full, a lead on a local model finds it through `ToolSearch`, and every crewmate carries it in full.

A crewmate launched or resumed is told, in its system prompt, its name, its team, the seats already on the board, how to address a post and how to park on a wait; on a model that takes the full prompt it is also told when to post and read. The lead's brief adds the task's own habits. A ResumeCrewmate message stays direct and whole; the board keeps only its first 400 characters plus `… (sent directly)` for the timeline, and that mirror is not delivered to the model.

With Crew chat messages shown, `/swarm` opens **Crew chat** in the Workbench. It combines board posts and crew traffic in one live timeline, with each author's name, time, team and kind. Mirrored messages carry a `traffic` tag. Replies sit under their ask. A message wraps to three lines in the timeline; the thread holds the whole text. `↑↓` moves, `↵` opens a thread, `←→` selects General or a team, and `esc` closes. The view is read-only, with no composer. With them hidden, a bare `/swarm` answers how to show them, the Workbench keeps its CREW TRAFFIC tab in Crew chat's place, and the Crew face has no Board tab.

While Crew chat messages are shown, board messages show in the chat. Each message is its own row with its time and author; each crewmate has its own colour, the same in the Workbench. Each crewmate also has one row of its own: `joined · team <team>`, then what it is doing (its counts, then thinking, reading, running or waiting). While it is parked the row says `parked · waiting on <event>`; when it ends it says `landed in <time>` and its context count. When the row does not fit, the counts go first and the activity is cut last. A crewmate launched without a name shows its description, cut to 24 columns. The launch block that counts the background crewmates launched lists only crewmates that have no row of their own, and a foreground launch keeps each call's live line while it runs, its crewmates' rows saying `joined` alone until it ends. Parking is one row: if the crewmate left a final message the row ends `· N lines ›`, which opens it, as the transcript view does; a park paints no completion notice, and a crewmate that finishes still does. These rows show with `/swarmchat off` and with Swarm off, which hide board messages only. Messages wait for the lead's current block to finish and stay where they land; the turn summary under the lead's reply counts tool work only, and when the conversation compacts (`/compact` or auto-compact), crew-chat rows from the folded turns fold with their turns instead of being repainted after the summary.

The channel is on by default, with nothing shown until the crew is active. `/swarm on` also shows the wave's launch line. `/swarmchat` alone toggles it for this session; `/swarmchat on` and `/swarmchat off` set it explicitly without changing the selected filter. Choose `/swarmchat all`, `/swarmchat team <name>` or `/swarmchat main` to select new messages; `main` shows posts addressed directly to the lead. While Swarm hides Crew chat messages, `/swarmchat` still sets the choice, and its answer ends by saying the chat is hidden while Swarm is off and how to turn it on. With Swarm on for the session and Swarm chat off, `/swarm on` and `/swarm status` answer that Crew chat messages are on for this session and hidden while Swarm chat is off, and that `/swarmchat on` shows them. The Workbench keeps the full board.

CrewBoard posts questions, answers, blockers and results. A result or blocker may include `about` with a description, path or URL; it needs neither a task id nor an evidence reference. `@seat`, `@team` and `@all` in the text or the optional `to` list address enrolled members. A post addressed only to unknown names, with no team delivery or `@main`, is refused with the instruction to launch seats through `Crewmate`. A post with a real addressee still lands and reports unknown names in its receipt. Every post reaches every enrolled crewmate, with its `about` and thread, at that crewmate's next boundary: whole up to 16,000 characters, and past that the first 16,000 with the `CrewBoard` read that returns the rest, which the poster's receipt says. A tag or a board frame head that a seat writes in its own text arrives marked `(prose)` at its bracket, as in `<(prose) summary>`. An ask or blocker addressed to the lead with `@main` or `@all`, and a result, answer or correction addressed to `@main` by name, wake an idle lead, batching waiting posts into one turn. The lead can mark a post `urgent`: each running crewmate it names has its turn cut, and its next turn opens with the post. The crewmate reads who cut it: its turn ends `[Request cut off: interrupted by the lead's urgent post]` (`[Request cut off during tool use: interrupted by the lead's urgent post]` when a tool was running), and a shell command the cut ended says the same in its result. The lead gets no interrupted or stopped notice for the cut: the post's receipt names the crewmates it interrupted, and the crewmate's one completion notice comes when its next turn ends. An urgent post names each crewmate it cuts (`@all` and a team label are refused), a crewmate's own urgent post is refused, and a crewmate you have paused reads it at its next boundary once you let it go.

The lead can give a Crewmate launch a `team` label or assign one later with CrewBoard's `swarm_team` operation (`seat` and `team`), and name a team's captain with `captain: true` on the launch or with `swarm_captain` (`team` and `seat`). Teams are labels for delivery and channels. There are no private messages: everyone can read every post. A read without a team selects the general timeline.

A team of five or more seats needs a captain: the fifth seat is refused until one is named. A smaller team can have one too. Captains gather their team's work and report it to the lead.

The board holds one seat under a name. A launch that names its seat takes that name from a parked crewmate that carries it: the parked crewmate leaves the board with its own wait, and the waits other crewmates declared on it and its captaincy pass to the new seat. While the crewmate that carries the name is running, the launch is refused. A crewmate that left the board this way and is resumed by its id takes the name back by the same rule. A launch that names no seat takes no name. `main` and `all` are the board's own addresses: no seat is launched under either.

`/general <text>` posts to every crewmate. `/team <name> <text>` posts to that team's captain, or all its members when it has none. `/whisper <name> <text>` posts to one crewmate. Names complete as you type. Your posts carry your own label and colour and reach the lead too. Every board post remains readable by the crew. Ordinary prompts go only to the lead.

Crewmates can park with a declared wait for another crewmate's post, a file or subject, a message kind, or their team's traffic. A matching message or a post addressed to them can resume their conversation. Broadcasts do not resume parked crewmates. The status shows what each waiting crewmate needs. If its worktree is unavailable, it stays parked and the lead receives the path.

A read without `since` continues from the seat's cursor, starting at its enrollment. Whole events already handed to its model, through a read or a boundary message, are skipped. The receipt counts those seen events and names the re-read road: `since: 0` or `since: <seq>` deliberately reads them again. Reads return every new event oldest-first.

A `correction` names an earlier event id in `corrects` and appends the replacement words beside the original in its thread. The earlier post stays readable and links to its correction.

A post's `payloads` records are stored with the post and every reader receives them under its text; Crew chat on screen shows the post's text. A board notice carrying more than 8 records or 24 KB of them (such as a large lease transfer) arrives as several posts, each marked `(n of m)`. Only a completed run turns unread posts that name a seat while it wrote its last reply into a wake once the seat parks; after a failed or stopped run, those posts wait for the next resume or for a new post that names the seat. A post that names nobody waits for the seat's next boundary and starts nothing.

## File leases

File and directory leases are enforced across Mercury's write tools and shell
commands. One lease store per git repository lives under the canonical root at
`.mercury/project-leases.sqlite`, shared by every worktree with
repository-relative paths; outside git, each project folder keeps its own
store. `.git/**` cannot be leased and is not gated.

The in-process `mercury` MCP server every session carries exposes four lease
verbs (and `render_tui`, the TUI capture):

- `mcp__mercury__lease_take`: takes repo-relative paths for the calling session
  and agent: a file, or a directory with a trailing slash (`art/`), which is
  one lease covering everything under it. A path another live holder has taken,
  or a file under a directory it holds, is named and refused.
- `mcp__mercury__lease_release`: releases the named paths, or every lease the
  caller holds when `paths` is omitted or `null`. The session director can pass
  `agentId` to release that agent's leases, or `all: true` for every holder in
  its own session, not another session's.
- `mcp__mercury__lease_transfer`: atomically hands leases you hold to another
  agent (`paths`, `toAgentId` as an agent id or crew board name, optional
  `toSessionId`, optional `fromAgentId` for the session director only, optional
  `commitSha`) with no window in which the paths are unleased. It returns an
  observed `lease_handoff` record and `receiverTold`, posting the handoff to
  the crew board when the receiver is in the same session.
- `mcp__mercury__lease_list`: returns one row per holder (session, agent, count
  and the directory its leases share), with the lease paths while there are at
  most 100 or when `agentId` is given.

### What is enforced

Every write tool refuses a path leased by another live holder at the permission
check and again where bytes land: `Edit`, `Write` (structured targets included),
`NotebookEdit`, `ChangeSet`, `AstEdit`, the LSP writers (`LspRename`,
`LspFormat`, `LspCodeAction`, `LspMoveFile`, `LspMoveSymbol`), `Structure`
apply, `Document`, `RecordConvention`, `Git` resolve, `Video`, `Aseprite`,
`Blender` render output, the Godot and Unity installers, Godot's file-writing
verbs (`import_set`, `refactor_rename_signal`, `refactor_rename_export`), the
bundled media server's named files, and an `Eval` cell, Blender `python_run`
source or Aseprite `run-script` Lua that names the file. A lease refusal is a
deny with its own reason, not a permission ask; tools that encounter it
during execution return the lease refusal directly (Godot and Unity do not wrap
it in a bridge hint, and an LSP apply stopped only by leases advises applying
again once the paths are free).

A refusal names the path, the live holder, its session and pid, and how to
proceed (ask on the crew board to release or hand over via `lease_transfer`,
wait for the lease to end, or inspect with `lease_list`). A dead holder does
not block. The main agent is bound like any crewmate. `/rewind` is not refused
and reports which leases it wrote through. A crewmate's leases are released
when it finishes, fails, is stopped or settles a fold; switching away from a
session releases its leases and forgets its holders, so returning requires
taking leases again.

A `Crewmate` launch accepts `leases` (project-relative files or `/`-suffixed
directories leased before its first turn; any live conflict fails the launch
naming the holder) and `strict_leases` (defaults to `true` when `leases` are
given; `false` still protects its files while allowing writes elsewhere).
Setting `crew.leases.requireOwned` to `true`
([SETTINGS.md](SETTINGS.md#crew-leases)) turns strict mode on for every agent.
Under strict mode, writes inside the repository are permitted only under the
agent's own leases; scratchpads and paths outside the repository follow
ordinary permission rules.

A worktree fence prevents any crewmate running in a linked worktree from
writing into another checkout of the same repository; the main agent is not
fenced. The fence holds whether or not any lease exists: a fenced crewmate is
refused `rm`, `find -delete`, `find -exec rm`, `xargs rm`, a script of its own run by `sh`,
`unzip -d`, `tar -x -C`, `curl` (`-o`, `-O`, output-directory flags) and
`patch` (`-d` or after `cd`) targeting another checkout, while the same
commands run inside its own worktree.

Shell commands are checked once on the whole command at permission time and
again right before execution (and for commands launched by `Monitor`,
`Journey`, `Service` and `Debug`):

- Refused writes: redirects, `tee`, `cp`, `mv`, `rm`, `sed -i`, `dd`, `touch`,
  `mkdir`, `ln`, `git rm` and `git mv`, `cd` before a relative target, `env`
  and `export` assignments, nested shells, inline scripts, shell scripts run by
  name; `xargs` and `find -exec` (their fixed words always, plus their items
  when `printf`, `echo` or a read-only feeder shows them); `curl` (`-o`, `-O`
  and output-directory flags, taking the filename from the URL); `zip` (both
  `<name>` and `<name>.zip` when no suffix is given); `unzip` and `tar -x`
  (each member where it lands, reading `-j` and `-d`); `patch` (files named
  under `-p1`, the original-file operand, `-o`, `-r`); PowerShell writers
  (`Invoke-WebRequest` `-OutFile`, `Expand-Archive` `-DestinationPath` and their
  equivalents); any command not provably read-only that names a leased path as
  data; and `git` asked exactly what it would change (`checkout`, `restore`,
  `reset`, `stash` and `stash pop`, `clean`, `switch`, `merge`, `rebase`,
  `pull`, `cherry-pick` and `revert` with `-m` read against the named parent,
  `apply`, `am`).
- Allowed reads: `cat`, `grep`, `diff`, `sed -n`, `awk` without output, `jq`,
  `head`, `wc`; a script or test file run by an interpreter or test runner;
  checkers in read-only mode (`tsc` without emitting, `eslint` without autofix,
  `prettier` in check mode, `ruff check`, `mypy`, `shellcheck` and similar);
  `tar -c`, `zip`, `cp` and `rsync` reading out of a leased folder; `unzip -l`,
  `-Z1`, `-p`, `-t`; `touch -r <leased file>` as the reference; `xargs` copying
  a leased file elsewhere; `patch` in dry-run mode; `curl` to standard output.
- When no other holder holds a lease in the repository and the agent is not
  strict, git dry-runs and local-clone probe fetches are skipped at the
  permission check.
- Inside a crewmate's own isolated worktree, a git command bringing in commits
  made elsewhere may change an unleased path when the path ends byte-identical
  to the incoming version. For the main agent the exact check stays in force.

In program text (`Eval`, Blender `python_run`, Aseprite `run-script`,
`python -c`, `node -e`, here-documents), any path containing a slash and any
quoted bare filename leased directly in the working folder refuses the program
unless shown to only read; ordinary words such as `"main"` or `"w"` refuse
nothing. In Aseprite Lua, literal targets in `saveAs`, `saveCopyAs`,
`io.open(…, "w"|"a"|"+")`, `os.remove` and `os.rename` are recognised as writes
and bound by strict mode. Godot `vulcan_uninstall` checks the addon folder,
`project.godot` and any older token file on disk together first, so an
uninstall runs whole or not at all.

If the lease store is damaged, Mercury sets it aside beside a fresh store
(`project-leases.sqlite.set-aside-<stamp>-<why>`), notifies every holder once
to re-take its leases, and retries a held write against the fresh store.

If another process holds the store, a write tool waits up to 3 seconds and
then answers `store_busy`, asking you to write again; a hold shorter than that
is sat out and the write lands. On a loaded Windows machine those 3 seconds
can run longer by the clock. A lease call that has to write (a lease verb, a
launch's `leases` or a fold's lease turn) waits its turn for up to 30 seconds
when another writer or a reader holds the store, and lands if the store comes
free in that time. After 30 seconds it answers in one sentence that the store
stayed locked and the call changed nothing, says to make the call again, and
says that a store still locked is held by a suspended Mercury process to
resume or end.

### Refused wider than the write

Some shell forms cannot be narrowed to one file at permission time and refuse a
wider target; use the exact form to pass:

- `curl` without a determinable filename (`-J`, a URL glob without `-g`, `#N`
  in `-o`, a URL with no file part, no URL, or an unrecognised flag): the
  destination folder counts as written, refusing when another holder leases
  anything inside it (`-o <name>` is exact).
- `patch` with `-p<n>` other than `1`, with `-d`, or with a patch unreadable at
  the permission check: the folder counts as written (`-p1` with a patch file,
  or `git apply`, is exact).
- `unzip` with `-C` or an unrecognised flag: the extraction folder counts as
  written.
- `git cherry-pick` or `git revert` with an unreadable `-m` value: the whole
  commit set counts as written.
- Kept refused beside another holder's lease: a leased path passed as data to
  an unknown program (`python3 tool.py owned/data.json`, `node -p 1 owned/x`,
  `npm run build` given a leased path); inline program text (`-e`, `-c`,
  here-document) naming a leased path; `tsc` emitting files, `eslint`
  autofixing, `prettier` writing in place, or a test runner updating snapshots;
  `tar -x` or `unzip` into a leased folder, `tar` or `rsync` removing source
  files, `zip -m`, `mv`; `sed`'s `w file` and `awk`'s `> "file"`; a symlink
  aliasing a leased folder; and `sqlite3` pointed at the lease store while
  another live holder holds a lease in it.

### What the lease gate does not read

Two layers protect across every open item below: an isolated worktree with the
worktree fence keeps stray writes inside the lane's own checkout, and the fold
queue refuses to land any change reaching outside a lane's leases.

Shell:

- A write a shell command computes at run time (an encoded command piped to a
  shell, a build tool, or a script computing its own targets). Any
  non-read-only command naming a leased path is still refused.
- A process that was already running when the lease was taken.
- `wget`: `-O <file>`, `-P <folder>` and any leased path named in the command
  are refused, while a filename taken implicitly from the URL (landing on a
  leased name not yet on disk) and downloads after `cd` into a leased folder
  are not seen by the lease gate or the worktree fence.
- `curl -K <config file>`: outputs named inside a config file are not read by
  the lease gate or by the worktree fence.
- `patch` by-products: backup files (`-b`, `.orig`, `-B`, `-z`, `-Y`, `-V`) and
  default reject files (`<name>.rej`), which land beside a file the agent was
  allowed to patch.
- `git format-patch`: output files generated from commit subjects in the
  working folder (`-o <leased folder>` is refused by mention, and output
  redirected to a file is checked as a redirect). A fenced crewmate aiming
  `git -C` at another checkout is still refused by the fence.
- `git worktree remove <path>`: removing another checkout is not checked by the
  lease gate or the worktree fence (git itself refuses dirty worktrees unless
  forced and never removes the main checkout).
- PowerShell: parsed once on the whole command by the same shell floor, with
  floor-level coverage only (untested live on Windows).

Tools:

- Godot and Unity editor-bridge verbs beyond the file paths a verb explicitly
  names: the editor process computes and writes without holding the lease
  store.
- Outside MCP servers other than the bundled media engine: another process
  writes and Mercury cannot know which paths it touches.
- The IDE write road: tested immediately before asking the editor, not held
  while the asynchronous editor write runs.
- `Video` new-file saves: tested before creating a file under a random name; a
  lease taken on the folder in that instant does not stop it, though it cannot
  overwrite an existing file.
- Missing parent directories created before the held check in `Edit`, `Write`,
  `LspMoveFile`, `Document` and `Video`: a write refused at the held check
  after passing the permission check can leave an empty folder, with no content
  written.
- Bundled media engine renders that complete after the call returns, and
  `media_result` saving a fetched file from a remote host: the output folder is
  checked when the job is submitted, not when the file lands.
- Program text (`Eval`, Blender `python_run`, Aseprite `run-script`,
  `python -c`, `node -e`): paths built at run time, unquoted names, or bare
  names leased in another folder are not seen; at most 256 leased names per
  folder are matched; strict mode applies to recognised writes, not to bare
  mentions.

Store and scope:

- The first lease ever taken in a repository can race a concurrent write from
  another process in the instant before `.mercury/project-leases.sqlite` exists
  (the held check pins the store only once the file exists, after the
  permission check has run).
- A path the filesystem refuses to resolve (for example permission or
  path-length errors) reads as unleased; nothing leasable lives there.
- The config writer's exemption from the held check identifies global config
  files by filename.
- The worktree fence reaches only other checkouts of the same repository, and
  `.git/**` is excluded from leases and the fence.

## Roles

Two agents are built in. `mercury-crew` is the default for delegated work of
every kind (research, multi-step changes, running and checking commands, and
carrying a brief such as a design, a review or a verification to its end)
with the session's full tool set: every tool the main chat has, in the
foreground and in the background alike, except the few that need you present
(AskUserQuestion, ApolloReview, AskAdvisor) or reach past the crewmate's own
work (Computer, Journal, CronCreate, CronDelete,
ScheduleWakeup, RecordConvention, and the Crewmate tool itself).
TaskStop lets a crewmate stop only its own background command. The
processes a crewmate starts (background shells, Eval kernels, the services
it starts for the session, debug sessions, its browser) end when it ends; a
service it starts with the `project` lifecycle outlives it, as that lifecycle
says. `mercury-scout` is the read-only
reconnaissance agent: it locates files, searches code and answers
how-does-this-work questions with paths, line numbers and excerpts. It
carries only the tools that read (its shell runs read-only commands, and a
call that would write or change state is refused), so it cannot write. An
agent definition file adds a kind of agent with its own prompt, tools and
model, and `/agents` opens the Agent Studio for building and tuning those
definitions. The Crewmate tool's roster and `mercury roster` list the two
built-ins first, then your own agents.

A crewmate's kind is an agent definition (built-in, custom, or from an
extension) resolved by the Crewmate tool's `crewmate_type`. A saved crewmate
record whose type Mercury does not know resumes as `mercury-crew`.

Three briefs run as commands, skills and launch options instead of separate agent kinds:
`/verify` hands the session's work and an adversarial brief directly to a
crewmate through the Crewmate tool, ending with a `VERDICT: PASS`, `FAIL` or `PARTIAL`
line; a Crewmate launch with `isolation: "worktree"`, `worktree_at` and
`review_receipt` is a review of a committed change on a frozen worktree whose
one permitted write is the receipt's `## Review` section, ending with
`REVIEW: CLEAN` or `REVIEW: FINDINGS <count>`; and the `mercury-docs` skill
answers how to use Mercury from the documentation that ships with the
install. It consults `https://mercury-cli.ai/` only if the local pages do
not answer the question.

The crew directory (`/crew`) binds agent principals, seat and crew forms,
provider identities and external adapter seats into stable crew agent ids
with role links. A rename, reconnect or restart keeps the same id.

## Boards

`/runs` opens the work board (`/tasks` opens the same board), including
background shells. `/crewmates` is the Crew view: the
session's crewmates live; each crewmate row carries the count of notices
delivered to it that no turn of its own has read yet ([SESSIONS.md](SESSIONS.md),
"A notice an agent has not read"). A command a crewmate runs in the
background is a shell task of the session like any other: it has its row on
the `/runs` board while it runs. The waiting line counts it as a shell,
not a crewmate. When it finishes, the agent that launched it reads the
notice on its next turn. A crewmate with nothing to do until then waits with the
Sleep tool, which every crewmate's roster carries, in a foreground and a
background run alike: the wait names a ceiling (at most an hour, the same as
the session's own) and ends the moment the shells that crewmate launched
settle, so the notice is read at that boundary.
`/crew` shows the directory with presence and external seat attach/detach.
To use an installed ACP v1 agent, run `/crew attach opencode`, `/crew attach goose` or
`/crew attach antigravity [model] [thinking level]`. The last command starts Google's agy
as `agy acp`. You can choose a model and thinking level from agy's list. agy handles its own sign-in.
Send work with `/crew send <seat-id> <prompt>`, read the last reply with `/crew seats`,
and interrupt it with `/crew cancel <seat-id>`. The agent runs its own tools; Mercury
shows the permission requests it sends.
`/sessions` manages this project's sessions.

## Saved conversations

A saved conversation reopens with its recorded crewmate rows and work. An
unknown stored crewmate type resumes as `mercury-crew`; the two built-in types
and your custom definitions are the choices for a fresh launch.

## The Session Manager

The Session Manager (the board of the project you are in: the chosen
session's live view beside the session list with its running sessions, its
parked chats and `needs you`, switching into a row, the live tiles, the
navigation strip that walks only the screens that exist, and how chats are
started, focused, closed and resumed) is covered in
[SESSIONS.md](SESSIONS.md).
