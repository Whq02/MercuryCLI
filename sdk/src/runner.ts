/// <reference lib="esnext.disposable" preserve="true" />
import { spawn, type ChildProcess } from 'node:child_process'
import { CUT_LINE, readLines, readText } from './framing.js'
import { callListeners, capRows, endChild, missingCwd, track, unlimitedSignal } from './lifecycle.js'
import { randomUUID } from 'node:crypto'
import { argvOf, warmOptions, type RunOptions } from './client.js'
import { MercuryConnectionError, MercuryError, MercuryExitError, MercuryRefusal, MercurySpawnError, MercuryTimeoutError, MercuryUsageError, MercuryWireError, type RunExit } from './errors.js'
import { inputRowOf, rowOf, type StreamRow } from './parse.js'
import type { InputRow, OutcomeRow, PromptRow, ShellRow, NoteRow } from './rows.js'
import { METHODS, RUNNER_PROTOCOL, RPC_REFUSED, type HostRequestName, type HostNotificationName, type RunnerRequestName, type MethodName, type ParamsOf, type ResultOf } from './wire.js'
import { validate, validateAnswer, validateAsked, validateReceived } from './validate.js'
import { VERSION } from './version.js'
import { MercurySchemaError, StructuredSchema, schemaObject, schemaProblem, schemaRefusal, validateOutcome, type OutputSchema } from './structured.js'
import { serveTools, withTools, type ToolServer } from './helpers.js'
import { runnerSupport, unsupportedFeature, type RunnerSupport } from './support.js'

export type RequestContext = { signal: AbortSignal; id: number }
export type HostHandlers = { [M in RunnerRequestName]?: (params: ParamsOf<M>, context: RequestContext) => ResultOf<M> | (keyof ResultOf<M> extends never ? void : never) | Promise<ResultOf<M> | (keyof ResultOf<M> extends never ? void : never)> }
export type PermissionHandler = NonNullable<HostHandlers['permission/request']>
export type ElicitationHandler = NonNullable<HostHandlers['elicitation/request']>
export type ReadTextFileHandler = NonNullable<HostHandlers['fs/read_text_file']>
export type WriteTextFileHandler = NonNullable<HostHandlers['fs/write_text_file']>
export interface ConnectOptions extends Omit<RunOptions, 'prompt' | 'stdin' | 'input' | 'signal'> {
  signal?: AbortSignal
  timeoutMs?: number | null
  warm?: boolean
  checkpoints?: boolean
  host?: { name: string; version: string }
  capabilities?: Partial<ParamsOf<'initialize'>['capabilities']>
  handlers?: HostHandlers
  onPermissionRequest?: HostHandlers['permission/request']
  onElicitation?: HostHandlers['elicitation/request']
  onReadTextFile?: HostHandlers['fs/read_text_file']
  onWriteTextFile?: HostHandlers['fs/write_text_file']
}
export type RequestOptions = { signal?: AbortSignal; deadlineMs?: number | null }
export type PromptOptions<T = unknown> = { signal?: AbortSignal; timeoutMs?: number | null; interruptOnAbort?: boolean; schema?: OutputSchema<T> }
type Pending = { method: HostRequestName; resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void }
type PromptWait = { id: string; fail: (error: Error) => void; timers: Array<ReturnType<typeof setTimeout>> }
const FOLD_GRACE_MS = 5000
const textOf = (value: unknown): string => {
  try { return JSON.stringify(value) ?? String(value) } catch { return String(value) }
}
export const foldedPromptWords = (turn: number | undefined, status: string): string => `prompt: turn ${turn ?? '?'} ended ${status} and the runner holds this prompt neither queued nor in a turn; a prompt sent while a turn runs can be folded into that turn, so interrupt() it or await its outcome before prompting again`

export class MercurySession implements AsyncIterable<StreamRow> {
  readonly child: ChildProcess
  readonly exit: Promise<RunExit>
  readonly rows: StreamRow[] = []
  initialized!: ResultOf<'initialize'>
  get sessionId(): string | null { return this.initialized?.session_id ?? null }
  get fileCheckpoints(): ResultOf<'initialize'>['file_checkpoints'] { return (this.initialized as ResultOf<'initialize'> | undefined)?.file_checkpoints }
  get runnerVersion(): string | undefined { return (this.initialized as ResultOf<'initialize'> | undefined)?.runner.version }
  get supports(): RunnerSupport { return runnerSupport(this.initialized as ResultOf<'initialize'> | undefined) }
  stderr = ''
  lastPromptId: string | undefined
  #pending = new Map<number, Pending>()
  #asks = new Map<number, AbortController>()
  #listeners = new Map<string, Set<(value: any) => void>>()
  #queue: StreamRow[] = []
  #waiters: Array<{ resolve: (v: IteratorResult<StreamRow>) => void; reject: (e: Error) => void }> = []
  #closed: Error | null = null
  #next = 0
  #stopTimer: ReturnType<typeof setTimeout> | undefined
  #eofTimer: ReturnType<typeof setTimeout> | undefined
  #handlers: HostHandlers
  #prompting = false
  #promptTurns = new Map<string, string | undefined>()
  #correlatedTurns = false
  #closing = false
  #normalEnd = false
  #promptWait: PromptWait | undefined
  #activeTurn: string | null = null
  #cut = false

  constructor(private options: ConnectOptions = {}, private readonly toolServer?: ToolServer) {
    if (options.warm && (options.sessionId || options.resume || options.continue || options.fork)) throw new MercuryError('warm cannot be combined with session identity options', null)
    if (options.warm) options = warmOptions(options)
    if (options.schema !== undefined && !(options.schema instanceof StructuredSchema)) options = { ...options, schema: schemaObject(options.schema, options.cwd) }
    this.options = options
    const argv = argvOf({ ...options, partial: false, prompt: undefined, input: undefined, stdin: undefined }, 'runner')
    this.#handlers = { ...options.handlers }
    if (options.onPermissionRequest) this.#handlers['permission/request'] = options.onPermissionRequest
    if (options.onElicitation) this.#handlers['elicitation/request'] = options.onElicitation
    if (options.onReadTextFile) this.#handlers['fs/read_text_file'] = options.onReadTextFile
    if (options.onWriteTextFile) this.#handlers['fs/write_text_file'] = options.onWriteTextFile
    const cwdProblem = missingCwd(options.cwd)
    this.child = spawn(argv.command, argv.args, { cwd: options.cwd, env: options.env ?? process.env, stdio: 'pipe', windowsHide: true })
    track(this.child)
    readText(this.child.stderr!, s => { this.stderr += s; this.#emit('stderr', s); callListeners(options.onStderr && [options.onStderr], 'stderr', s) })
    this.child.stdin!.on('error', e => { if (!this.#closing) this.#fail(new MercuryConnectionError(`runner input failed: ${e.message}; reconnect before sending more requests`, null, { cause: e })) })
    this.child.stdout!.on('error', e => this.#fail(new MercuryConnectionError(`runner output failed: ${e.message}; reconnect before sending more requests`, null, { cause: e })))
    this.child.on('error', e => this.#fail(new MercurySpawnError(argv.command, cwdProblem ?? e, options.env)))
    readLines(this.child.stdout!, (line, whole) => { if (!this.#closed) void this.#read(line, whole).catch(e => this.#fail(e)) }, error => this.#fail(error))
    this.child.stdout!.once('end', () => {
      if (!this.#closed && !this.#closing) this.#eofTimer = setTimeout(() => this.#fail(new MercuryConnectionError('runner output closed while the process was still running; reconnect before sending more requests', null)), 100)
    })
    this.exit = new Promise(resolve => this.child.once('close', async (code, signal) => {
      clearTimeout(this.#eofTimer)
      const exit = { code, signal, stderr: this.stderr }
      this.#fail(code === 2 && (this.initialized as ResultOf<'initialize'> | undefined) === undefined ? new MercuryUsageError(exit, 'runner') : new MercuryExitError(exit, 'runner', this.#cut ? CUT_LINE : undefined), this.#closing)
      clearTimeout(this.#stopTimer)
      await this.toolServer?.close()
      resolve(exit)
    }))
  }

  on<T extends StreamRow['type']>(type: T, listener: (row: Extract<StreamRow, { type: T }>) => void): this
  on(type: 'row', listener: (row: StreamRow) => void): this
  on(type: 'stderr', listener: (chunk: string) => void): this
  on(type: 'error', listener: (error: MercuryError) => void): this
  on(type: 'notification', listener: (message: { method: string; params: unknown }) => void): this
  on(type: 'warning', listener: (warning: MercuryError) => void): this
  on(type: string, listener: (value: any) => void): this {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set())
    this.#listeners.get(type)!.add(listener)
    return this
  }
  off(type: string, listener: (value: never) => void): this { this.#listeners.get(type)?.delete(listener as (value: unknown) => void); return this }
  #emit(type: string, value: unknown): void {
    callListeners(this.#listeners.get(type), type, value, error => {
      if (this.#closed) process.emitWarning(error)
      else this.#fail(error)
    })
  }
  #tell(warning: MercuryError): void {
    if ((this.#listeners.get('warning')?.size ?? 0) > 0) this.#emit('warning', warning)
    else process.emitWarning(warning)
  }
  #write(value: unknown): void {
    if (this.#closing) throw new MercuryConnectionError('session is closing or closed; connect a new session before sending requests', null)
    if (this.#closed) throw this.#closed
    this.child.stdin!.write(JSON.stringify(value) + '\n')
  }

  request<M extends HostRequestName>(method: M, params: ParamsOf<M>, options: RequestOptions = {}): Promise<ResultOf<M>> {
    if (this.#closing) return Promise.reject(new MercuryConnectionError('session is closing or closed; connect a new session before sending requests', null))
    if (this.#closed) return Promise.reject(this.#closed)
    const spec = METHODS[method]
    if (!spec || spec.kind !== 'request' || spec.from === 'runner') return Promise.reject(new MercuryError(`not a host request: ${method}`, null))
    const input = method === 'queue/add' ? inputRowOf(params) : undefined
    if (input && !input.ok) return Promise.reject(new MercuryWireError(JSON.stringify(params), input.reason, input.type, input.issues, null))
    const issues = validate(spec.params, params)
    if (issues.length) return Promise.reject(new MercuryWireError(JSON.stringify(params), 'invalid', method, issues, null))
    const id = ++this.#next
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancel = (error: MercuryError) => {
        if (!this.#pending.delete(id)) return
        cleanup()
        try { this.notify('$/cancel_request', { request_id: id, reason: error.message }) } catch {}
        reject(error)
      }
      const abort = () => cancel(new MercuryError(`${method}: cancelled`, null))
      const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort) }
      this.#pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, cleanup })
      const ms = options.deadlineMs === undefined ? spec.deadlineMs : options.deadlineMs
      if (ms !== null) timer = setTimeout(() => cancel(new MercuryTimeoutError(method, ms)), ms)
      if (options.signal?.aborted) { abort(); return }
      unlimitedSignal(options.signal)
      options.signal?.addEventListener('abort', abort, { once: true })
      try { this.#write({ jsonrpc: '2.0', id, method, params }) } catch (error) { this.#pending.delete(id); cleanup(); reject(error) }
    })
  }

  notify<M extends HostNotificationName>(method: M, params: ParamsOf<M>): void {
    const spec = METHODS[method]
    if (!spec || spec.kind !== 'notification' || spec.from === 'runner') throw new MercuryError(`not a host notification: ${method}`, null)
    const issues = validate(spec.params, params)
    if (issues.length) throw new MercuryWireError(JSON.stringify(params), 'invalid', method, issues, null)
    this.#write({ jsonrpc: '2.0', method, params })
  }

  async #read(line: string, whole: boolean): Promise<void> {
    if (line.trim() === '') return
    let msg: any
    try { msg = JSON.parse(line) } catch {
      if (!whole) { this.#cut = true; return }
      throw new MercuryWireError(line, 'not_json', undefined, [], null)
    }
    if (!msg || msg.jsonrpc !== '2.0') throw new MercuryWireError(line, 'invalid', undefined, [], null)
    if ('method' in msg && typeof msg.method !== 'string') throw new MercuryWireError(line, 'invalid', undefined, [], null)
    if (typeof msg.method !== 'string') {
      if (msg.id === null && !('result' in msg) && msg.error && Number.isInteger(msg.error.code) && typeof msg.error.message === 'string') {
        const error = new MercuryError(msg.error.message, null)
        error.code = msg.error.code; error.data = msg.error.data
        throw error
      }
      if (!Number.isInteger(msg.id) || msg.id <= 0 || ('result' in msg) === ('error' in msg)) throw new MercuryWireError(line, 'invalid', undefined, [], null)
      if ('error' in msg && (!msg.error || typeof msg.error.message !== 'string' || !Number.isInteger(msg.error.code))) throw new MercuryWireError(line, 'invalid', undefined, [], null)
      const pending = this.#pending.get(msg.id)
      if (!pending) return
      this.#pending.delete(msg.id); pending.cleanup()
      if (msg.error) {
        const e = msg.error.code === RPC_REFUSED ? new MercuryRefusal(null, null, msg.error) : schemaRefusal(msg.error) ?? new MercuryError(msg.error.message, null)
        e.code = msg.error.code; e.data = msg.error.data
        pending.reject(e)
      } else {
        const issues = validateReceived(METHODS[pending.method].result, msg.result)
        if (issues.length) pending.reject(new MercuryWireError(line, 'invalid', pending.method, issues, null))
        else pending.resolve(msg.result)
      }
      return
    }
    if (msg.id === undefined && msg.method !== 'row') {
      const spec = METHODS[msg.method as MethodName]
      if (spec) {
        const issues = validateReceived(spec.params, msg.params ?? {})
        if (spec.kind !== 'notification' || spec.from === 'host' || issues.length) throw new MercuryWireError(line, 'invalid', msg.method, issues, null)
      }
    }
    if (msg.method === '$/cancel_request' && msg.id === undefined) { this.#asks.get(msg.params.request_id)?.abort(msg.params.reason); return }
    if (msg.id === undefined) {
      if (msg.method === 'row') {
        const read = rowOf(msg.params)
        if (!read.ok) throw new MercuryWireError(line, read.reason, read.type, read.issues, null)
        this.rows.push(read.row)
        capRows(this.rows, this.options.maxRows)
        const waiter = this.#waiters.shift()
        if (waiter) waiter.resolve({ value: read.row, done: false }); else { this.#queue.push(read.row); capRows(this.#queue, this.options.maxRows) }
        const row = read.row
        if (row.type === 'turn' && row.parent_call_id === undefined && row.state === 'started') this.#activeTurn = row.turn_id
        if (row.type === 'turn' && row.parent_call_id === undefined && row.message_ids !== undefined) {
          this.#correlatedTurns = true
          for (const id of row.message_ids) if (this.#promptTurns.has(id)) this.#promptTurns.set(id, row.turn_id)
        }
        if (row.type === 'text' && row.parent_call_id === undefined && row.in_reply_to !== undefined && this.#correlatedTurns && this.#activeTurn !== null) {
          for (const mark of row.in_reply_to) if (this.#promptTurns.has(mark.id) && this.#promptTurns.get(mark.id) === undefined) this.#promptTurns.set(mark.id, this.#activeTurn)
        }
        this.#emit('row', row); this.#emit(row.type, row)
        if (row.type === 'outcome' && row.parent_call_id === undefined) {
          if (this.#correlatedTurns) { for (const [id, turn] of this.#promptTurns) if (turn === row.turn_id) this.#promptTurns.delete(id) }
          else { const id = this.#promptTurns.keys().next().value; if (id !== undefined) this.#promptTurns.delete(id) }
          if (this.#activeTurn === row.turn_id) this.#activeTurn = null
          const wait = this.#promptWait
          if (this.#correlatedTurns && wait !== undefined && this.#uncorrelated(wait.id)) this.#reconcile(wait, row)
        }
      } else this.#emit('notification', { method: msg.method, params: msg.params })
      return
    }
    if (!Number.isInteger(msg.id) || msg.id <= 0) throw new MercuryWireError(line, 'invalid', msg.method, [], null)
    const method = msg.method as RunnerRequestName
    const spec = METHODS[method as MethodName]
    const controller = new AbortController()
    this.#asks.set(msg.id, controller)
    try {
      if (!spec || spec.kind !== 'request' || spec.from === 'host') {
        this.#write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown host method ${method}` } })
        this.#tell(new MercuryWireError(line, 'invalid', method, [], null, `the runner asked ${method}, which is not a request this package knows, and was told so`))
        return
      }
      const issues = validateAsked(spec.params, msg.params)
      if (issues.length) {
        this.#write({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'invalid request params', data: issues } })
        this.#tell(new MercuryWireError(line, 'invalid', method, issues, null, `the runner sent a ${method} this package cannot read, and was answered that its params are invalid`))
        return
      }
      const handler = this.#handlers[method] as ((p: unknown, ctx: RequestContext) => unknown) | undefined
      if (!handler && method !== 'permission/request' && method !== 'elicitation/request') { this.#write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `no handler for ${method}` } }); return }
      let result = handler ? await handler(msg.params, { signal: controller.signal, id: msg.id }) : method === 'permission/request' ? { outcome: 'deny', message: 'No permission handler installed' } : method === 'elicitation/request' ? { action: 'decline' } : undefined
      if (controller.signal.aborted) return
      if (result === undefined && validate(spec.result, {}).length === 0) result = {}
      const invalid = validateAnswer(spec.result, result, msg.params)
      if (invalid.length) {
        const refused = new MercuryWireError(textOf(result), 'invalid', method, invalid, null, `the answer of the ${method} handler is not what ${method} takes, and the runner was told the request failed`, true)
        this.#write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: refused.message } })
        this.#tell(refused)
        return
      }
      this.#write({ jsonrpc: '2.0', id: msg.id, result })
    } catch (error) {
      if (!controller.signal.aborted && !this.#closed && !this.#closing) this.#write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } })
    } finally { this.#asks.delete(msg.id) }
  }

  #uncorrelated(id: string): boolean { return this.#promptTurns.has(id) && this.#promptTurns.get(id) === undefined }
  #reconcile(wait: PromptWait, outcome: OutcomeRow): void {
    const unsettled = () => this.#promptWait === wait && this.#uncorrelated(wait.id) && !this.#closed
    wait.timers.push(setTimeout(() => {
      if (!unsettled()) return
      this.request('session/facts', {}).then(facts => {
        if (!unsettled() || (facts.queue ?? []).some(item => item.uuid === wait.id)) return
        wait.timers.push(setTimeout(() => { if (unsettled()) wait.fail(new MercuryError(foldedPromptWords(outcome.turn, outcome.status), null)) }, FOLD_GRACE_MS))
      }, () => undefined)
    }, 0))
  }

  #fail(error: Error, graceful = false): void {
    if (this.#closed) return
    clearTimeout(this.#eofTimer)
    this.#closed = error
    this.#normalEnd = graceful
    this.#promptWait?.fail(error)
    for (const pending of this.#pending.values()) { pending.cleanup(); pending.reject(error) }
    this.#pending.clear()
    for (const ask of this.#asks.values()) ask.abort()
    for (const waiter of this.#waiters.splice(0)) { if (graceful) waiter.resolve({ value: undefined, done: true }); else waiter.reject(error) }
    if (!graceful) {
      this.child.stdin!.end()
      this.child.kill('SIGTERM')
      this.#stopTimer = setTimeout(() => this.child.kill('SIGKILL'), 1000)
      this.#stopTimer.unref()
      this.#emit('error', error)
    }
  }
  [Symbol.asyncIterator](): AsyncIterator<StreamRow> {
    return { next: () => {
      const row = this.#queue.shift()
      if (row) return Promise.resolve({ value: row, done: false })
      if (this.#closed) return this.#normalEnd ? Promise.resolve({ value: undefined, done: true }) : Promise.reject(this.#closed)
      return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }))
    } }
  }
  async send(row: InputRow) {
    if (row.type !== 'prompt') return this.request('queue/add', row)
    if (this.sessionId === null) throw new MercuryError('session is unclaimed; call claim() before prompting', null)
    if (row.schema !== undefined && !this.supports.perTurnSchema) throw unsupportedFeature('perTurnSchema', this.runnerVersion ?? 'unknown')
    const problem = row.schema === undefined ? undefined : schemaProblem(row.schema)
    if (problem !== undefined) throw new MercurySchemaError([{ path: 'schema', message: problem }], null, problem)
    const id = row.id ?? randomUUID()
    this.#promptTurns.set(id, undefined)
    try {
      const receipt = await this.request('queue/add', { ...row, id })
      if (receipt.accepted) this.lastPromptId = id
      else this.#promptTurns.delete(id)
      return receipt
    } catch (error) {
      if (error instanceof MercuryRefusal || error instanceof MercuryWireError || error instanceof MercurySchemaError || (error instanceof MercuryError && error.code !== undefined)) this.#promptTurns.delete(id)
      throw error
    }
  }
  sendPrompt(content: PromptRow['content'], options: Omit<PromptRow, 'type' | 'content'> = {}) { return this.send({ ...options, type: 'prompt', content }) }
  steer(content: PromptRow['content'], options: Pick<PromptRow, 'id' | 'schema'> = {}) { return this.sendPrompt(content, { ...options, priority: 'now' }) }
  followUp(content: PromptRow['content'], options: Pick<PromptRow, 'id' | 'schema'> = {}) { return this.sendPrompt(content, { ...options, priority: 'later' }) }
  sendShell(command: string, options: Omit<ShellRow, 'type' | 'command'> = {}) { return this.send({ ...options, type: 'shell', command }) }
  sendNote(to: string, content: string, options: Omit<NoteRow, 'type' | 'to' | 'content'> = {}) { return this.send({ ...options, type: 'note', to, content }) }
  async withdraw(id: string) {
    const receipt = await this.request('queue/withdraw', { id })
    if (receipt.withdrawn) {
      this.#promptTurns.delete(id)
      if (id === this.#promptWait?.id) this.#promptWait.fail(new MercuryError('prompt: withdrawn', null))
    }
    return receipt
  }
  interrupt(options: ParamsOf<'turn/interrupt'> = {}) { this.toolServer?.cancel(); return this.request('turn/interrupt', options) }
  facts() { return this.request('session/facts', {}) }
  setModel(model: string) { return this.request('session/set_model', { model }) }
  setEffort(effort: string) { return this.request('session/set_effort', { effort }) }
  setMode(mode: string) { return this.request('session/set_mode', { mode }) }
  setKit(kit: unknown) { return this.request('session/set_kit', { kit }) }
  rewind(options: ParamsOf<'session/rewind'>) { return this.request('session/rewind', options) }
  stopAgent(agent_id: string, note?: string) { return this.request('agent/stop', { agent_id, note }) }
  resumeAgent(agent_id: string, note?: string) { return this.request('agent/resume', { agent_id, note }) }
  mcpTools(name: string) { return this.request('mcp/tools', { name }) }
  mcpAction(name: string, action: ParamsOf<'mcp/action'>['action']) { return this.request('mcp/action', { name, action }) }
  pauseGate(paused: boolean) { return this.request('session/pause_gate', { paused }) }
  quiesce(action: ParamsOf<'session/quiesce'>['action'], token: string) { return this.request('session/quiesce', { action, token }) }
  leave() { return this.request('session/leave', {}) }
  setSpawnSwitch(kind: ParamsOf<'session/set_spawn_switch'>['switch'], on: boolean) { return this.request('session/set_spawn_switch', { switch: kind, on }) }
  backgroundShell() { return this.request('shell/background', {}) }
  sendNow() { return this.request('session/send_now', {}) }
  notifyCredentialsChanged(params: ParamsOf<'credentials/changed'> = {}) { this.notify('credentials/changed', params) }
  async claim(params: ParamsOf<'session/claim'>) {
    const receipt = await this.request('session/claim', params)
    if (params.resume === true) {
      const facts = await this.request('session/facts', {}, { deadlineMs: null })
      const bootRefusal = (facts as { bootRefusal?: unknown }).bootRefusal
      if (typeof bootRefusal === 'string' && bootRefusal !== '') {
        throw new MercuryRefusal({ type: 'outcome', status: 'refused', error: { class: 'load', message: bootRefusal } } as unknown as OutcomeRow, null)
      }
    }
    this.initialized.session_id = receipt.session_id
    return receipt
  }

  async prompt<T = unknown>(content: PromptRow['content'], options: PromptOptions<T> = {}): Promise<OutcomeRow<T>> {
    if (this.#prompting) throw new MercuryError('prompt already pending; use sendPrompt for mid-turn input', null)
    if (options.signal?.aborted) throw new MercuryError('prompt: cancelled', null)
    const turnSchema = options.schema === undefined ? undefined : schemaObject(options.schema, this.options.cwd)
    if (turnSchema !== undefined && !this.supports.perTurnSchema) throw unsupportedFeature('perTurnSchema', this.runnerVersion ?? 'unknown')
    this.#prompting = true
    const id = randomUUID()
    let accepted = false
    let aborted = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let done!: (row: OutcomeRow) => void
    let fail!: (error: Error) => void
    const result = new Promise<OutcomeRow>((resolve, reject) => { done = row => { if (row.parent_call_id === undefined && (this.#correlatedTurns ? this.#promptTurns.get(id) === row.turn_id : this.#promptTurns.keys().next().value === id)) resolve(row) }; fail = reject })
    result.catch(() => undefined)
    const cancel = (error: MercuryError) => {
      aborted = true
      if (options.interruptOnAbort && accepted && !this.#closed) void this.interrupt().catch(() => undefined)
      fail(error)
    }
    const abort = () => cancel(new MercuryError('prompt: cancelled', null))
    unlimitedSignal(options.signal)
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.timeoutMs !== undefined && options.timeoutMs !== null) timer = setTimeout(() => cancel(new MercuryTimeoutError('prompt', options.timeoutMs!)), options.timeoutMs)
    const wait: PromptWait = { id, fail, timers: [] }
    this.#promptWait = wait
    this.on('outcome', done)
    try {
      const submitted = this.sendPrompt(content, { id, ...(turnSchema === undefined ? {} : { schema: turnSchema }) }).then(receipt => {
        if (!receipt.accepted) throw new MercuryError('prompt was not accepted', null)
        accepted = true
        if (aborted && options.interruptOnAbort && !this.#closed) void this.interrupt().catch(() => undefined)
        return result
      })
      const row = await Promise.race([submitted, result])
      if (row.status === 'refused') throw new MercuryRefusal(row, null)
      return validateOutcome<T>(row, options.schema ?? this.options.schema as OutputSchema<T> | undefined, this.options.cwd)
    } finally {
      clearTimeout(timer)
      if (this.#promptTurns.get(id) === undefined && ((!accepted && !aborted) || this.#correlatedTurns)) this.#promptTurns.delete(id)
      for (const pending of wait.timers) clearTimeout(pending)
      options.signal?.removeEventListener('abort', abort); this.off('outcome', done); this.#promptWait = undefined; this.#prompting = false
    }
  }

  clearRows(): void { this.rows.length = 0; this.#queue.length = 0 }

  close(): Promise<void> {
    this.#closing = true
    this.toolServer?.cancel()
    for (const ask of this.#asks.values()) ask.abort()
    return endChild(this.child, this.exit)
  }
  async [Symbol.asyncDispose](): Promise<void> { await this.close() }
}

export async function connect(options: ConnectOptions = {}): Promise<MercurySession> {
  const tools = options.tools?.length ? await serveTools(options.tools) : undefined
  let session: MercurySession
  try { session = new MercurySession(tools ? withTools(options, tools) : options, tools) }
  catch (error) { await tools?.close(); throw error }
  try {
    session.initialized = await session.request('initialize', {
      protocol: RUNNER_PROTOCOL, host: options.host ?? { name: 'mercury-cli-sdk', version: VERSION },
      capabilities: { holds_asks: Boolean(options.onPermissionRequest || options.handlers?.['permission/request']), elicitation: Boolean(options.onElicitation || options.handlers?.['elicitation/request']), partial_rows: options.partial ?? false, fs_read_text_file: Boolean(options.onReadTextFile || options.handlers?.['fs/read_text_file']), fs_write_text_file: Boolean(options.onWriteTextFile || options.handlers?.['fs/write_text_file']), terminal: ['terminal/create', 'terminal/output', 'terminal/wait_for_exit', 'terminal/kill', 'terminal/release'].every(method => Boolean(options.handlers?.[method as RunnerRequestName])), ...options.capabilities },
      file_checkpoints: options.checkpoints ?? true,
      ...(options.schema === undefined ? {} : { schema: schemaObject(options.schema, options.cwd) }),
    }, { signal: options.signal, deadlineMs: options.timeoutMs })
    if (options.signal) {
      const signal = options.signal
      unlimitedSignal(signal)
      const end = () => void session.close()
      signal.addEventListener('abort', end, { once: true })
      void session.exit.then(() => signal.removeEventListener('abort', end))
    }
    return session
  } catch (error) {
    const closed = session.close()
    session.child.kill('SIGTERM')
    await closed
    throw error
  }
}

export function prewarm(options: Omit<ConnectOptions, 'warm' | 'sessionId' | 'resume' | 'continue' | 'fork'> = {}): Promise<MercurySession> {
  return connect({ ...options, warm: true })
}
