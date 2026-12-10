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
- The numbered names of that union moved: `SessionFactsResultQueueItemOriginChoice3` to `SessionFactsResultQueueItemOriginChoice7` are now `channel`, `saturn`, `advisor`, `screen-command` and `outside-report`, and `SessionFactsResultQueueItemOriginChoice8` no longer exists.
- If you match `HostNotificationName`, `RunnerRequestName`, `REFUSAL_KINDS` or the `authorRole` of a `session/facts` board event to the last member, name the new ones: `extensions/changed`, `cloud_seat/ask`, `trust` and `project`, and `cloud`.

### Added

- The wire types follow Mercury 1.1.6: the `cloud_seat/ask` request a host may answer, the language-server facts, a seat's cloud target and the `cloud` author role.
- On Windows, the `mercury` command file that Mercury 1.1.6 writes for Git Bash (`%LOCALAPPDATA%\Mercury\bin\mercury`), given as the `mercury` option or in `MERCURY_BIN`, resolves to the managed install.

### Documentation

- The README opens with what a caller needs before starting, the install line and a Quickstart that names its file and the line that runs it. Errors are a table of when each is raised and what to do, and a list says what to check when a first run does not work.
- The README's examples carry their annotations and are clean under a strict type checker as printed.

### Package

- The wheel is compressed.

## 0.2.0

Released 17 November 2026.
