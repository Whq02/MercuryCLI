# Driving Mercury from a program

Drive Mercury from a program through the `mercury run --format rows` one-shot
stream or the `mercury runner` JSON-RPC session protocol over standard input
and output.

## Usage history

`mercury usage --history` prints tokens, cache-hit rate and estimated USD
across saved sessions, grouped by UTC day, model and project. Add `--days 30`
for today and the preceding 29 UTC days, `--project` for the current project,
or `--json` for the full report. `Unpriced` counts turns missing a rate.
Their tokens still count and `Est. USD` includes the known part of the cost.

The report reads local transcripts, including delegated work, without
contacting providers or changing transcripts. A bounded local cache reuses
unchanged transcript summaries: at most 4,096 files and 32,768 hourly rows.
Evicted summaries are rebuilt when needed; eviction does not truncate totals.
Provider meter readings are retained separately, one latest observation per
hour, account and window, up to 4,096 rows. Neither cache stores message text.

The report uses the charge the provider returned for a request, or estimates
it at current local rates. It is not an invoice. DeepSeek rates
were checked against its [pricing page](https://api-docs.deepseek.com/quick_start/pricing/)
on 2026-10-23: peak hours are Monday–Friday 01:00–04:00 and 06:00–10:00 UTC,
excluding Chinese public holidays; other hours cost half as much. Requests
use their start time; older records without that timestamp use the recorded
message time. The [2026 holiday calendar](https://en.bjhd.gov.cn/workinginhaidian/supportingservices/publicholidays/202512/t20251211_4797062.shtml)
is included. Peak-window estimates for other years use the full rate.

Without `--history`, `mercury usage` samples the current provider meters,
like `/usage`; `--json` includes their windows, resets and observation times.

## One-shot runs: `mercury run --format rows`

The same build runs without the interactive interface.
`mercury run --help` lists the flags a run takes, and [Run flags](#run-flags)
says what each one does.

`mercury run "<prompt>"` runs a prompt without a terminal UI:

```sh
mercury run "Summarise this repository." --format text
mercury run "Summarise this repository." --format json
mercury run "Summarise this repository." --format rows
```

- `text` prints the answer; a failed turn's reason goes to stderr.
- `json` prints the last `outcome` row as one JSON object.
- `rows` writes one JSON object per line (`schema: 1`): `session`, then a `turn` and its
  `text`, `reasoning`, `tool_call`, `tool_result` and `step` rows, ending in
  `outcome`. Waits, the start and progress of tool calls, background tasks
  and notices have their own rows. Every row carries `type`, `seq`, `timestamp`
  and `session_id`; rows within a turn also carry its `turn` number. `parent_call_id`
  names the call a row happened under: a crewmate's launch, or the Eval call
  whose cell made the call ([EVAL.md](EVAL.md)). `seq` numbers this run's
  stream contiguously from 1; `turn` counts the session's turns, so a run that continues
  a stored conversation (`-c`, `-r`, `--fork`) numbers its turn after the
  turns already in it, and its `session` row names the conversation it
  continues in `resume_of`.

`--brief` and `--brief-add` set the session's standing instructions. They are
recorded with the session: a run that continues it without the flag keeps
them, and the flag given again replaces them. An empty `--brief` is a brief
with no text, kept like any other: the model reads the built-in constitution,
or on a model that takes the short prompt the short text in its place, and no
default brief. An empty `--brief-add` removes the addition.
`--default-brief` returns a continued session to the default brief: the brief
it was given is forgotten, and an addition stays until it is removed.

The output row types, by their `type` field:

- `session`: the opening row: `version`, `build` (the first twelve hex
  characters of the tree the bundle was built from, as `mercury daemon
  status` prints it; absent when no manifest sits beside the bundle),
  `resume_of` (on a continued run, the session id of the conversation it
  continues; the same id as `session_id` unless the run was forked), `cwd`,
  `model`, `mode`, the `tools`, `mcp_servers`, `commands`, `agents`,
  `skills` and `extensions` the session has, and `tools_withheld` (present
  when a deny rule withholds a tool by its bare name: each entry's `tool`,
  `rule` and `source`).
- `turn`: a turn `started` or `waiting`, with its `turn_id`; `model`,
  `message_ids` and the `agents` count when known. A background shell is not
  counted as a crewmate.
- `text`: a settled text block: `message_id`, `block`, `text`, and its
  `phase` (`commentary` or `final_answer`).
- `reasoning`: a settled reasoning block: `message_id`, `block`, `text`, or
  `redacted: true`. The `text` is what the provider returned of the reasoning:
  on a Claude model it is the summary of the thinking, and it is empty where
  the provider returned none.
- `tool_call`: a tool call: `call_id`, `tool`, `input`, with its
  `message_id` and `block`.
- `tool_start`: a call of the main thread began to run: `call_id`. The calls
  of one reply can wait for each other: a call that must run alone waits
  until the calls before it have finished, and calls that touch the same
  file run one after the other. A call also begins only once it is allowed
  and its `tool.before` hooks have run. Its `tool_start` row comes when it
  begins, after its `tool_call` row and before its `tool_result` row: a
  `tool_update` from a `tool.before` hook comes before it, the call's own
  `tool_update` rows after it. A call that never ran has none, and neither
  do a crewmate's calls.
- `tool_result`: the call's result: `call_id`, `status` (`ok`, `error`,
  `aborted` or `refused`) and `output`. A call whose arguments do not fit the
  tool's schema, are not a JSON object, or name a tool the session does not
  have is answered like any failed call: a `tool_call` row with the arguments
  as delivered (`{}` when they were not an object) and a `tool_result` row
  with status `error` whose `output` says what was wrong; the call never ran.
  A call a limit leaves unanswered (the turn limit, `--budget`, or `--max-time`
  met between steps) gets a `tool_result` row with status `aborted` whose
  `output` begins `Cut off: ` and names the limit.
  A call of a reply the turn withdrew (its stream was cut and the reply was
  asked again) gets a `tool_result` row with status `aborted` and an empty
  `output`; with `--partial` the `retracted` row withdraws it instead.
  A call that cannot be paired at all (no call id, a reused id, no tool name,
  or a function call the provider itself could not parse) gets a `tool_result`
  row with status `refused` whose `output` is the reason, and the correction
  `notice` follows. Neither is a denial.
- `tool_update`: progress from a running tool: `call_id`, `tick`, `source`
  (`shell`, `powershell`, `mcp` or `eval`), and whichever of `line`,
  `elapsed_s`, `lines`, `bytes`, `budget_ms`, `progress` and `total` the call
  reports. A shell or PowerShell call ticks as its output arrives (a command
  that prints nothing never ticks), an MCP call when its server reports
  progress, an Eval call while its cell runs; no other tool ticks; a Browser
  or Crewmate call is silent until its result.
- `step`: one model call of the main thread: `message_id`, `model`, `usage`,
  and `stop` when the model said why it stopped.
- `outcome`: the turn's result, described below.
- `wait`: a wait on the model: `state` (`first_byte`, `retry`, `silence`,
  `loading` or `done`) with the figures that state carries, such as
  `since_ms`, `attempt` and `of`, `delay_ms`, `reason` and `http_status`.
- `heartbeat`: the model stream showed life after at least a second without
  a parsed event: bytes arrived that produced no row. The row carries nothing
  else and comes at most once a second; how often depends on the provider's
  streaming shape, so a stream that never pauses between events emits none.
- `compaction`: a compaction `started`, in `progress` or `ended`: `trigger`
  (`manual`, `auto` or `overflow`), `stage`, `fill`, `summary_tokens` and, at
  the end, `exit` (`landed`, `cancelled` or `failed`).
- `mode`: the permission mode changed: `mode`.
- `rate_limit`: the provider's limit state: `status` (`allowed`, `warning` or
  `rejected`), `window`, `resets_at`, `utilization` and the overage fields.
- `task`: a background task `started`, in `progress` or `ended`: `task_id`,
  `task_type`, `description`, `usage`, `summary`, `status` (`completed`,
  `failed` or `stopped`) and `output_file` as they become known.
- `notice`: a `warning` or `error` for the reader: `text`, and a `code` such
  as `input_refused`.
- `command_output`: the output of a slash command that never reached the
  model: `command` and `text`.
- `mission_updated`: the session's task ledger changed; read it again.
- `samples_updated`: the session's samples changed; read them again.

`--partial` with `--format rows` adds `block_start`, `text_delta`,
`reasoning_delta`, `tool_input_delta` and `retracted` rows. Deltas belong to
`message_id` and `block`; a `retracted` row withdraws that message's deltas.
The settled text or tool row is the complete value.

Each turn ends with an `outcome` row carrying `schema`, `turn_id`, `status`,
`steps`, `wall_ms`, `usage`, `models` and `denials`, with `answer` on
completion or a turn limit and `error` (`message`, `class`, optional `detail`)
on failure. `stop`, `api_ms`, `cost_usd`, requested `structured` output and
`notices` are included when available. `wards` is included when a ward fired in
the turn, one entry a firing: the `ward` (its name; `project-rule` for a rule of
a folder that is not trusted), the `tool`, the `call_id` and the `effect`,
`refused` when the call did not run or `warned` when `MERCURY_WARDS=warn` let it
run. A ward's refusal is not a permission denial: it is not listed in `denials`
and does not end the turn `blocked`. `wall_ms` is the turn's elapsed time.
`api_ms` is the sum of the durations of every model request the turn made
(including retries and the crewmates' requests that ran alongside the main
thread), so it can exceed `wall_ms` when requests overlapped. `cost_usd` is the
USD of the turn's priced requests, whatever the status: a request Mercury
cannot price (no rate on file, no cost stated in the response) adds nothing to
it and leaves its model listed in `models` without a `cost_usd` of its own; the
field is absent only when nothing in the turn was priced. On a Claude
subscription sign-in the Anthropic requests have no dollar price, so neither
they nor the row carry a `cost_usd`; the usage stays. Usage names
`input_tokens` (cached tokens included), `cached_input_tokens`,
`cache_write_input_tokens`, `output_tokens` and, when reported,
`reasoning_output_tokens`, summed over the main thread and the crewmates.
`models` breaks token usage down by model. `steps` counts only the main agent's
model calls; model calls made by crewmates appear as their own `step` rows
tagged with `parent_call_id`. `recoveries` is included when Mercury asked the
model again inside the turn, one entry an ask, each with its `kind`:
`announced_step` when a reply announced a next step and ended the turn with no
tool call, `empty_reply` when a reply came back with no words and no tool
call.

A turn that ends while a background crewmate is running holds its `outcome`
row, and so does each later turn that ends while one still runs. The held rows
are written in the order the turns ran, once a turn ends with no background
crewmate running, nothing is left to wait for, or an interrupt ends the wait.
A held row can follow a later turn's `turn` row; its `turn_id` names the turn
it ends.

The status is `completed`, `blocked`, `refused`, `failed`, `interrupted`,
`turn_limit`, `budget_limit`, `time_limit`, `schema_unmet` or `loop_stopped`.
A run under `--max-time` (seconds, or `10m`, `1h`) ends `time_limit` when the
time is up: a reply still streaming or a tool still running is cut at the
deadline, and the outcome names the limit. A run under `--budget` ends
`budget_limit` once its spend reaches the budget, and before a model call whose
input alone would cost more than what is left, counted at the model's lowest
rate (what the last call carried, as the provider reported it, at the cached
rate); the last call's output, what was added since it and input billed above
that rate can still pass the budget, and a model Mercury cannot price is not
held to it. A completed run (`status: "completed"`) exits `0`, other outcomes exit `1`,
and a command-line usage error exits `2`. A run whose session record could not
be written still prints its outcome and exits `1`. A command line the parser cannot read
(an unknown option) exits `2` with the parser's line on stderr and no row,
whatever the format; a refusal Mercury composes prints one `refused` outcome
row first. SIGINT, SIGTERM and SIGHUP exit 130,
143 and 129 after the interrupted turn's outcome is flushed, and a shell tool
still running ends with the run. On Windows, Ctrl+Break (SIGBREAK) does the
same and exits 149; it is the signal a host can send a run it started in its
own process group (`CTRL_BREAK_EVENT`). A one-shot run has no host to
answer interactive permission asks: a refused tool call is listed in `denials`,
and when the refusal was an ask nobody could answer (a run with no host in a
mode that asks, `--mode dontAsk`, or a host's ask that expired) and no later
tool call in the turn succeeds, the turn ends `blocked` with its `answer` kept,
`error` naming the tool and how to resume (`--allowed-tools`, another `--mode`,
or a host that answers asks), and the run exits `1`. Pass `--mode` (`sovereign`,
`flow`, `implement` or `dontAsk`) or `--allowed-tools` to grant what the run
needs up front, and read `error.message` beside `answer` on an outcome that is
not `completed`. Under `--mode flow` everything runs except five things, which
a hostless run refuses in one sentence naming the item (`sudo`, a `git push` or
history rewrite, a publish or deploy, a delete or overwrite outside the project
(the temp folders and this run's own scratch aside), your own ask rules); a run
with a host puts those five to
the host and runs the rest. If a later tool call in the same turn succeeds, the turn
recovers and finishes `completed` (exit 0) with a warning `notice` (`"<Tool> was
not approved; the run continued with other tools."`). A refusal you did answer
(through a deny rule, a hook, or a host that said no) leaves a completed turn
completed. An unanswered `AskUserQuestion` call also ends the run `blocked`,
with the question quoted in `error`; Mercury reads the outcome from the run's
recorded asks, not from the reply text; a question written only in the reply
finishes `completed`. An unknown slash command is `refused` with the same
sentence the interactive screen gives (`Unknown command: /name · /help lists
commands`) and exits 1.

A reply that ends the turn right after announcing the model's own next step
("Next I will run the tests."), with no tool call, is answered once a turn
where nobody is at the run (a one-shot run, a runner session no screen belongs
to, a crewmate): Mercury asks the model in one line to take the step or to give
its final answer, and lists the ask in `recoveries` and in `notices`. A second
such reply in the same turn ends it as any reply does, with one more line in
`notices`. The test reads the last sentence of the reply and knows English
only; a question, and a sentence that says it waits or stops, is never taken
for an announcement.

Pass `--input rows` with `--format rows` to send one JSON input row per line on
`stdin`:

```sh
printf '%s\n' '{"type":"prompt","content":"Summarise this repository."}' | mercury run --input rows --format rows
```

- `{"type":"prompt","content":"Summarise this repository."}` where `content` is
  a string or an array of `{"type":"text","text":"..."}` and
  `{"type":"image","media_type":"image/png","data":"<base64>"}` blocks.
- `{"type":"shell","command":"git status --short"}` to run a shell command in
  the session.
- `{"type":"note","to":"<agent_id>","content":"..."}` to deliver a note to a
  running crewmate at its next tool boundary.
- `{"type":"outside-report","sender":"<name>","content":"..."}` to deliver an
  `outside-report` row from another agent: the session reads it as a report from the
  named sender, never as an instruction, and it carries no authority over the
  session's task or permissions (the `mercury mcp-server` road).

Each input row accepts an optional `id`; `prompt` and `shell` rows also accept
`priority` (`"now"`, `"next"` or `"later"`), `sent_at` and `origin`. An input
line whose shape is invalid emits a `notice` row with `code: "input_refused"`
and is skipped; a line that is not valid JSON ends the run with exit `1`.
These rows carry input only; permission answers use the runner protocol below.

A `prompt` row can also include `schema`, a JSON Schema object for that turn's
structured output. For that turn, Mercury binds the `StructuredOutput` tool to
`schema`, the model replies through the tool, and the `outcome` row returns
the validated object in `structured`. A value that differs from one member of an
enum only by letter case is accepted as that member (`"Done"` becomes `done`),
while an exact member stays unchanged and an enum whose members differ only by
case is left alone and refused. A prompt without `schema` uses the
session's default schema (`--schema` or `initialize.schema`), and a prompt with
its own `schema` never batches into another prompt's turn. If `schema` is not a
valid JSON Schema, only that row is rejected and the session continues:
`--input rows` emits a `notice` row (`code: "input_refused"`) naming the row
`id` and reason, and `queue/add` on the runner returns `-32602` with the same
message under `error.data.issues` (`path: ["schema"]`).

Use `mercury run -` or pipe text into `mercury run` to read the whole prompt
from stdin: it is read to its end, so the run starts when the pipe closes,
however long that takes. Beside a prompt argument, piped text is appended as
delimited context: the pipe is read until it closes or has been silent for
one second, so a stream that keeps delivering is read to its end and a pipe
that stays open and silent does not hold the run. With no prompt and a
terminal on stdin, `run` prints its usage and exits 2.

`--mode <mode>` selects the permission posture. `--sovereign` runs without
permission prompts, and `--allow-sovereign` makes that posture available for
a later switch. Permission policy and deny rules still apply. A root user
entering sovereign mode gets one notice on stderr; the run continues.

Use `-c` to continue this folder's most recent saved conversation, `-r <id>`
to resume one by its session id or its `.jsonl` transcript path (a run takes
no title and opens no picker), `-w` to run in a managed worktree, and `--lean`
for a minimal session.
A `run` has no host to answer permission asks: its permission rules and mode
decide what can run, and a call that still needs approval is denied.

A project's MCP servers (`.mercury/mcp.json`) join a run only in a trusted
folder and only once you approved each server on the card an interactive start
there shows, or with `kit.trustProjectServers` set in your user or local
settings. An approval is keyed to the server's definition as written (its
command, arguments, URL, headers helper and environment variable names, and
the values of the variables a runtime loads its code by, such as `PATH` and
`NODE_OPTIONS`), so a changed definition needs approving again. Until then the run skips the server, says so
on stderr and in a `notice` row (`code: "mcp_server_skipped"`), and continues;
`mercury mcp list` and `mercury mcp get` skip it the same way.

### TypeScript (Node 26, zero dependencies)

```ts
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const proc = spawn('mercury', ['run', '--input', 'rows', '--format', 'rows', '--allowed-tools', 'Read', 'Glob', 'Grep'], {
  stdio: ['pipe', 'pipe', 'inherit'],
})
proc.stdin.write(`${JSON.stringify({ type: 'prompt', content: 'Summarise this repository.' })}\n`)
for await (const line of createInterface({ input: proc.stdout })) {
  const row = JSON.parse(line)
  if (row.type === 'outcome') {
    if (row.status !== 'completed') {
      console.error(row.error?.message ?? row.status)
      process.exitCode = 1
    }
    if (row.answer) console.log(row.answer)
    proc.stdin.end()
  }
}
```

### Python (3.10+, standard library only)

```py
import json, subprocess, sys

proc = subprocess.Popen(
    ["mercury", "run", "--input", "rows", "--format", "rows", "--allowed-tools", "Read", "Glob", "Grep"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    text=True,
)
assert proc.stdin is not None and proc.stdout is not None
proc.stdin.write(json.dumps({"type": "prompt", "content": "Summarise this repository."}) + "\n")
proc.stdin.flush()
for line in proc.stdout:
    row = json.loads(line)
    if row.get("type") == "outcome":
        if row.get("status") != "completed":
            print(row.get("error", {}).get("message", row.get("status")), file=sys.stderr)
        if row.get("answer"):
            print(row["answer"])
        proc.stdin.close()
raise SystemExit(proc.wait())
```

### Run flags

`mercury run` takes the flags below; `mercury run --help` prints the same
list. The switches of an interactive start (`--chat`, `--concourse-off`,
`--concourse-on`, `--multiplex` and `--pr`) are not among them.

| Flag | What it does |
| --- | --- |
| `--advise` | Turns the advisor on from the first turn; its switch in the run's config home must be on ([ADVISOR.md](ADVISOR.md)). |
| `--agent <agent>` | Runs as that agent; a name no agent carries is refused. |
| `--agent-defs <json>` | Adds agent definitions for this run. |
| `--allow-sovereign` | Lets the session switch into sovereign mode later; it does not start there. |
| `--allowed-tools <tools...>` | Rules that run without asking: `Read`, `Bash(git *)`, `Edit(docs/**)`, `mcp__server__tool`. |
| `--backup-model <model>` | Heads the backup engines a turn moves to when its model cannot answer (`engine.backups` in [SETTINGS.md](SETTINGS.md)); it cannot equal `--model`. |
| `--block-tools <tools...>` | Deny rules, in the shape of `--allowed-tools`. |
| `--brief <prompt>` | Replaces the session's standing instructions, recorded with the session as described above. |
| `--brief-add <prompt>` | Appends to them, recorded the same way. |
| `--budget <usd>` | Ends the turn `budget_limit` once its spend reaches the amount. |
| `-c`, `--continue` | Continues this folder's most recent saved conversation. |
| `--code-mode` | Starts a new session in Code mode to group tool calls in one `Eval` cell. Requires `--mode flow` or `--sovereign`; otherwise the run starts without Code mode and says so. A resumed chat keeps its last choice. In chat, `/codemode` switches Code mode between turns ([EVAL.md](EVAL.md#code-mode)). |
| `--config <file-or-json>` | Extra settings for this launch, as a path or inline JSON. |
| `--config-layers <sources>` | Which settings files apply: `user`, `project`, `local`, comma-separated. |
| `-d` | Writes debug output to `debug/<session id>.txt` under the config home. |
| `--debug [filter]` | The same; `--debug=api,hooks` keeps those categories and `--debug=!api` drops one. |
| `--default-brief` | Returns a continued session to the default brief. |
| `--effort <level>` | `low`, `medium`, `high`, `xhigh` or `max`. |
| `--ephemeral` | Keeps nothing of the run ([What a run keeps](#what-a-run-keeps)). |
| `--extension <path>` | Approves an extension folder for this run only; repeatable. |
| `--fork` | With `-c` or `-r`, continues the conversation under a new session id and leaves the original as it was. |
| `--format <format>` | `text` (the default), `json` or `rows`. |
| `--input <format>` | `rows`: JSON input rows on stdin; needs `--format rows`. |
| `--lean` | No hooks, LSP, extensions, memory, configured MCP servers or automatic project instructions; without `--toolset` the tools are Bash, Read, Edit and Write. |
| `--log-file <path>` | Writes debug output to that file. |
| `--max-time <time>` | Ends the turn `time_limit` after `600` seconds, `90s`, `10m` or `1h30m`. |
| `--mcp <configs...>` | MCP server configs, as JSON (`{"mcpServers": {…}}`) or file paths. |
| `--mode <mode>` | `default`, `dontAsk`, `implement`, `sovereign` or `flow`; `apollo` needs a host and is refused. Without the flag, `guardrails.mode` from your settings (a saved `sovereign` needs `--sovereign`), else `default`. |
| `--model <model>` | The model; a name that matches no model, or several, is refused. |
| `--no-commands` | No slash commands. |
| `--only-mcp` | Only the servers `--mcp` names; your user, project and extension servers stay out. |
| `--partial` | Adds delta rows; needs `--format rows`. |
| `--project <directory>` | Starts in that folder. It goes before the command word (`mercury --project <dir> run …`); after `run` it is refused. |
| `--provider-preview <betas...>` | Provider beta headers; one Mercury does not allow is dropped with a warning. |
| `-r`, `--resume <value>` | Continues a saved session by its id (a UUID) or its `.jsonl` transcript path. |
| `--schema <schema>` | An inline JSON Schema object the answer must satisfy; the `outcome` row carries the answer in `structured`. |
| `--session-id <uuid>` | The new session's id: refused when a session already has it, and beside `-c` or `-r` unless `--fork` is given. |
| `--sovereign` | Starts in sovereign mode: nothing asks, and a deny rule still refuses. |
| `--title <name>` | The session's title. |
| `--toolset <tools...>` | Limits the built-in tools to those named; it grants no permission, and MCP tools stay. |
| `-v`, `--version` | Prints the version. |
| `-w`, `--worktree [name]` | Runs inside a managed worktree. |

### What a run keeps

A run without `--ephemeral` is kept like any other session:

- its transcript, `<session id>.jsonl` in a folder under
  `<config home>/projects/` named after the working directory, which
  `mercury sessions list`, `-c` and `-r <id>` find;
- a row in the project's lineage ledger
  (`<config home>/projects/<project>/lineage/ledger.jsonl`), opened when the
  run starts and closed when it ends ([MNEME.md](MNEME.md#the-journal)). A run
  writes no note for the next session unless its prompt is `/handoff`.

Every later session of the project reads that ledger: the `# Lineage` page at
its start counts the run among the sessions before it and names its model.
That includes a later run given `--ephemeral`, and `--ephemeral -c` continues
the kept run's conversation.

`--ephemeral` keeps nothing of its own run: no transcript, no lineage row and
no journal line, so no later session counts or continues it. With `-c` or `-r`
it reads the stored conversation and appends nothing to it. It still reads
what earlier sessions kept, and Mercury's own settings and counters in the
config home are still updated; a run that must see no earlier session needs a
config home of its own (`MERCURY_CONFIG_DIR`). An interactive session is
always kept, so `--ephemeral` without `run` is refused.

### Project instructions need a trust grant

A run reads the folder's instruction files (`MERCURY.md`, or `AGENTS.md` and
the other tools' files when no `MERCURY.md` stands in the chain;
[COMPATIBILITY.md](COMPATIBILITY.md)), its `.mercury/settings.json` and
`.mercury/settings.local.json` beyond their deny and ask rules, and its hooks,
agents, skills and MCP servers only in a folder that holds a trust grant.
Without one the run goes ahead without them, finishes as usual and says
nothing about the instruction files; stderr names only the project MCP servers
and hooks it left out. A fresh config home (an empty `MERCURY_CONFIG_DIR`, as
in CI or a benchmark) holds no grant, and no flag or command records one.
Start `mercury` in the folder once and accept the trust card, or add the grant
to `.mercury.json` in the config home before the run:

```json
{ "projects": { "/home/me/repo": { "hasTrustDialogAccepted": true } } }
```

The key is the folder's absolute path as `pwd -P` prints it: symlinks
resolved, no trailing slash, and on Windows with forward slashes
(`C:/Users/me/repo`). A grant on a folder covers every folder under it. When
the config home holds a `.config.json`, Mercury reads that file instead.
`--lean` leaves project instructions out even with a grant, and `--brief-add`
hands a run instructions without one. [TRUST.md](TRUST.md#non-interactive-sessions)
lists what the grant opens.

## Interactive sessions: `mercury runner`

`mercury runner` serves a multi-turn session over `stdin` and `stdout` using
newline-delimited JSON-RPC 2.0 messages (`protocol: 1`). Every request `id` is
a positive integer (`1`, `2`, `3`, and so on); a request with any other `id`
is answered `-32600` with `id: null`. A runner your script or the SDK drives
is a headless session: an ask the host leaves unanswered expires on its
clock, and a turn that ends on a question nobody answers ends `blocked`. The
sessions the Mercury screen hosts through the same door are oculus
([SESSIONS.md](SESSIONS.md), Oculus); the door and its frames are the same
for both.

The host sends `initialize` first and waits for the answer before sending work:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocol":1,"host":{"name":"my-host","version":"1.0.0"},"capabilities":{"holds_asks":true,"elicitation":false,"partial_rows":false}}}
```

- **Initialise:** The host's name and version travel under `host`;
  `capabilities` declares `holds_asks`, `elicitation` and `partial_rows`. Wait
  for the `initialize` result (`{"protocol":1,"runner":{"version":"...","pid":123},"session_id":"..."}`)
  before sending other requests. A request sent before `initialize` answers
  `-32002`. `initialize` also accepts an optional `schema` (a JSON Schema object
  used for any turn that does not specify its own `schema`); an invalid schema
  returns `-32602` (`path: ["schema"]`), after which `initialize` can be sent
  again. A notification sent before `initialize` is answered
  (`credentials/changed`) is kept until an `initialize` is answered with a
  result. The notifications that waited and the requests that waited with
  them are then taken in the order they arrived; a request of a scope, one
  the runner takes one at a time (`session/claim`, `session/set_mode`,
  `queue/add` and their like), is taken after those, in its scope's turn.
- **File checkpoints:** A hosted runner does not capture per-turn file
  checkpoints by default, so `session/rewind` with `mode: "code"` returns
  `capture-off`. Pass `"file_checkpoints": true` in `initialize` to enable
  them: each turn then records the pre-edit bytes of every file its tools
  modify, `session/rewind` can restore those files, and crewmates run
  normally. Both the `initialize` result and `session/facts` include
  `file_checkpoints` with `capture` (`true` or `false`) and `source`:
  `initialize` (enabled by `initialize`), `headless` (the default when not
  requested), `setting` (disabled by `fileCheckpointingEnabled: false`, which
  overrides all modes), `seat` (the interactive screen's session runner) or
  `interactive`. `session/facts` also includes `restorable`, the list of prompt
  IDs with saved checkpoints.
- **Send a prompt and read rows:** Call `queue/add` with a `prompt`, `shell` or
  `note` input row; the runner answers `{"accepted":true}` (or
  `{"accepted":false,"reason":"duplicate"}` when `id` was already processed, so
  give each row an `id` and a resend is harmless). `queue/withdraw` recalls an
  unconsumed queued row by `id`. Session rows arrive from the runner as `row`
  notifications (`{"jsonrpc":"2.0","method":"row","params":<Row>}`).
  `session/facts` reads the current session state. `session/set_mode` changes
  the permission mode at once, during a turn included, and answers
  `{"mode":"..."}`. `session/set_model`, `session/set_effort` and
  `session/set_spawn_switch` answer `at: "now"` when no turn is running; while
  a turn runs they answer `at: "turn_end"` and a `session/applied` notification
  (`request_id`, `verb`) follows when the turn ends.
- **Tell a reply from a request:** The runner numbers its own requests to the
  host (`permission/request`) from `1` as well, so a message with `id: 1` is
  either the reply to your `initialize` or the runner's first ask. A reply
  carries `result` or `error` and no `method`; a request carries `method`.
- **Answer a permission ask:** When a tool call needs approval, the runner
  sends a `permission/request` request to the host with `kind: "tool"`
  (`tool_use_id`, `tool_name`, `input`, optional `title`, `display_name`,
  `description`, `suggestions`, `cwd`, `reason`, `agent_id`, `mode`,
  `request_id`, `virtual`); that is the one kind of ask. `request_id` is the
  ask's own id, a UUID that the session's rows for the ask carry, sent for an
  ask about a recorded call of the main thread or a crewmate; `virtual: true`
  marks an ask about a call the session records nowhere, such as a tool an
  Eval cell calls or a project check. Reply with the request's `id` and
  `{"outcome":"allow"}` (with optional modified `input` and `rules`) or
  `{"outcome":"deny"}` (with optional `message` and `stop`). Either answer may
  carry `by`, who answered: `phone:<device>` for a paired phone, `timeout`
  when nobody answered in time, `nobody` when the ask was withdrawn
  unanswered; any other value, or none, is an answer at the terminal. Only a
  named ask has a leaving row, which records `timeout` as `expired` and
  `nobody` as `withdrawn`. When the runner withdraws a pending ask, the
  `request_id` in `$/cancel_request` is the numeric `id` of the runner's
  request, not the ask's UUID. `holds_asks` gives the host ownership of the
  ask's clock. An MCP question uses `elicitation/request` only when the host
  declares `elicitation`; otherwise it is answered `cancel`.
- **Interrupt and leave:** Send `turn/interrupt` (`{"hard":true}` also stops
  running background shells) to abort an active turn; the runner answers
  `{"interrupted":true}` and flushes an `outcome` row with
  `status: "interrupted"`. Wait for the turn to end, then send `session/leave`
  (`{}`). The runner answers `{"ledger":"closed","note":"none"}` if it closed
  the session's lineage entry, or `{"ledger":"absent","note":"none"}` if it
  did not. Close `stdin` to exit. Neither step asks the model for a note or
  sends a `close` row.
  The `note` field lets hosts on version 0.3.0 of the TypeScript or Python
  SDK use `leave()` unchanged.
- **Leave a note:** Before `session/leave`, send `/handoff` as a `prompt` with
  `queue/add` and wait for its `outcome`. The `answer` holds the note's text
  or says why no note was kept. Unlike `/handoff` in the terminal, this does
  not clear the chat. If you send more work, the next session does not start
  from that note ([MNEME.md](MNEME.md#the-journal)).
- **Errors:** Unknown methods answer `-32601`, invalid parameters `-32602`, an
  `id` that is not a positive integer `-32600`, a request before initialization
  `-32002`, cancelled requests `-32800`, and rule refusals `-32010` with a
  sentence in `error.message` and a reason in
  `error.data.kind` (`protocol`, `claim`, `model`, `effort`, `mode`,
  `spawn-switch`, `kit`, `rewind`, `pause-gate`, `quiesce`, `queue`, `agent`,
  `no-shell`, `nothing-to-resume`, `already-initialized`, `capability`,
  `trust` or `project`). A fault of the runner's own, or of the daemon it
  asked, answers `-32603` with a sentence in `error.message`. A malformed JSON
  line answers `-32700`; three consecutive malformed lines end the runner.

### TypeScript (Node 26, zero dependencies)

```ts
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const proc = spawn('mercury', ['runner'], { stdio: ['pipe', 'pipe', 'inherit'] })
const send = (msg: Record<string, unknown>) => proc.stdin.write(`${JSON.stringify(msg)}\n`)
send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocol: 1, host: { name: 'example-host', version: '1.0.0' }, capabilities: { holds_asks: true, elicitation: false, partial_rows: false } },
})
for await (const line of createInterface({ input: proc.stdout })) {
  const msg = JSON.parse(line)
  const reply = msg.method === undefined
  if (reply && msg.id === 1) send({ jsonrpc: '2.0', id: 2, method: 'queue/add', params: { type: 'prompt', id: 'note-1', content: 'Write note.txt and confirm.' } })
  if (msg.method === 'permission/request') send({ jsonrpc: '2.0', id: msg.id, result: { outcome: 'allow' } })
  if (msg.method === 'row' && msg.params.type === 'outcome') {
    console.log(msg.params.answer)
    send({ jsonrpc: '2.0', id: 3, method: 'session/leave', params: {} })
  }
  if (reply && msg.id === 3) proc.stdin.end()
}
```

### Python (3.10+, standard library only)

```py
import json, subprocess

proc = subprocess.Popen(["mercury", "runner"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
def send(msg: dict) -> None:
    assert proc.stdin is not None
    proc.stdin.write(json.dumps(msg) + "\n")
    proc.stdin.flush()

send({
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {"protocol": 1, "host": {"name": "example-host", "version": "1.0.0"}, "capabilities": {"holds_asks": True, "elicitation": False, "partial_rows": False}},
})
assert proc.stdout is not None
for line in proc.stdout:
    msg = json.loads(line)
    reply = "method" not in msg
    if reply and msg.get("id") == 1:
        send({"jsonrpc": "2.0", "id": 2, "method": "queue/add", "params": {"type": "prompt", "id": "note-1", "content": "Write note.txt and confirm."}})
    if msg.get("method") == "permission/request":
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {"outcome": "allow"}})
    if msg.get("method") == "row" and msg["params"].get("type") == "outcome":
        print(msg["params"].get("answer", ""))
        send({"jsonrpc": "2.0", "id": 3, "method": "session/leave", "params": {}})
    if reply and msg.get("id") == 3 and proc.stdin is not None:
        proc.stdin.close()
raise SystemExit(proc.wait())
```

### The headless image

The `Dockerfile` at the repository root builds a Linux x64 image for CI and
servers. Its entry point is `mercury` and its default verb is `run`, so the
image runs one prompt against a mounted tree and exits with the run's code:

```sh
docker build -t mercury .
docker run --rm -e ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" -v "$PWD":/work mercury run "Summarise this repository." --format text
docker run --rm mercury --version
```

The image carries the bundle, its Node 26 runtime (on `PATH`), the vendored
search, shell, debugger, language and image tools, `git` and the certificate
store; no enter screen and no sign-in flow. It runs as the non-root user
`mercury` with its config home inside the container (`MERCURY_CONFIG_DIR`),
and `/work` is its working directory. Colour and mouse follow the product's
own terminal detection, and `--user 0` runs as root with the one sovereign
notice above.

Every container starts on an empty config home, so what a run keeps leaves
with its container, and no trust grant is there: a run in `/work` reads none
of the mounted tree's instruction files, project settings, hooks or skills
until `.mercury.json` in that config home grants `/work`
([Project instructions need a trust grant](#project-instructions-need-a-trust-grant)).

A provider key arrives as an environment variable, the same spellings the
product reads everywhere: `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`,
`OPENAI_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `XAI_API_KEY` (and
`XAI_MANAGEMENT_API_KEY` for its usage meter), `DEEPSEEK_API_KEY`,
`MOONSHOT_API_KEY`, `ZAI_API_KEY`, `OPENROUTER_API_KEY`, `HF_TOKEN`,
`MISTRAL_API_KEY` (and `MISTRAL_ADMIN_API_KEY` for its organisation meter),
`NOUS_API_KEY`, `OPENCODE_API_KEY`, `MINIMAX_API_KEY`,
`TOGETHER_API_KEY` or `TOGETHER_AI_API_KEY`, `COHERE_API_KEY` or `CO_API_KEY`,
`GROQ_API_KEY`, `MELIOUS_API_KEY`, `ORCAROUTER_API_KEY`, `CEREBRAS_API_KEY`,
`FIREWORKS_API_KEY`, `DASHSCOPE_API_KEY`, `WINDSURF_API_KEY`,
`AWS_BEARER_TOKEN_BEDROCK` (with `MERCURY_BEDROCK_REGION` or `AWS_REGION`
naming the Region the key works in),
`MODEL_API_KEY` or `META_API_KEY`, `MERCURY_COMPAT_API_KEY` for a custom
OpenAI-compatible endpoint and `MERCURY_LOCAL_API_KEY` for a local server;
each built-in key host's variables are in its row of
[the key-host table](ENGINES.md#built-in-key-hosts). With no key the run
refuses in one line and exits 1. `docker run -i … mercury run -` reads the
prompt from stdin.

### Other commands

Available commands include:

- **`mercury health`**: diagnostic report, also called the
  health certificate. `--json` returns the full report, `--deep` runs the deep
  inventory, and `--fix` runs guided fixes.
- **`mercury auth login [<family>]|list|status [<family>]|logout [<family>]|mint`**:
  sign in (`login [<family>]`), list provider families (`list`), check whether
  an account is signed in (`status [<family>]`), sign out (`logout [<family>]`),
  or mint a long-lived Anthropic token (`mint`). `login <family> --device` signs
  in by a device code where the family has one: `openai` (a ChatGPT
  subscription), `huggingface`, `moonshot`, `xai`, `meta`, `nous` and
  `orcarouter`.
- **`mercury models [--json]`**: print the models the signed-in accounts reach
  (the same facts as `mercury://models`).
- **`mercury mcp`**: manage MCP servers with `add`, `import`, `list`, `get`,
  `remove`, `trust-reset` and `serve`.
- **`mercury extensions`**: install extensions and manage their sources.
  Actions: `list`, `sources`, `add`, `remove`, `refresh`, `install`, `trust`,
  `enable`, `disable`, `update`, `uninstall`, `fence`, `unfence`, `inspect`
  and `scaffold`.
- **`mercury roster`**: list the agent inventory.
- **`mercury usage`**: print the compact figures line the `/usage` screen
  shows; `--json` prints the whole reading: each signed-in provider's windows
  with used and reset, the figures and credits it stated, each with its source
  and age, and the session spend per model on the credential the provider is
  on now, with `signIn`, `keys` or `otherKeys`, and `unrecorded` beside it when
  the session also spent there, read the way the screen reads it
  (each signed-in provider's reader sampled once, as on open).
- **`mercury daemon run|status|stop|restart`**: run, inspect, stop or restart
  the background daemon. Its session seats are `mercury runner` children; the
  daemon sends their prompts and hosts their permission asks.
- **`mercury sessions list`** (also a bare `mercury sessions`): list this
  project's saved sessions, newest first: the id, when it was last written,
  its size, `live` when the daemon hosts it now, and its title or first
  prompt; `--all` reads every project, `--limit <n>` bounds the list. The id
  is what `mercury --resume <id>` reopens and `sessions delete` removes.
- **`mercury sessions delete <id>`**: delete one saved session (its
  transcript and the records kept beside it (receipts, resume snapshot)
  after a question; `--yes` skips the question for scripts. A session the
  daemon hosts now is refused, and an unknown id is refused with a hint to the
  roster (`/sessions` inside Mercury). Saved sessions are otherwise never
  deleted on their own.
- **`mercury host [status|start|stop|restart|logs|uninstall|add|remove|recipes]`**:
  run a local or SSH computer as a model server for every session sharing the
  config home (`compat/box-<name>/<model>`), using a verified local weight bank
  or a confirmed download. See [LLM-HOST.md](LLM-HOST.md).
- **`mercury cloud [mode|ci|agent|profile|ls|logs|attach|down]`**: run a
  command, CI shards or a Mercury agent on a Linux machine you rent or own,
  and bring the result back. Turn it on with `mercury cloud mode ask` or
  in `/cloud`. See [CLOUD-RUNNERS.md](CLOUD-RUNNERS.md).
- **`mercury trust`**: show what changed in this project's settings since you
  approved them, and approve it; `--yes` approves without asking, for a
  terminal with no one at it. It refuses when a Mercury session started it.
  See [TRUST.md](TRUST.md#what-a-trusted-folder-runs-after-a-change).
- **`mercury lsp list`** and **`mercury lsp install <server>`**: the
  language-server catalogue, each server installed (with its binary) or
  absent (with its install remedy); `install` shows a server's remedy, asks,
  runs exactly it (`--yes` skips the question for scripts) and reports where
  the binary landed. An unknown server is refused with the roster. Mercury
  never installs a language server on its own; opening a file only starts a
  server that is already installed.
- **`mercury acp`**: serve an editor over the Agent Client Protocol, with a
  runner child for each session. Signing in from the editor: with nothing
  signed in, the editor lists *Sign in from a terminal* (Mercury's sign-in
  screen opens in a terminal; pick a provider and finish there) and *Claude
  subscription* (the sign-in page opens in your browser); editors that show
  links also list the device-code sign-ins (Kimi, Hugging Face, xAI, Meta,
  Nous Portal, OrcaRouter) with the code to enter. `mercury acp --login` is
  that terminal screen on its own. `mercury bridge install` installs the
  VS Code extension; `mercury bridge status` checks it;
  `mercury bridge uninstall` removes it.
- **`mercury godot run|check|capture|frames|profile|tour|jobs|cancel|result`**:
  manage engine jobs for the Godot project in the current directory. Mercury
  runs suites on its own headless workers from a frozen project copy. The
  service includes a compilation gate, captures, frame statistics, settled
  profiles, job queue access, cancellation and results by ID. See
  [VULCAN-GODOT-TOOLS.md](VULCAN-GODOT-TOOLS.md).
- **`mercury image <image>`**: display an image in the terminal.
- **`mercury install`** and **`mercury update`** (alias `upgrade`): install or
  update release archives; with `--json` the document is on stdout whatever
  the verdict, and the exit code says whether it failed. See [INSTALL.md](INSTALL.md).
- **`mercury version`** and **`mercury help [command]`**: print the version
  line or a help page, the same as `--version` and `--help`; neither starts a
  session.
