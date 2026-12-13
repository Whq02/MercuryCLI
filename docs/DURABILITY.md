# Durability

After an abrupt process death (kill, crash, power loss), Mercury's durable
state (the crew, tasks, messages, run records, daemon schedules, stores,
change sets) holds no torn bytes, no silently lost commits and no views that
disagree with disk.

## The publication floor

Mercury writes a complete file atomically through one primitive: an
exclusively-created same-directory temp two writers can never
share, the complete bytes flushed before an atomic rename, and the parent
directory flushed after it on platforms that support it. Readers see
old-complete or new-complete, never torn; a failed publication removes its
own temp and preserves the prior committed destination; failures are typed
with the failing phase.

On Windows, Mercury creates an owner-only file (`0600`) with access for the
current user, SYSTEM and Administrators. These permissions apply before the
first byte is written and are not inherited from the parent folder.

On Windows only, transient rename errors from the
antivirus/indexer/open-handle class retry briefly on the same prepared
temp. `MERCURY_DURABLE_FSYNC=0` opts out of the flush barriers for slow
disks. Stale temps left by a crash are swept once they pass an age limit, which
leaves a concurrent writer's live temp alone.

## Multi-record operations

A durable operation spanning more than one record (a crew plus its task
root; a run outcome plus its artifact) is journaled with an idempotency
key: the operation is durably prepared before its first external step,
every step is idempotent, and completion is durably marked before the
operation is exposed as complete. Startup recovery rolls incomplete
operations forward or compensates them (recovery itself survives a second
crash) and re-running the same operation returns the prior committed
result, never duplicated work. The journal is plain local files,
inspectable with `cat`.

## Boot reconciliation

One reconciliation pass runs at interactive and daemon boot, before any
view is built: stale temps swept, incomplete journal operations rolled
forward or compensated, dead task bodies reclaimed, leader projections
rebuilt, and damaged-store quarantine counts surfaced. The pass never
throws (per-domain failures land in a typed report that `/run`, `/crew`,
and `/health` read), it is idempotent, and its sweeps are bounded: a
pathological home degrades to partial coverage, recorded, never a hang.

## Damaged stores

Before a fail-open store mutates past unreadable
bytes, the bytes are preserved as a bounded, clearly-named quarantine copy
beside the store, and the recovery is recorded in an append-only ledger
that `/health` and the UI surface, including whether the mutation resumed
from the last committed value or from empty. A read that degraded to empty
is recorded too; the damaged bytes stay in place until quarantined. A durable
file the build refuses to read (a roster, the daemon's control ledger, a
receipt ring, a journal file, or a row of this ledger itself) is named on
the same ledger as a refused event, its bytes left in place; a
process names a file once, however many times it reads it.

## Deadlines and watchdogs

Long-running work is fenced by registered ceilings in the in-code registry
(`src/platform/substrate/flagRegistry.ts`; rendered on demand to an untracked path);
the main ones:

- **Crewmate inactivity** (`MERCURY_AGENT_IDLE_MINUTES`, default 15 minutes,
  `0` disables): a dispatched crewmate that produces no event at all (no stream
  delta, no tool use, no provider recovery notice) is stopped and settles as
  a typed stall naming its tool-use count.
  Declared provider recovery waits are honored. A stream that is alive
  counts as progress for this deadline: the provider's heartbeat pings and the model's
  thinking are life even when nothing is painted, so only stream silence
  is a stall.
- **MCP call inactivity** (`MERCURY_MCP_CALL_IDLE_MINUTES`, default 10
  minutes, `0` disables): a `tools/call` yielding neither result nor progress
  notification settles as a typed stalled-call error and is cancelled;
  progress notifications keep a long call alive. The minutes are
  minutes of server silence: while the server's own question (a form or URL
  consent card) is waiting on you, the clock pauses, and the time
  spent answering never counts against the call; it resumes where it
  stopped the moment the answer lands.
- **Daemon one-shot run wall-clock** (`MERCURY_DAEMON_RUN_TIMEOUT_MS`, default
  30 minutes, read at fire time): a one-shot run past its cap gets SIGTERM,
  then SIGKILL after a five-second grace. Long-lived session and crew runners
  have no such wall-clock cap.
- **API connect budget** (`MERCURY_CONNECT_TIMEOUT_MS`, default 30000 ms): the
  transport's TCP/TLS connect timeout.
- **Dead connection after the headers** (`MERCURY_SILENT_AFTER_HEADERS_MS`,
  default 30 s): a hosted provider that answers its response headers and then
  sends not one body byte for the window is cut with its reason (`"<model>
  answered and then sent nothing for 30 s — not one byte after the headers on
  a prompt of ~X tokens: a dead connection"`) and reissued once by the road's
  own retry ladder, before the idle budget. Any byte at all (a keep-alive comment, a ping, an
  empty delta) disarms it for that response; from the first byte on only the
  idle budget applies, and thinking time is not fenced. A cold prefix (a fresh session's first turn, a
  model switch, a compaction) adds the first-byte budget's per-token ingest
  allowance to the window, and the fence never stands past the idle budget.
  It stands on every hosted route, including Gemini, Hugging Face and custom
  compatible endpoints. The local route has its own liveness check.

Mercury never stops or parks a runner for its memory use.

The loop guard does not refuse individual calls for repeating. In foreground
sessions it only reminds by default. Tool-specific failure guards still
apply: the language service refuses an unchanged failing call after three
attempts, as [LANGUAGE-SERVICE.md](LANGUAGE-SERVICE.md) describes.
A reminder rides into context
after the third, fifth and eighth identical call whose result is identical
too, counted across model responses (a response is judged once, after all
of its calls have settled, in the order the model issued them, so the calls
of one response count once whatever order they settle in, and a response
that mixes a new call into a repeating cycle breaks that cycle), and a cycle
of one to five calls repeated five times over with identical results draws a
stronger reminder on every detection; a call whose answer changed is
progress and resets the count, so a poll of a growing log is never a loop.
The response is Mercury's own unit, never an id the provider sent. The
guard counts the calls the model issued, an `Eval` call among them by its
code and its result. A call that code in an Eval cell makes is the
program's own: it is not counted, so a cell that retries or polls is never
taken for the model repeating itself, and the same cell sent again with the
same result is counted like any other repeated call. A
call a tool makes from inside its own execution (the debugger starting a
program in a terminal) joins the response it runs in instead of opening one
of its own, taking its place under the call the model issued: such calls are
ordered by when each was started, and a call comes
after every call made on its behalf, however deep the nesting and however
many there are, so nothing the model issued earlier in that response is
dropped or reordered. You see each reminder as a recorded informational
row.
With `turns.loopGuard: true` in settings, the second detection of the
same cycle of two to five calls ends the turn after the round it landed in
has settled: the model's context carries a `loop_stopped` note naming the
cycle in the order the calls were issued, you see a warning row, a
headless run settles with an `outcome` whose status is `loop_stopped`, and
a crewmate so ended reports a typed failure to its parent. A run of one identical
successful call is advisory on both roads, and the key is read live from the
settings files.

A second consecutive failed call with the same tool and canonical JSON
arguments gets a warning with the tool's error text and “change something
before sending it again”. Errors and permission or hook refusals count;
a success, another tool or any changed argument resets the count. Changed
error text does not reset it, and failed bookkeeping calls count too.
Crewmates and headless runs end after three consecutive failed calls, once
the issued round settles, with `loop_stopped` naming the tool, repeated
arguments and error. A crewmate's completion notice carries that cause;
a headless run exits with status 1. Foreground sessions get reminders only.
This failure-only rule does not depend on the optional cycle-stop setting
and counts no thinking time, elapsed time or tokens.

A reply that chants (repeating the same fifty-character stretch of prose ten times
over within a short span, with code fences, lists, tables, headings, quotes and
dividers left out) is answered once with the same kind of reminder and the
model is asked to continue past it, whether the reply ended on its own or at
the output cap; a second chant lets the reply stand in a foreground session
by default, and ends the turn the same typed way under the key, and in
crewmates and headless runs with or without it, with no chant handed on as a
crewmate's report.
When a provider answers a request with no content at all, the chat says so
in a note and the request is sent again once, carrying a one-line note that
asks for the answer or the tool call, before the note ends the
turn. On the OpenAI and Z.AI routes the note names the case. A
response the provider completed with no words is silence: the note says so
and the turn ends there, with no second request in a foreground session; a
crewmate and a headless run, where nobody is there to ask again, send the
request again once with the same one-line note, and a second silence ends
the turn as the first does in a foreground session. A response the provider
stopped at its own output cap before any words names the cap, and the
reasoning tokens spent by the provider's count when the provider states
them, and the turn ends there, with no second request. Beside these, only a
stream that ends with nothing at all is sent again, at most twice.

A run with a task it filed still open is not recorded complete, in a
headless run or hosted session as in the terminal UI: the stop asks for the
open work, and the record names how many deliverables remain. A record
that reads complete with open deliverables is reopened as continuing on its
next fold, with the open count named.

## Resource bounds

Every long-lived durable structure has a declared writer, a bound and a
reaper, and a reap records what it preserved.
