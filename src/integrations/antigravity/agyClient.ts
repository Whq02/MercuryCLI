import {
  client as acpClientApp,
  methods,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type McpServer,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
  type StopReason,
} from '@agentclientprotocol/sdk'
import { isValidStopReason, streamOfNdjsonChild, validateInitialize } from '../../crew/crewmates/adapters/acpProfile.js'
import { realNdjsonChild, type NdjsonChildLike, type SpawnImpl } from '../../crew/crewmates/adapters/ndjsonChild.js'
import { abortedError } from '../../platform/async/sleep.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import {
  AgyFailureError,
  agySuspension,
  classifyAgyRpcError,
  classifyAgyText,
  noteAgyFailure,
  type AgyFailure,
} from './agyFailures.js'
import { AGY_ASK_CANCELLED } from './agyPermission.js'

const INITIALIZE_TIMEOUT_MS = 20_000
const SESSION_OPEN_TIMEOUT_MS = 60_000
const CONFIG_TIMEOUT_MS = 20_000
const AUTH_TIMEOUT_MS = 5 * 60_000
export const AGY_CANCEL_GRACE_MS = 2_000
const TURN_TEXT_TAIL_CHARS = 65_536

export interface AgyChoice {
  value: string
  name: string
}

export interface AgyConfig {
  models: AgyChoice[]
  model?: string
  thoughtLevels: AgyChoice[]
  thoughtLevel?: string
}

export interface AgySessionOpened {
  sessionId: string
  config: AgyConfig
}

export interface AgyTurnEnd {
  stopReason: StopReason | null
  failure: AgyFailure | null
}

export interface AgyStartOptions {
  signal?: AbortSignal
  path: string
  cwd: string
  mcpServers: McpServer[]
  onUpdate: (sessionId: string, update: SessionUpdate) => void
  onPermission: (req: RequestPermissionRequest, signal: AbortSignal) => Promise<RequestPermissionResponse>
  onExit?: (code: number | null, reason?: string) => void
  spawnImpl?: SpawnImpl
}

export interface AgyClient {
  readonly agent: { name: string; version: string }
  readonly init: InitializeResponse
  readonly canLoad: boolean
  readonly canResume: boolean
  newSession(): Promise<AgySessionOpened>
  loadSession(sessionId: string): Promise<AgySessionOpened>
  resumeSession(sessionId: string): Promise<AgySessionOpened>
  setConfig(sessionId: string, configId: 'model' | 'thought_level', value: string): Promise<AgyConfig>
  prompt(sessionId: string, blocks: ContentBlock[]): Promise<AgyTurnEnd>
  cancel(sessionId: string): Promise<void>
  authenticate(signal?: AbortSignal): Promise<void>
  close(): Promise<void>
}

export function agyArgs(mcpServers: readonly McpServer[]): string[] {
  return mcpServers.some(server => 'type' in server && server.type === 'http') ? ['acp', '--process-per-session'] : ['acp']
}

export function agyClientInfo(): { name: string; title: string; version: string } {
  return { name: 'mercury', title: 'Mercury', version: MACRO.VERSION }
}

function choicesOf(option: SessionConfigOption | undefined): { choices: AgyChoice[]; current?: string } {
  if (option === undefined || !('options' in option)) return { choices: [] }
  const choices: AgyChoice[] = []
  for (const entry of option.options) {
    if ('group' in entry) {
      for (const inner of entry.options) choices.push({ value: inner.value, name: inner.name })
    } else {
      choices.push({ value: entry.value, name: entry.name })
    }
  }
  return { choices, current: option.currentValue }
}

export function agyConfigOf(options: readonly SessionConfigOption[] | null | undefined): AgyConfig {
  const model = choicesOf(options?.find(o => o.id === 'model'))
  const thought = choicesOf(options?.find(o => o.id === 'thought_level'))
  return {
    models: model.choices,
    ...(model.current !== undefined ? { model: model.current } : {}),
    thoughtLevels: thought.choices,
    ...(thought.current !== undefined ? { thoughtLevel: thought.current } : {}),
  }
}

export function matchAgyChoice(word: string, choices: readonly AgyChoice[]): { choice: AgyChoice } | { matches: AgyChoice[] } {
  const wanted = word.trim().toLowerCase()
  const exact = choices.find(c => c.value.toLowerCase() === wanted || c.name.toLowerCase() === wanted)
  if (exact !== undefined) return { choice: exact }
  const matches = choices.filter(c => c.value.toLowerCase().includes(wanted) || c.name.toLowerCase().includes(wanted))
  return matches.length === 1 ? { choice: matches[0]! } : { matches }
}

function refuseWhenSuspended(): void {
  const held = agySuspension()
  if (held !== null) throw new AgyFailureError(held)
}

async function failureOf(error: unknown): Promise<unknown> {
  const failure = classifyAgyRpcError(error)
  if (failure === null) return error
  await noteAgyFailure(failure)
  return new AgyFailureError(failure)
}

function deadline<T>(work: Promise<T>, limitMs: number, what: string, signal?: AbortSignal): Promise<T> {
  return withDeadline(
    work,
    limitMs,
    () => {
      throw new Error(`agy did not answer ${what} within ${limitMs / 1000}s`)
    },
    { signal, unref: true },
  )
}

export async function startAgy(opts: AgyStartOptions): Promise<AgyClient> {
  if (opts.signal?.aborted) throw abortedError(opts.signal)
  refuseWhenSuspended()
  const spawnImpl = opts.spawnImpl ?? realNdjsonChild
  const child: NdjsonChildLike = spawnImpl(opts.path, agyArgs(opts.mcpServers), { cwd: opts.cwd, env: subprocessEnv() })
  const sessions = new Set<string>()
  const turnText = new Map<string, string>()
  const asks = new Map<string, Set<AbortController>>()
  let exited = false

  const abortAsks = (sessionId?: string): void => {
    for (const [sid, set] of asks) {
      if (sessionId !== undefined && sid !== sessionId) continue
      for (const ask of [...set]) ask.abort()
    }
  }

  const answerAsk = (req: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> => {
    if (exited || !sessions.has(req.sessionId) || !turnText.has(req.sessionId)) return Promise.resolve(AGY_ASK_CANCELLED)
    const ask = new AbortController()
    const set = asks.get(req.sessionId) ?? new Set<AbortController>()
    set.add(ask)
    asks.set(req.sessionId, set)
    const onAbort = (): void => ask.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    return new Promise<RequestPermissionResponse>(resolve => {
      let done = false
      const finish = (response: RequestPermissionResponse): void => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        set.delete(ask)
        resolve(response)
      }
      ask.signal.addEventListener('abort', () => finish(AGY_ASK_CANCELLED), { once: true })
      opts.onPermission(req, ask.signal).then(
        response => finish(ask.signal.aborted ? AGY_ASK_CANCELLED : response),
        error => {
          passedOver(error)
          finish(AGY_ASK_CANCELLED)
        },
      )
    })
  }

  const app = acpClientApp({ name: 'mercury' })
    .onRequest(methods.client.session.requestPermission, ctx => answerAsk(ctx.params, ctx.signal))
    .onNotification(methods.client.session.update, ctx => {
      const { sessionId, update } = ctx.params
      if (exited || !sessions.has(sessionId)) return
      const text = turnText.get(sessionId)
      if (text !== undefined && update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        turnText.set(sessionId, (text + update.content.text).slice(-TURN_TEXT_TAIL_CHARS))
      }
      try {
        opts.onUpdate(sessionId, update)
      } catch (error) {
        passedOver(error)
      }
    })
  const conn: ClientConnection = app.connect(streamOfNdjsonChild(child))
  child.onExit((code, reason) => {
    exited = true
    abortAsks()
    try {
      conn.close(new Error(reason ?? `agy exited (code ${String(code)})`))
    } catch (error) {
      passedOver(error)
    }
    opts.onExit?.(code, reason)
  })

  const stop = async (): Promise<void> => {
    exited = true
    abortAsks()
    try {
      conn.close()
    } catch (error) {
      passedOver(error)
    }
    await (child.killAndWait?.() ?? Promise.resolve(child.kill()))
  }

  let init: InitializeResponse
  try {
    init = await deadline(
      conn.agent.request(methods.agent.initialize, {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: agyClientInfo(),
      }),
      INITIALIZE_TIMEOUT_MS,
      methods.agent.initialize,
      opts.signal,
    )
    if (opts.signal?.aborted) throw abortedError(opts.signal)
  } catch (error) {
    await stop()
    throw await failureOf(error)
  }
  const checked = validateInitialize('agy', init)
  if (!checked.ok) {
    await stop()
    throw new Error(checked.reason)
  }
  const info: Record<string, unknown> = isRecord(init.agentInfo) ? init.agentInfo : {}
  const caps = isRecord(init.agentCapabilities) ? init.agentCapabilities : {}
  const sessionCaps = isRecord(caps.sessionCapabilities) ? caps.sessionCapabilities : {}

  const open = async (
    sessionId: string | null,
    work: () => Promise<{ sessionId?: string; configOptions?: SessionConfigOption[] | null } | void>,
    what: string,
  ): Promise<AgySessionOpened> => {
    refuseWhenSuspended()
    if (sessionId !== null) sessions.add(sessionId)
    try {
      const res = await deadline(work(), SESSION_OPEN_TIMEOUT_MS, what)
      const sid = sessionId ?? (isRecord(res) && typeof res.sessionId === 'string' ? res.sessionId.trim() : '')
      if (sid === '') throw new Error('agy returned no sessionId from session/new')
      sessions.add(sid)
      return { sessionId: sid, config: agyConfigOf(isRecord(res) ? res.configOptions : undefined) }
    } catch (error) {
      if (sessionId !== null) sessions.delete(sessionId)
      throw await failureOf(error)
    }
  }

  return {
    agent: {
      name: typeof info.name === 'string' ? info.name : 'agy',
      version: typeof info.version === 'string' ? info.version : 'unknown',
    },
    init,
    canLoad: caps.loadSession === true,
    canResume: isRecord(sessionCaps.resume),
    newSession: () =>
      open(null, () => conn.agent.request(methods.agent.session.new, { cwd: opts.cwd, mcpServers: opts.mcpServers }), methods.agent.session.new),
    loadSession: sessionId =>
      open(
        sessionId,
        () => conn.agent.request(methods.agent.session.load, { sessionId, cwd: opts.cwd, mcpServers: opts.mcpServers }),
        methods.agent.session.load,
      ),
    resumeSession: sessionId =>
      open(
        sessionId,
        () => conn.agent.request(methods.agent.session.resume, { sessionId, cwd: opts.cwd, mcpServers: opts.mcpServers }),
        methods.agent.session.resume,
      ),
    async setConfig(sessionId, configId, value) {
      refuseWhenSuspended()
      try {
        const res = await deadline(
          conn.agent.request(methods.agent.session.setConfigOption, { sessionId, configId, value }),
          CONFIG_TIMEOUT_MS,
          methods.agent.session.setConfigOption,
        )
        return agyConfigOf(res.configOptions)
      } catch (error) {
        throw await failureOf(error)
      }
    },
    async prompt(sessionId, blocks) {
      const held = agySuspension()
      if (held !== null) return { stopReason: null, failure: held }
      if (!sessions.has(sessionId)) throw new Error(`agy has not opened session ${sessionId}`)
      turnText.set(sessionId, '')
      try {
        const res = await conn.agent.request(methods.agent.session.prompt, { sessionId, prompt: blocks })
        const stopReason = isRecord(res) && isValidStopReason(res.stopReason) ? res.stopReason : null
        if (stopReason === null) throw new Error('agy returned no stopReason from session/prompt')
        const failure = classifyAgyText(turnText.get(sessionId) ?? '', stopReason)
        if (failure !== null) await noteAgyFailure(failure)
        return { stopReason, failure }
      } catch (error) {
        const failure = classifyAgyRpcError(error)
        if (failure === null) throw error
        await noteAgyFailure(failure)
        return { stopReason: null, failure }
      } finally {
        turnText.delete(sessionId)
        abortAsks(sessionId)
      }
    },
    async cancel(sessionId) {
      abortAsks(sessionId)
      if (exited || !sessions.has(sessionId)) return
      await conn.agent.notify(methods.agent.session.cancel, { sessionId })
    },
    async authenticate(signal) {
      refuseWhenSuspended()
      const timeout = new Error(`agy did not answer authenticate within ${AUTH_TIMEOUT_MS / 1000}s`)
      try {
        if (signal?.aborted) throw abortedError(signal)
        await withDeadline(
          conn.agent.request(methods.agent.authenticate, { methodId: 'oauth-personal' }),
          AUTH_TIMEOUT_MS,
          () => { throw timeout },
          { signal, unref: true },
        )
      } catch (error) {
        if (signal?.aborted || error === timeout) await stop()
        throw await failureOf(error)
      }
    },
    close: stop,
  }
}
