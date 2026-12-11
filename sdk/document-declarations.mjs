import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const docs = {
  validate: 'Check a value against one of the generated JSON Schemas and return every issue found.',
  Issue: 'One validation failure: the JSON path and what was wrong there.',
  UnknownRow: 'A row whose type this package does not know; raw keeps the whole row and the envelope fields are copied beside it.',
  StreamRow: 'Any known output or partial Row, or an UnknownRow for forward-compatible types.',
  RowReadFailure: 'Why a line or value could not be parsed as a known row.',
  RowRead: 'The reading of one row: row when ok, otherwise reason (and issues for an invalid known type).',
  InputRowRead: 'The reading of one input row: row when ok, otherwise reason and issues.',
  isRowType: 'True when type is a known output or partial row type.',
  isInputRowType: 'True when type is a known input row type.',
  rowOf: 'Read a decoded row object; an unfamiliar type becomes an UnknownRow rather than a failure.',
  parseRow: 'Read one stdout line as a row.',
  inputRowOf: 'Read an input row (prompt, shell or note) with the wire non-empty rules applied.',
  isOutcome: 'True when the row is an OutcomeRow.',
  isSessionRow: 'True when the row is a SessionRow.',
  turnOpened: 'True when the row is a TurnRow with state started.',
  turnWaiting: 'True when the row is a TurnRow with state waiting.',
  mainThreadStep: 'True when the row is a main-thread StepRow.',
  isMainThread: 'True for a row of the main conversation; a subagent rows carry parent_call_id.',
  outcomeFailed: 'True when the OutcomeRow status is not completed.',
  outcomeErrorText: 'The error message of an OutcomeRow, if present.',
  isRetryableOutcome: 'True when a failed OutcomeRow has a transient error class (rate_limit, server, idle_timeout or cut).',
  assertCompleted: 'Return the OutcomeRow when status is completed, or throw MercuryError.',
  RunExit: 'How the mercury process ended: its exit code or the signal that ended it, and everything it wrote to stderr.',
  Door: 'Which CLI door the process ran (run or runner).',
  MercuryError: 'The base of every error the package raises; RPC errors carry the runner code and data.',
  MercuryRefusal: 'Mercury refused the request: a refused outcome row (outcome set) or an RPC refusal (outcome is null).',
  MercuryUsageError: 'The command line was refused (exit 2) before any row or answer; the message is the CLI first stderr line.',
  MercuryExitError: 'The process ended before a run produced its outcome row or before a session was closed; the last stderr line is quoted.',
  MercurySpawnError: 'The mercury process could not be started: no such executable, or no such working directory.',
  MercuryWireError: 'A line on the wire was not a row or message the package knows; line, reason and issues say what was wrong.',
  ConfigLayer: 'A configuration layer accepted by configLayers (user, project or local).',
  RunOptions: 'Everything run() and connect() accept; each field is one mercury run option.',
  RunArgv: 'The resolved executable and argument list produced by argvOf().',
  argvOf: 'The exact command line run() would start for these options.',
  interruptedOutcome: 'The outcome row of a turn the package interrupted when the child ended by the signal before writing its own.',
  MercuryRun: 'One mercury run process: an async iterator of its rows, with outcome, session and exit awaitable.',
  run: 'Start mercury run for a prompt (or input: rows for streamed input) and return its handle once the process has started.',
  RequestContext: 'Handed to every host handler: the request id and an AbortSignal aborted when the runner cancels the ask.',
  HostHandlers: 'Runner-to-host JSON-RPC request callbacks keyed by method name.',
  PermissionHandler: 'Host callback for permission/request asks.',
  ElicitationHandler: 'Host callback for elicitation/request asks.',
  ReadTextFileHandler: 'Host callback for fs/read_text_file requests.',
  WriteTextFileHandler: 'Host callback for fs/write_text_file requests.',
  ConnectOptions: 'Everything connect() and prewarm() accept: RunOptions fields plus host handlers, capabilities, checkpoints and warm.',
  RequestOptions: 'Per-request signal and deadlineMs override for session.request().',
  PromptOptions: 'Per-turn signal, timeoutMs, interruptOnAbort and schema options for session.prompt().',
  MercurySession: 'One mercury runner process hosted over JSON-RPC: prompts go in, rows stream out, asks are answered by your handlers.',
  connect: 'Start mercury runner and complete initialize within timeoutMs (the protocol deadline for it when not given; null waits without limit), asking for file checkpoints unless checkpoints: false.',
  prewarm: 'connect({ warm: true }): an unclaimed runner to claim before prompting.',
  AgentDefinition: 'An inline agent for agentDefs: the same keys as an agent definition file.',
  defineAgent: 'Check an inline agent definition has a description and a prompt and return a copy.',
  ToolResult: 'What an inline tool returns when it needs more than a string: MCP text content and an optional error flag.',
  ToolContext: 'Context passed to an inline tool execute callback, carrying its cancellation AbortSignal.',
  ToolDefinition: 'An inline tool: its MCP name, description, JSON Schema for the input, and the function that runs it.',
  defineTool: 'Build a ToolDefinition; execute may be sync or async and return a string or a ToolResult.',
  serveTools: 'Serve inline tools over bearer-authenticated loopback MCP HTTP; the event loop must keep running while tools execute.',
  ToolServer: 'A loopback MCP server for inline tools; pass mcp to run({ mcp: [...] }) and close() it when done.',
  textBlock: 'Build a text InputBlock for a prompt.',
  imageBlock: 'Build an image InputBlock from base64 text, bytes, or { path }.',
  allowPermission: 'Build an allow PermissionRequestResult with optional updated input or permission rules.',
  denyPermission: 'Build a deny PermissionRequestResult with an optional refusal message and interrupt flag.',
  VERSION: 'The mercury-cli-sdk package version.',
  StructuredSchema: 'A JSON Schema paired with a decoder that transforms validated structured output into T.',
  structuredSchema: 'Pair a JSON Schema with a decoder so run() and prompt() return OutcomeRow<T>.',
  OutputSchema: 'A JSON Schema object, JSON string, file path, or StructuredSchema<T> descriptor.',
  schemaObject: 'Resolve an OutputSchema into its raw JsonSchema object.',
  MercurySchemaError: 'Structured output did not match its schema (outcome is the raw row), or the CLI refused a schema that is not a JSON Schema (outcome is null).',
  schemaProblem: 'The first reason a value is not a JSON Schema the package can read (an unknown type, non-object properties, and the other keywords the reader indexes into), or undefined.',
  schemaRefusal: 'The CLI -32602 answer to a schema that is not a JSON Schema, as a MercurySchemaError; undefined for any other error.',
  validateOutcome: 'Validate a completed outcome structured output against schema and decode it when given a StructuredSchema.',
  FEATURE_FLOORS: 'The Mercury version each version-gated request needs.',
  RunnerFeature: 'A version-gated request name: perTurnSchema or fileCheckpoints.',
  RunnerSupport: 'Whether the connected runner honours each version-gated request, read from its initialize answer.',
  runnerSupport: 'Read which version-gated requests a runner honours from its initialize answer (runner.version and file_checkpoints).',
  parseVersion: 'Split a major.minor.patch[-prerelease] version into its numbers and prerelease identifiers; undefined when the text is not one.',
  compareVersions: 'Order two versions as semver does: -1, 0 or 1, or undefined when either does not parse.',
  FixtureMessage: 'A raw JSON-RPC message or row object in a fixture recording.',
  FixtureReply: 'One recorded answer to a host request: its result or error, with messages sent before and after it.',
  Fixture: 'A recording to replay: run-door rows (after inputCount stdin rows), and runner-door methods and answers.',
  startFixtureServer: 'Replay recorded rows and RPC responses on loopback, without a model or CLI.',
  fixtureSessionRow: 'Build a valid fixture SessionRow with optional field overrides.',
  fixtureOutcomeRow: 'Build a valid fixture OutcomeRow with optional field overrides.',
  fixtureTurn: 'Build a correlated fixture [TurnRow, OutcomeRow] pair.',
}
const signalled = 'Returns whether the signal was sent.'
const errorName = 'The class name, for logs and for matching without instanceof.'
const members = {
  MercuryRun: {
    command: 'The executable that was started.',
    args: 'The arguments it was started with.',
    rows: 'Every row received so far, in order; maxRows caps it and clearRows() empties it.',
    outcome: 'Resolves with the final outcome row once the process has exited and owned tool servers have closed; rejects with a MercuryError when the run ends without one.',
    session: 'Resolves with the session row, the first row of the run.',
    exit: 'Resolves with how the process ended: its exit code or signal, and what it wrote to standard error.',
    ready: 'Resolves once the process, and the inline tool server when tools are given, has started.',
    child: 'The child process; read it after ready.',
    constructor: 'Start mercury run for these options; run(options) is the usual way in.',
    on: 'Listen for rows of one type, for every row (row), for standard error chunks (stderr), for the error that ends the run (error) or for its end (end).',
    off: 'Remove a listener added with on().',
    send: 'Write one input row (prompt, shell or note) to a run started with input: rows.',
    sendPrompt: 'Send a prompt, text or blocks, to a run started with input: rows.',
    sendShell: 'Send a shell command to a run started with input: rows.',
    sendNote: 'Send a note to an agent of a run started with input: rows.',
    closeInput: 'End the input stream of a run started with input: rows; the run finishes what it was sent and exits.',
    interrupt: 'Interrupt the run with SIGINT; the running turn settles as an interrupted outcome. Asked before the session row, the signal waits for that row, and a process that has written none five seconds later is ended as terminate() ends it. ' + signalled,
    terminate: 'Send SIGTERM to the child; await exit afterwards. ' + signalled,
    kill: 'Send SIGKILL to the child; await exit afterwards. ' + signalled,
    close: 'End stdin and wait for the child to exit, terminating it after five seconds and killing it after ten.',
    clearRows: 'Empty the retained rows and the unread buffered rows; listeners and the running turn are untouched.',
    '[Symbol.asyncDispose]': 'close(), so that await using closes the run.',
    error: 'The error that ended the run, or null.',
    stderr: 'What the child has written to standard error so far.',
    '[Symbol.asyncIterator]': 'Iterate the rows as they arrive; leaving the loop does not stop the run.',
  },
  MercurySession: {
    child: 'The runner process.',
    exit: 'Resolves with how the runner process ended: its exit code or signal, and what it wrote to standard error.',
    rows: 'Every row received so far, in order; maxRows caps it and clearRows() empties it.',
    initialized: 'The answer to initialize: the protocol, the runner and its version, the session id, and what the runner does about file checkpoints.',
    sessionId: 'The session id, or null on a warm runner until claim() succeeds.',
    fileCheckpoints: 'Whether the runner captures file checkpoints and why (capture and source), from the initialize answer; undefined from a runner older than the feature.',
    runnerVersion: 'The Mercury version of the connected runner.',
    supports: 'Which version-gated requests the connected runner honours (perTurnSchema, fileCheckpoints).',
    stderr: 'What the runner has written to standard error so far.',
    lastPromptId: 'The user-message id of the last accepted prompt input; pass it to rewind().',
    constructor: 'Start mercury runner for these options; connect(options) is the usual way in and also completes initialize.',
    on: 'Listen for rows of one type, for every row (row), for standard error chunks (stderr), for the error that ends the session (error), for what the session tells its host and goes on (warning: an answer of a handler that was not sent, a request of the runner that could not be read) or for notifications the package does not know (notification).',
    off: 'Remove a listener added with on().',
    request: 'Send any host request of the protocol, typed by its method name; signal cancels the wait and deadlineMs overrides the protocol deadline (null waits without limit).',
    notify: 'Send a host notification of the protocol, typed by its method name.',
    '[Symbol.asyncIterator]': 'Iterate the rows of the session as they arrive; close() ends the iteration.',
    send: 'Queue one input row (prompt, shell or note); the answer says whether it was accepted or is a duplicate of an id already taken.',
    sendPrompt: 'Queue a prompt with any id, priority and schema, without waiting for its turn.',
    steer: 'Queue a prompt at priority now; options take an id and a schema.',
    followUp: 'Queue a prompt at priority later; options take an id and a schema.',
    sendShell: 'Queue a shell command for the session to run.',
    sendNote: 'Queue a note to an agent of the session.',
    withdraw: 'Recall a queued input row by its id; a prompt() waiting on it rejects.',
    interrupt: 'End the running turn, which settles as an interrupted outcome; hard: true also stops background shells.',
    facts: 'Read the session as it stands: model, usage and cost, permission mode, workspace, queue, MCP servers and file checkpoints.',
    setModel: 'Change the model; at says whether it applied now or applies when the running turn ends.',
    setEffort: 'Change the reasoning effort; at says whether it applied now or applies when the running turn ends.',
    setMode: 'Change the permission mode at once, during a turn included.',
    setKit: 'Apply a kit, the kit object of the runner, to the session; the answer lists what connected, what disconnected and each error.',
    rewind: 'Restore the files, the conversation or both to a user message; dry_run: true previews what would change.',
    stopAgent: 'Stop a running agent by its id, with an optional note.',
    resumeAgent: 'Resume a stopped agent by its id, with an optional note.',
    mcpTools: 'List the tools of one MCP server of the session.',
    mcpAction: 'Ask one MCP server of the session to authenticate, reconnect or cancel-auth; the answer is applied or refused.',
    pauseGate: 'Close or open the pause gate of the session; the answer carries paused, parked and changed.',
    quiesce: 'Take the session through a quiesce in steps (prepare, commit, cancel) under a token of yours; the answer names the phase.',
    leave: 'Close the entry of the session in the lineage ledger; call it when no turn is running, before close().',
    setSpawnSwitch: 'Turn subagents or workflows on or off for the session; at says whether it applied now or applies when the running turn ends.',
    backgroundShell: 'Move the shell command running in the main conversation to the background; refused when none is running.',
    sendNow: 'Release the input queued behind the running turn into that turn at once.',
    notifyCredentialsChanged: 'Tell the runner that stored credentials changed.',
    claim: 'Give a warm runner its session identity (session_id, and optionally model, effort, mode and resume); prompts are accepted after it.',
    prompt: 'Send a prompt and wait for the outcome of its own turn; timeoutMs bounds the wait, signal cancels it, interruptOnAbort ends the turn with it, and schema shapes this turn.',
    clearRows: 'Empty the retained rows and the unread buffered rows; listeners and the running turn are untouched.',
    close: 'End stdin and wait for the runner to exit, terminating it after five seconds and killing it after ten; pending requests and iterators settle.',
    '[Symbol.asyncDispose]': 'close(), so that await using closes the session.',
  },
  MercuryError: {
    name: errorName,
    code: 'The JSON-RPC error code, when the runner answered a request with an error.',
    data: 'The data the runner sent with that error.',
    exit: 'How the process ended, when the error follows its exit; null otherwise.',
    constructor: 'An error of the package with its message and, when known, how the process ended.',
  },
  MercuryTimeoutError: { name: errorName, method: 'What was waited for: initialize, prompt or the request method.', timeoutMs: 'The limit that passed, in milliseconds.', constructor: 'A wait for method that passed timeoutMs.' },
  MercuryConnectionError: { name: errorName },
  MercuryOutcomeError: { name: errorName, outcome: 'The outcome row that did not complete.', errorClass: 'The class of its error (auth, rate_limit, server and the like), when the outcome carries one.', detail: 'The detail lines of the error of the outcome, as the CLI wrote them.', constructor: 'The error assertCompleted raises for this outcome.' },
  MercuryRefusal: { name: errorName, outcome: 'The refused outcome row, or null when a request was refused.', errorClass: 'The class of the refusal.', detail: 'The detail lines of the error of the outcome, as the CLI wrote them.', constructor: 'A refusal from an outcome row or from a refused request.' },
  MercuryUsageError: { name: errorName, door: 'Which door refused the command line: run or runner.', constructor: 'The refusal of a command line, from how the process ended.' },
  MercuryExitError: { name: errorName, door: 'Which door ended early: run or runner.', constructor: 'An early end of the process, from how it ended.' },
  MercurySpawnError: { name: errorName, command: 'The executable that could not be started.', constructor: 'A failure to start command.' },
  MercuryWireError: { name: errorName, line: 'The line that was received, or the params that were to be sent, as text.', reason: 'Why it was not accepted.', rowType: 'The row type or method it claimed to be.', issues: 'Each path and what was wrong there.', sent: 'True when the message at fault is one the host was about to send.', constructor: 'A line or params the package does not accept.' },
  MercurySchemaError: { name: errorName, issues: 'Each path and what was wrong there.', outcome: 'The raw outcome row when its structured value does not match; null when the schema itself was refused.', constructor: 'A schema refusal or a structured value that does not match.' },
  RunOptions: {
    prompt: 'The prompt: text, input blocks, or an async iterable of text and input rows.',
    stdin: 'Text written to the standard input of the run before it is closed; not with input: rows.',
    tools: 'Inline tools, served to the run by a loopback MCP server the package owns.',
    autoAllowTools: 'Whether the inline tools are added to allowedTools (the default); false leaves their permission to you.',
    mercury: 'The Mercury executable, or an array such as [node, script]; without it the package finds the install.',
    cwd: 'The working directory of the Mercury process.',
    env: 'The whole environment of the Mercury process: it replaces the host environment, so spread process.env to keep PATH and HOME.',
    maxRows: 'The most rows kept in rows and in the unread buffer; the oldest are dropped and the session row is kept.',
    extraArgs: 'Flags added to the command line as they are.',
    signal: 'Aborting it interrupts the run.',
    onStderr: 'Called with each chunk the process writes to standard error.',
  },
  ConnectOptions: {
    signal: 'Aborting it cancels a boot that never answers, and closes the session once it is connected.',
    timeoutMs: 'The limit on initialization in milliseconds: the protocol deadline for initialize when absent; null waits without limit.',
    warm: 'Start an unclaimed runner, to claim() before prompting.',
    checkpoints: 'Ask the runner to capture file checkpoints (the default); false does not ask.',
    host: 'The name and version of your host, sent on initialize.',
    capabilities: 'Capabilities declared on initialize; they override what the handlers imply.',
    handlers: 'Handlers for the requests the runner sends, keyed by method name.',
    onPermissionRequest: 'Answers a permission ask; without it an ask is denied.',
    onElicitation: 'Answers an elicitation of an MCP server; without it an elicitation is declined.',
    onReadTextFile: 'Serves the reads of the file tools from your buffers.',
    onWriteTextFile: 'Takes the writes of the file tools into your buffers.',
  },
  RequestOptions: { signal: 'Aborting it cancels the wait for the answer.', deadlineMs: 'Overrides the protocol deadline of the method, in milliseconds; null waits without limit.' },
  PromptOptions: { signal: 'Aborting it cancels the wait, not the turn.', timeoutMs: 'Bounds the whole wait in milliseconds, queue acceptance included.', interruptOnAbort: 'Interrupt the turn when the wait is cancelled or times out.', schema: 'A schema for this turn alone; it overrides the schema of the session.' },
  StructuredSchema: { jsonSchema: 'The JSON Schema sent to Mercury.', decode: 'Turns the validated structured value into T.', constructor: 'Pair a JSON Schema with a decoder; structuredSchema(jsonSchema, decode) is the usual way in.' },
}
const dir = path.resolve(process.argv[2] ?? 'dist')
const { RUN_OPTIONS } = await import(pathToFileURL(path.join(dir, 'door.js')).href)
const flagWords = Object.fromEntries(RUN_OPTIONS.filter(option => option.field !== undefined).map(option => [option.field, option.help + ' (' + option.flag + ')']))
const lead = '/' + '** '
const nl = '\n'
const prefixes = ['export declare function ', 'export declare const ', 'export declare class ', 'export interface ', 'export type ']
for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.d.ts'))) {
  const p = path.join(dir, file)
  const text = fs.readFileSync(p, 'utf8')
  if (text.includes(lead)) continue
  let scope
  const lines = text.split(nl).flatMap(line => {
    if (file === 'index.d.ts' && (line.startsWith('export {') || line.startsWith('export type {'))) {
      const t = line.startsWith('export type ')
      const open = line.indexOf('{')
      const close = line.indexOf('}')
      const tail = line.slice(close + 1)
      return line.slice(open + 1, close).split(',').map(s => s.trim()).filter(Boolean).map(s => {
        const name = s.startsWith('type ') ? s.slice(5).trim() : s
        const spec = t && !s.startsWith('type ') ? 'type ' + s : s
        return (docs[name] ? lead + docs[name] + ' */' + nl : '') + 'export { ' + spec + ' }' + tail
      })
    }
    const hit = prefixes.find(pr => line.startsWith(pr))
    if (hit) {
      const name = line.slice(hit.length).split(/[^A-Za-z0-9_]/)[0]
      scope = line.trimEnd().endsWith('{') ? name === 'RunOptions' ? { ...flagWords, ...members.RunOptions } : members[name] : undefined
      return docs[name] ? [lead + docs[name] + ' */', line] : [line]
    }
    if (line.startsWith('}')) scope = undefined
    const member = scope && /^ {4}(?:(?:readonly|static|get|set) )*(\[[\w.]+\]|[A-Za-z_$][\w$]*)/.exec(line)?.[1]
    return member && Object.hasOwn(scope, member) ? ['    ' + lead + scope[member] + ' */', line] : [line]
  })
  fs.writeFileSync(p, lines.join(nl))
}
