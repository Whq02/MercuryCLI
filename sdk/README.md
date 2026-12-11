# Mercury CLI SDK

`mercury-cli-sdk` is a zero-runtime-dependency TypeScript client for [Mercury CLI](https://mercury-cli.ai). It starts the installed `mercury` as a child process: `run()` drives one headless run, `connect()` hosts a session and answers its permission asks, and `mercury-cli-sdk/testing` replays recorded rows without a CLI or a model. The package is Apache-2.0 and versioned separately from the CLI.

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

- **Node.js 22 or later.** The package is ES modules only: set `"type": "module"` in your `package.json` (`npm pkg set type=module`) or name your file `.mjs`. From a CommonJS file, load it with `await import('mercury-cli-sdk')`; `require('mercury-cli-sdk')` works from Node.js 22.12.
- **TypeScript 5.2 or later with `@types/node`**, if you write TypeScript.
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
npm install mercury-cli-sdk
```

## Quickstart

Save this as `quickstart.mjs`:

```ts
import { run, outcomeErrorText } from 'mercury-cli-sdk'

const task = run({ prompt: 'Explain the README', partial: true })
task.on('text_delta', row => process.stdout.write(row.text))
const result = await task.outcome
console.log()
if (result.status !== 'completed') console.error(result.status, outcomeErrorText(result))
```

Run it in a folder you trust:

```sh
node quickstart.mjs
```

The answer streams as it is written. When the turn does not complete, the last line is its status and the reason. A `failed` status whose `result.error.class` is `auth` means no provider is signed in: `mercury auth login` signs one in.

In a TypeScript project the same lines go in `quickstart.ts`. Node.js 24 and later run it directly (`node quickstart.ts`); on Node.js 22, compile it with `tsc` first.

`run()` returns an async row iterator with typed listeners. Its `session`, `outcome` and `exit` are promises; `rows` retains received rows. Use one consumption style: listeners or `for await`. Leaving `for await` does not stop the run: call `interrupt()` or `close()`. Whole blocks arrive as `text`; `partial: true` also streams `text_delta`. `outcome` settles after the process exits and owned tool servers close. With inline tools, `ready` resolves once the server and child have started; inspect `child` and `args` after that promise.

A listener may be async. Its promise is run, and one that fails ends the run or session with `MercuryError('a listener for <type> raised …')`, as a throw does. The package does not wait for it: a `prompt` whose outcome has already arrived resolves, and the session fails after it. A `stderr`, `end` or `error` listener, `onStderr`, and a listener that fails after its run or session has ended are a process warning. A promise a listener returns is watched even when you attached your own catch to it: return nothing from a listener whose failures you handle yourself.

## Bound retries and show progress

```ts
import { run } from 'mercury-cli-sdk'

const task = run({ prompt: 'Explain the README', maxTime: '2s' })
task.on('wait', row => {
  if (row.state === 'retry') console.log('Retry', row.attempt, 'in', row.delay_ms, 'ms')
})
const result = await task.outcome
console.log(result.status)
```

Without a time bound or cancellation, persistent rate limits keep the run waiting through the CLI's retries; no outcome is available while those retries continue.

## Model selection

`model` uses the CLI's model ids and credentials. For a named OpenAI-compatible endpoint, pass `compat/<endpoint>/<model>` to `run` or `connect`, for example `run({ prompt: 'Explain the README', model: 'compat/my-server/model-id' })`. Replace the example with an id that `mercury models` prints (the rows `/model` and `mercury://models` show); `/llmhost` registers a server as a named compat endpoint. The same route works in `defineAgent({ description: 'Reader', prompt: 'Read the project', model: 'compat/my-server/model-id' })` and `await session.setModel('compat/my-server/model-id')`.

With Mercury 1.0.0-beta.42 or newer, `compat`, `local` and `huggingface` also select through the CLI's resolver for that family. An unavailable class or an unknown named compat endpoint/model is refused, not replaced by another provider. A resumed session retains its recorded model unless you explicitly supply another; an unavailable recorded model refuses the resume. Tool results, streamed rows and structured output use the same SDK interfaces on compat and Anthropic models. Reasoning and usage rows report what the engine supplies; model capabilities remain the engine's.

## Host a session

```ts
import { connect } from 'mercury-cli-sdk'

const session = await connect({
  onPermissionRequest: () => ({ outcome: 'deny', message: 'Read-only host' }),
})
try {
  console.log((await session.prompt('Inspect the tests')).status)
  console.log((await session.prompt('Explain the result')).answer)
  console.log((await session.facts()).usage.total_cost_usd)
} finally { await session.close() }
```

`connect({ partial: true })` streams `text_delta` rows on a session too. Every outcome carries `cost_usd`, `usage` and `models` for its turn; `(await session.facts()).usage` is the session's total.

### Queue, steer and withdraw

`prompt` awaits its own correlated turn. Only one prompt wait may be active; `steer(content, { id?, schema? })` queues priority `now` and `followUp(content, { id?, schema? })` queues `later`. `sendPrompt`, `sendShell` and `sendNote` expose ids and all priorities; `withdraw(id)` removes queued input, and a `prompt` waiting on it rejects with `MercuryError('prompt: withdrawn')`.

### Cancel a wait or end a turn

`prompt(content, { signal })` cancels the wait, not the turn; `interrupt()` ends the turn. `connect({ signal })` cancels a boot that never answers and closes the session once connected when the signal aborts.

### Limits on a session

On `connect`, `maxTime` is the lifetime of the session from its start, the time between prompts included; once it has passed, every turn ends `time_limit`. To bound one turn use `prompt(content, { timeoutMs, interruptOnAbort: true })`. `budgetUsd` on `connect` is the session's total, and `maxTurns` is per prompt.

A session keeps every row it receives in `rows` unless `maxRows` is set; with it the oldest rows are dropped and the `session` row is kept. A host that runs for long sets `maxRows` or calls `clearRows()`.

### A prompt sent while a turn is running

A prompt sent while a turn is still running (after a timed-out or cancelled wait, for instance) is the CLI's to place:

- With no tool round left it waits and runs as the next turn, which `prompt` resolves with.
- At a tool-round boundary the CLI folds it into the running turn and marks its reply `in_reply_to` that prompt, and `prompt` resolves with that turn's outcome instead (a per-turn `schema` on a folded prompt is not applied).

When that turn ends without any reply and the CLI's `facts` list the prompt neither queued nor in a turn, `prompt` rejects within five seconds with `MercuryError('prompt: turn N ended STATUS and the runner holds this prompt neither queued nor in a turn; …')` rather than waiting forever; `interrupt()` the running turn, or await its outcome row, before prompting again when you need a turn of its own.

### Requests and notifications

Typed `request(method, params, { signal, deadlineMs })` and `notify` cover protocol 1, including pause, quiesce, leave, MCP and schedules. A null deadline disables its timer.

### Host callbacks

`onPermissionRequest` and `onElicitation` receive `{ id, signal }`; absent handlers deny and decline respectively. `onReadTextFile` and `onWriteTextFile` route native file tools to host buffers and infer their capabilities. The equivalent `handlers` entries work too. Supplying all five `terminal/*` handlers infers terminal support; partial terminal sets do not. Explicit `capabilities` override inference. What a handler hands back of what it was asked is read as it was received: returning an ask's `suggestions` as `rules` works with a suggestion or destination this package does not list.

An answer of a handler that is not what the method takes is not sent: the runner is told that the request failed, with the method and the place, and the session emits `warning` with a `MercuryWireError` whose `sent` is true and whose message holds the value found. A request of the runner that the package cannot read or does not know never reaches a handler, and the session emits `warning` for it too. The session goes on after a `warning`; with no `warning` listener it is a process warning. `error` on a session is its end: a session that has ended rejects its calls and settles `exit`.

What a handler throws, or an answer that cannot be written as JSON, fails that request with the error's message; for a permission ask or a file read, Mercury gives that message to the model as the reason. The session goes on, with no `warning`. To refuse a permission ask in words you choose, return `denyPermission(message)`: the model reads the message.

### A question from the model

When the model asks a question, the ask arrives on `onPermissionRequest` with `tool_name: 'AskUserQuestion'` and the questions in `input.questions` (each with `question`, `header`, `options[].label` and `multiSelect`). Answer by allowing it with `input.answers`, a map from each question's text to the chosen label; the model then reads that its questions were answered. `onElicitation` is a different thing: a form or an address an MCP server asks for.

```ts
import { connect, allowPermission, denyPermission } from 'mercury-cli-sdk'

const session = await connect({
  onPermissionRequest: ask => {
    if (ask.tool_name !== 'AskUserQuestion') return denyPermission('Read-only host')
    const questions = ask.input.questions as Array<{ question: string; options: Array<{ label: string }> }>
    const answers = Object.fromEntries(questions.map(question => [question.question, question.options[0]!.label]))
    return allowPermission({ input: { ...ask.input, answers } })
  },
})
try {
  console.log((await session.prompt('Set up the database')).answer)
} finally { await session.close() }
```

### File checkpoints

`connect` asks the CLI to capture file checkpoints (`file_checkpoints: true` on `initialize`); `checkpoints: false` opts out. The CLI answers with what it does: `session.fileCheckpoints` (the `initialize` answer) and `(await session.facts()).file_checkpoints` carry `capture` and `source`, where `initialize` means the request is honoured, `setting` that the CLI's file-checkpoint setting turned it off, `headless` that nothing asked, and `seat` or `interactive` name the CLI's own sessions; `facts` adds `restorable`, the user-message ids a rewind can return to. `run` has no `initialize` and captures nothing.

File checkpoints over `initialize` need a Mercury at or above their floor ([Works with Mercury](#works-with-mercury)): an older runner answers no `file_checkpoints`, so `session.fileCheckpoints` is `undefined`, `session.supports.fileCheckpoints` is false and `facts().file_checkpoints` reads `capture: false` with no `source`.

### Rewind

After any accepted prompt input, including `sendPrompt`, `steer` and `followUp`, `lastPromptId` is its user-message id. Pass it to `rewind({ user_message_id, mode: 'both', dry_run: true })`, then omit `dry_run` to restore. Modes are `code`, `conversation` and `both`; the typed receipt reports changed files and removed conversation rows.

### Warm workers

`prewarm(options)` or `connect({ warm: true })` returns an unclaimed runner. `session.sessionId` reflects `initialized.session_id`: both are null until `claim({ session_id, model?, effort?, mode?, resume? })` succeeds and updates them from the CLI's reply. Prompt input before a claim fails immediately with `MercuryError('session is unclaimed; call claim() before prompting')`. Warm workers reject boot-time identity flags; ordinary, resumed and continued sessions already have an identity. The unclaimed boot runs in the CLI's session-runner role, which withholds subagents and workflows unless the CLI setting `Crewmates while backgrounded` is on and refuses `Sleep` beyond 300 seconds.

For an unclaimed worker, `prewarm` and `claim` separate process startup from session identity.

```ts
import { randomUUID } from 'node:crypto'
import { prewarm, assertCompleted } from 'mercury-cli-sdk'

const session = await prewarm({ ephemeral: true, timeoutMs: 30000 })
try {
  await session.claim({ session_id: randomUUID() })
  const outcome = await session.prompt('Say hello', { timeoutMs: 30000 })
  console.log(assertCompleted(outcome).answer)
} finally { await session.close() }
```

### Session method reference

`facts`, `rewind`, `stopAgent` and `resumeAgent` return generated result types. Model, effort, permission mode and kit changes use `setModel`, `setEffort`, `setMode` and `setKit`.

This example uses a fresh session. The absent agent, server and checkpoint ids demonstrate refusal receipts without changing existing resources; use ids from `facts()` in an application. `setKit` takes the runner's kit object, and `request` also exposes `session/file_restore` and `schedule/roster` without a convenience wrapper.

```ts
import { connect, MercuryError, type OutcomeRow } from 'mercury-cli-sdk'

const session = await connect({ ephemeral: true, timeoutMs: 30000 })
const attempt = async (action: () => Promise<unknown>) => {
  try { console.log(await action()) }
  catch (error) { if (!(error instanceof MercuryError) || error.code === undefined) throw error; console.log(error.code, error.message) }
}
const turn = async (send: () => Promise<unknown>) => {
  let done!: (row: OutcomeRow) => void
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = new Promise<OutcomeRow>((resolve, reject) => {
    done = row => { if (row.parent_call_id === undefined) resolve(row) }
    timer = setTimeout(() => reject(new Error('No outcome; inspect the session before retrying')), 30000)
  })
  session.on('outcome', done)
  try { await send(); console.log((await outcome).answer) }
  finally { clearTimeout(timer); session.off('outcome', done) }
}
try {
  const facts = await session.facts()
  await session.setModel(facts.model.effective)
  await session.setEffort(facts.effort_sent ?? 'max')
  await session.setMode(facts.permission_mode)
  await session.setSpawnSwitch('subagents', facts.spawn_switches?.subagents.on ?? true)
  await attempt(() => session.setKit(null))
  await session.pauseGate(false)
  await session.quiesce('prepare', 'sdk-example-pause-token')
  await session.quiesce('cancel', 'sdk-example-pause-token')
  await turn(() => session.send({ type: 'prompt', content: 'Say hello' }))
  await turn(() => session.sendPrompt('Summarise that'))
  await turn(() => session.steer('Name one next step'))
  await turn(() => session.followUp('Finish with a short summary'))
  await session.withdraw('not-queued')
  await session.sendShell('echo sdk')
  await attempt(() => session.sendNote('absent-agent', 'Hello'))
  await session.interrupt()
  await attempt(() => session.backgroundShell())
  await session.sendNow()
  await attempt(() => session.stopAgent('absent-agent'))
  await attempt(() => session.resumeAgent('absent-agent'))
  await session.mcpTools('absent-server')
  await session.mcpAction('absent-server', 'cancel-auth')
  await session.rewind({ user_message_id: 'absent-prompt', mode: 'code', dry_run: true })
  await session.request('session/file_restore', { action: 'undo', user_message_id: 'absent-prompt', dry_run: true })
  session.notify('credentials/changed', {})
  session.notifyCredentialsChanged()
  session.clearRows()
  await session.leave()
} finally { await session.close() }
```

## Inline tools and agents

```ts
import { defineTool, run } from 'mercury-cli-sdk'

const greeting = defineTool({
  name: 'greeting', description: 'Return a greeting',
  inputSchema: { type: 'object', properties: {} },
  execute: (_input, { signal }) => signal.aborted ? 'Cancelled' : 'Hello',
})
const result = await run({ prompt: 'Use greeting to say hello', tools: [greeting] }).outcome
console.log(result.status, result.answer)
```

- Both APIs own the authenticated loopback MCP server for `tools`, close it on exit or failed startup, and merge it with `mcp`.
- Tool names `mcp__sdk-tools__<name>` are added to `allowedTools` and existing inline custom-agent `tools` allowlists without mutating your options.
- `autoAllowTools: false` keeps serving but leaves permission grants to you; explicit denials still apply.
- An unanswered headless ask produces `blocked`.
- Every definition in `agentDefs` is read before anything starts: one that is not valid ends `run` and `connect` with a `MercuryError` that names the entry and the field (`agentDefs.reader.description: required`). A key written in another spelling of one the package knows is refused with the right one (`agentDefs.reader.disallowed_tools: the key is disallowedTools`); a key that resembles none, or one set aside with `_` or `-` at either end (`_model`), is passed on, and the rules in `tools` are Mercury's to read. `defineAgent(definition)` makes the same check on one definition.
- `serveTools(tools, name)` remains available for manually owned servers.
- Tool callbacks receive `{ signal }` for cooperative cancellation; keep the event loop running.
- What an inline tool throws is sent to the model as its text. To choose the words the model reads, return `{ content: [{ type: 'text', text: 'The file is locked; try again.' }], isError: true }` (the exported `ToolResult`); a plain string is the text of a result that is not an error.

## Prompt input

A prompt accepts text, readonly `InputBlock[]` or an `AsyncIterable<string | InputRow>`. Block and iterable prompts automatically use input rows and close stdin when complete. `textBlock(text)` builds text; `imageBlock(data, mediaType)` accepts base64 text, bytes (including Buffer), or `{ path }`.

For manual streaming use `input: 'rows'`, `send(row)` and `closeInput()`. On the rows interface the CLI writes nothing, not even `session`, until the first input row arrives, so `session` resolves once the first prompt is sent, and an interrupt asked before that, by `signal` or `interrupt()`, ends the process five seconds later when no row has been sent; `closeInput()` on a run that sent no row ends it without an outcome. `outcome` is the final run outcome; listen to individual outcome rows for multi-turn input.

## Structured output

`run<T>` and `session.prompt<T>` return `OutcomeRow<T>`. A `schema` accepts JSON Schema, JSON text, a schema file path or `structuredSchema(jsonSchema, decode)`, whose decoder infers T.

### Where a schema applies

On `run` it is the `--schema` flag and shapes every turn; on `connect` it travels on `initialize` and as the `--schema` flag, so it shapes every turn of the session on every Mercury version; `prompt(content, { schema })` sends that turn's schema on its prompt row and overrides the session's for that turn, so one session can ask for a different shape each turn, and a turn without one carries no `structured`.

### Per-turn schemas on an older Mercury

A per-turn schema needs a Mercury at or above its floor ([Works with Mercury](#works-with-mercury)): an older runner ignores the field, so the package refuses it before sending with ``MercuryError('per-turn schema needs Mercury 1.0.0-beta.41 or newer; this runner is 1.0.0-beta.40 — run `mercury update`')``, and `session.supports.perTurnSchema` beside `session.runnerVersion` says so in advance (`FEATURE_FLOORS` lists each floor; the version is read from the `initialize` answer, and an answer that already carries `file_checkpoints` counts as the newer wire).

### What is refused before a turn

Where the runner honours the schema, Mercury holds the model to it and settles the turn with `structured`; a schema that is not a JSON Schema is refused before anything is sent — the package itself refuses an unknown `type`, non-object `properties` and the other keywords its reader indexes into (`schemaProblem(schema)` returns the words), and the CLI refuses the rest with its own issue — so `run`, `prompt`, `steer`, `followUp`, `sendPrompt` or `connect` throws `MercurySchemaError` with the issue at path `schema` and `outcome` null, and no model turn is spent.

### What is checked after a turn

A completed `structured` is decoded by the descriptor and read once more by the package, so a replayed fixture is held to the same shape; a mismatch throws `MercurySchemaError` with exact `issues` and the raw `outcome`. That reading, which is `validate`'s, holds `type` (with `nullable`), `const`, `enum`, `properties`, `required`, `additionalProperties`, `propertyNames`, `items` (one schema, or a list read by position), `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `anyOf`, `oneOf` and a schema that is `true` or `false`, and says of a value what Mercury says for each of them; any other keyword (`allOf`, `not`, `pattern`, `minItems`, `$ref` and the rest) is held by Mercury alone, and the package takes a value as far as that keyword goes (a member of a `oneOf` that carries one is not counted among those that match). A generic alone is a type assertion, not validation.

## Launch options

`run` takes one object, `RunOptions`. `connect` takes the same options except `prompt`, `stdin` and `input`, and the [options of a session](#options-of-a-session); `prewarm` is `connect` with `warm: true`. `argvOf(options)` returns the command line a set of options builds, without starting anything.

### Options that set a flag

Each of these sets one flag of the `mercury` command line, and the words beside it are the CLI's own for that flag. On a session, `partial` is asked for on `initialize` and is no flag. `RUN_OPTIONS` is the command line as data: each entry that has a `field` is a row of this table.

| Option | Flag | What it does |
| --- | --- | --- |
| `debug` | `--debug` | Enable debug output (with an optional category filter) |
| `logFile` | `--log-file` | Write debug output to a file |
| `lean` | `--lean` | Minimal session: skips hooks, LSP, extensions, attribution, memory, background discovery, keychain reads and automatic project instructions. Supply context with --brief, --brief-add, --mcp and --allowed-tools; supply API-key settings with --config. |
| `input` | `--input` | Read JSON-line rows from stdin with run |
| `schema` | `--schema` | JSON schema for structured output |
| `partial` | `--partial` | Include partial rows while run streams |
| `sovereign` | `--sovereign` | Start in sovereign mode: no permission prompts at all (a deny rule still refuses) |
| `allowSovereign` | `--allow-sovereign` | Let the session switch into running without permission prompts (sovereign mode) later; it does not start there |
| `reasoningMode` | `--reasoning-mode` | Thinking mode |
| `maxTurns` | `--max-turns` | Maximum turns for a run |
| `budgetUsd` | `--budget` | The most a run may spend, in US dollars (2.50 is two dollars fifty); the turn ends when it is reached |
| `maxTime` | `--max-time` | The longest a run may take, in seconds or with a unit (600, 10m, 1h); once it is reached the turn ends at its next step and the outcome says so |
| `allowedTools` | `--allowed-tools` | Tools the model may use without asking, as rules: a tool name, or a tool with a pattern — Read, Bash(git \*), Edit(src/\*\*), mcp\_\_server\_\_tool |
| `toolset` | `--toolset` | Base tool set |
| `blockTools` | `--block-tools` | Tools the model may never use, in the same shape as --allowed-tools |
| `mcp` | `--mcp` | MCP server configs (JSON or file paths) |
| `onlyMcp` | `--only-mcp` | Only use MCP servers from --mcp |
| `brief` | `--brief` | Set the standing instructions the model reads before the conversation (the session system brief) |
| `briefFile` | `--brief-file` | Read the session system brief from a file |
| `defaultBrief` | `--default-brief` | Return a continued session to the default brief, forgetting the brief it was given |
| `briefAdd` | `--brief-add` | Append to the session system brief |
| `briefAddFile` | `--brief-add-file` | Append to the session system brief from a file |
| `mode` | `--mode` | Permission mode: default: asks before each action no rule already allows; dontAsk: never asks, what would have asked is refused; implement: file edits inside the project go ahead without asking; sovereign: no prompts at all, a deny rule still refuses; flow: everything runs except sudo, git push and history rewrites, publishing and deploying, and writes outside the project (the temp folders and this run's own scratch aside), which ask; apollo: the pre-flight interview, then one build on its own (apollo requires the cockpit or a host serving the session over mercury runner; mercury run alone refuses it) |
| `continue` | `--continue` | Continue the most recent conversation |
| `resume` | `--resume` | Resume a session by its id (a UUID) or its .jsonl transcript path |
| `fork` | `--fork` | Fork to a new session id on resume |
| `ephemeral` | `--ephemeral` | Keep nothing of the run: no transcript, no lineage row, no note for the next session, no journal line |
| `replayTo` | `--replay-to` | Truncate the resumed session at a message |
| `restoreFiles` | `--restore-files` | Rewind files to a user message |
| `model` | `--model` | The model for the session |
| `advise` | `--advise` | Turn on the second model that advises the working model (the advisor) from the run's first turn (at birth) — the headless form of /advise on; the advisor's master switch in Mercury's home folder for this run (the config home) must be on |
| `codeMode` | `--code-mode` | Start the session in code mode, where work that takes many tool calls is written as one Eval program — the flag form of /codemode; it runs in Flow or Sovereign mode (--mode flow or --sovereign) and is chosen at the start of a session, and a resumed session keeps what it was started with |
| `effort` | `--effort` | Reasoning effort level (low, medium, high, xhigh, max) |
| `agent` | `--agent` | The agent to run as |
| `providerPreview` | `--provider-preview` | Provider beta headers |
| `backupModel` | `--backup-model` | Fallback model when the primary is overloaded |
| `project` | `--project` | Start in this folder. Pass it before the command word (mercury --project \<dir> run …); later positions are refused |
| `config` | `--config` | Extra settings (path or inline JSON) |
| `sessionId` | `--session-id` | Use a specific session id |
| `title` | `--title` | Session title |
| `agentDefs` | `--agent-defs` | Extra agent definitions (JSON) |
| `configLayers` | `--config-layers` | Which settings sources may apply, comma-separated: user, project, local |
| `extensions` | `--extension` | An extension folder approved for this session only (repeatable) |
| `noCommands` | `--no-commands` | Disable all slash commands |
| `worktree` | `--worktree` | Run inside a managed worktree |

### Options of the package

| Option | What it does |
| --- | --- |
| `prompt` | The prompt: text, input blocks, or an async iterable of text and input rows. |
| `stdin` | Text written to the standard input of the run before it is closed; not with input: rows. |
| `tools` | Inline tools, served to the run by a loopback MCP server the package owns. |
| `autoAllowTools` | Whether the inline tools are added to allowedTools (the default); false leaves their permission to you. |
| `mercury` | The Mercury executable, or an array such as \[node, script]; without it the package finds the install. |
| `cwd` | The working directory of the Mercury process. |
| `env` | The whole environment of the Mercury process: it replaces the host environment, so spread process.env to keep PATH and HOME. |
| `maxRows` | The most rows kept in rows and in the unread buffer; the oldest are dropped and the session row is kept. |
| `extraArgs` | Flags added to the command line as they are. |
| `signal` | Aborting it interrupts the run. |
| `onStderr` | Called with each chunk the process writes to standard error. |

To add to the host's environment, spread it: `env: { ...process.env, MY_VAR: '1' }`.

### Options of a session

`connect` and `prewarm` take these beside the options above.

| Option | What it does |
| --- | --- |
| `timeoutMs` | The limit on initialization in milliseconds: the protocol deadline for initialize when absent; null waits without limit. |
| `signal` | Aborting it cancels a boot that never answers, and closes the session once it is connected. |
| `warm` | Start an unclaimed runner, to claim() before prompting. |
| `checkpoints` | Ask the runner to capture file checkpoints (the default); false does not ask. |
| `host` | The name and version of your host, sent on initialize. |
| `capabilities` | Capabilities declared on initialize; they override what the handlers imply. |
| `handlers` | Handlers for the requests the runner sends, keyed by method name. |
| `onPermissionRequest` | Answers a permission ask; without it an ask is denied. |
| `onElicitation` | Answers an elicitation of an MCP server; without it an elicitation is declined. |
| `onReadTextFile` | Serves the reads of the file tools from your buffers. |
| `onWriteTextFile` | Takes the writes of the file tools into your buffers. |

## How the SDK finds Mercury

Both APIs accept an explicit executable or prefix array such as `mercury: ['ssh', 'host', 'mercury']`. Otherwise discovery goes down these rungs:

1. `MERCURY_BIN`.
2. The managed install, read as Mercury's own command reads it: `current.txt` under `MERCURY_VERSIONS_DIR`, else `versions` in the Mercury home (`MERCURY_CONFIG_DIR`, `MERCURY_HOME` or `~/.mercury`; `%USERPROFILE%\.mercury` on Windows), whose version directory's `mercury.mjs` is run on the Node runtime vendored beside it.
3. `mercury` on PATH.
4. The stable command the installer writes (`~/.local/bin/mercury`; `%LOCALAPPDATA%\Mercury\bin\mercury.cmd` on Windows) and `~/.mercury/bin/mercury`.
5. On macOS and Linux, the Homebrew command (`$HOMEBREW_PREFIX/bin/mercury`, `/opt/homebrew/bin/mercury`, `/usr/local/bin/mercury`, `/home/linuxbrew/.linuxbrew/bin/mercury`), for a host launched with a stripped PATH (an empty PATH skips this rung).

No shell is involved: Mercury's managed command (`mercury`, `mercury.cmd`, `mercury.ps1`) resolves to that bundle, the Homebrew wrapper to the keg's `mercury.mjs` on its vendored runtime, an npm-style `.cmd` shim to its JavaScript entry point, and a `mercury.cmd` beside a `mercury.mjs` to that bundle; any other command shim requires an explicit `[node, script]` array, and a managed command whose install is missing is refused with the pointer file it looked for.

A relative executable with a slash (`./bin/mercury`) is resolved against `cwd`; on Windows the `env` keys are read without regard to case, so a spread of `process.env` (`Path`, `Pathext`) still resolves.

A `.mjs`, `.cjs` or `.js` executable such as a built `mercury.mjs` runs on `MERCURY_NODE` when set (one that names no executable file is refused by name, as the launcher refuses it), else the runtime bundled beside it under `vendor/node`, else `node` from PATH.

## Works with Mercury

The package is versioned apart from Mercury CLI. Each release is built and tested with one Mercury, named in the [changelog](https://github.com/Whq02/MercuryCLI/blob/main/sdk/CHANGELOG.md), and speaks protocol 1 of the runner to any other. A session opens on an older Mercury too: `initialize` refuses nothing below a floor, `session.runnerVersion` is the Mercury that answered, and `session.supports` says which of these requests that runner honours. A version the package cannot parse is held below no floor.

<!-- floors:start -->
| Asked of the runner | Needs Mercury | `session.supports` | On an older Mercury |
| --- | --- | --- | --- |
| A schema on one prompt: `prompt(content, { schema })`, `steer`, `followUp` and the `schema` of a prompt row | 1.0.0-beta.41 | `perTurnSchema` | The package refuses the prompt before it is sent and names both versions |
| File checkpoints asked for on `initialize`: `connect`, unless `checkpoints: false` | 1.0.0-beta.41 | `fileCheckpoints` | The runner captures none and its answer carries no `file_checkpoints` |
<!-- floors:end -->

`FEATURE_FLOORS` is this table as data. Two more things depend on the Mercury you run and are not requests of the package: model ids of the families `compat`, `local` and `huggingface` go through the CLI's resolver from Mercury 1.0.0-beta.42 ([Model selection](#model-selection)), and the Git Bash command file on Windows is written by Mercury 1.1.6. `mercury update` brings the newest Mercury; a newer one can send a member of a kind this package does not list, and the package reads on ([Rows](#rows)).

## Test without a model

```ts
import { run } from 'mercury-cli-sdk'
import { startFixtureServer, fixtureSessionRow, fixtureOutcomeRow } from 'mercury-cli-sdk/testing'

const fixture = await startFixtureServer({ rows: [fixtureSessionRow(), fixtureOutcomeRow({ answer: 'ok' })] })
try {
  const result = await run({ mercury: fixture.mercury, prompt: 'test' }).outcome
  if (result.answer !== 'ok') throw new Error('unexpected answer')
} finally { await fixture.close() }
```

`fixtureTurn(overrides, promptId)` builds a correlated turn/outcome pair. You can also replay `task.rows`. Fixtures validate rows and RPC replies before listening; `validate: false` is for deliberately malformed-wire tests. `methods` holds ordered `{ result, before?, after? }` or `{ error }` replies; before/after and `answers` contain RPC messages. `received` records inputs and `inputCount` delays replay. Missing methods return method-not-found. Fixtures use neither a CLI nor model credentials and do not simulate the CLI's internal behaviour.

## Inspect rows and schemas

The row guards narrow TypeScript types. Parsers return an `ok` result rather than throwing; `assertCompleted` and `validateOutcome` throw on an unsuccessful turn or a mismatched structured value respectively.

```ts
import * as sdk from 'mercury-cli-sdk'

const task = sdk.run({ input: 'rows' })
try {
  await task.ready
  const listener = (row: sdk.StreamRow) => { if (sdk.isOutcome(row)) console.log(row.answer) }
  task.on('row', listener)
  await task.sendPrompt([sdk.textBlock('Say hello')])
  task.closeInput()
  const outcome = sdk.assertCompleted(await task.outcome)
  task.off('row', listener)
  console.log(sdk.argvOf({ prompt: 'Say hello' }).args, sdk.outcomeFailed(outcome), sdk.outcomeErrorText(outcome), sdk.isRetryableOutcome(outcome))
  console.log(sdk.parseRow(JSON.stringify(outcome)), sdk.rowOf(outcome), sdk.inputRowOf({ type: 'prompt', content: 'Hi' }))
  console.log(sdk.isRowType('text'), sdk.isInputRowType('prompt'))
  console.log(task.rows.map(row => [sdk.isMainThread(row), sdk.isSessionRow(row), sdk.turnOpened(row), sdk.turnWaiting(row), sdk.mainThreadStep(row)]))
  const schema = sdk.structuredSchema({ type: 'string' }, value => String(value))
  console.log(sdk.schemaProblem(schema.jsonSchema), sdk.validate(schema.jsonSchema, 'hello'))
  console.log(sdk.validateOutcome({ ...outcome, structured: 'hello' }, schema).structured)
  console.log(sdk.schemaRefusal({ code: -32601, message: 'not a schema error' }))
  console.log(sdk.imageBlock('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCfQAAAAASUVORK5CYII=', 'image/png').media_type)
  console.log(sdk.allowPermission(), sdk.denyPermission('Read-only host'))
  console.log(sdk.defineAgent({ description: 'Reader', prompt: 'Read and report; do not edit' }))
  console.log(sdk.parseVersion('1.0.0'), sdk.compareVersions('1.0.0', '1.0.1'), sdk.runnerSupport(undefined))
  const tools = await sdk.serveTools([])
  try { tools.cancel() } finally { await tools.close() }
  task.clearRows()
} finally { await task.close() }
```

`MercuryRun.send(row)`, `sendPrompt`, `sendShell` and `sendNote` accept the same input shapes as the session methods above. `interrupt()`, `terminate()` and `kill()` signal only that run's child; await `exit` afterward. For example, `const task = run({ prompt: 'Inspect the project' }); task.interrupt(); await task.exit` cancels a run. Replace `interrupt()` with `terminate()` or `kill()` when graceful interruption is not enough. `clearRows()` clears retained rows and unread buffered rows, not listeners or the running turn.

## Errors

Every error the package raises extends `MercuryError`. A turn that ends without completing is not an error by itself: `outcome` resolves with its `status`, and `assertCompleted(outcome)` raises for it. Provider refusals, authentication errors, budget stops and repeated invalid structured output resolve a non-completed outcome; a CLI outcome with `status: 'refused'` throws `MercuryRefusal`. A status the package does not know counts as not completed, and an error class it does not know as not retryable. Check status rather than only exit code.

| Error | Raised when | What to do |
| --- | --- | --- |
| `MercurySpawnError` | The `mercury` process could not be started: no executable was found, or `cwd` does not exist. | Install Mercury CLI, or name the executable in the `mercury` option or `MERCURY_BIN`. When the message names the `env` option, spread the host's environment into it. `command` is what was tried. |
| `MercuryUsageError` | The CLI refused the command line (exit 2) before any row or answer. | The message is the CLI's own first line and names the option. `argvOf(options)` shows the command line that was built; `door` and `exit` are kept. |
| `MercuryExitError` | The process ended before a run wrote its outcome row, or before a session was closed. | `exit` holds the code or signal and everything written to standard error; the message quotes its last line. |
| `MercuryTimeoutError` | Initialization, a `prompt` wait with `timeoutMs`, or a request passed its deadline. | `method` and `timeoutMs` say which. Check `facts()` before sending the work again, then raise the limit. |
| `MercuryConnectionError` | The stream closed while the process stayed alive, or a call was made during or after `close()`. | Connect again before sending more work. |
| `MercuryRefusal` | Mercury refused the request: an outcome with `status: 'refused'` (`outcome` is the row), or a refused request (`code` and `data` are set, `outcome` is null). | The message is Mercury's reason and `errorClass` its kind. Change the request before sending it again. |
| `MercuryOutcomeError` | `assertCompleted(outcome)` met a turn that did not complete, an unanswered permission ask included. | `outcome`, `errorClass` and `detail` are kept. A `blocked` turn names the tool that asked: approve it at launch with `allowedTools: ['Write']`, or host the session with `connect` and answer in `onPermissionRequest`. Class `auth` means no provider is signed in. `isRetryableOutcome(error.outcome)` says whether the same request can succeed later. |
| `MercurySchemaError` | A `schema` is not a JSON Schema (raised before anything is sent; `outcome` is null), or a completed `structured` does not match its schema (`outcome` is the raw row). | `issues` holds each path and what was wrong there. |
| `MercuryWireError` | With `sent` false: a line from the process was not a row or message the package knows, or a known row or notification was malformed. With `sent` true: the params or the input row given to `request`, `notify`, `send` and the methods built on them (`interrupt`, `sendPrompt` and the like) are not what the wire takes; it is raised before anything is sent. | `issues` holds each place and the value found, `rowType` the method or the row's type, and `line` the text. With `sent` true the message names the method or the row: fix the call. With `sent` false, make sure the executable is Mercury; when it is, update the older of the package and Mercury (`mercury update`). |
| `MercuryError` | The base class. Raised itself for a call the package refuses before sending (a prompt on an unclaimed session, a per-turn schema on a runner below its floor, an agent definition that is not valid, an executable it cannot resolve) and for a request the runner answers with an error that is not a refusal (`code` and `data` are set). | Catch it last. The message says what to change. |

The message of a `MercuryOutcomeError` names the tool and how to grant permission or attach a host in the CLI's own words, then in the package's: `allowedTools` with the tools that Mercury's words and the turn's `denials` both name, a `mode` that does not stop there, or `connect` with `onPermissionRequest`; for a question nobody answered, answering it in `onPermissionRequest` with `input.answers`. For class `auth` it names `mercury auth login`, `mercury auth status` and `mercury models`. `error.outcome` and `error.detail` are the row as it came. The SDK does not grant permission automatically.

```ts
import { run, assertCompleted, MercuryOutcomeError } from 'mercury-cli-sdk'

try {
  const outcome = await run({ prompt: 'Write a greeting to hello.txt' }).outcome
  console.log(assertCompleted(outcome).answer)
} catch (error) {
  if (!(error instanceof MercuryOutcomeError)) throw error
  console.error(error.outcome.status, error.message)
}
```

### Timeouts

`connect({ timeoutMs })` and `prewarm({ timeoutMs })` bound initialization; without `timeoutMs` they use the protocol's deadline for `initialize` (`METHODS.initialize.deadlineMs`, 90 seconds), and `timeoutMs: null` waits without limit. When the time passes, the runner process is ended and `MercuryTimeoutError` is thrown.

`prompt(content, { timeoutMs })` bounds the whole wait, including queue acceptance; it does not stop the turn unless `interruptOnAbort: true` is supplied. A late acceptance still triggers that requested interrupt. `MercuryTimeoutError` carries `method` and `timeoutMs`. Check `facts()` before resending work that may already have been accepted.

Requests use the protocol's deadline unless `deadlineMs` overrides it; prompts and `leave` have no default deadline. Use `request('session/leave', {}, { deadlineMs: 30000 })` to bound a leave.

### A closed connection

`MercuryConnectionError` means the stream closed while the process remained alive, or a call was made during/after `close()`. Reconnect before sending more work. All pending requests and row iterators settle on a broken connection; normal `close()` ends iterators. Malformed known notifications raise `MercuryWireError`; unknown future notifications remain available through `on('notification', listener)`.

## If it does not work

- **`SyntaxError: Cannot use import statement outside a module`.** Node.js is reading your file as CommonJS. Set `"type": "module"` in `package.json` or name the file `.mjs`.
- **`ERR_REQUIRE_ESM`.** `require('mercury-cli-sdk')` needs Node.js 22.12 or later; on an earlier 22, use `await import('mercury-cli-sdk')`.
- **`Cannot find type definition file for 'node'`.** The declarations use Node.js types: `npm install --save-dev @types/node`.
- **`MercurySpawnError: could not start "mercury"`.** Mercury CLI is not installed, or not where the SDK looks. Run `mercury --version` in the environment your program runs in: a service or an editor can start it with another `PATH`. `MERCURY_BIN` or the `mercury` option names the executable outright. When the message names the `env` option, the environment you passed has no `PATH`: `env: { ...process.env, MY_VAR: '1' }` keeps the host's.
- **`MercuryExitError` with `libatomic.so.1: cannot open shared object file`.** Linux needs the `libatomic` library: `apt-get install libatomic1` on Debian and Ubuntu; the package is `libatomic` on Fedora and RHEL.
- **Status `failed` with error class `auth`.** No provider is signed in. `mercury auth login` signs one in; `mercury auth status` shows it.
- **An agent of `agentDefs` is not in the session.** Mercury reads the rules in a definition's `tools` and the keywords of its `outputSchema` itself: a rule or a keyword it does not take (a `format`, a fractional `minLength`) leaves the session without the agents. The `agents` of the `session` row lists the ones that started.
- **Status `blocked`.** A tool asked for permission and nothing answered. Approve it at launch with `allowedTools`, or host the session with `connect` and answer in `onPermissionRequest`.
- **The run waits and prints nothing.** It can be waiting through the CLI's retries of a rate limit. Bound it with `maxTime` and watch the `wait` rows, as in [Bound retries and show progress](#bound-retries-and-show-progress).
- **The program does not end.** A session is still open. Call `await session.close()` in `finally`, or declare the session with `await using`.
- **`MercuryTimeoutError: initialize`.** The runner did not answer within 90 seconds. Check that `mercury --version` answers, then pass a longer `timeoutMs`.
- **Anything else.** [Reporting a problem](https://mercury-cli.ai/docs/reporting-a-problem/) says what to include; the issue tracker is [github.com/Whq02/MercuryCLI/issues](https://github.com/Whq02/MercuryCLI/issues).

## Signals and cleanup

### Standard error

`stderr` holds what the child has written to standard error so far, read as text with `\r\n` normalised to `\n` (a Windows child's line endings included) so `exit.stderr`, the handle and the chunks agree; `onStderr` (or an `on('stderr', …)` listener) receives each chunk as it arrives, on both APIs.

### Interrupt, terminate and kill

`signal` interrupts a run. `interrupt`, `terminate` and `kill` are synchronous and signal the child with SIGINT, SIGTERM and SIGKILL; the exit is awaited through `exit`. An interrupt asked before the `session` row waits for that row, so that a CLI still starting ends its turn as `interrupted`; when none has come five seconds later, the process is ended as `terminate` ends it and `outcome` rejects with `MercuryExitError`. An interrupt the package sent always settles the turn as an `interrupted` outcome: the CLI writes that row itself where SIGINT reaches it, and where the child ends by the signal before writing one (Windows delivers no signal, so Node ends the process and reports `signal: 'SIGINT'`) the package completes the turn with an `interrupted` outcome row folded from the rows it received. A signal the package did not send, and `terminate` or `kill`, surface as `MercuryExitError` when the child ends without an outcome row; a CLI that catches the signal mid-turn (SIGTERM on macOS and Linux) writes its own `interrupted` outcome, and the run resolves with it.

### Closing

Close handles in finally or with `await using`; `close` ends stdin, escalates after five seconds to termination, and after ten to killing. Normal host exit sends SIGTERM to live children; an unhandled killing signal cannot run cleanup, so long-running hosts should handle SIGTERM and close sessions.

## Rows

A kind (a `status`, a `state`, an error `class`) can gain a member in any release, and a newer Mercury can send one this package does not list: match with a default. A constant in what is received is read as a list of one (a `reason`, a flag), except a number (`protocol`, `schema`) and the field that tells the members of a union apart. `parseRow`, `rowOf`, `inputRowOf` and `validate` use generated schemas. `parent_call_id` names the call a row happened under: a crewmate's launch, or the Eval call whose cell made the call. `isMainThread` tells those rows from the main thread's. Unknown types become `unknown_row` with `original_type`, raw payload and envelope; known extra fields are preserved. Schema-version changes and malformed known rows are rejected.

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

- `connect` and `prewarm` give up on initialization after the protocol's deadline for `initialize` (90 seconds) with `MercuryTimeoutError`; pass `timeoutMs: null` to wait without limit, as 0.2 did.
- The queue-item origin kind `coordinator` is no longer in the `session/facts` types; a Mercury older than 1.1.6 can still send it, so treat an origin kind you do not name as unknown.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.
- A listener that throws, or an async listener whose promise rejects, fails that run or session with `MercuryError('a listener for <type> raised …')`; in 0.2 a throw was an uncaught exception in the host (`run`) or the caller's own error (`connect`), and a rejection was unhandled. A `stderr`, `end` or `error` listener that fails is a process warning and the run goes on. A promise a listener returns is watched even when you attached your own catch to it: return nothing from a listener whose failures you handle yourself.
- `agentDefs` is typed `Record<string, AgentDefinition>` and every definition is read before anything starts: a misspelt key in a literal is a compile error, and a definition that is not valid ends `run` and `connect` with `MercuryError: an agent definition is not valid: agentDefs.reader.description: required (…)`; 0.2 started Mercury, which then started with none of the agents. A key written in another spelling of one the package knows is refused with the right one (`agentDefs.reader.disallowed_tools: the key is disallowedTools`); 0.2 sent it and Mercury did not read it. A key set aside with `_` or `-` at either end (`_model`) is passed on as before. Definitions held as `Record<string, unknown>` need the type; `agentDefs` given as JSON text is refused, pass the object.
- A schema with an empty `anyOf`, `oneOf`, `enum` or `type` list is refused before anything is sent, with `MercurySchemaError`.
- `isRetryableOutcome` no longer says yes to the catch-all error class `model`: `rate_limit`, `server`, `idle_timeout` and `cut` remain.
- `StructuredSchema#jsonSchema` and `ToolDefinition#inputSchema` are typed `object` (the exported `AnyJsonSchema`), no longer `JsonSchema`; code that read `.properties` on either needs a cast.
- `rowOf` and `parseRow` read a row as the package itself reads it: a member of a known kind that they do not list passes. To hold a recorded row strictly, use `validate(ROW_SCHEMAS[type], row)`.
- The words of an issue (`Issue.message`) carry the value found, a long one cut at 60 characters: `expected string, found number 5` where 0.2 said `expected string, found number`. Code that matched the earlier words needs the new ones.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

Every release, and the Mercury it was built and tested with, is in the [changelog](https://github.com/Whq02/MercuryCLI/blob/main/sdk/CHANGELOG.md).

## Licence

Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) (`Apache-2.0`); the package carries the text in its `LICENSE` file. The Mercury CLI is licensed under the same licence.
