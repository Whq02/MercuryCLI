# Mercury CLI SDK

`mercury-cli-sdk` is a zero-runtime-dependency Python client for [Mercury CLI](https://mercury-cli.ai). It starts the installed `mercury` as a child process: `run()` and `run_sync()` drive one headless run, `connect()` and `connect_sync()` host a session and answer its permission asks, and `mercury_cli_sdk.testing` replays recorded rows without a CLI or a model. The package is Apache-2.0 and versioned separately from the CLI.

## Contents

- [Before you start](#before-you-start)
- [Install](#install)
- [Quickstart](#quickstart)
- [Bound retries and show progress](#bound-retries-and-show-progress)
- [Model selection](#model-selection)
- [Host a session](#host-a-session)
- [Inline tools and agents](#inline-tools-and-agents)
- [Prompt input](#prompt-input)
- [Structured output](#structured-output)
- [Launch options](#launch-options)
- [How the SDK finds Mercury](#how-the-sdk-finds-mercury)
- [Works with Mercury](#works-with-mercury)
- [Test without a model](#test-without-a-model)
- [Inspect rows and schemas](#inspect-rows-and-schemas)
- [Errors](#errors)
- [If it does not work](#if-it-does-not-work)
- [Signals and cleanup](#signals-and-cleanup)
- [Rows](#rows)
- [Moving from 0.2](#moving-from-02)
- [Licence](#licence)

## Before you start

- **Python 3.11 or later.** The package is typed (`py.typed`) and has no dependencies.
- **On Linux, the `libatomic` library**: the package `libatomic1` on Debian and Ubuntu (`apt-get install libatomic1`), `libatomic` on Fedora and RHEL.
- **Mercury CLI, installed and signed in.** The SDK finds your install and uses its configuration and credentials.

```sh
curl -fsSL https://mercury-cli.ai/install | sh
mercury auth login
mercury --version
```

On Windows, install with `irm https://mercury-cli.ai/install.ps1 | iex` in PowerShell 7; [Install and update](https://mercury-cli.ai/docs/install-and-update/) lists every other way. `mercury auth login [family]` signs in to a provider ([Providers and sign-in](https://mercury-cli.ai/docs/providers-and-sign-in/) names them), `mercury auth status` shows the sign-in, and `mercury models` prints the model ids your accounts reach.

## Install

```sh
python -m pip install mercury-cli-sdk
```

On Windows run that as `py -3 -m pip install mercury-cli-sdk` (or with the full path of `python.exe`): the `python3` name there is often the Store stub, which answers with exit code 9009. If `python -m venv` fails because `ensurepip` is missing, install `python3-venv` (Debian and Ubuntu: `apt install python3-venv`), or create the environment with `--without-pip` and install into it from an interpreter that has pip: `python -m pip --python .venv/bin/python install mercury-cli-sdk`.

## Quickstart

Save this as `quickstart.py`:

```python
from mercury_cli_sdk import outcome_error_text, run_sync

outcome = run_sync('Explain the README').outcome
if outcome['status'] == 'completed':
    print(outcome.get('answer'))
else:
    print(outcome['status'], outcome_error_text(outcome))
```

Run it in a folder you trust:

```sh
python quickstart.py
```

When the turn does not complete, the line is its status and the reason. A `failed` status whose `outcome['error']['class']` is `auth` means no provider is signed in: `mercury auth login` signs one in.

For asynchronous programs and streaming, use `run`.

```python
import asyncio
from mercury_cli_sdk import outcome_error_text, run

async def main() -> None:
    task = await run('Explain the README', partial=True)
    async for row in task:
        if row['type'] == 'text_delta':
            print(row['text'], end='', flush=True)
    result = await task.outcome
    print()
    if result['status'] != 'completed':
        print(result['status'], outcome_error_text(result))
asyncio.run(main())
```

`run()` returns an async row iterator with listeners. Its `session`, `outcome` and `exit` are awaitable; `rows` retains received rows. Leaving `async for` does not stop the run: call `interrupt()` or `close()`. Whole blocks arrive as `text`; `partial=True` also streams `text_delta`. `outcome` settles after the process exits and owned tool servers close. `run_sync` returns `RunResult(outcome, rows, exit)`. `connect_sync` returns a typed `SyncSession` with the same control methods and blocking row iteration. Use it as a context manager; host callbacks run on its background loop and must not call the synchronous wrapper recursively.

A listener may be `async def`, or return any other awaitable. What it returns is run, and one that fails ends the run or session with `MercuryError('a listener for <type> raised …')`, as a raise does. The package does not wait for it: a `prompt` whose outcome has already arrived returns, and the session fails after it. A `stderr`, `end` or `error` listener, `on_stderr`, and a listener that fails after its run or session has ended are logged as an error on the `mercury_cli_sdk` logger. A synchronous session runs an async listener on the package's own thread, not the caller's. `close()` and leaving `async with` wait up to five seconds for async listeners still running, then cancel them; a listener that is cancelled before it finished, there or when the event loop ends, is logged. A task or future a listener returns is yours: the package does not watch it.

## Bound retries and show progress

```python
import asyncio
from mercury_cli_sdk import run

async def main() -> None:
    task = await run('Explain the README', max_time='2s')
    async for row in task:
        if row['type'] == 'wait' and row['state'] == 'retry':
            print('Retry', row.get('attempt'), 'in', row.get('delay_ms'), 'ms')
    result = await task.outcome
    print(result['status'])
asyncio.run(main())
```

Without a time bound or cancellation, persistent rate limits keep the run waiting through the CLI's retries; no outcome is available while those retries continue.

## Model selection

`model` uses the CLI's model ids and credentials. For a named OpenAI-compatible endpoint, pass `compat/<endpoint>/<model>` to `run`, `run_sync` or `connect`, for example `run_sync('Explain the README', model='compat/my-server/model-id')`. Replace the example with an id that `mercury models` prints (the rows `/model` and `mercury://models` show); `/llmhost` registers a server as a named compat endpoint. The same route works in `define_agent({'description': 'Reader', 'prompt': 'Read the project', 'model': 'compat/my-server/model-id'})` and `await session.set_model('compat/my-server/model-id')`.

With Mercury 1.0.0-beta.42 or newer, `compat`, `local` and `huggingface` also select through the CLI's resolver for that family. An unavailable class or an unknown named compat endpoint/model is refused, not replaced by another provider. A resumed session retains its recorded model unless you explicitly supply another; an unavailable recorded model refuses the resume. Tool results, streamed rows and structured output use the same SDK interfaces on compat and Anthropic models. Reasoning and usage rows report what the engine supplies; model capabilities remain the engine's.

## Host a session

```python
import asyncio
from mercury_cli_sdk import connect

async def main() -> None:
    async with await connect(on_permission_request=lambda ask, context: {'outcome': 'deny', 'message': 'Read-only host'}) as session:
        print((await session.prompt('Inspect the tests'))['status'])
        print((await session.prompt('Explain the result')).get('answer'))
        print((await session.facts())['usage']['total_cost_usd'])
asyncio.run(main())
```

`connect(partial=True)` streams `text_delta` rows on a session too. Every outcome carries `cost_usd`, `usage` and `models` for its turn; `(await session.facts())['usage']` is the session's total.

### Queue, steer and withdraw

`prompt` awaits its own correlated turn. Only one prompt wait may be active; `steer(content, id=..., schema=...)` queues priority `now` and `follow_up(content, id=..., schema=...)` queues `later`; both keyword options are optional. `send_prompt`, `send_shell` and `send_note` expose ids and all priorities; `withdraw(id)` removes queued input, and a `prompt` waiting on it raises `MercuryError('prompt: withdrawn')`.

### Cancel a wait or end a turn

Cancelling the awaiting task cancels the wait, not the turn; `interrupt()` ends the turn. `connect(timeout=seconds)` bounds a boot that never answers; cancelling the awaiting task ends the child too.

### Limits on a session

On `connect`, `max_time` is the lifetime of the session from its start, the time between prompts included; once it has passed, every turn ends `time_limit`. To bound one turn use `prompt(content, timeout=seconds, interrupt_on_cancel=True)`. `budget_usd` on `connect` is the session's total, and `max_turns` is per prompt.

A session keeps every row it receives in `rows` unless `max_rows` is set; with it the oldest rows are dropped and the `session` row is kept. A host that runs for long sets `max_rows` or calls `clear_rows()`.

### A prompt sent while a turn is running

A prompt sent while a turn is still running (after a timed-out or cancelled wait, for instance) is the CLI's to place:

- With no tool round left it waits and runs as the next turn, which `prompt` resolves with.
- At a tool-round boundary the CLI folds it into the running turn and marks its reply `in_reply_to` that prompt, and `prompt` resolves with that turn's outcome instead (a per-turn `schema` on a folded prompt is not applied).

When that turn ends without any reply and the CLI's `facts` list the prompt neither queued nor in a turn, `prompt` raises within five seconds `MercuryError('prompt: turn N ended STATUS and the runner holds this prompt neither queued nor in a turn; …')` rather than waiting forever; `interrupt()` the running turn, or await its outcome row, before prompting again when you need a turn of its own.

### Requests and notifications

Typed `request(method, params, timeout=seconds)` and `notify` cover protocol 1, including pause, quiesce, leave, MCP and schedules. `timeout=None` disables its timer.

### Host callbacks

`on_permission_request` and `on_elicitation` receive `RequestContext` with `id` and a `cancelled` event; absent handlers deny and decline respectively. `on_read_text_file` and `on_write_text_file` route native file tools to host buffers and infer their capabilities. The equivalent `handlers` entries work too. Supplying all five `terminal/*` handlers infers terminal support; partial terminal sets do not. Explicit `capabilities` override inference. What a handler hands back of what it was asked is read as it was received: returning an ask's `suggestions` as `rules` works with a suggestion or destination this package does not list.

An answer of a handler that is not what the method takes is not sent: the runner is told that the request failed, with the method and the place, and the session emits `warning` with a `MercuryWireError` whose `sent` is true and whose message holds the value found. A request of the runner that the package cannot read or does not know never reaches a handler, and the session emits `warning` for it too. The session goes on after a `warning`; with no `warning` listener it is a warning on the `mercury_cli_sdk` logger. `error` on a session is its end: a session that has ended rejects its calls and settles `exit`.

What a handler raises, or an answer that cannot be written as JSON, fails that request with the error's message; for a permission ask or a file read, Mercury gives that message to the model as the reason. The session goes on, with no `warning`. To refuse a permission ask in words you choose, return `deny_permission(message)`: the model reads the message.

### A question from the model

When the model asks a question, the ask arrives on `on_permission_request` with `tool_name: 'AskUserQuestion'` and the questions in `input.questions` (each with `question`, `header`, `options[].label` and `multiSelect`). Answer by allowing it with `input.answers`, a map from each question's text to the chosen label; the model then reads that its questions were answered. `on_elicitation` is a different thing: a form or an address an MCP server asks for.

```python
import asyncio
from typing import Any
from mercury_cli_sdk import PermissionRequestParams, PermissionRequestResult, RequestContext, allow_permission, connect, deny_permission

def answer(ask: PermissionRequestParams, context: RequestContext) -> PermissionRequestResult:
    if ask['tool_name'] != 'AskUserQuestion': return deny_permission('Read-only host')
    questions: list[dict[str, Any]] = ask['input']['questions']
    answers = {question['question']: question['options'][0]['label'] for question in questions}
    return allow_permission(input={**ask['input'], 'answers': answers})

async def main() -> None:
    async with await connect(on_permission_request=answer) as session:
        print((await session.prompt('Set up the database')).get('answer'))
asyncio.run(main())
```

### File checkpoints

`connect` asks the CLI to capture file checkpoints (`file_checkpoints: true` on `initialize`); `checkpoints=False` opts out. The CLI answers with what it does: `session.file_checkpoints` (the `initialize` answer) and `(await session.facts())['file_checkpoints']` carry `capture` and `source`, where `initialize` means the request is honoured, `setting` that the CLI's file-checkpoint setting turned it off, `headless` that nothing asked, and `seat` or `interactive` name the CLI's own sessions; `facts` adds `restorable`, the user-message ids a rewind can return to. `run` has no `initialize` and captures nothing.

File checkpoints over `initialize` need a Mercury at or above their floor ([Works with Mercury](#works-with-mercury)): an older runner answers no `file_checkpoints`, so `session.file_checkpoints` is `None`, `session.supports['file_checkpoints']` is False and `facts()['file_checkpoints']` reads `capture: False` with no `source`.

### Rewind

After any accepted prompt input, including `send_prompt`, `steer` and `follow_up`, `last_prompt_id` is its user-message id. Pass it to `rewind(user_message_id, 'both', dry_run=True)`, then omit `dry_run` to restore. Modes are `code`, `conversation` and `both`; the typed receipt reports changed files and removed conversation rows.

### Warm workers

`prewarm(**options)` or `connect(warm=True)` returns an unclaimed runner. On `MercurySession` and `SyncSession`, `session.session_id` reflects `initialized['session_id']`: both are None until `claim(session_id=..., model=..., effort=..., mode=..., resume=...)` succeeds and updates them from the CLI's reply. Only `session_id` is required. Prompt input before a claim fails immediately with `MercuryError('session is unclaimed; call claim() before prompting')`. Warm workers reject boot-time identity flags; ordinary, resumed and continued sessions already have an identity. The unclaimed boot runs in the CLI's session-runner role, which withholds subagents and workflows unless the CLI setting `Crewmates while backgrounded` is on and refuses `Sleep` beyond 300 seconds.

For an unclaimed worker, `prewarm` and `claim` separate process startup from session identity.

```python
import asyncio
import uuid
from mercury_cli_sdk import prewarm, assert_completed

async def main() -> None:
    session = await prewarm(ephemeral=True, timeout=30)
    try:
        await session.claim(session_id=str(uuid.uuid4()))
        outcome = await session.prompt('Say hello', timeout=30)
        print(assert_completed(outcome).get('answer'))
    finally: await session.close()
asyncio.run(main())
```

### Session method reference

`facts`, `rewind`, `stop_agent` and `resume_agent` return generated result types. Model, effort, permission mode and kit changes use `set_model`, `set_effort`, `set_mode` and `set_kit`.

This example uses a fresh session. The absent agent, server and checkpoint ids demonstrate refusal receipts without changing existing resources; use ids from `facts()` in an application. `set_kit` takes the runner's kit object, and `request` also exposes `session/file_restore` and `schedule/roster` without a convenience wrapper. `SyncSession` exposes the same methods without `await`.

```python
import asyncio
from collections.abc import Awaitable
from mercury_cli_sdk import connect, MercuryError, StreamRow

async def main() -> None:
    async with await connect(ephemeral=True, timeout=30) as session:
        async def attempt(operation: Awaitable[object]) -> None:
            try: print(await operation)
            except MercuryError as error:
                if error.code is None: raise
                print(error.code, error)
        async def turn(send: Awaitable[object]) -> None:
            outcome: asyncio.Future[StreamRow] = asyncio.get_running_loop().create_future()
            def done(row: StreamRow) -> None:
                if 'parent_call_id' not in row and not outcome.done(): outcome.set_result(row)
            session.on('outcome', done)
            try:
                await send
                print((await asyncio.wait_for(outcome, 30)).get('answer'))
            finally: session.off('outcome', done)
        facts = await session.facts()
        await session.set_model(facts['model']['effective'])
        await session.set_effort(facts.get('effort_sent') or 'max')
        await session.set_mode(facts['permission_mode'])
        await session.set_spawn_switch('subagents', facts.get('spawn_switches', {}).get('subagents', {}).get('on', True))
        await attempt(session.set_kit(None))
        await session.pause_gate(False)
        await session.quiesce('prepare', 'sdk-example-pause-token')
        await session.quiesce('cancel', 'sdk-example-pause-token')
        await turn(session.send({'type': 'prompt', 'content': 'Say hello'}))
        await turn(session.send_prompt('Summarise that'))
        await turn(session.steer('Name one next step'))
        await turn(session.follow_up('Finish with a short summary'))
        await session.withdraw('not-queued')
        await session.send_shell('echo sdk')
        await attempt(session.send_note('absent-agent', 'Hello'))
        await session.interrupt()
        await attempt(session.background_shell())
        await session.send_now()
        await attempt(session.stop_agent('absent-agent'))
        await attempt(session.resume_agent('absent-agent'))
        await session.mcp_tools('absent-server')
        await session.mcp_action('absent-server', 'cancel-auth')
        await session.rewind('absent-prompt', 'code', dry_run=True)
        await session.request('session/file_restore', {'action': 'undo', 'user_message_id': 'absent-prompt', 'dry_run': True})
        await session.notify('credentials/changed', {})
        await session.notify_credentials_changed()
        session.clear_rows()
        await session.leave()
asyncio.run(main())
```

## Inline tools and agents

```python
import asyncio
from mercury_cli_sdk import define_tool, run

async def main() -> None:
    greeting = define_tool('greeting', 'Return a greeting', {}, lambda _: 'Hello')
    task = await run('Use greeting to say hello', tools=[greeting])
    result = await task.outcome
    print(result['status'], result.get('answer'))
asyncio.run(main())
```

- Both APIs own the authenticated loopback MCP server for `tools`, close it on exit or failed startup, and merge it with `mcp`.
- Tool names `mcp__sdk-tools__<name>` are added to `allowed_tools` and existing inline custom-agent `tools` allowlists without mutating your options.
- `auto_allow_tools=False` keeps serving but leaves permission grants to you; explicit denials still apply.
- An unanswered headless ask produces `blocked`.
- Every definition in `agent_defs` is read before anything starts: one that is not valid ends `run` and `connect` with a `MercuryError` that names the entry and the field (`agent_defs.reader.description: required`). A key written in another spelling of one the package knows is refused with the right one (`agent_defs.reader.disallowed_tools: the key is disallowedTools`); a key that resembles none, or one set aside with `_` or `-` at either end (`_model`), is passed on, and the rules in `tools` are Mercury's to read. `define_agent(definition)` makes the same check on one definition.
- `serve_tools(tools, name)` remains available for manually owned servers.
- Tool callbacks may accept a second `ToolContext` with a `cancelled` event for cooperative cancellation; keep the event loop running.
- When an inline tool raises, the model is sent the exception's class and `see the server log`, and the text goes to the host's log; a `MercuryError` the tool raises is sent whole. To choose the words the model reads, return `{'content': [{'type': 'text', 'text': 'The file is locked; try again.'}], 'isError': True}` (the exported `ToolResult`); a plain string is the text of a result that is not an error.
- `define_tool` accepts JSON Schema, a mapping such as `{'query': str, 'limit': int}`, or a TypedDict with NotRequired, Required and Annotated descriptions.

## Prompt input

A prompt accepts text, a sequence of `InputBlock` (a list or a tuple) or an `AsyncIterable[str | InputRow]`. Block and iterable prompts automatically use input rows and close stdin when complete. `text_block(text)` builds text; `image_block(data, media_type)` accepts base64 text, bytes or `pathlib.Path`.

For manual streaming use `input='rows'`, `send(row)` and `close_input()`. On the rows interface the CLI writes nothing, not even `session`, until the first input row arrives, so `session` resolves once the first prompt is sent, and an interrupt asked before that, by `cancel` or `interrupt()`, ends the process five seconds later when no row has been sent; `close_input()` on a run that sent no row ends it without an outcome. `outcome` is the final run outcome; listen to individual outcome rows for multi-turn input.

## Structured output

`structured_schema(json_schema, decode)` infers `TypedOutcome[T]` from the decoder when passed as `schema=` to `run`, `connect` or `session.prompt`; a `schema` also accepts a JSON Schema dictionary, JSON text or a schema file path.

### Where a schema applies

On `run` it is the `--schema` flag and shapes every turn; on `connect` it travels on `initialize` and as the `--schema` flag, so it shapes every turn of the session on every Mercury version; `prompt(content, schema=...)` sends that turn's schema on its prompt row and overrides the session's for that turn, so one session can ask for a different shape each turn, and a turn without one carries no `structured`.

### Per-turn schemas on an older Mercury

A per-turn schema needs a Mercury at or above its floor ([Works with Mercury](#works-with-mercury)): an older runner ignores the field, so the package refuses it before sending with ``MercuryError('per-turn schema needs Mercury 1.0.0-beta.41 or newer; this runner is 1.0.0-beta.40 — run `mercury update`')``, and `session.supports['per_turn_schema']` beside `session.runner_version` says so in advance (`FEATURE_FLOORS` lists each floor; the version is read from the `initialize` answer, and an answer that already carries `file_checkpoints` counts as the newer wire).

### What is refused before a turn

Where the runner honours the schema, Mercury holds the model to it and settles the turn with `structured`; a schema that is not a JSON Schema is refused before anything is sent — the package itself refuses an unknown `type`, non-object `properties` and the other keywords its reader indexes into (`schema_problem(schema)` returns the words), and the CLI refuses the rest with its own issue — so `run`, `prompt`, `steer`, `follow_up`, `send_prompt` or `connect` raises `MercurySchemaError` with the issue at path `schema` and `outcome` None, and no model turn is spent.

### What is checked after a turn

A completed `structured` is decoded by the descriptor and read once more by the package, so a replayed fixture is held to the same shape; a mismatch raises `MercurySchemaError` with exact `issues` and the raw `outcome`. That reading, which is `validate`'s, holds `type` (with `nullable`), `const`, `enum`, `properties`, `required`, `additionalProperties`, `propertyNames`, `items` (one schema, or a list read by position), `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `anyOf`, `oneOf` and a schema that is `true` or `false`, and says of a value what Mercury says for each of them; any other keyword (`allOf`, `not`, `pattern`, `minItems`, `$ref` and the rest) is held by Mercury alone, and the package takes a value as far as that keyword goes (a member of a `oneOf` that carries one is not counted among those that match). `type: integer` takes an `int`: a whole number of 1e21 or more, which Mercury writes with an exponent, arrives as a `float` and is not one. `validate_outcome` also validates recorded outcomes.

## Launch options

`run`, `run_sync`, `connect`, `connect_sync` and `prewarm` take their options as keywords, typed by `RunKwargs` and `ConnectKwargs`, so a type checker reports a wrong name or value. `options=RunOptions(...)` gives them as one object, and a keyword beside it replaces that field. `connect` and `connect_sync` take the same options except `prompt`, `stdin`, `input` and `cancel`, and the [options of a session](#options-of-a-session); `prewarm` is `connect` with `warm=True`. `argv_of(RunOptions(...))` returns the command line a set of options builds, without starting anything.

`send_prompt`, `send_shell`, `send_note` and `interrupt` take typed keywords too (`PromptRowOptions`, `ShellRowOptions`, `NoteRowOptions`), and `request` and `notify` take the methods the wire has.

### Options that set a flag

Each of these sets one flag of the `mercury` command line, and the words beside it are the CLI's own for that flag. On a session, `partial` is asked for on `initialize` and is no flag. `RUN_OPTIONS` is the command line as data: each entry that has a `field` is a row of this table.

| Option | Flag | What it does |
| --- | --- | --- |
| `debug` | `--debug` | Enable debug output (with an optional category filter) |
| `log_file` | `--log-file` | Write debug output to a file |
| `lean` | `--lean` | Minimal session: skips hooks, LSP, extensions, attribution, memory, background discovery, keychain reads and automatic project instructions. Supply context with --brief, --brief-add, --mcp and --allowed-tools; supply API-key settings with --config. |
| `input` | `--input` | Read JSON-line rows from stdin with run |
| `schema` | `--schema` | JSON schema for structured output |
| `partial` | `--partial` | Include partial rows while run streams |
| `sovereign` | `--sovereign` | Start in sovereign mode: no permission prompts at all (a deny rule still refuses) |
| `allow_sovereign` | `--allow-sovereign` | Let the session switch into running without permission prompts (sovereign mode) later; it does not start there |
| `reasoning_mode` | `--reasoning-mode` | Thinking mode |
| `max_turns` | `--max-turns` | Maximum turns for a run |
| `budget_usd` | `--budget` | The most a run may spend, in US dollars (2.50 is two dollars fifty); the turn ends when it is reached |
| `max_time` | `--max-time` | The longest a run may take, in seconds or with a unit (600, 10m, 1h); once it is reached the turn ends at its next step and the outcome says so |
| `allowed_tools` | `--allowed-tools` | Tools the model may use without asking, as rules: a tool name, or a tool with a pattern — Read, Bash(git \*), Edit(src/\*\*), mcp\_\_server\_\_tool |
| `toolset` | `--toolset` | Base tool set |
| `block_tools` | `--block-tools` | Tools the model may never use, in the same shape as --allowed-tools |
| `mcp` | `--mcp` | MCP server configs (JSON or file paths) |
| `only_mcp` | `--only-mcp` | Only use MCP servers from --mcp |
| `brief` | `--brief` | Set the standing instructions the model reads before the conversation (the session system brief) |
| `brief_file` | `--brief-file` | Read the session system brief from a file |
| `default_brief` | `--default-brief` | Return a continued session to the default brief, forgetting the brief it was given |
| `brief_add` | `--brief-add` | Append to the session system brief |
| `brief_add_file` | `--brief-add-file` | Append to the session system brief from a file |
| `mode` | `--mode` | Permission mode: default: asks before each action no rule already allows; dontAsk: never asks, what would have asked is refused; implement: file edits inside the project go ahead without asking; sovereign: no prompts at all, a deny rule still refuses; flow: everything runs except sudo, git push and history rewrites, publishing and deploying, and writes outside the project (the temp folders and this run's own scratch aside), which ask; apollo: the pre-flight interview, then one build on its own (apollo requires the cockpit or a host serving the session over mercury runner; mercury run alone refuses it) |
| `continue_` | `--continue` | Continue the most recent conversation |
| `resume` | `--resume` | Resume a session by its id (a UUID) or its .jsonl transcript path |
| `fork` | `--fork` | Fork to a new session id on resume |
| `ephemeral` | `--ephemeral` | Keep nothing of the run: no transcript, no lineage row, no note for the next session, no journal line |
| `replay_to` | `--replay-to` | Truncate the resumed session at a message |
| `restore_files` | `--restore-files` | Rewind files to a user message |
| `model` | `--model` | The model for the session |
| `advise` | `--advise` | Turn on the second model that advises the working model (the advisor) from the run's first turn (at birth) — the headless form of /advise on; the advisor's master switch in Mercury's home folder for this run (the config home) must be on |
| `code_mode` | `--code-mode` | Start the session in code mode, where work that takes many tool calls is written as one Eval program — the flag form of /codemode; it runs in Flow or Sovereign mode (--mode flow or --sovereign) and is chosen at the start of a session, and a resumed session keeps what it was started with |
| `effort` | `--effort` | Reasoning effort level (low, medium, high, xhigh, max) |
| `agent` | `--agent` | The agent to run as |
| `provider_preview` | `--provider-preview` | Provider beta headers |
| `backup_model` | `--backup-model` | Fallback model when the primary is overloaded |
| `project` | `--project` | Start in this folder. Pass it before the command word (mercury --project \<dir> run …); later positions are refused |
| `config` | `--config` | Extra settings (path or inline JSON) |
| `session_id` | `--session-id` | Use a specific session id |
| `title` | `--title` | Session title |
| `agent_defs` | `--agent-defs` | Extra agent definitions (JSON) |
| `config_layers` | `--config-layers` | Which settings sources may apply, comma-separated: user, project, local |
| `extensions` | `--extension` | An extension folder approved for this session only (repeatable) |
| `no_commands` | `--no-commands` | Disable all slash commands |
| `worktree` | `--worktree` | Run inside a managed worktree |

### Options of the package

| Option | What it does |
| --- | --- |
| `prompt` | The prompt: text, a sequence of input blocks, or an async iterable of text and input rows. It is the first positional argument of `run` and `run_sync`. |
| `stdin` | Text written to the standard input of the run before it is closed; not with `input='rows'`. |
| `tools` | Inline tools, served to the run by a loopback MCP server the package owns. |
| `auto_allow_tools` | Whether the inline tools are added to `allowed_tools` (the default); `False` leaves their permission to you. |
| `mercury` | The Mercury executable, or a list such as `[node, script]`; without it the package finds the install. |
| `cwd` | The working directory of the Mercury process. |
| `env` | The whole environment of the Mercury process: it replaces the host environment, so merge `os.environ` to keep `PATH` and `HOME`. |
| `max_rows` | The most rows kept in `rows` and in the unread buffer; the oldest are dropped and the `session` row is kept. |
| `extra_args` | Flags added to the command line as they are. |
| `cancel` | An `asyncio.Event`; setting it interrupts the run. |
| `on_stderr` | Called with each chunk the process writes to standard error. |

To add to the host's environment, merge it: `env={**os.environ, 'MY_VAR': '1'}`.

`run_sync` alone takes `timeout`, in seconds: when it passes, the run is terminated and `MercuryTimeoutError` is raised. With `interrupt_on_timeout=True` the run is interrupted instead and its `interrupted` outcome is returned; a run still going five seconds after the limit is terminated, and one that ends with no outcome row raises `MercuryTimeoutError` with the exit error as its `__cause__`.

### Options of a session

`connect`, `connect_sync` and `prewarm` take these beside the options above.

| Option | What it does |
| --- | --- |
| `timeout` | The limit on initialization in seconds: the protocol's deadline for `initialize` when absent; `None` waits without limit. |
| `warm` | Start an unclaimed runner, to `claim()` before prompting. |
| `checkpoints` | Ask the runner to capture file checkpoints (the default); `False` does not ask. |
| `host` | The name and version of your host, sent on `initialize`. |
| `capabilities` | Capabilities declared on `initialize`; they override what the handlers imply. |
| `handlers` | Handlers for the requests the runner sends, keyed by method name. |
| `on_permission_request` | Answers a permission ask; without it an ask is denied. |
| `on_elicitation` | Answers an elicitation of an MCP server; without it an elicitation is declined. |
| `on_read_text_file` | Serves the reads of the file tools from your buffers. |
| `on_write_text_file` | Takes the writes of the file tools into your buffers. |

## How the SDK finds Mercury

Both APIs accept an explicit executable or prefix array such as `mercury=['ssh', 'host', 'mercury']`. Otherwise discovery goes down these rungs:

1. `MERCURY_BIN`.
2. The managed install, read as Mercury's own command reads it: `current.txt` under `MERCURY_VERSIONS_DIR`, else `versions` in the Mercury home (`MERCURY_CONFIG_DIR`, `MERCURY_HOME` or `~/.mercury`; `%USERPROFILE%\.mercury` on Windows), whose version directory's `mercury.mjs` is run on the Node runtime vendored beside it.
3. `mercury` on PATH.
4. The stable command the installer writes (`~/.local/bin/mercury`; `%LOCALAPPDATA%\Mercury\bin\mercury.cmd` on Windows) and `~/.mercury/bin/mercury`.
5. On macOS and Linux, the Homebrew command (`$HOMEBREW_PREFIX/bin/mercury`, `/opt/homebrew/bin/mercury`, `/usr/local/bin/mercury`, `/home/linuxbrew/.linuxbrew/bin/mercury`), for a host launched with a stripped PATH (an empty PATH skips this rung).

No shell is involved: Mercury's managed command (`mercury`, `mercury.cmd`, `mercury.ps1`) resolves to that bundle, the Homebrew wrapper to the keg's `mercury.mjs` on its vendored runtime, an npm-style `.cmd` shim to its JavaScript entry point, and a `mercury.cmd` beside a `mercury.mjs` to that bundle; any other command shim requires an explicit `[node, script]` array, and a managed command whose install is missing is refused with the pointer file it looked for.

A relative executable with a slash (`./bin/mercury`) is resolved against `cwd`; on Windows the `env` keys are read without regard to case, so a copy of the environment spelled `Path` and `Pathext` still resolves.

A `.mjs`, `.cjs` or `.js` executable such as a built `mercury.mjs` runs on `MERCURY_NODE` when set (one that names no executable file is refused by name, as the launcher refuses it), else the runtime bundled beside it under `vendor/node`, else `node` from PATH.

## Works with Mercury

The package is versioned apart from Mercury CLI. Each release is built and tested with one Mercury, named in the [changelog](https://github.com/Whq02/MercuryCLI/blob/main/sdk-py/CHANGELOG.md), and speaks protocol 1 of the runner to any other. A session opens on an older Mercury too: `initialize` refuses nothing below a floor, `session.runner_version` is the Mercury that answered, and `session.supports` says which of these requests that runner honours. A version the package cannot parse is held below no floor.

<!-- floors:start -->
| Asked of the runner | Needs Mercury | `session.supports` | On an older Mercury |
| --- | --- | --- | --- |
| A schema on one prompt: `prompt(content, schema=...)`, `steer`, `follow_up` and the `schema` of a prompt row | 1.0.0-beta.41 | `per_turn_schema` | The package refuses the prompt before it is sent and names both versions |
| File checkpoints asked for on `initialize`: `connect`, unless `checkpoints=False` | 1.0.0-beta.41 | `file_checkpoints` | The runner captures none and its answer carries no `file_checkpoints` |
<!-- floors:end -->

`FEATURE_FLOORS` is this table as data. Two more things depend on the Mercury you run and are not requests of the package: model ids of the families `compat`, `local` and `huggingface` go through the CLI's resolver from Mercury 1.0.0-beta.42 ([Model selection](#model-selection)), and the Git Bash command file on Windows is written by Mercury 1.1.6. `mercury update` brings the newest Mercury; a newer one can send a member of a kind this package does not list, and the package reads on ([Rows](#rows)).

## Test without a model

```python
import asyncio
from mercury_cli_sdk import run
from mercury_cli_sdk.testing import start_fixture_server, fixture_session_row, fixture_outcome_row

async def main() -> None:
    rows = [fixture_session_row(), fixture_outcome_row(answer='ok')]
    async with await start_fixture_server({'rows': rows}) as fixture:
        task = await run('test', mercury=fixture.mercury)
        assert (await task.outcome).get('answer') == 'ok'
asyncio.run(main())
```

`fixture_turn(overrides, prompt_id)` builds a correlated turn/outcome pair. You can also replay `task.rows`. Fixtures validate rows and RPC replies before listening; `'validate': False` in the fixture dictionary is for deliberately malformed-wire tests. `methods` holds ordered `{ result, before?, after? }` or `{ error }` replies; before/after and `answers` contain RPC messages. `received` records inputs and `inputCount` delays replay. Missing methods return method-not-found. Fixtures use neither a CLI nor model credentials and do not simulate the CLI's internal behaviour.

## Inspect rows and schemas

Parsers return a `RowRead` with `ok`, `row` and `issues` rather than throwing; `assert_completed` and `validate_outcome` raise on an unsuccessful turn or a mismatched structured value respectively.

```python
import asyncio
import json
import mercury_cli_sdk as sdk

async def main() -> None:
    async with await sdk.run(input='rows') as task:
        def listener(row: sdk.StreamRow) -> None:
            if sdk.is_outcome(row): print(row.get('answer'))
        task.on('row', listener)
        await task.send_prompt([sdk.text_block('Say hello')])
        task.close_input()
        outcome = sdk.assert_completed(await task.outcome)
        task.off('row', listener)
        print(sdk.argv_of(sdk.RunOptions(prompt='Say hello')), sdk.outcome_failed(outcome), sdk.outcome_error_text(outcome), sdk.is_retryable_outcome(outcome))
        print(sdk.parse_row(json.dumps(outcome)), sdk.row_of(outcome), sdk.input_row_of({'type': 'prompt', 'content': 'Hi'}))
        print(sdk.is_row_type('text'), sdk.is_input_row_type('prompt'))
        print([(sdk.is_main_thread(row), sdk.is_session_row(row), sdk.turn_opened(row), sdk.turn_waiting(row), sdk.main_thread_step(row)) for row in task.rows])
        schema = sdk.structured_schema({'type': 'string'}, str)
        print(sdk.schema_problem(schema.json_schema), sdk.validate(schema.json_schema, 'hello'))
        print(sdk.validate_outcome({**outcome, 'structured': 'hello'}, schema).get('structured'))
        print(sdk.schema_refusal({'code': -32601, 'message': 'not a schema error'}))
        print(sdk.image_block('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCfQAAAAASUVORK5CYII=', 'image/png')['media_type'])
        print(sdk.allow_permission(), sdk.deny_permission('Read-only host'))
        print(sdk.define_agent({'description': 'Reader', 'prompt': 'Read and report; do not edit'}))
        print(sdk.parse_version('1.0.0'), sdk.compare_versions('1.0.0', '1.0.1'), sdk.runner_support(None))
        tools = await sdk.serve_tools([])
        try: tools.cancel()
        finally: await tools.close()
        task.clear_rows()
asyncio.run(main())
```

`MercuryRun.send(row)`, `send_prompt`, `send_shell` and `send_note` accept the same input shapes as the session methods above. `interrupt()`, `terminate()` and `kill()` signal only that run's child; await `exit` afterward. For example, `task = await run('Inspect the project'); task.interrupt(); await task.exit` cancels a run. Replace `interrupt()` with `terminate()` or `kill()` when graceful interruption is not enough. `clear_rows()` clears retained rows and unread buffered rows, not listeners or the running turn.

The synchronous session also closes through its context manager.

```python
from mercury_cli_sdk import connect_sync, assert_completed

with connect_sync(timeout=30) as session:
    print(assert_completed(session.prompt('Say hello', timeout=30)).get('answer'))
```

## Errors

Every error the package raises extends `MercuryError`. A turn that ends without completing is not an error by itself: `outcome` resolves with its `status`, and `assert_completed(outcome)` raises for it. Provider refusals, authentication errors, budget stops and repeated invalid structured output resolve a non-completed outcome; a CLI outcome with `status: 'refused'` raises `MercuryRefusal`. A status the package does not know counts as not completed, and an error class it does not know as not retryable. Check status rather than only exit code.

| Error | Raised when | What to do |
| --- | --- | --- |
| `MercurySpawnError` | The `mercury` process could not be started: no executable was found, or `cwd` does not exist. | Install Mercury CLI, or name the executable in the `mercury` option or `MERCURY_BIN`. When the message names the `env` option, merge the host's environment into it. `command` is what was tried. |
| `MercuryUsageError` | The CLI refused the command line (exit 2) before any row or answer. | The message is the CLI's own first line and names the option. `argv_of(options)` shows the command line that was built; `door` and `exit` are kept. |
| `MercuryExitError` | The process ended before a run wrote its outcome row, or before a session was closed. | `exit` holds the code or signal and everything written to standard error; the message quotes its last line. |
| `MercuryTimeoutError` | Initialization, `run_sync` or a `prompt` wait with `timeout`, or a request passed its deadline. | `method` and `timeout` say which. Check `facts()` before sending the work again, then raise the limit. |
| `MercuryConnectionError` | The stream closed while the process stayed alive, or a call was made during or after `close()`. | Connect again before sending more work. |
| `MercuryRefusal` | Mercury refused the request: an outcome with `status: 'refused'` (`outcome` is the row), or a refused request (`code` and `data` are set, `outcome` is None). | The message is Mercury's reason and `error_class` its kind. Change the request before sending it again. |
| `MercuryOutcomeError` | `assert_completed(outcome)` met a turn that did not complete, an unanswered permission ask included. | `outcome`, `error_class` and `detail` are kept. A `blocked` turn names the tool that asked: approve it at launch with `allowed_tools=['Write']`, or host the session with `connect` and answer in `on_permission_request`. Class `auth` means no provider is signed in. `is_retryable_outcome(error.outcome)` says whether the same request can succeed later. |
| `MercurySchemaError` | A `schema` is not a JSON Schema (raised before anything is sent; `outcome` is None), or a completed `structured` does not match its schema (`outcome` is the raw row). | `issues` holds each path and what was wrong there. |
| `MercuryWireError` | With `sent` false: a line from the process was not a row or message the package knows, or a known row or notification was malformed. With `sent` true: the params or the input row given to `request`, `notify`, `send` and the methods built on them (`interrupt`, `send_prompt` and the like) are not what the wire takes; it is raised before anything is sent. | `issues` holds each place and the value found, `row_type` the method or the row's type, and `line` the text. With `sent` true the message names the method or the row: fix the call. With `sent` false, make sure the executable is Mercury; when it is, update the older of the package and Mercury (`mercury update`). |
| `MercuryError` | The base class. Raised itself for a call the package refuses before sending (a prompt on an unclaimed session, a per-turn schema on a runner below its floor, an agent definition that is not valid, an executable it cannot resolve) and for a request the runner answers with an error that is not a refusal (`code` and `data` are set). | Catch it last. The message says what to change. |

The message of a `MercuryOutcomeError` names the tool and how to grant permission or attach a host in the CLI's own words, then in the package's: `allowed_tools` with the tools that Mercury's words and the turn's `denials` both name, a `mode` that does not stop there, or `connect` with `on_permission_request`; for a question nobody answered, answering it in `on_permission_request` with `input.answers`. For class `auth` it names `mercury auth login`, `mercury auth status` and `mercury models`. `error.outcome` and `error.detail` are the row as it came. The SDK does not grant permission automatically.

```python
from mercury_cli_sdk import run_sync, assert_completed, MercuryOutcomeError

try:
    outcome = run_sync('Write a greeting to hello.txt').outcome
    print(assert_completed(outcome).get('answer'))
except MercuryOutcomeError as error:
    print(error.outcome['status'], str(error))
```

### Timeouts

`connect(timeout=seconds)`, `connect_sync(timeout=seconds)` and `prewarm(timeout=seconds)` bound initialization; without `timeout` they use the protocol's deadline for `initialize` (`METHODS['initialize']['deadlineMs']`, 90 seconds), and `timeout=None` waits without limit. When the time passes, the runner process is ended and `MercuryTimeoutError` is raised.

`prompt(content, timeout=seconds)` bounds the whole wait, including queue acceptance; it does not stop the turn unless `interrupt_on_cancel=True` is supplied. A late acceptance still triggers that requested interrupt. `MercuryTimeoutError` carries `method` and `timeout`. Check `facts()` before resending work that may already have been accepted.

Requests use the protocol's deadline unless `timeout` overrides it; prompts and `leave` have no default deadline. Use `request('session/leave', timeout=30)` to bound a leave. Python task cancellation remains `asyncio.CancelledError`.

### A closed connection

`MercuryConnectionError` means the stream closed while the process remained alive, or a call was made during/after `close()`, including through `SyncSession`. Reconnect before sending more work. All pending requests and row iterators settle on a broken connection; normal `close()` ends iterators. Malformed known notifications raise `MercuryWireError`; unknown future notifications remain available through `on('notification', listener)`.

## If it does not work

- **`MercurySpawnError: could not start 'mercury'`.** Mercury CLI is not installed, or not where the SDK looks. Run `mercury --version` in the environment your program runs in: a service or an editor can start it with another `PATH`. `MERCURY_BIN` or the `mercury` option names the executable outright. When the message names the `env` option, the environment you passed has no `PATH`: `env={**os.environ, 'MY_VAR': '1'}` keeps the host's.
- **`MercuryExitError` with `libatomic.so.1: cannot open shared object file`.** Linux needs the `libatomic` library: `apt-get install libatomic1` on Debian and Ubuntu; the package is `libatomic` on Fedora and RHEL.
- **Status `failed` with error class `auth`.** No provider is signed in. `mercury auth login` signs one in; `mercury auth status` shows it.
- **An agent of `agent_defs` is not in the session.** Mercury reads the rules in a definition's `tools` and the keywords of its `outputSchema` itself: a rule or a keyword it does not take (a `format`, a fractional `minLength`) leaves the session without the agents. The `agents` of the `session` row lists the ones that started.
- **Status `blocked`.** A tool asked for permission and nothing answered. Approve it at launch with `allowed_tools`, or host the session with `connect` and answer in `on_permission_request`.
- **The run waits and prints nothing.** It can be waiting through the CLI's retries of a rate limit. Bound it with `max_time` and watch the `wait` rows, as in [Bound retries and show progress](#bound-retries-and-show-progress).
- **`MercuryTimeoutError: initialize`.** The runner did not answer within 90 seconds. Check that `mercury --version` answers, then pass a longer `timeout`.
- **`python -m pip` or `python -m venv` does not start.** [Install](#install) names the Windows launcher and the `ensurepip` remedy.
- **Anything else.** [Reporting a problem](https://mercury-cli.ai/docs/reporting-a-problem/) says what to include; the issue tracker is [github.com/Whq02/MercuryCLI/issues](https://github.com/Whq02/MercuryCLI/issues).

## Signals and cleanup

### Standard error

`stderr` holds what the child has written to standard error so far, read as text with `\r\n` normalised to `\n` (a Windows child's line endings included) so `exit.stderr`, the handle and the chunks agree; `on_stderr` (or an `on('stderr', …)` listener, also on `SyncSession`) receives each chunk as it arrives, on both APIs.

### Interrupt, terminate and kill

`cancel=asyncio.Event()` interrupts a run when the event is set. `interrupt`, `terminate` and `kill` are synchronous (not awaited) and signal the child with SIGINT, SIGTERM and SIGKILL; the exit is awaited through `exit`. On Windows, which delivers no signal, they end the process the way Node's child_process does, and `exit.signal` names the one the package sent. An interrupt asked before the `session` row waits for that row, so that a CLI still starting ends its turn as `interrupted`; when none has come five seconds later, the process is ended as `terminate` ends it and `outcome` raises `MercuryExitError`. An interrupt the package sent always settles the turn as an `interrupted` outcome: the CLI writes that row itself where SIGINT reaches it, and where the child ends by the signal before writing one the package completes the turn with an `interrupted` outcome row folded from the rows it received. A signal the package did not send, and `terminate` or `kill`, surface as `MercuryExitError` when the child ends without an outcome row; a CLI that catches the signal mid-turn (SIGTERM on macOS and Linux) writes its own `interrupted` outcome, and the run resolves with it.

### Closing

Close handles in finally or with `async with`; `close` ends stdin, escalates after five seconds to termination, and after ten to killing. Normal host exit sends SIGTERM to live children; an unhandled killing signal cannot run cleanup, so long-running hosts should handle SIGTERM and close sessions.

## Rows

A kind (a `status`, a `state`, an error `class`) can gain a member in any release, and a newer Mercury can send one this package does not list: match with a default. A constant in what is received is read as a list of one (a `reason`, a flag), except a number (`protocol`, `schema`) and the field that tells the members of a union apart. `parse_row`, `row_of`, `input_row_of` and `validate` use generated schemas. `parent_call_id` names the call a row happened under: a crewmate's launch, or the Eval call whose cell made the call. `is_main_thread` tells those rows from the main thread's. Unknown types become `unknown_row` with `original_type`, raw payload and envelope; known extra fields are preserved. Schema-version changes and malformed known rows are rejected.

A built-in refusal that fired is listed in `wards`, a permission denial in `denials`; a turn can complete with a ward fired and no denial.

<!-- vocabulary:start -->
| Row | Required fields |
| --- | --- |
| `session` | `type`, `seq`, `timestamp`, `session_id`, `schema`, `version`, `cwd`, `model`, `mode`, `tools`, `mcp_servers`, `commands`, `agents`, `skills`, `extensions` |
| `turn` | `type`, `seq`, `timestamp`, `session_id`, `state`, `turn_id` |
| `text` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `block`, `text` |
| `reasoning` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `block`, `text` |
| `tool_call` | `type`, `seq`, `timestamp`, `session_id`, `call_id`, `tool`, `input`, `message_id`, `block` |
| `tool_start` | `type`, `seq`, `timestamp`, `session_id`, `call_id` |
| `tool_result` | `type`, `seq`, `timestamp`, `session_id`, `call_id`, `status`, `output` |
| `tool_update` | `type`, `seq`, `timestamp`, `session_id`, `call_id`, `tick`, `source` |
| `step` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `model`, `usage` |
| `outcome` | `type`, `seq`, `timestamp`, `session_id`, `turn`, `schema`, `turn_id`, `status`, `steps`, `wall_ms`, `usage`, `models`, `denials` |
| `close` | `type`, `seq`, `timestamp`, `session_id`, `state` |
| `wait` | `type`, `seq`, `timestamp`, `session_id`, `state` |
| `heartbeat` | `type`, `seq`, `timestamp`, `session_id` |
| `compaction` | `type`, `seq`, `timestamp`, `session_id`, `state`, `trigger` |
| `mode` | `type`, `seq`, `timestamp`, `session_id`, `mode` |
| `rate_limit` | `type`, `seq`, `timestamp`, `session_id`, `status` |
| `task` | `type`, `seq`, `timestamp`, `session_id`, `state`, `task_id` |
| `notice` | `type`, `seq`, `timestamp`, `session_id`, `level`, `text` |
| `command_output` | `type`, `seq`, `timestamp`, `session_id`, `text` |
| `mission_updated` | `type`, `seq`, `timestamp`, `session_id` |
| `samples_updated` | `type`, `seq`, `timestamp`, `session_id` |
| `block_start` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `block`, `of` |
| `text_delta` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `block`, `text` |
| `reasoning_delta` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `block`, `text` |
| `tool_input_delta` | `type`, `seq`, `timestamp`, `session_id`, `message_id`, `block`, `json` |
| `retracted` | `type`, `seq`, `timestamp`, `session_id`, `message_id` |
<!-- vocabulary:end -->

## Moving from 0.2

- `connect`, `connect_sync` and `prewarm` give up on initialization after the protocol's deadline for `initialize` (90 seconds) with `MercuryTimeoutError`; pass `timeout=None` to wait without limit, as 0.2 did.
- The queue-item origin kind `coordinator` is no longer in the `session/facts` types; a Mercury older than 1.1.6 can still send it, so treat an origin kind you do not name as unknown.
- The members of a union are named for what they hold (`InputBlockText`, `InputBlockImage`, `PermissionRequestResultAllow`, `PermissionRequestResultDeny`, `QueueAddResultAccepted`), no longer `…Choice0`, `…Choice1`. Rename what you import; the [changelog](https://github.com/Whq02/MercuryCLI/blob/main/sdk-py/CHANGELOG.md) lists every old and new name.
- `send_prompt`, `send_shell`, `send_note` and `interrupt` take typed keywords, the optional fields of their row or params (`id`, `priority`, `schema`, `sent_at`, `origin`; `hard`, `op_id`, `turn_id`), on the session, the synchronous session and the run: a misspelt keyword is a checker error, and at run time it raises `TypeError` with nothing sent (`send_prompt() got an unexpected keyword argument 'priorty'. Did you mean 'priority'?`), as `run` and `connect` do; 0.2 sent it and the runner dropped it. A field of a newer Mercury that this package does not list is still sent with `send({...})`, which takes the whole row. `session.request` and `session.notify` take the methods the wire has; an unknown name is a checker error.
- An `async def` listener is run: 0.2 called it and dropped what it returned, so its body never ran. One that fails ends that run or session with `MercuryError('a listener for <type> raised …')`, as a listener that raises does; a `stderr`, `end` or `error` listener that fails is logged and the run goes on. `close()` waits up to five seconds for async listeners still running.
- `agent_defs` is typed `dict[str, AgentDefinition]`, with `instructionProfile`, `memory` and `isolation` typed by their values, and every definition is read before anything starts: a misspelt key in a literal is a checker error, and a definition that is not valid ends `run` and `connect` with `MercuryError: an agent definition is not valid: agent_defs.reader.description: required (…)`; 0.2 started Mercury, which then started with none of the agents. A key written in another spelling of one the package knows is refused with the right one (`agent_defs.reader.disallowed_tools: the key is disallowedTools`); 0.2 sent it and Mercury did not read it, so an agent meant to be barred from a tool ran with it. A key set aside with `_` or `-` at either end (`_model`) is passed on as before. `agent_defs` given as JSON text is refused, pass the dictionary.
- A schema with an empty `anyOf`, `oneOf`, `enum` or `type` list is refused before anything is sent, with `MercurySchemaError`.
- The `mode` of `rewind` is `Literal['code', 'conversation', 'both']` and `RUNNER_PROTOCOL` is `Literal[1]`: a `str` variable passed as `mode` needs narrowing.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.
- `is_retryable_outcome` no longer says yes to the catch-all error class `model`: `rate_limit`, `server`, `idle_timeout` and `cut` remain.
- `row_of` and `parse_row` read a row as the package itself reads it: a member of a known kind that they do not list passes. To hold a recorded row strictly, use `validate(ROW_SCHEMAS[type], row)`.
- The words of `Issue.message` carry the value found, a long one cut at 60 characters (`expected string, found number 5`); code that matched the earlier words needs the new ones.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

Every release, and the Mercury it was built and tested with, is in the [changelog](https://github.com/Whq02/MercuryCLI/blob/main/sdk-py/CHANGELOG.md).

## Licence

Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) (`Apache-2.0`); the package carries the text in its `LICENSE` file. The Mercury CLI is licensed under the same licence.
