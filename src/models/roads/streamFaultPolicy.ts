import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { extractConnectionErrorDetails } from '../../engine/requests/apiErrorDetails.js'
import { recoveryBudgetMs } from '../../engine/requests/recoveryBudget.js'
import { jitterRetryDelay } from '../../engine/requests/retryJitter.js'
import type { OutageCause } from '../../engine/requests/reconnectLadder.js'
import { deepestErrorDetail } from '../../engine/request-parts/transportEvidence.js'
import { takesBusyLadder } from './busyRetry.js'
import type { CallModelRoute } from './idSpaces.js'
import type { StreamEndV1 } from './streamIdleBudget.js'

export type PreHeaderCutPolicy = 'retry'
export type Empty200CutPolicy = 'retry' | 'stop'
export type AfterVisibleCutPolicy = 'continue' | 'stop'
export type SettledToolsOnCutPolicy = 'keep' | 'retry-unsettled'

export interface RoadStreamFaultPolicy {
  readonly beforeHeaders: PreHeaderCutPolicy
  readonly empty200: Empty200CutPolicy
  readonly afterVisible: AfterVisibleCutPolicy
  readonly settledToolsOnCut: SettledToolsOnCutPolicy
  readonly settledToolsNote?: string
  readonly reason?: string
  readonly source?: string
}

const STANDARD_CHAT_POLICY: RoadStreamFaultPolicy = Object.freeze({
  beforeHeaders: 'retry',
  empty200: 'retry',
  afterVisible: 'continue',
  settledToolsOnCut: 'retry-unsettled',
  settledToolsNote: 'Chat Completions streams tool arguments without a per-tool done frame before finish_reason, so nothing is settled until finish',
})

const SETTLED_TOOL_POLICY: RoadStreamFaultPolicy = Object.freeze({
  beforeHeaders: 'retry',
  empty200: 'retry',
  afterVisible: 'continue',
  settledToolsOnCut: 'keep',
})

const MELIOUS_POLICY: RoadStreamFaultPolicy = Object.freeze({
  beforeHeaders: 'retry',
  empty200: 'stop',
  afterVisible: 'stop',
  settledToolsOnCut: 'retry-unsettled',
  settledToolsNote: 'Chat Completions has no per-tool done frame before [DONE]',
  reason: 'HTTP 200 without [DONE] may already be billed with no idempotency key; after output Melious warns a resend is billed separately and may repeat tool calls',
  source: 'https://melious.ai/docs/concepts/pricing, https://melious.ai/docs/concepts/errors, https://melious.ai/docs/reference/chat-completions (2026-12-09)',
})

const DEVIN_POLICY: RoadStreamFaultPolicy = Object.freeze({
  beforeHeaders: 'retry',
  empty200: 'stop',
  afterVisible: 'stop',
  settledToolsOnCut: 'retry-unsettled',
  settledToolsNote: 'ConnectRPC GetChatMessage settles tool calls only on its end frame',
  reason: 'Devin ConnectRPC GetChatMessage is server-stateful with no documented idempotency guarantee for retrying a 200 stream that closed without its end frame',
  source: 'https://docs.devin.ai/cli/models (2026-12-09)',
})

export const ROAD_STREAM_FAULT_POLICY: Readonly<Record<CallModelRoute, RoadStreamFaultPolicy>> = Object.freeze({
  anthropic: SETTLED_TOOL_POLICY,
  openai: SETTLED_TOOL_POLICY,
  zai: STANDARD_CHAT_POLICY,
  moonshot: STANDARD_CHAT_POLICY,
  deepseek: STANDARD_CHAT_POLICY,
  xai: STANDARD_CHAT_POLICY,
  meta: STANDARD_CHAT_POLICY,
  'openai-compat': STANDARD_CHAT_POLICY,
  openrouter: STANDARD_CHAT_POLICY,
  gemini: SETTLED_TOOL_POLICY,
  huggingface: STANDARD_CHAT_POLICY,
  local: SETTLED_TOOL_POLICY,
  mistral: STANDARD_CHAT_POLICY,
  nous: STANDARD_CHAT_POLICY,
  zen: STANDARD_CHAT_POLICY,
  minimax: STANDARD_CHAT_POLICY,
  together: STANDARD_CHAT_POLICY,
  cohere: STANDARD_CHAT_POLICY,
  groq: STANDARD_CHAT_POLICY,
  melious: MELIOUS_POLICY,
  orcarouter: STANDARD_CHAT_POLICY,
  cerebras: STANDARD_CHAT_POLICY,
  fireworks: STANDARD_CHAT_POLICY,
  qwen: STANDARD_CHAT_POLICY,
  devin: DEVIN_POLICY,
  bedrock: STANDARD_CHAT_POLICY,
})

export function roadStreamFaultPolicy(route: CallModelRoute): RoadStreamFaultPolicy {
  return ROAD_STREAM_FAULT_POLICY[route]
}

export type StreamFaultKind =
  | 'http-error'
  | 'api-error'
  | 'provider-termination'
  | 'mid-stream-failure'
  | 'response-failed'
  | 'truncated-stream'
  | 'timeout'
  | 'cancelled'
  | 'transport-error'
  | 'usage-limit'
  | 'unknown-stream-error'

export type TruncatedStreamCode =
  | 'no-finish'
  | 'no-terminal-event'
  | 'no-end-stream'
  | 'no-done'
  | 'read-failed'
  | 'sse-dangling-event'
  | 'bad-json-chunk'
  | 'finish:MALFORMED_RESPONSE'
  | 'invalid-gemini-response'
  | 'invalid-gemini-part'
  | 'duplicate-tool-call'

export type TransportErrorCode = 'fetch-failed' | 'read-failed' | 'no-body'

export type TimeoutCode =
  | 'first-byte-timeout'
  | 'silent-after-headers'
  | 'idle-timeout'
  | 'local-dead-server'
  | 'local-cap'

export interface ClassifiedFaultInput {
  kind: StreamFaultKind
  code: string
  message?: string
  retryable: boolean
  status?: number
  inStream?: true
  busyLadder?: true
  outage?: OutageCause
  silentMs?: number
}

export type StreamFaultClass =
  | { kind: 'outage'; cause: OutageCause }
  | { kind: 'transport-cut'; phase: 'before-headers'; staleSocket: boolean; silentMs?: number }
  | { kind: 'after-headers-cut'; staleSocket: boolean; silentMs?: number }
  | { kind: 'empty-eof' }
  | { kind: 'busy' }
  | { kind: 'rate-limit' }
  | { kind: 'server-retry' }
  | { kind: 'terminal' }

const TRANSIENT_TERMINATION_CODES: ReadonlySet<string> = new Set([
  'finish:MALFORMED_RESPONSE',
  'finish:network_error',
  'finish:insufficient_system_resource',
])

const PERMANENT_FETCH_CODES: ReadonlySet<string> = new Set([
  'ERR_INVALID_URL',
  'ERR_INVALID_PROTOCOL',
  'ERR_UNESCAPED_CHARACTERS',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
])

const PERMANENT_FETCH_WORDS = /\bbad port\b|unsupported protocol|invalid url|unable to verify the first certificate|self[- ]signed certificate|certificate has expired|ERR_TLS_CERT/i

export function isPermanentFetchFailure(error: unknown): boolean {
  if (extractConnectionErrorDetails(error)?.isSSLError === true) return true
  const deep = deepestErrorDetail(error)
  if (deep.code !== undefined && PERMANENT_FETCH_CODES.has(deep.code)) return true
  const causeMsg = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
  const topMsg = error instanceof Error ? error.message : String(error ?? '')
  return PERMANENT_FETCH_WORDS.test(`${topMsg} ${causeMsg}`)
}

function classifyTransportError(code: TransportErrorCode, retryable: boolean, message: string | undefined, policy: RoadStreamFaultPolicy): StreamFaultClass {
  if (!retryable) return { kind: 'terminal' }
  switch (code) {
    case 'fetch-failed':
      if (message !== undefined && PERMANENT_FETCH_WORDS.test(message)) return { kind: 'terminal' }
      return { kind: 'transport-cut', phase: 'before-headers', staleSocket: true }
    case 'read-failed':
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'after-headers-cut', staleSocket: true }
    case 'no-body':
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'after-headers-cut', staleSocket: false }
    default: {
      const _exhaustive: never = code
      void _exhaustive
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
    }
  }
}

function classifyTimeout(code: TimeoutCode, silentMs: number | undefined, policy: RoadStreamFaultPolicy): StreamFaultClass {
  switch (code) {
    case 'first-byte-timeout':
      return { kind: 'transport-cut', phase: 'before-headers', staleSocket: false }
    case 'silent-after-headers':
    case 'idle-timeout':
      return policy.empty200 === 'stop'
        ? { kind: 'terminal' }
        : { kind: 'after-headers-cut', staleSocket: true, ...(silentMs !== undefined ? { silentMs } : {}) }
    case 'local-dead-server':
    case 'local-cap':
      return { kind: 'terminal' }
    default: {
      const _exhaustive: never = code
      void _exhaustive
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
    }
  }
}

function classifyTruncatedStream(code: TruncatedStreamCode, policy: RoadStreamFaultPolicy): StreamFaultClass {
  switch (code) {
    case 'read-failed':
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'after-headers-cut', staleSocket: true }
    case 'no-finish':
    case 'no-terminal-event':
    case 'no-end-stream':
    case 'no-done':
    case 'sse-dangling-event':
    case 'bad-json-chunk':
    case 'finish:MALFORMED_RESPONSE':
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
    case 'invalid-gemini-response':
    case 'invalid-gemini-part':
    case 'duplicate-tool-call':
      return { kind: 'terminal' }
    default: {
      const _exhaustive: never = code
      void _exhaustive
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
    }
  }
}

export function classifyStreamFault(
  fault: ClassifiedFaultInput,
  policy: RoadStreamFaultPolicy,
  typed?: string,
): StreamFaultClass {
  if (fault.outage !== undefined) return { kind: 'outage', cause: fault.outage }
  switch (fault.kind) {
    case 'cancelled':
      return { kind: 'terminal' }
    case 'transport-error':
      return classifyTransportError(fault.code as TransportErrorCode, fault.retryable, fault.message, policy)
    case 'timeout':
      return classifyTimeout(fault.code as TimeoutCode, fault.silentMs, policy)
    case 'truncated-stream':
      return classifyTruncatedStream(fault.code as TruncatedStreamCode, policy)
    case 'unknown-stream-error':
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
    case 'provider-termination':
    case 'mid-stream-failure':
      if (TRANSIENT_TERMINATION_CODES.has(fault.code)) {
        return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
      }
      if (takesBusyLadder(fault)) return { kind: 'busy' }
      return { kind: 'terminal' }
    case 'usage-limit':
      return fault.retryable ? { kind: 'rate-limit' } : { kind: 'terminal' }
    case 'http-error':
    case 'api-error':
    case 'response-failed':
      if (takesBusyLadder(fault)) return { kind: 'busy' }
      if (fault.retryable && (typed === 'rate_limit' || fault.status === 429)) return { kind: 'rate-limit' }
      if (fault.retryable) return { kind: 'server-retry' }
      return { kind: 'terminal' }
    default: {
      const _exhaustive: never = fault.kind
      void _exhaustive
      return policy.empty200 === 'stop' ? { kind: 'terminal' } : { kind: 'empty-eof' }
    }
  }
}

export type StreamArrival =
  | 'nothing-visible'
  | 'completed-tail'
  | 'partial-visible-text'
  | 'settled-tool-calls'

export function classifyStreamArrival(facts: {
  visibleTextStarted: boolean
  settledToolCalls: number
  typedEnd: StreamEndV1 | null
}): StreamArrival {
  if (facts.typedEnd !== null) return 'completed-tail'
  if (facts.settledToolCalls > 0) return 'settled-tool-calls'
  if (facts.visibleTextStarted) return 'partial-visible-text'
  return 'nothing-visible'
}

const STREAM_CUT_RUNGS_MS: readonly number[] = Object.freeze([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 60_000])
const AFTER_HEADERS_CUT_RUNGS_MS: readonly number[] = Object.freeze([1_000, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000])
const TEST_RECONNECT_BUDGET_MAX_MINUTES = 24 * 60

function testReconnectBudgetOverrideMs(): number | undefined {
  const raw = flagEnv('MERCURY_RECONNECT_BUDGET_MINUTES')
  const parsed = raw === undefined || raw.trim() === '' ? Number.NaN : Number.parseFloat(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return undefined
  const minutes = Math.min(parsed, TEST_RECONNECT_BUDGET_MAX_MINUTES)
  return minutes === 0 ? Infinity : minutes * 60_000
}

export function turnWaitBudgetMs(): number {
  const patienceCap = recoveryBudgetMs()
  const testCap = testReconnectBudgetOverrideMs()
  if (testCap === undefined) return patienceCap
  return Math.min(patienceCap, testCap)
}

export interface TurnWaitClock {
  readonly capMs: number
  startedAtMs: number | undefined
  remainingMs(nowMs?: number): number
  bound(waitMs: number, nowMs?: number): number
}

export function openTurnWaitClock(capMs: number = turnWaitBudgetMs()): TurnWaitClock {
  const clock: TurnWaitClock = {
    capMs,
    startedAtMs: undefined,
    remainingMs(nowMs: number = Date.now()): number {
      if (clock.capMs === Infinity) return Infinity
      if (clock.startedAtMs === undefined) return clock.capMs
      return Math.max(0, clock.capMs - Math.max(0, nowMs - clock.startedAtMs))
    },
    bound(waitMs: number, nowMs: number = Date.now()): number {
      if (clock.startedAtMs === undefined) clock.startedAtMs = nowMs
      const left = clock.remainingMs(nowMs)
      if (left <= 0) return 0
      return Math.min(waitMs, left)
    },
  }
  return clock
}

export interface StreamCutLadder {
  readonly rungsMs: readonly number[]
  readonly ceilingMs: number
  attempts: number
}

export function openStreamCutLadder(scale: number): StreamCutLadder {
  const rungsMs = STREAM_CUT_RUNGS_MS.map(ms => Math.max(1, Math.round(ms * scale)))
  return { rungsMs, ceilingMs: rungsMs.at(-1)!, attempts: 0 }
}

export function openAfterHeadersCutLadder(scale: number): StreamCutLadder {
  const rungsMs = AFTER_HEADERS_CUT_RUNGS_MS.map(ms => Math.max(1, Math.round(ms * scale)))
  return { rungsMs, ceilingMs: rungsMs.at(-1)!, attempts: 0 }
}

function cutRungMs(ladder: StreamCutLadder, attempt: number): number {
  return ladder.rungsMs[Math.min(attempt - 1, ladder.rungsMs.length - 1)]!
}

function cutStepsWithin(ladder: StreamCutLadder, fromAttempt: number, leftMs: number): number {
  if (!Number.isFinite(leftMs) || leftMs <= 0) return 0
  let count = 0
  let remaining = leftMs
  for (let rung = fromAttempt; remaining > 0; rung++) {
    const ms = cutRungMs(ladder, rung)
    if (ms >= ladder.ceilingMs) return count + Math.ceil(remaining / ladder.ceilingMs)
    count++
    remaining -= ms
  }
  return count
}

export function nextStreamCutStep(
  ladder: StreamCutLadder,
  clock: TurnWaitClock,
  nowMs: number = Date.now(),
): { attempt: number; of: number; waitMs: number } | null {
  if (clock.startedAtMs === undefined) clock.startedAtMs = nowMs
  const left = clock.remainingMs(nowMs)
  if (left <= 0) return null
  const attempt = ladder.attempts + 1
  const rungMs = cutRungMs(ladder, attempt)
  const floorMs = Math.max(1, Math.ceil(rungMs * 0.75))
  const jittered = Math.min(Math.max(floorMs, Math.round(jitterRetryDelay(rungMs, 'symmetric'))), Math.ceil(rungMs * 1.25))
  const waitMs = Math.min(jittered, left)
  if (waitMs <= 0) return null
  const leftAfter = left - waitMs
  ladder.attempts = attempt
  const of = clock.capMs === Infinity ? attempt : attempt + cutStepsWithin(ladder, attempt + 1, leftAfter)
  return { attempt, of, waitMs }
}
