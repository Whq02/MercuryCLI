# Changelog

`mercury-cli-sdk` for TypeScript, newest release first. The package is versioned separately from Mercury CLI; each entry names the Mercury it was built and tested with.

## 0.3.0

Built and tested with Mercury 1.1.6.

### What a 0.2 caller changes

- `connect` and `prewarm` give up on initialization after the protocol's deadline for `initialize` (90 seconds) with `MercuryTimeoutError`. To wait without limit, as 0.2 did, pass `timeoutMs: null`:

  ```ts
  const session = await connect({ timeoutMs: null })
  ```

- The queue-item origin kind `coordinator` is no longer in the `session/facts` types; a Mercury older than 1.1.6 can still send it, so treat an origin kind you do not name as unknown.
- A listener that throws fails that run or session with `MercuryError('a listener for <type> raised …')`; in 0.2 it was an uncaught exception in the host (`run`) or the caller's own error (`connect`). A `stderr`, `end` or `error` listener that throws is a process warning and the run goes on.
- `isRetryableOutcome` no longer says yes to the catch-all error class `model`: `rate_limit`, `server`, `idle_timeout` and `cut` remain.
- `StructuredSchema#jsonSchema` and `ToolDefinition#inputSchema` are typed `object` (the exported `AnyJsonSchema`), no longer `JsonSchema`; code that read `.properties` on either needs a cast.
- `rowOf` and `parseRow` read a row as the package itself reads it: a member of a known kind that they do not list passes. To hold a recorded row strictly, use `validate(ROW_SCHEMAS[type], row)`.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.

### Added

- A member the package does not list, in a row, a result or an ask, is read and passed on; 0.2 ended the run with `MercuryWireError`. A status the package does not know counts as not completed, an error class it does not know as not retryable.
- `schema`, `inputSchema` and `structuredSchema` take any JSON Schema object (`description`, `default`, `$ref`, a numeric `enum`, a schema held in a variable or typed by a library); a draft-07 tuple (`items: [...]`) is accepted.
- When a command is not found and the `env` option given has no `PATH`, the error says so and shows how to keep the host's environment.
- The wire types follow Mercury 1.1.6: the `cloud_seat/ask` request a host may answer, the language-server facts, a seat's cloud target and the `cloud` author role.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

### Documentation

- The README opens with what a caller needs before starting, the install line and a Quickstart that names its file and the line that runs it. Errors are a table of when each is raised and what to do, and a list says what to check when a first run does not work.
- Every public member of the run and session classes and of the error classes carries a line an editor shows on hover.

## 0.2.0

Released 17 November 2026.
