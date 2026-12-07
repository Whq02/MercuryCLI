import { join, resolve as resolvePath } from 'node:path'
import type { RequestPermissionRequest, RequestPermissionResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { AGY_CANCEL_GRACE_MS, matchAgyChoice, startAgy, type AgyChoice, type AgyClient, type AgyConfig } from '../../../integrations/antigravity/agyClient.js'
import { AgyFailureError, agyFailureLine, agySuspension } from '../../../integrations/antigravity/agyFailures.js'
import { AGY_ASK_CANCELLED, agyPermissionVerdict } from '../../../integrations/antigravity/agyPermission.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { getCwd } from '../../../platform/files/cwd.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { stripTerminalControls } from '../../../platform/text/strings.js'
import type { ToolPermissionContext } from '../../../tools/kit/tool.js'
import { crewStoreRoot } from '../identity.js'
import type {
  ExternalSeatHostContext,
  ExternalSeatTransport,
  SeatDeliveryOutcome,
  SeatDeliveryRequest,
  SeatEvent,
  SeatHandshakeResult,
  SeatTurnSettlement,
} from '../seatBridge.js'
import { acpDeclaredCapabilities, buildPromptBlocks, failClosedResponse } from './acpProfile.js'
import type { SpawnImpl } from './ndjsonChild.js'

const ADAPTER_KIND = 'antigravity'
const DISPLAY_NAME = "Google's agy"
const MAX_TURN_REPLY_INLINE_CHARS = 4_000
const MAX_TURN_REPLY_OVERFLOW_CHARS = 524_288

interface AgySeatTurn {
  cancelGrace?: NodeJS.Timeout
  reaping?: boolean
  gen: number
  sessionId: string
  clientMessageId: string
  settled: boolean
  replyChunks: string[]
  replyStoredChars: number
  replyTotalChars: number
}

type TurnSettledListener = (settlement: Omit<SeatTurnSettlement, 'seatId'>) => void

interface AgySeatOptions {
  path: string
  cwd?: string
  model?: string
  thoughtLevel?: string
  spawnImpl?: SpawnImpl
  getPermissionContext?: () => ToolPermissionContext
}

export interface AgySeatTransport extends ExternalSeatTransport {
  runsOn(): { model?: string; thoughtLevel?: string }
}

function pickAdvertised(word: string, choices: readonly AgyChoice[], what: string): AgyChoice {
  if (choices.length === 0) throw new Error(`agy offers no ${what} choice for this session`)
  const found = matchAgyChoice(word, choices)
  if ('choice' in found) return found.choice
  if (found.matches.length === 0) {
    throw new Error(`agy offers no ${what} matching '${word}'; it offers: ${choices.map(c => c.value).join(', ')}`)
  }
  throw new Error(`'${word}' matches more than one ${what} agy offers: ${found.matches.map(c => c.value).join(', ')}`)
}

function nameOf(choices: readonly AgyChoice[], current: string | undefined): string | undefined {
  if (current === undefined) return undefined
  return choices.find(c => c.value === current)?.name ?? current
}

function errorText(error: unknown): string {
  if (error instanceof AgyFailureError) return agyFailureLine(error.failure)
  return error instanceof Error ? error.message : String(error)
}

export function antigravitySeatTransport(opts: AgySeatOptions): AgySeatTransport {
  const seatCwd = resolvePath(opts.cwd ?? getCwd())
  let client: AgyClient | null = null
  let gen = 0
  let sessionId: string | null = null
  let config: AgyConfig | null = null
  let turn: AgySeatTurn | null = null
  let seatCtx: ExternalSeatHostContext | null = null
  let eventSeq = 0
  let askSeq = 0
  const eventListeners = new Set<(evt: SeatEvent) => void>()
  const lifecycleListeners = new Set<(s: 'connected' | 'disconnected' | 'exited') => void>()
  const turnSettledListeners = new Set<TurnSettledListener>()

  const tell = <T>(listeners: Set<(value: T) => void>, value: T): void => {
    for (const listener of [...listeners]) {
      try {
        listener(value)
      } catch (error) {
        passedOver(error)
      }
    }
  }

  const replyFields = (t: AgySeatTurn): Partial<SeatTurnSettlement> => {
    if (t.replyTotalChars === 0) return {}
    const full = t.replyChunks.join('')
    if (t.replyTotalChars <= MAX_TURN_REPLY_INLINE_CHARS) return { reply: full, replyChars: t.replyTotalChars }
    const inline = full.slice(0, MAX_TURN_REPLY_INLINE_CHARS)
    try {
      const safeSeat = (seatCtx?.seatId ?? ADAPTER_KIND).replace(/[^A-Za-z0-9._-]/g, '_')
      const safeMsg = t.clientMessageId.replace(/[^A-Za-z0-9._-]/g, '_')
      const target = join(crewStoreRoot(), 'replies', `${safeSeat}-${safeMsg}.txt`)
      publishAtomicSync(target, full, { mode: 0o600 })
      return {
        reply: inline,
        replyChars: t.replyTotalChars,
        replySavedChars: full.length,
        replyOmittedChars: Math.max(0, t.replyTotalChars - full.length),
        replyTruncated: true,
        replyOverflowPath: target,
      }
    } catch (error) {
      passedOver(error)
      return {
        reply: inline,
        replyChars: t.replyTotalChars,
        replySavedChars: 0,
        replyOmittedChars: t.replyTotalChars - inline.length,
        replyTruncated: true,
        replySaveError: error instanceof Error ? error.message : String(error),
      }
    }
  }

  const settle = (
    t: AgySeatTurn,
    status: SeatTurnSettlement['status'],
    extra: { stopReason?: string; reason?: string } = {},
  ): void => {
    if (t.settled) return
    if (t.cancelGrace) stopTimeout(t.cancelGrace)
    t.settled = true
    if (turn === t) turn = null
    tell(turnSettledListeners, {
      sessionId: t.sessionId,
      clientMessageId: t.clientMessageId,
      status,
      ...(extra.stopReason !== undefined ? { stopReason: extra.stopReason } : {}),
      ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
      ...replyFields(t),
      atMs: Date.now(),
    })
  }

  const onUpdate = (g: number, sid: string, update: SessionUpdate): void => {
    if (g !== gen || (sessionId !== null && sid !== sessionId)) return
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && turn !== null && !turn.settled && turn.sessionId === sid) {
      const clean = stripTerminalControls(update.content.text).replace(/\r\n?/g, '\n')
      if (clean !== '') {
        turn.replyTotalChars += clean.length
        const room = MAX_TURN_REPLY_OVERFLOW_CHARS - turn.replyStoredChars
        if (room > 0) {
          const kept = clean.slice(0, room)
          turn.replyChunks.push(kept)
          turn.replyStoredChars += kept.length
        }
      }
    }
    tell(eventListeners, {
      sourceEventId: `session/update-${++eventSeq}`,
      kind: 'session/update',
      payload: { sessionId: sid, update },
      atMs: Date.now(),
    })
  }

  const onPermission = (g: number, req: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> => {
    const boundTurn = turn
    if (g !== gen || boundTurn === null || boundTurn.settled || boundTurn.sessionId !== req.sessionId) {
      return Promise.resolve(AGY_ASK_CANCELLED)
    }
    const verdict = agyPermissionVerdict(req, seatCwd, opts.getPermissionContext)
    if ('answer' in verdict) return Promise.resolve(verdict.answer)
    const ask = verdict.ask
    const ctx = seatCtx
    if (ctx === null || !ctx.hasAskConsumer()) return Promise.resolve(failClosedResponse(ask.options))
    return new Promise<RequestPermissionResponse>(resolve => {
      let done = false
      let withdraw = (): void => {}
      const finish = (response: RequestPermissionResponse): void => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        withdraw()
        resolve(response)
      }
      const onAbort = (): void => finish(AGY_ASK_CANCELLED)
      signal.addEventListener('abort', onAbort, { once: true })
      withdraw = ctx.postAsk({
        kind: 'external-acp',
        askId: `agy-ask:${ctx.seatId}:${g}:${++askSeq}`,
        seatId: ctx.seatId,
        agentId: ctx.agentId,
        adapterKind: ADAPTER_KIND,
        displayName: DISPLAY_NAME,
        sessionId: req.sessionId,
        toolCallId: ask.toolCallId,
        title: ask.title,
        ...(ask.toolKind !== undefined ? { toolKind: ask.toolKind } : {}),
        targets: ask.targets,
        ...(ask.detail !== undefined ? { detail: ask.detail } : {}),
        cwd: seatCwd,
        options: ask.options,
        askedAt: Date.now(),
        onSelect: optionId =>
          finish(g !== gen || turn !== boundTurn || boundTurn.settled ? AGY_ASK_CANCELLED : ask.choose(optionId)),
        onCancel: () => finish(AGY_ASK_CANCELLED),
      })
      if (signal.aborted) onAbort()
    })
  }

  const onExit = (g: number, code: number | null, reason?: string): void => {
    if (g !== gen) return
    client = null
    sessionId = null
    config = null
    if (turn?.cancelGrace) settle(turn, 'cancelled', { stopReason: 'cancelled' })
    else if (turn !== null) settle(turn, 'exited', { reason: reason ?? `agy exited (code ${String(code)})` })
    tell(lifecycleListeners, 'exited')
  }

  const handshakeOf = (c: AgyClient, sid: string): SeatHandshakeResult => ({
    protocol: 'acp@1',
    revision: `${c.agent.name}/${c.agent.version}`,
    externalSessionId: sid,
    declared: acpDeclaredCapabilities(c.init),
    raw: { agentInfo: c.init.agentInfo, agentCapabilities: c.init.agentCapabilities },
  })

  const chooseOptions = async (c: AgyClient, sid: string, advertised: AgyConfig): Promise<AgyConfig> => {
    const model = opts.model === undefined ? undefined : pickAdvertised(opts.model, advertised.models, 'model')
    const level = opts.thoughtLevel === undefined ? undefined : pickAdvertised(opts.thoughtLevel, advertised.thoughtLevels, 'thinking level')
    let now = advertised
    if (model !== undefined) now = await c.setConfig(sid, 'model', model.value)
    if (level !== undefined) now = await c.setConfig(sid, 'thought_level', level.value)
    return now
  }

  return {
    adapterKind: ADAPTER_KIND,
    displayName: DISPLAY_NAME,
    mercuryOwnsProcess: true,
    bindSeat(ctx) {
      seatCtx = ctx
    },
    runsOn() {
      const model = config === null ? undefined : nameOf(config.models, config.model)
      const thoughtLevel = config === null ? undefined : nameOf(config.thoughtLevels, config.thoughtLevel)
      return { ...(model !== undefined ? { model } : {}), ...(thoughtLevel !== undefined ? { thoughtLevel } : {}) }
    },
    async handshake(): Promise<SeatHandshakeResult> {
      if (client !== null && sessionId !== null) return handshakeOf(client, sessionId)
      const g = ++gen
      let c: AgyClient
      try {
        c = await startAgy({
          path: opts.path,
          cwd: seatCwd,
          mcpServers: [],
          ...(opts.spawnImpl !== undefined ? { spawnImpl: opts.spawnImpl } : {}),
          onUpdate: (sid, update) => onUpdate(g, sid, update),
          onPermission: (req, signal) => onPermission(g, req, signal),
          onExit: (code, reason) => onExit(g, code, reason),
        })
      } catch (error) {
        throw new Error(`${DISPLAY_NAME} ACP handshake failed: ${errorText(error)}`)
      }
      try {
        const opened = await c.newSession()
        config = await chooseOptions(c, opened.sessionId, opened.config)
        client = c
        sessionId = opened.sessionId
      } catch (error) {
        gen++
        config = null
        await c.close()
        throw new Error(errorText(error))
      }
      return handshakeOf(c, sessionId)
    },
    async deliver(req: SeatDeliveryRequest): Promise<SeatDeliveryOutcome> {
      if (req.disposition !== 'start-turn') {
        return { result: 'rejected', reason: `${DISPLAY_NAME} ACP transport supports start-turn only (not ${req.disposition})` }
      }
      const held = agySuspension()
      if (held !== null) return { result: 'rejected', reason: agyFailureLine(held) }
      const c = client
      const sid = sessionId
      if (c === null || sid === null) return { result: 'rejected', reason: `${DISPLAY_NAME} process is not connected` }
      if (turn !== null && !turn.settled) {
        return { result: 'rejected', reason: `${DISPLAY_NAME} already has a turn in progress — cancel or wait for it to settle` }
      }
      const t: AgySeatTurn = {
        gen,
        sessionId: sid,
        clientMessageId: req.clientMessageId,
        settled: false,
        replyChunks: [],
        replyStoredChars: 0,
        replyTotalChars: 0,
      }
      turn = t
      const { prompt, attachments } = buildPromptBlocks(req, seatCwd)
      void c.prompt(sid, prompt).then(
        end => {
          if (t.reaping) return
          if (end.failure !== null) {
            settle(t, 'failed', { ...(end.stopReason !== null ? { stopReason: end.stopReason } : {}), reason: agyFailureLine(end.failure) })
          } else {
            settle(t, end.stopReason === 'cancelled' ? 'cancelled' : 'completed', end.stopReason !== null ? { stopReason: end.stopReason } : {})
          }
        },
        error => { if (!t.reaping) settle(t, 'failed', { reason: errorText(error) }) },
      )
      return { result: 'accepted', disposition: 'started-turn', attachments, adapterOutcome: 'acp:prompt-dispatched' }
    },
    async cancelTurn(): Promise<SeatDeliveryOutcome> {
      const c = client
      const t = turn
      if (c === null || t === null || t.settled || t.gen !== gen) {
        return { result: 'rejected', reason: `no active ${DISPLAY_NAME} turn in flight` }
      }
      if (!t.cancelGrace) {
        t.cancelGrace = startTimeout(() => {
          if (t.settled || turn !== t || client !== c) return
          t.reaping = true
          void c.close().then(
            () => settle(t, 'cancelled', { stopReason: 'cancelled' }),
            error => settle(t, 'failed', { reason: errorText(error) }),
          )
        }, AGY_CANCEL_GRACE_MS)
        t.cancelGrace.unref?.()
      }
      try {
        await c.cancel(t.sessionId)
        return { result: 'accepted', disposition: 'steered-current', attachments: [], adapterOutcome: 'acp:session/cancel' }
      } catch (error) {
        return { result: 'unknown', reason: `${DISPLAY_NAME} cancel notification failed (${errorText(error)})` }
      }
    },
    onEvent(listener) {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onLifecycle(listener) {
      lifecycleListeners.add(listener)
      return () => lifecycleListeners.delete(listener)
    },
    onTurnSettled(listener) {
      turnSettledListeners.add(listener)
      return () => turnSettledListeners.delete(listener)
    },
    async detach(): Promise<void> {
      const c = client
      const t = turn
      gen++
      client = null
      sessionId = null
      config = null
      if (c !== null && t !== null && !t.settled) await c.cancel(t.sessionId).catch(passedOver)
      if (t !== null) settle(t, 'cancelled', { reason: 'seat detached' })
      await c?.close()
    },
  }
}
