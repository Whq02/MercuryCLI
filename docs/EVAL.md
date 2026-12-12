# The Eval tool: one code cell at a time in a retained runtime

The `Eval` tool runs one Python (`python3`) or JavaScript (Node ES module) code
cell per call in a retained runtime per agent and working directory.

Variables, imports, functions and classes defined in
one cell are there for the next; `reset: true` recreates that language's
runtime alone. It is the tool the model reaches for when work is stateful,
iterative or data-shaped; plain shell commands stay on the Bash tool.
For several steps, make several Eval calls; calls in one message run in
order, each with its own result. When an `Eval` call asks for permission (or
renders in verbose mode), the approval card displays the full code cell it will
run beneath the language and title.

## What persists, and what a failed cell says

- **JavaScript.** Top-level `import` statements and top-level `const`,
  `let`, `var`, `class` and `function` declarations persist across cells
  through a source transform. Quoted strings and template literals in an
  initializer may contain text with commas and equals signs. A declaration
  written directly after a block's closing brace on the same line
  (`for (…) {…} var total = 0`) persists like any other; declarations inside
  a block or a function do not. Leading and trailing comments preserve
  declaration boundaries; regex literals in initializers may contain commas,
  quotes and braces. The transform is lexical: when its
  output would break a valid cell, the cell runs unchanged without promising
  to retain its bindings. One declaration per statement reads best.
- **Python.** The namespace keeps every assignment a cell made before it
  ended, error or not.
- **A cell that throws** keeps what it bound before the throw. Its result
  carries a `[note]` line naming the bindings that survived and the ones
  that never landed: a declaration whose initializer threw, `var`
  included, never landed and is not written to the runtime.
- **An idle kernel is reaped** after fifteen minutes. The next cell in that
  language starts a fresh runtime and its result says so; re-run the setup
  cell first.
- **A new kernel says it is new.** When a cell starts a kernel in a session
  that has already run cells in that language, as the first cell after a
  resume does, its result carries a `[note]` line saying that earlier cells'
  variables are gone; re-run the setup cell first.
- **A cancelled cell.** A timeout or a stop from you interrupts the
  kernel; Python keeps its state, the JavaScript kernel is recreated, and
  the result says which and is marked as an error.

## The JavaScript kernel's environment

The JavaScript kernel is a child Node process running an ES module, on the
Node that runs Mercury itself. The result of a cell that trips over the
difference names the fact and the fix:

- `require()` resolves from the working directory. Local modules are
  re-read before each cell; entries under `node_modules` stay cached.
  `module`, `exports`, `__dirname` and `__filename` are not defined.
  `import { readFileSync } from 'node:fs'` at the top level persists across
  cells, and `const fs = await import('node:fs')` works anywhere.
  `process.cwd()` is the working directory.
- The global `crypto` is the Web Crypto API (`crypto.subtle`,
  `crypto.randomUUID()`, `crypto.getRandomValues()`). Node's `createHash`,
  `createHmac`, `randomBytes` and the rest are in the `node:crypto` module:
  `import { createHash } from 'node:crypto'`, or
  `const { createHash } = await import('node:crypto')`.
- Node's own globals are there: `process`, `Buffer`, `fetch`, `URL`, the
  timers. `import.meta` is unavailable in a cell. Top-level `await` works.
- A relative import is re-read on every cell, so an edited local module
  loads fresh; a package keeps its identity.

## The Python kernel

Python cells run on `python3`: the interpreter named by
`MERCURY_EVAL_PYTHON`, else the active virtualenv, else `.venv` under the
working directory, else the `python3` on the path (on Windows, `python3`,
then `python`, then the `py` launcher). The last expression's value is the
cell result, as in a notebook, and figures are captured after each cell.

## Inside a cell

Both kernels carry the same helpers: `tool.<Name>(…)` calls any session
tool under the session's permission mode (a call raises into the cell only
when the tool refused to run, such as an unknown tool, the kill switch, a
permission denial, or a command safety rule; `tool.attempt` returns that error as a value instead).
A call made twice returns its whole result twice: the pointer Mercury gives
a model that repeats a call is never handed to a program. The loop guard
counts the calls the model sends, the `Eval` call among them, and not the
calls a cell makes, so a cell may retry or poll; see
[DURABILITY.md](DURABILITY.md).
`tool.Read` returns the file every time, whatever the cell or the session
read before; the note that a file is unchanged since it was last read is for
the model alone. A file only a cell has read is still unread for the model:
its own first `Read` of it returns the file.
A Bash command that ran comes back as a value whatever it exited:
`{code, stdout, stderr}`, where `code` is the exit code, `stdout` is the
command's interleaved capture (the same text the Bash tool returns),
and `stderr` is always empty because the Bash tool keeps one stream; a
non-zero exit never stops the cell, the cell's own code decides what it
means. `agent(…)` runs
one crewmate, `parallel(…)` and `pipeline(…)` fan work out, `completion(…)`
makes a tool-free model call, `display(…)` and its markdown, JSON and image
forms put rich output beside stdout, and `read_file` / `write_file` are the
Read and Write tools. Provider credentials other than
`AWS_BEARER_TOKEN_BEDROCK`, a variable other AWS tools read, never reach a
kernel's environment, and what a cell prints is not redacted; a cell that
needs a secret receives it through an approved tool call.

`tool.Inspect({ref})` in JavaScript or `tool.Inspect(ref=ref)` in Python
reads a `mercury://` reference through the normal tool permission path.
With samples enabled, `sample({name, title?, doc, ask?})` keeps a versioned
page you asked to see: `doc` is `{ subtitle?, meta?, verdict?, parts: [...] }`,
a list of typed blocks (verdict, section, cards, table, diff, terminal,
figure, checklist, question) that Mercury renders into the page; raw `html`
from a cell is refused. JavaScript awaits it; Python also accepts keyword
arguments. The result lists the title, version and local URL, plus `ask` when
supplied. The model calls `sample()` only when you ask to see a page; see
[Samples](SAMPLES.md).

## Code mode

Code mode is a way of working chosen for a whole session. In it the model
writes work that takes many tool calls as one cell: the cell makes the
calls, in parallel where they are independent and chained where one needs
another's result, and prints only the answer. It is for work of many calls:
a search across a tree, the same edit in many files, a result of which only
a part is wanted. It is not for a single act: one small read or one edit is
still a direct call. Every tool stays available, and a call a cell makes
obeys the session's permission mode exactly as a direct call does.

It runs in Flow or Sovereign mode, where a cell and the calls it makes
need no card, and it is chosen at the start of a session:

- **`/codemode`** (or `/code-mode`), typed before the session's first
  request, turns it on, and typed again turns it off; `/codemode on` and
  `/codemode off` say which. One line answers with the state. In any other
  mode it turns nothing on and says so: change the mode (shift+tab), then
  type it again. After the first request the command changes nothing and
  says that code mode is chosen at the start of a session and whether this
  session has it.
- **`mercury --code-mode`** and **`mercury run --code-mode`** start a new
  session in it when the session starts in Flow or Sovereign mode
  (`--mode flow` or `--sovereign`, or a saved `guardrails.mode`). In any
  other mode `mercury --code-mode` opens no window and says in one line
  what it needs, and a run starts without code mode and says so in one
  line. A resumed session keeps what it was started with; a run that gives
  the flag to a session started without it says in one line that the flag
  changed nothing.
- **The SDKs** take `codeMode` (TypeScript) and `code_mode` (Python) among
  their run options, beside a `mode` of `flow` or `sovereign`.

The choice holds for the life of the session, across a resume, a
compaction and a change of model. `/clear`, `/new` and `/reset` start a new
session in the mode of the one it replaces: it begins as that one was
chosen and, having made no request yet, takes `/codemode` again. A session
in code mode that is moved to another mode keeps code mode, and its cells
and their calls then ask as that mode asks; the session `/clear` starts
from it there begins without code mode. A crewmate that is offered `Eval`
and is launched from a session in code mode works in code mode too.

## What a cell did

Each call a cell makes is kept with the cell's result in the session's
record: the tool, what it was aimed at, how it ended and how long it took.

- **The model** is sent the list when a cell fails, is cut, or a call in it
  failed: a `[note] nested calls (…)` line names each call with its target
  and how it ended, counts the reads made by `read_file`, and says which
  call was running when a cell was cut. Its count is the count
  `[Bridge tools: …]` gives, plus any `completion()` and `sample()` the
  line names. When a kernel leaves in the middle of a cell, the cell is run
  once more on a new kernel, and the line then says what each run did, under
  `first attempt` and `run once more`, whether or not the second run ends
  well: a call the first run made is not undone. A cell that ends well on
  its first run sends its own print and the count of its calls.
- **In the window** the `Eval` row stays as it is. Opened with the key that
  opens any folded row (`ctrl+o`), it lists the calls, one line each.
- **On the `rows` stream and in the SDKs** each call is a `tool_call` row, a
  `tool_start` row and a `tool_result` row under the `Eval` call, between
  that call's own `tool_call` and `tool_result` rows. `parent_call_id`
  names the call a row happened under: a crewmate's launch, or the Eval
  call whose cell made the call. `input` is whole; a long `output` carries
  its first and last text around a mark that says how much was left out.

## Results and budgets

The last expression's value appears after `⇒` in either language. In
JavaScript, a final expression beginning with `(` or `[` is captured when
it is the only statement or the preceding statement ends with `;`; a line
that continues the previous statement is left alone.

`timeoutSeconds` defaults to 30, is clamped to 600 with a note in the result,
and accepts 0 to disable the runtime budget. Tool, agent and completion
waits do not consume that budget; permission waits also pause the
30-minute wall ceiling. A budget stop or cancellation is an error result.
Output is bounded with a path to the full stream when it spills. A text,
markdown or JSON display shows its first 10,000 characters and marks any cut.

## Switches

`MERCURY_EVAL=0` removes the tool; `MERCURY_EVAL_JS=0` and
`MERCURY_EVAL_PY=0` remove one language each, and the tool's schema then
advertises only the languages that would run.
