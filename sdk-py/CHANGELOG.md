# Changelog

`mercury-cli-sdk` for Python, newest release first. The package is versioned separately from Mercury CLI; each entry names the Mercury it was built and tested with.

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
- The `mode` of `rewind` is `Literal['code', 'conversation', 'both']` and `RUNNER_PROTOCOL` is `Literal[1]`: a `str` variable passed as `mode` needs narrowing.
- `is_retryable_outcome` no longer says yes to the catch-all error class `model`: `rate_limit`, `server`, `idle_timeout` and `cut` remain.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.

### Added

- A member the package does not list, in a row, a result or an ask, is read and passed on; 0.2 ended the run with `MercuryWireError`. A status the package does not know counts as not completed, an error class it does not know as not retryable.
- `schema`, a tool's input schema and `structured_schema` take any JSON Schema object (`description`, `default`, `$ref`, a numeric `enum`, a schema held in a variable or typed by a library); a draft-07 tuple (`items: [...]`) is accepted.
- When a command is not found and the `env` option given has no `PATH`, the error says so and shows how to keep the host's environment.
- `text_block` returns `InputBlockText` and `image_block` returns `InputBlockImage`; `allow_permission` and `deny_permission` return `PermissionRequestResultAllow` and `PermissionRequestResultDeny`. A prompt of blocks may be any sequence: a tuple works.
- A failed `run_sync` raises the error of the run alone.
- The wire types follow Mercury 1.1.6: the `cloud_seat/ask` request a host may answer, the language-server facts, a seat's cloud target and the `cloud` author role.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

### Documentation

- The README opens with what a caller needs before starting, the install line and a Quickstart that names its file and the line that runs it. Errors are a table of when each is raised and what to do, and a list says what to check when a first run does not work.
- The README's examples carry their annotations and are clean under a strict type checker as printed.

### Package

- The wheel is compressed.

### Renamed union members

| 0.2 name | 0.3 name |
| --- | --- |
| `HookEndingChoice0` | `HookEndingOk` |
| `HookEndingChoice1` | `HookEndingFailed` |
| `InputBlockChoice0` | `InputBlockText` |
| `InputBlockChoice1` | `InputBlockImage` |
| `SessionFactsResultUsageLimit_warningChoice1` | `SessionFactsResultUsageLimit_warning` |
| `SessionFactsResultQueueItemOriginChoice0` | `SessionFactsResultQueueItemOriginHuman` |
| `SessionFactsResultQueueItemOriginChoice1` | `SessionFactsResultQueueItemOriginTaskNotification` |
| `SessionFactsResultQueueItemOriginChoice2` | `SessionFactsResultQueueItemOriginBuildBehind` |
| `SessionFactsResultQueueItemOriginChoice3` | `SessionFactsResultQueueItemOriginChannel` |
| `SessionFactsResultQueueItemOriginChoice4` | `SessionFactsResultQueueItemOriginSaturn` |
| `SessionFactsResultQueueItemOriginChoice5` | `SessionFactsResultQueueItemOriginAdvisor` |
| `SessionFactsResultQueueItemOriginChoice6` | `SessionFactsResultQueueItemOriginScreenCommand` |
| `SessionFactsResultQueueItemOriginChoice7` | `SessionFactsResultQueueItemOriginOutsideReportMcpServer` |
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
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice0FilesItemSymbolsItem` | `SessionFactsResultSwarmEventsItemPayloadsItemChangedSymbolsDeclaredFilesItemSymbolsItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice0FilesItem` | `SessionFactsResultSwarmEventsItemPayloadsItemChangedSymbolsDeclaredFilesItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice0` | `SessionFactsResultSwarmEventsItemPayloadsItemChangedSymbolsDeclared` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice1FilesItemSymbolsItem` | `SessionFactsResultSwarmEventsItemPayloadsItemChangedSymbolsObservedFilesItemSymbolsItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice1FilesItem` | `SessionFactsResultSwarmEventsItemPayloadsItemChangedSymbolsObservedFilesItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice1` | `SessionFactsResultSwarmEventsItemPayloadsItemChangedSymbolsObserved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice2FailuresItem` | `SessionFactsResultSwarmEventsItemPayloadsItemTestResultsDeclaredFailuresItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice2` | `SessionFactsResultSwarmEventsItemPayloadsItemTestResultsDeclared` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice3FailuresItem` | `SessionFactsResultSwarmEventsItemPayloadsItemTestResultsObservedFailuresItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice3` | `SessionFactsResultSwarmEventsItemPayloadsItemTestResultsObserved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice4ErrorsItem` | `SessionFactsResultSwarmEventsItemPayloadsItemDiagnosticsDeclaredErrorsItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice4` | `SessionFactsResultSwarmEventsItemPayloadsItemDiagnosticsDeclared` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice5ErrorsItem` | `SessionFactsResultSwarmEventsItemPayloadsItemDiagnosticsObservedErrorsItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice5` | `SessionFactsResultSwarmEventsItemPayloadsItemDiagnosticsObserved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice6` | `SessionFactsResultSwarmEventsItemPayloadsItemLeaseHandoffDeclared` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice7` | `SessionFactsResultSwarmEventsItemPayloadsItemLeaseHandoffObserved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice8ConflictsItem` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictDeclaredConflictsItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice8Verification` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictDeclaredVerification` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice8Reconciler` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictDeclaredReconciler` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice8` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictDeclared` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice9ConflictsItem` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictObservedConflictsItem` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice9Verification` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictObservedVerification` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice9Reconciler` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictObservedReconciler` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice9` | `SessionFactsResultSwarmEventsItemPayloadsItemMergeVerdictObserved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice10CitationsItemChoice0` | `SessionFactsResultSwarmEventsItemPayloadsItemCitedSourceDeclaredCitationsItemPathLineRangeSha256Text` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice10CitationsItemChoice1` | `SessionFactsResultSwarmEventsItemPayloadsItemCitedSourceDeclaredCitationsItemPathLineRangeUnresolved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice10` | `SessionFactsResultSwarmEventsItemPayloadsItemCitedSourceDeclared` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice11CitationsItemChoice0` | `SessionFactsResultSwarmEventsItemPayloadsItemCitedSourceObservedCitationsItemPathLineRangeSha256Text` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice11CitationsItemChoice1` | `SessionFactsResultSwarmEventsItemPayloadsItemCitedSourceObservedCitationsItemPathLineRangeUnresolved` |
| `SessionFactsResultSwarmEventsItemPayloadsItemChoice11` | `SessionFactsResultSwarmEventsItemPayloadsItemCitedSourceObserved` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice0` | `SessionFactsResultSwarmSeatsItemWaitPredicateSeat` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice1` | `SessionFactsResultSwarmSeatsItemWaitPredicateAbout` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice2` | `SessionFactsResultSwarmSeatsItemWaitPredicateKind` |
| `SessionFactsResultSwarmSeatsItemWaitPredicateChoice3` | `SessionFactsResultSwarmSeatsItemWaitPredicateTeam` |
| `SessionFactsResultSwarmChatFilterChoice0` | `SessionFactsResultSwarmChatFilterAll` |
| `SessionFactsResultSwarmChatFilterChoice1` | `SessionFactsResultSwarmChatFilterMain` |
| `SessionFactsResultSwarmChatFilterChoice2` | `SessionFactsResultSwarmChatFilterTeam` |
| `SessionFactsResultLspChoice0` | `SessionFactsResultLspFailed` |
| `SessionFactsResultLspChoice1ServersItem` | `SessionFactsResultLspPendingServersItem` |
| `SessionFactsResultLspChoice1` | `SessionFactsResultLspPending` |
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
| `CloudSeatAskResultChoice0` | `CloudSeatAskResultApproved` |
| `CloudSeatAskResultChoice1` | `CloudSeatAskResultDeclined` |
| `CloudSeatAskResultChoice2` | `CloudSeatAskResultNoScreen` |
| `TerminalOutputResultExit_statusChoice0` | `TerminalOutputResultExit_status` |

## 0.2.0

Released 17 November 2026.
