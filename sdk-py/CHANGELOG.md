# Changelog

`mercury-cli-sdk` for Python, newest release first. The package is versioned separately from Mercury CLI; each entry names the Mercury it was built and tested with.

## 0.4.1

Built and tested with Mercury 1.1.8.

- The published 0.4.0 notes incorrectly said that reporting key times with `session/screen_companion` prevents typing in a host’s message bar from pausing Computer actions. On macOS and Windows, that typing can still pause an action. The request reports timestamps, not the keys themselves. Mercury’s built-in Computer Pilot handles its bar’s keys before this check.
- Updated the help for `code_mode`. With Mercury 1.1.8, `/codemode` can switch Code mode between turns, and a resumed chat keeps the last choice. The SDK wire format is unchanged.

## 0.4.0

Built and tested with Mercury 1.1.7.

### What a 0.3 caller changes

- Mercury 1.1.7 writes no note for the next session when a hosted session ends, so the `close` row is gone from the package: `CloseRow`, the `close` member of `Row` and of `ROW_TYPES`, and `on('close', …)`. A Mercury older than 1.1.7 still sends the row; it arrives as `unknown_row` with `original_type` `'close'`.
- `leave()` writes no note: with Mercury 1.1.7 it returns `ledger` and `note` `'none'`, and `noteChars` is no longer in `SessionLeaveResult`. An older Mercury may still answer `note` `'stored'` or `'skipped'`. For a note, send `/handoff` as a prompt before `leave()`; that turn's `outcome` carries the note as its `answer`.
- A value is held to a caller's schema as Mercury holds it, for every keyword the package reads: a value that more than one member of a `oneOf` takes is refused (`matches 2 of 2 shapes where exactly one may match`; the count is of the members whose every keyword the package reads), a keyword that stands beside `anyOf` or `oneOf` is read, as are the two when both stand, and a schema that is `false` takes no value (`no value is allowed here`). `validate` returns those issues, and a replayed fixture or a recorded outcome the schema does not take is refused with `MercurySchemaError`.
- Under `const` and `enum`, a list or an object is compared member by member, and one that holds `True` is not equal to one that holds `1` in its place.
- An interrupt asked before the `session` row, by `interrupt()` or by the `cancel` event, waits five seconds for that row. When none has come, the process is ended as `terminate()` ends it and `outcome` raises `MercuryExitError`. With `input='rows'` the `session` row follows the first input row, so an interrupt asked before any row is sent ends the process five seconds later.
- `run_sync` with `timeout` and `interrupt_on_timeout=True` returns the `interrupted` outcome or raises `MercuryTimeoutError`: a run still going five seconds after the limit is terminated, and one that ends with no outcome row raises `MercuryTimeoutError` with the exit error as its `__cause__`, where 0.3 raised that exit error.
- Mercury 1.1.7 writes a `tool_start` row when a call begins to run: a call of the main thread, or a call a cell makes, whose `tool_start` carries `parent_call_id` like the call it announces. It arrives typed (`ToolStartRow`, `on('tool_start', …)`), no longer as `unknown_row`; if you match `ROW_TYPES` or the `type` of a `Row` to the last member, name it.

### Added

- In `session/facts`, `usage.openai_observed` and `usage.anthropicObserved` may include `windowsAtMs`, the time in milliseconds since the Unix epoch when the provider stated the set of usage windows. A stamped set with no windows means none were stated; an older runner can omit the timestamp.
- `usage.anthropicObserved` can include `sevenDayOpus` and `sevenDaySonnet`. Each window can name its `source` (`endpoint` or `headers`). `usage.anthropic_window` can report `utilization`, `onExtraUsage` and `overageStatus`. `usage.limit_warning` can include a `key` for grouping notices and, for Anthropic, the `claim` and `observedAtMs` of the warning.
- `code_mode` starts a run or a hosted session in code mode when the session starts in Flow or Sovereign mode (`mode='flow'` or `sovereign`); in another mode the session starts without it and a `notice` row says so (Mercury 1.1.7 and later; an older Mercury refuses the flag).
- With Mercury 1.1.7 each call a cell makes appears as a `tool_call` row and a `tool_result` row under the Eval call (`parent_call_id` is the Eval call's `call_id`); the result row's `output` is cut to the first and last of its text around a mark when it is long, and `input` is whole.
- `nullable: true` beside `type` in a caller's schema takes `None`, as Mercury does.
- With Mercury 1.1.7 a `permission/request` carries `request_id`, the ask's own id (a UUID that the session's rows for the ask carry), for an ask of the main thread about a call the session records, and `virtual: true` for an ask about a call the session records nowhere (a tool an Eval cell calls, a project check). An answer may carry `by`, who answered: `phone:<device>` for a paired phone, `timeout` when nobody answered in time, `nobody` when the ask was withdrawn unanswered; any other value, or none, is an answer at the terminal. Mercury writes it into the session's row for the ask's leaving.
- With `max_rows`, the rows of a run or a session that nobody has read yet are kept at one step for each row that arrives, however many are held.
- With Mercury 1.1.7 a host that shows the person a message bar of its own while the Computer tool works tells the session, with `session/screen_companion`, when that bar took a key: `took` lists the times, in milliseconds since 1970 UTC, at which a key went down, came up or changed a modifier in the bar, and nothing of the keys themselves. On macOS and Windows, typing delivered to a host's own bar can pause Computer actions. Reporting those times does not exempt the keys on the current native driver. Mercury's built-in Computer Pilot takes its keys before that check. The runner accepts times up to one second old and treats them as current for five seconds from the key event. It does not persist them. The result is empty.

### Documentation

- "What is checked after a turn" names every keyword the package's reading of a value holds, and says what `type: integer` takes; any other keyword is held by Mercury alone.
- "Interrupt, terminate and kill", "Prompt input", "Options of the package" and the docstring of `interrupt()` say what an interrupt asked before the `session` row does, and what `run_sync` does at its time limit.
- "Rows" says what `parent_call_id` names.

## 0.3.0

Built and tested with Mercury 1.1.6.

### What a 0.2 caller changes

- `connect`, `connect_sync` and `prewarm` give up on initialization after the protocol's deadline for `initialize` (90 seconds) with `MercuryTimeoutError`. To wait without limit, as 0.2 did, pass `timeout=None`:

  ```python
  session = await connect(timeout=None)
  ```

- The queue-item origin kind `coordinator` is no longer in the `session/facts` types; a Mercury older than 1.1.6 can still send it, so treat an origin kind you do not name as unknown.
- The members of a union are named for what they hold (`InputBlockText`, `InputBlockImage`, `PermissionRequestResultAllow`, `PermissionRequestResultDeny`, `QueueAddResultAccepted`), no longer `…Choice0`, `…Choice1`. Rename what you import; the table at the end of this entry lists every old and new name.
- `send_prompt`, `send_shell`, `send_note` and `interrupt` take typed keywords, the optional fields of their row or params (`id`, `priority`, `schema`, `sent_at`, `origin`; `hard`, `op_id`, `turn_id`), on the session, the synchronous session and the run: a misspelt keyword is a checker error, and at run time it raises `TypeError` with nothing sent (`send_prompt() got an unexpected keyword argument 'priorty'. Did you mean 'priority'?`), as `run` and `connect` do; 0.2 sent it and the runner dropped it. A field of a newer Mercury that this package does not list is still sent with `send({...})`, which takes the whole row. `session.request` and `session.notify` take the methods the wire has; an unknown name is a checker error.
- An `async def` listener is run: 0.2 called it and dropped what it returned, so its body never ran. One that fails ends that run or session with `MercuryError('a listener for <type> raised …')`, as a listener that raises does; a `stderr`, `end` or `error` listener that fails is logged and the run goes on. `close()` waits up to five seconds for async listeners still running.
- `agent_defs` is typed `dict[str, AgentDefinition]`, with `instructionProfile`, `memory` and `isolation` typed by their values, and every definition is read before anything starts: a misspelt key in a literal is a checker error, and a definition that is not valid ends `run` and `connect` with `MercuryError: an agent definition is not valid: agent_defs.reader.description: required (…)`; 0.2 started Mercury, which then started with none of the agents. A key written in another spelling of one the package knows is refused with the right one (`agent_defs.reader.disallowed_tools: the key is disallowedTools`); 0.2 sent it and Mercury did not read it, so an agent meant to be barred from a tool ran with it. A key set aside with `_` or `-` at either end (`_model`) is passed on as before. `agent_defs` given as JSON text is refused, pass the dictionary.
- A schema with an empty `anyOf`, `oneOf`, `enum` or `type` list is refused before anything is sent, with `MercurySchemaError`.
- The `mode` of `rewind` is `Literal['code', 'conversation', 'both']` and `RUNNER_PROTOCOL` is `Literal[1]`: a `str` variable passed as `mode` needs narrowing.
- `is_retryable_outcome` no longer says yes to the catch-all error class `model`: `rate_limit`, `server`, `idle_timeout` and `cut` remain.
- `row_of` and `parse_row` read a row as the package itself reads it: a member of a known kind that they do not list passes. To hold a recorded row strictly, use `validate(ROW_SCHEMAS[type], row)`.
- The words of `Issue.message` carry the value found, a long one cut at 60 characters (`expected string, found number 5`); code that matched the earlier words needs the new ones.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.

### Added

- A member the package does not list, in a row, a result or an ask, is read and passed on; 0.2 ended the run with `MercuryWireError`. A status the package does not know counts as not completed, an error class it does not know as not retryable.
- `schema`, a tool's input schema and `structured_schema` take any JSON Schema object (`description`, `default`, `$ref`, a numeric `enum`, a schema held in a variable or typed by a library); a draft-07 tuple (`items: [...]`) is accepted.
- A listener may return any awaitable, and it is run; a task or future a listener returns is left alone.
- A session has a `warning` event: an answer of a handler that was not sent, or a request of the runner this package could not read or does not know; the session goes on. `error` on a session stays its end. For an answer that was not sent, the runner is told the method and the place; the words with the value found are the host's, on `warning`.
- `session/set_kit` answered with `applied: false` returns that receipt.
- The message of `MercuryOutcomeError` for a blocked turn or a turn with no provider signed in ends with the package's own way out: `allowed_tools` with the tools that Mercury's words and the turn's `denials` both name, a `mode`, or `connect` with `on_permission_request`; `mercury auth login`.
- `AgentDefinition` has `outputSchema` and `schemaMode`; `define_agent` names the field that is missing or wrong, and takes a description or prompt of spaces alone as Mercury does.
- What a handler hands back of what it was asked is read as it was received: returning an ask's `suggestions` as `rules` works with a member the package does not list. `MercuryWireError` has `sent`, true when the message at fault is one the host was about to send.
- A caller's schema: `patternProperties` beside `additionalProperties: false` refuses no key, and `prefixItems` is read by position.
- Params or an input row that are not what the wire takes are refused before anything is sent, with a `MercuryWireError` whose `sent` is true and whose message names the method or the row, the place and the value: `turn/interrupt: the params are not what the method takes: hard: expected boolean, found string "yes"`.
- On Linux, when Mercury's Node cannot start for want of the `libatomic` library, the error names the package to install.
- Each entry of `RUN_OPTIONS` has `help`, the CLI's own line for the flag, and `field`, the option that sets it (`max_turns` for `--max-turns`).
- When a command is not found and the `env` option given has no `PATH`, the error says so and shows how to keep the host's environment.
- `text_block` returns `InputBlockText` and `image_block` returns `InputBlockImage`; `allow_permission` and `deny_permission` return `PermissionRequestResultAllow` and `PermissionRequestResultDeny`. A prompt of blocks may be any sequence: a tuple works.
- A failed `run_sync` raises the error of the run alone.
- The wire types follow Mercury 1.1.6: the `cloud_seat/ask` request a host may answer, the language-server facts, a seat's cloud target and the `cloud` author role.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

### Documentation

- The README opens with what a caller needs before starting, the install line and a Quickstart that names its file and the line that runs it. Errors are a table of when each is raised and what to do, and a list says what to check when a first run does not work.
- The README's examples carry their annotations and are clean under a strict type checker as printed.
- "Launch options" lists every option: the ones that set a flag with the flag and the CLI's own words, the package's own, and the ones of a session; it names `run_sync`'s `timeout` and `interrupt_on_timeout`.

### Package

- The wheel is compressed.

### Renamed union members

Every numbered union member name of 0.2.0, and the name that holds the same shape in 0.3.0.

| 0.2.0 name | 0.3.0 name |
| --- | --- |
| `HookEndingChoice0` | `HookEndingOk` |
| `HookEndingChoice1` | `HookEndingFailed` |
| `InputBlockChoice0` | `InputBlockText` |
| `InputBlockChoice1` | `InputBlockImage` |
| `SessionFactsResultUsageLimit_warningChoice1` | `SessionFactsResultUsageLimit_warning` |
| `SessionFactsResultQueueItemOriginChoice0` | `SessionFactsResultQueueItemOriginHuman` |
| `SessionFactsResultQueueItemOriginChoice1` | `SessionFactsResultQueueItemOriginTaskNotification` |
| `SessionFactsResultQueueItemOriginChoice2` | `SessionFactsResultQueueItemOriginBuildBehind` |
| `SessionFactsResultQueueItemOriginChoice3` | removed with the kind `coordinator` |
| `SessionFactsResultQueueItemOriginChoice4` | `SessionFactsResultQueueItemOriginChannel` |
| `SessionFactsResultQueueItemOriginChoice5` | `SessionFactsResultQueueItemOriginSaturn` |
| `SessionFactsResultQueueItemOriginChoice6` | `SessionFactsResultQueueItemOriginAdvisor` |
| `SessionFactsResultQueueItemOriginChoice7` | `SessionFactsResultQueueItemOriginScreenCommand` |
| `SessionFactsResultQueueItemOriginChoice8` | `SessionFactsResultQueueItemOriginOutsideReportMcpServer` |
| `SessionFactsResultMission_cardChoice1Outcome` | `SessionFactsResultMission_cardOutcome` |
| `SessionFactsResultMission_cardChoice1` | `SessionFactsResultMission_card` |
| `SessionFactsResultBoxLockChoice1HoldersItem` | `SessionFactsResultBoxLockHoldersItem` |
| `SessionFactsResultBoxLockChoice1WaitersItem` | `SessionFactsResultBoxLockWaitersItem` |
| `SessionFactsResultBoxLockChoice1` | `SessionFactsResultBoxLock` |
| `SessionFactsResultSwarmEventsItemLifecycleChoice0` | `SessionFactsResultSwarmEventsItemLifecycleLaunched` |
| `SessionFactsResultSwarmEventsItemLifecycleChoice1` | `SessionFactsResultSwarmEventsItemLifecycleParked` |
| `SessionFactsResultSwarmEventsItemChannelChoice0` | `SessionFactsResultSwarmEventsItemChannelGeneral` |
| `SessionFactsResultSwarmEventsItemChannelChoice1` | `SessionFactsResultSwarmEventsItemChannelTeam` |
| `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateChoice0` | `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateSeat` |
| `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateChoice1` | `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateAbout` |
| `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateChoice2` | `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateKind` |
| `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateChoice3` | `SessionFactsResultSwarmEventsItemRecipientsItemWaitPredicateTeam` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice0` | `SessionFactsResultSwarmSeatsItemWaitPredicateSeat` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice1` | `SessionFactsResultSwarmSeatsItemWaitPredicateAbout` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice2` | `SessionFactsResultSwarmSeatsItemWaitPredicateKind` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice3` | `SessionFactsResultSwarmSeatsItemWaitPredicateTeam` |
| `SessionFactsResultSwarmChatFilterChoice0` | `SessionFactsResultSwarmChatFilterAll` |
| `SessionFactsResultSwarmChatFilterChoice1` | `SessionFactsResultSwarmChatFilterMain` |
| `SessionFactsResultSwarmChatFilterChoice2` | `SessionFactsResultSwarmChatFilterTeam` |
| `SessionFileRestoreParamsChoice0` | `SessionFileRestoreParamsRestore` |
| `SessionFileRestoreParamsChoice1` | `SessionFileRestoreParamsUndo` |
| `SessionBoardPostResultChoice0` | `SessionBoardPostResultOk` |
| `SessionBoardPostResultChoice1` | `SessionBoardPostResultNotOk` |
| `QueueAddResultChoice0` | `QueueAddResultAccepted` |
| `QueueAddResultChoice1` | `QueueAddResultDuplicate` |
| `QueueWithdrawResultChoice0` | `QueueWithdrawResultWithdrawn` |
| `QueueWithdrawResultChoice1` | `QueueWithdrawResultNotWithdrawn` |
| `AgentResumeResultChoice0` | `AgentResumeResultQueued` |
| `AgentResumeResultChoice1` | `AgentResumeResultAgentIdOutputFile` |
| `PermissionRequestParamsSuggestionsItemChoice0RulesItem` | `PermissionRequestParamsSuggestionsItemAddRulesRulesItem` |
| `PermissionRequestParamsSuggestionsItemChoice0` | `PermissionRequestParamsSuggestionsItemAddRules` |
| `PermissionRequestParamsSuggestionsItemChoice1RulesItem` | `PermissionRequestParamsSuggestionsItemReplaceRulesRulesItem` |
| `PermissionRequestParamsSuggestionsItemChoice1` | `PermissionRequestParamsSuggestionsItemReplaceRules` |
| `PermissionRequestParamsSuggestionsItemChoice2RulesItem` | `PermissionRequestParamsSuggestionsItemRemoveRulesRulesItem` |
| `PermissionRequestParamsSuggestionsItemChoice2` | `PermissionRequestParamsSuggestionsItemRemoveRules` |
| `PermissionRequestParamsSuggestionsItemChoice3` | `PermissionRequestParamsSuggestionsItemSetMode` |
| `PermissionRequestResultChoice0RulesItemChoice0RulesItem` | `PermissionRequestResultAllowRulesItemAddRulesRulesItem` |
| `PermissionRequestResultChoice0RulesItemChoice0` | `PermissionRequestResultAllowRulesItemAddRules` |
| `PermissionRequestResultChoice0RulesItemChoice1RulesItem` | `PermissionRequestResultAllowRulesItemReplaceRulesRulesItem` |
| `PermissionRequestResultChoice0RulesItemChoice1` | `PermissionRequestResultAllowRulesItemReplaceRules` |
| `PermissionRequestResultChoice0RulesItemChoice2RulesItem` | `PermissionRequestResultAllowRulesItemRemoveRulesRulesItem` |
| `PermissionRequestResultChoice0RulesItemChoice2` | `PermissionRequestResultAllowRulesItemRemoveRules` |
| `PermissionRequestResultChoice0RulesItemChoice3` | `PermissionRequestResultAllowRulesItemSetMode` |
| `PermissionRequestResultChoice0` | `PermissionRequestResultAllow` |
| `PermissionRequestResultChoice1` | `PermissionRequestResultDeny` |
| `TerminalOutputResultExit_statusChoice0` | `TerminalOutputResultExit_status` |

## 0.2.0

Released 17 November 2026.
