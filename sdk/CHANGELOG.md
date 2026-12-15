# Changelog

`mercury-cli-sdk` for TypeScript, newest release first. The package is versioned separately from Mercury CLI; each entry names the Mercury it was built and tested with.

## 0.4.1

Built and tested with Mercury 1.1.8.

- The published 0.4.0 notes incorrectly said that reporting key times with `session/screen_companion` prevents typing in a host’s message bar from pausing Computer actions. On macOS and Windows, that typing can still pause an action. The request reports timestamps, not the keys themselves. Mercury’s built-in Computer Pilot handles its bar’s keys before this check.
- Updated the help for `codeMode`. With Mercury 1.1.8, `/codemode` can switch Code mode between turns, and a resumed chat keeps the last choice. The SDK wire format is unchanged.

## 0.4.0

Built and tested with Mercury 1.1.7.

### What a 0.3 caller changes

- Mercury 1.1.7 writes no note for the next session when a hosted session ends, so the `close` row is gone from the package: `CloseRow`, the `close` member of `Row` and of `ROW_TYPES`, and `on('close', …)`. A Mercury older than 1.1.7 still sends the row; it arrives as `unknown_row` with `original_type: 'close'`.
- `leave()` writes no note: with Mercury 1.1.7 it resolves to `{ ledger, note: 'none' }`, and `noteChars` is no longer in the result of `session/leave`. An older Mercury may still answer `note: 'stored'` or `'skipped'`. For a note, send `/handoff` as a prompt before `leave()`; that turn's `outcome` carries the note as its `answer`.
- A value is held to a caller's schema as Mercury holds it, for every keyword the package reads: a value that more than one member of a `oneOf` takes is refused (`matches 2 of 2 shapes where exactly one may match`; the count is of the members whose every keyword the package reads), a keyword that stands beside `anyOf` or `oneOf` is read, as are the two when both stand, and a schema that is `false` takes no value (`no value is allowed here`). `validate` returns those issues, and a replayed fixture or a recorded outcome the schema does not take is refused with `MercurySchemaError`.
- An interrupt asked before the `session` row, by `interrupt()` or by the `signal` option, waits five seconds for that row. When none has come, the process is ended as `terminate()` ends it and `outcome` rejects with `MercuryExitError`. With `input: 'rows'` the `session` row follows the first input row, so an interrupt asked before any row is sent ends the process five seconds later.
- Mercury 1.1.7 writes a `tool_start` row when a call begins to run: a call of the main thread, or a call a cell makes, whose `tool_start` carries `parent_call_id` like the call it announces. It arrives typed (`ToolStartRow`, `on('tool_start', …)`), no longer as `unknown_row`; if you match `ROW_TYPES` or the `type` of a `Row` to the last member, name it.

### Added

- In `session/facts`, `usage.openai_observed` and `usage.anthropicObserved` may include `windowsAtMs`, the time in milliseconds since the Unix epoch when the provider stated the set of usage windows. A stamped set with no windows means none were stated; an older runner can omit the timestamp.
- `usage.anthropicObserved` can include `sevenDayOpus` and `sevenDaySonnet`. Each window can name its `source` (`endpoint` or `headers`). `usage.anthropic_window` can report `utilization`, `onExtraUsage` and `overageStatus`. `usage.limit_warning` can include a `key` for grouping notices and, for Anthropic, the `claim` and `observedAtMs` of the warning.
- `codeMode` starts a run or a hosted session in code mode when the session starts in Flow or Sovereign mode (`mode: 'flow'` or `sovereign`); in another mode the session starts without it and a `notice` row says so (Mercury 1.1.7 and later; an older Mercury refuses the flag).
- With Mercury 1.1.7 each call a cell makes appears as a `tool_call` row and a `tool_result` row under the Eval call (`parent_call_id` is the Eval call's `call_id`); the result row's `output` is cut to the first and last of its text around a mark when it is long, and `input` is whole.
- `nullable: true` beside `type` in a caller's schema takes `null`, as Mercury does.
- With Mercury 1.1.7 a `permission/request` carries `request_id`, the ask's own id (a UUID that the session's rows for the ask carry), for an ask of the main thread about a call the session records, and `virtual: true` for an ask about a call the session records nowhere (a tool an Eval cell calls, a project check). An answer may carry `by`, who answered: `phone:<device>` for a paired phone, `timeout` when nobody answered in time, `nobody` when the ask was withdrawn unanswered; any other value, or none, is an answer at the terminal. Mercury writes it into the session's row for the ask's leaving.
- With Mercury 1.1.7 a host that shows the person a message bar of its own while the Computer tool works tells the session, with `session/screen_companion`, when that bar took a key: `took` lists the times, in milliseconds since 1970 UTC, at which a key went down, came up or changed a modifier in the bar, and nothing of the keys themselves. On macOS and Windows, typing delivered to a host's own bar can pause Computer actions. Reporting those times does not exempt the keys on the current native driver. Mercury's built-in Computer Pilot takes its keys before that check. The runner accepts times up to one second old and treats them as current for five seconds from the key event. It does not persist them. The result is empty.

### Fixed

- `startFixtureServer` of `mercury-cli-sdk/testing` stays up when a connection to it is reset, as the process of an ended run or session leaves it on Windows; in 0.3 the reset ended the host process with `read ECONNRESET`.

### Documentation

- "What is checked after a turn" names every keyword the package's reading of a value holds; any other keyword is held by Mercury alone.
- "Interrupt, terminate and kill", "Prompt input" and the line an editor shows for `interrupt()` say what an interrupt asked before the `session` row does.
- "Rows" says what `parent_call_id` names.

## 0.3.0

Built and tested with Mercury 1.1.6.

### What a 0.2 caller changes

- `connect` and `prewarm` give up on initialization after the protocol's deadline for `initialize` (90 seconds) with `MercuryTimeoutError`. To wait without limit, as 0.2 did, pass `timeoutMs: null`:

  ```ts
  const session = await connect({ timeoutMs: null })
  ```

- The queue-item origin kind `coordinator` is no longer in the `session/facts` types; a Mercury older than 1.1.6 can still send it, so treat an origin kind you do not name as unknown.
- A listener that throws, or an async listener whose promise rejects, fails that run or session with `MercuryError('a listener for <type> raised …')`; in 0.2 a throw was an uncaught exception in the host (`run`) or the caller's own error (`connect`), and a rejection was unhandled. A `stderr`, `end` or `error` listener that fails is a process warning and the run goes on. A promise a listener returns is watched even when you attached your own catch to it: return nothing from a listener whose failures you handle yourself.
- `agentDefs` is typed `Record<string, AgentDefinition>` and every definition is read before anything starts: a misspelt key in a literal is a compile error, and a definition that is not valid ends `run` and `connect` with `MercuryError: an agent definition is not valid: agentDefs.reader.description: required (…)`; 0.2 started Mercury, which then started with none of the agents. A key written in another spelling of one the package knows is refused with the right one (`agentDefs.reader.disallowed_tools: the key is disallowedTools`); 0.2 sent it and Mercury did not read it. A key set aside with `_` or `-` at either end (`_model`) is passed on as before. Definitions held as `Record<string, unknown>` need the type; `agentDefs` given as JSON text is refused, pass the object.
- A schema with an empty `anyOf`, `oneOf`, `enum` or `type` list is refused before anything is sent, with `MercurySchemaError`.
- `isRetryableOutcome` no longer says yes to the catch-all error class `model`: `rate_limit`, `server`, `idle_timeout` and `cut` remain.
- `StructuredSchema#jsonSchema` and `ToolDefinition#inputSchema` are typed `object` (the exported `AnyJsonSchema`), no longer `JsonSchema`; code that read `.properties` on either needs a cast.
- `rowOf` and `parseRow` read a row as the package itself reads it: a member of a known kind that they do not list passes. To hold a recorded row strictly, use `validate(ROW_SCHEMAS[type], row)`.
- The words of an issue (`Issue.message`) carry the value found, a long one cut at 60 characters: `expected string, found number 5` where 0.2 said `expected string, found number`. Code that matched the earlier words needs the new ones.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.

### Added

- A member the package does not list, in a row, a result or an ask, is read and passed on; 0.2 ended the run with `MercuryWireError`. A status the package does not know counts as not completed, an error class it does not know as not retryable.
- `schema`, `inputSchema` and `structuredSchema` take any JSON Schema object (`description`, `default`, `$ref`, a numeric `enum`, a schema held in a variable or typed by a library); a draft-07 tuple (`items: [...]`) is accepted.
- A listener may be async: its promise is run.
- A session has a `warning` event: an answer of a handler that was not sent, or a request of the runner this package could not read or does not know; the session goes on. `error` on a session stays its end. For an answer that was not sent, the runner is told the method and the place; the words with the value found are the host's, on `warning`.
- `session/set_kit` answered with `applied: false` resolves with that receipt.
- The message of `MercuryOutcomeError` for a blocked turn or a turn with no provider signed in ends with the package's own way out: `allowedTools` with the tools that Mercury's words and the turn's `denials` both name, a `mode`, or `connect` with `onPermissionRequest`; `mercury auth login`.
- `AgentDefinition` has `outputSchema` and `schemaMode`; `defineAgent` names the field that is missing or wrong, and takes a description or prompt of spaces alone as Mercury does.
- What a handler hands back of what it was asked is read as it was received: returning an ask's `suggestions` as `rules` works with a member the package does not list. `MercuryWireError` has `sent`, true when the message at fault is one the host was about to send.
- A caller's schema: an object or a list under `enum` or `const` is compared by value, `patternProperties` beside `additionalProperties: false` refuses no key, and `prefixItems` is read by position.
- Params or an input row that are not what the wire takes are refused before anything is sent, with a `MercuryWireError` whose `sent` is true and whose message names the method or the row, the place and the value: `turn/interrupt: the params are not what the method takes: hard: expected boolean, found string "yes"`.
- On Linux, when Mercury's Node cannot start for want of the `libatomic` library, the error names the package to install.
- Each entry of `RUN_OPTIONS` has `help`, the CLI's own line for the flag, and `field`, the option that sets it (`maxTurns` for `--max-turns`).
- When a command is not found and the `env` option given has no `PATH`, the error says so and shows how to keep the host's environment.
- The wire types follow Mercury 1.1.6: the `cloud_seat/ask` request a host may answer, the language-server facts, a seat's cloud target and the `cloud` author role.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

### Documentation

- The README opens with what a caller needs before starting, the install line and a Quickstart that names its file and the line that runs it. Errors are a table of when each is raised and what to do, and a list says what to check when a first run does not work.
- Every public member of the run and session classes and of the error classes, and every option of `run`, `connect`, `prompt` and `request`, carries a line an editor shows on hover; an option that sets a flag shows the flag and the CLI's own words for it.
- "Launch options" lists every option: the ones that set a flag with the flag and the CLI's own words, the package's own, and the ones of a session.

## 0.2.0

Released 17 November 2026.
