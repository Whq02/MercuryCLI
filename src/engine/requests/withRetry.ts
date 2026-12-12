import { OUTPUT_FIT_FLOOR_TOKENS, OUTPUT_FIT_HEADWAY_TOKENS } from './outputFit.js'
import { isBedrockThrottle } from './bedrockThrottle.js'
import type { AnthropicClient as Anthropic } from '../../models/roads/anthropic/anthropicClient.js'
import { flagEnabled, flagEnv } from '../../platform/substrate/flagRegistry.js'

import type { FailoverCause, SystemAPIErrorMessage } from '../message-shapes/message.js'
import {
  apiKeyHelperFailedLast,
  clearApiKeyHelperCache,
  getApiKeyFromApiKeyHelperCached,
  getAuthTokenSource,
  getClaudeAIOAuthTokens,
  isClaudeAISubscriber,
  isEnterpriseSubscriber,
} from '../../models/sign-in/credentials/auth.js'
import { handleOAuth401Error } from '../../models/sign-in/lifecycle/oauthLifecycle.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isRevokedSignInText } from '../../models/roads/credentialWall.js'
import { logError } from '../../platform/logs/errorLog.js'
import { createSystemAPIErrorMessage } from '../message-shapes/systemMessages.js'
import { isNonCustomOpusModel } from '../../models/catalogue/engineModel.js'
import { disableKeepAlive, resetApiConnectionPool } from '../../platform/network/proxy.js'
import { sleep } from '../../platform/async/sleep.js'
import type { ThinkingConfig } from '../../models/effort/thinking.js'
import { heldBusyRetryWait, nextBusyRetry, openBusyRetryLadder, type BusyRetryLadder, type HeldBusyRetryWait } from '../../models/roads/busyRetry.js'
import { EMPTY_STREAM_TRIES, emptyStreamRetryNotice, emptyStreamRetryWaitMs, emptyStreamSpentWords } from '../../models/roads/emptyStreamRetry.js'
import { requestWaitLine, retryNoticeWait, retryReasonWords, streamReconnectWait, type RequestWaitV1 } from '../../models/roads/streamIdleBudget.js'
import { isClientContractRefusalError } from '../request-parts/clientContractGate.js'
import { cacheDiagnosticsRefusal, isCacheDiagnosticsRefusal, refuseCacheDiagnostics } from '../../models/roads/anthropic/cacheDiagnostics.js'
import { healClientContractRefusal, noteClientContractHeal, type ClientContractHeal } from './clientContractLearned.js'
import { REPEATED_529_ERROR_MESSAGE } from './apiErrorRows.js'
import { isSdkConnectionError as isConnectionErrorLike, NetworkOutageError, nextReconnect, openReconnectLadder, outageCauseOf, ReconnectBudgetSpentError, reconnectScale, type OutageCause, type ReconnectLadder } from './reconnectLadder.js'
import { isSpentUsageWindowAnswer, providerAskedWaitMs, providerWaitIsWindow, retrySeconds } from './recoveryBudget.js'
import { errorHeaders, headerValue, providerRetryMs, retryBeyondClock } from './retryAfter.js'
import { jitterRetryDelay } from './retryJitter.js'
import { APIError, APIUserAbortError } from '../request-parts/sdkErrors.js'
import { deepestErrorDetail, isStaleSocketCode, transportCutOf, transportCutWords } from '../request-parts/transportEvidence.js'
import { messageEffortRefusedBy } from '../../models/roads/anthropic/messageEffort.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { fateOfFault, fateOfRefusal, type RequestGate } from '../../models/roads/requestGate.js'
import type { CallModelRoute } from '../../models/roads/idSpaces.js'
import { classifyStreamFault, nextStreamCutStep, openAfterHeadersCutLadder, openStreamCutLadder, roadStreamFaultPolicy, type StreamCutLadder, type StreamFaultKind, type TurnWaitClock } from '../../models/roads/streamFaultPolicy.js'
const BASE_DELAY_MS = 500
const MAX_DELAY_MS = 32_000
const MAX_RETRY_AFTER_MS = 21_600_000
const MAX_CONSECUTIVE_529_ERRORS = 3

const OVERLOADED_TYPE_MARKER = '"type":"overloaded_error"'

const FOREGROUND_QUERY_SOURCES: ReadonlySet<string> = new Set([
  'main_thread',
  'sdk',
  'agent:custom',
  'agent:default',
  'agent:builtin',
  'compact',
  'hook_agent',
  'hook_prompt',
  'verification_agent',
  'side_question',
])

function isForegroundQuerySource(source: string): boolean {
  return FOREGROUND_QUERY_SOURCES.has(source) || source.startsWith('agent:')
}

export type RetryContext = {
  model: string
  thinkingConfig: ThinkingConfig
  maxTokensOverride?: number
}

export class CannotRetryError extends Error {
  originalError: unknown
  retryContext: RetryContext

  constructor(originalError: unknown, retryContext: RetryContext) {
    const message = originalError instanceof Error ? originalError.message : String(originalError)
    super(message)
    this.name = 'RetryError'
    this.originalError = originalError
    this.retryContext = retryContext
    if (originalError instanceof Error && originalError.stack) {
      this.stack = originalError.stack
    }
  }
}

export class FallbackTriggeredError extends Error {
  originalModel: string
  fallbackModel: string
  trigger: FailoverCause

  constructor(originalModel: string, fallbackModel: string, trigger: FailoverCause = 'overloaded') {
    super(`Model fallback triggered: ${originalModel} → ${fallbackModel}`)
    this.name = 'FallbackTriggeredError'
    this.originalModel = originalModel
    this.fallbackModel = fallbackModel
    this.trigger = trigger
  }
}

function getDefaultMaxRetries(): number {
  const env = flagEnv('MERCURY_MAX_RETRIES')
  if (env !== undefined && env !== '') {
    return Number.parseInt(env, 10)
  }
  return 10
}


function errorMessage(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : String(error)
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : undefined
}

export function is529Error(error: unknown): boolean {
  return statusOf(error) === 529 || errorMessage(error).includes(OVERLOADED_TYPE_MARKER)
}

export function isStaleConnectionError(error: unknown): boolean {
  if (transportCutOf(error) !== null) return true
  if (!isConnectionErrorLike(error)) return false
  return isStaleSocketCode(deepestErrorDetail(error).code)
}

function isRevokedTokenError(error: unknown): boolean {
  return statusOf(error) === 403 && isRevokedSignInText(errorMessage(error))
}

export function isRetryableError(error: unknown): boolean {
  const status = statusOf(error)
  if (status === 401) {
    clearApiKeyHelperCache()
    return false
  }
  if (isRevokedTokenError(error)) return false
  if (retryBeyondClock(errorHeaders(error)) !== undefined || providerWaitIsWindow(providerAskedWaitMs(error))) return false
  const shouldRetry = headerValue(errorHeaders(error), 'x-should-retry')
  if (shouldRetry === 'false') return false
  if (errorMessage(error).includes(OVERLOADED_TYPE_MARKER)) return true
  if (parseMaxTokensContextOverflowError(error) !== undefined) return true
  if (shouldRetry === 'true' && (!isClaudeAISubscriber() || isEnterpriseSubscriber())) return true
  if (isConnectionErrorLike(error)) return true
  if (transportCutOf(error) !== null) return true
  if (status === 408 || status === 409) return true
  if (status !== undefined && status >= 500) return true
  if (isBedrockThrottle(error)) return true
  if (status === 429) {
    if (isClaudeAISubscriber() && !isEnterpriseSubscriber() && isSpentUsageWindowAnswer(error)) return false
    return true
  }
  return false
}


const OVERFLOW_SUBSTRING = 'input length and `max_tokens` exceed context limit'
const OVERFLOW_PATTERN =
  /input length and `max_tokens` exceed context limit: (\d+) \+ (\d+) > (\d+)/

function parseMaxTokensContextOverflowError(
  error: unknown,
): { inputTokens: number; maxTokens: number; contextLimit: number } | undefined {
  if (statusOf(error) !== 400) return undefined
  const message = errorMessage(error)
  if (message === '') return undefined
  if (!message.includes(OVERFLOW_SUBSTRING)) return undefined
  const match = OVERFLOW_PATTERN.exec(message)
  if (!match) return undefined
  return {
    inputTokens: Number.parseInt(match[1] as string, 10),
    maxTokens: Number.parseInt(match[2] as string, 10),
    contextLimit: Number.parseInt(match[3] as string, 10),
  }
}


function getRetryDelay(
  attempt: number,
  asked?: number,
  maxDelayMs: number = MAX_DELAY_MS,
): number {
  if (asked !== undefined && asked > 0) return Math.min(asked + 1 + Math.floor(Math.random() * Math.min(250, asked * 0.1)), MAX_RETRY_AFTER_MS)
  const base = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), maxDelayMs)
  return jitterRetryDelay(base)
}


type WithRetryOptions = {
  model: string
  thinkingConfig: ThinkingConfig
  maxRetries?: number
  fallbackModel?: string
  signal?: AbortSignal
  querySource?: string
  initialConsecutive529Errors?: number
  onHeldWait?: (wait: HeldBusyRetryWait) => void
  healClientContract?: boolean
  reconnect?: boolean
  gate?: RequestGate
  clock: TurnWaitClock
}

export async function* withRetry<T>(
  getClient: () => Promise<Anthropic>,
  operation: (client: Anthropic, attempt: number, retryContext: RetryContext) => Promise<T>,
  options: WithRetryOptions,
): AsyncGenerator<SystemAPIErrorMessage, T> {
  const retryContext: RetryContext = {
    model: options.model,
    thinkingConfig: options.thinkingConfig,
  }
  const maxRetries = options.maxRetries ?? getDefaultMaxRetries()
  let client: Anthropic | undefined
  let lastError: unknown
  let previousError: unknown
  let attempted = false
  let consecutive529Errors = options.initialConsecutive529Errors ?? 0
  const waitClock = options.clock
  let reconnectLadder: ReconnectLadder | undefined
  let busyLadder: BusyRetryLadder | undefined
  let authRecovered = false
  let contractHealed = false
  let lastContractHeal: ClientContractHeal | undefined

  for (let attempt = 1; attempt <= maxRetries + 1 || busyLadder !== undefined; attempt++) {
    if (options.signal?.aborted) {
      throw new APIUserAbortError()
    }
    if (attempted && options.gate !== undefined && !(await options.gate.another())) {
      throw new CannotRetryError(lastError, retryContext)
    }

    if (client === undefined || (previousError !== undefined && isStaleConnectionError(previousError))) {
      if (previousError !== undefined && isStaleConnectionError(previousError)) {
        disableKeepAlive()
      }
      client = await getClient()
    }

    const attemptAuthToken = client.authToken
    const attemptApiKey = client.apiKey
    const attemptHelperKey = getApiKeyFromApiKeyHelperCached()
    attempted = true

    try {
      options.gate?.sent()
      return await operation(client, attempt, retryContext)
    } catch (error) {
      lastError = error
      previousError = error
      const statusPrefix = error instanceof APIError && typeof error.status === 'number' ? `${error.status} ` : ''
      logForDebugging(`API error (attempt ${attempt}): ${statusPrefix}${errorMessage(error)}`)

      const status = statusOf(error)
      options.gate?.ended(fateOfRefusal(status, outageCauseOf(error) !== null))
      const outage = maxRetries !== 0 && options.reconnect !== false ? outageCauseOf(error) : null
      if (outage !== null) {
        const now = Date.now()
        if (waitClock.startedAtMs === undefined) waitClock.startedAtMs = now
        const ladder = reconnectLadder ?? openReconnectLadder(now, outage, waitClock.remainingMs(now))
        reconnectLadder = ladder
        const step = nextReconnect(ladder, outage, now)
        const notice = createSystemAPIErrorMessage(
          new NetworkOutageError(step, error),
          step.waitMs,
          step.reconnect,
          step.of,
        )
        yield notice
        if (step.waitMs <= 0) {
          throw new CannotRetryError(new ReconnectBudgetSpentError(ladder, now, error), retryContext)
        }
        await sleep(step.waitMs, options.signal)
        attempt--
        continue
      }
      if (status !== undefined) {
        reconnectLadder = undefined
      }

      if (status === 401 || isRevokedTokenError(error)) {
        const helperFailed = apiKeyHelperFailedLast()
        clearApiKeyHelperCache()
        let recovered = false
        if (!authRecovered && !helperFailed && attempt <= maxRetries) {
          authRecovered = true
          const rebuilt = await getClient()
          const tokenChanged = Boolean(rebuilt.authToken) && rebuilt.authToken !== attemptAuthToken
          const keyChanged = Boolean(rebuilt.apiKey) && rebuilt.apiKey !== attemptApiKey
          if (tokenChanged || keyChanged) {
            client = rebuilt
            recovered = true
          } else if (attemptAuthToken && getAuthTokenSource().source === 'claude.ai') {
            const refreshed = await handleOAuth401Error(attemptAuthToken).catch(passedOverAs(false))
            if (refreshed) {
              const latestToken = getClaudeAIOAuthTokens()?.accessToken
              if (latestToken && latestToken !== attemptAuthToken) {
                const refreshedClient = await getClient()
                if (refreshedClient.authToken && refreshedClient.authToken !== attemptAuthToken) {
                  client = refreshedClient
                  recovered = true
                }
              }
            }
          } else if (attemptHelperKey) {
            const helperClient = await getClient()
            const newHelperKey = getApiKeyFromApiKeyHelperCached()
            if (newHelperKey && newHelperKey !== attemptHelperKey && !apiKeyHelperFailedLast()) {
              client = helperClient
              recovered = true
            }
          }
        }
        if (recovered) {
          continue
        }
        if (options.signal?.aborted) {
          throw new APIUserAbortError()
        }
        throw new CannotRetryError(error, retryContext)
      }

      const overloaded = is529Error(error)
      if (overloaded) {
        if (options.querySource !== undefined && !isForegroundQuerySource(options.querySource)) {
          throw new CannotRetryError(error, retryContext)
        }
        if (
          flagEnabled('MERCURY_FALLBACK_ALL_MODELS') ||
          (!isClaudeAISubscriber() && isNonCustomOpusModel(retryContext.model))
        ) {
          consecutive529Errors++
        }
      } else {
        consecutive529Errors = 0
      }

      if (cacheDiagnosticsRefusal() === null && isCacheDiagnosticsRefusal(error)) {
        const detail = errorMessage(error)
        refuseCacheDiagnostics(detail)
        logForDebugging(
          `cache diagnostics: the provider refused the diagnostics field (${detail}); this process sends it no more and the request goes out again without it`,
          { level: 'warn' },
        )
        continue
      }

      if (messageEffortRefusedBy(error)) {
        logForDebugging(
          `per-message effort: the provider refused the field (${errorMessage(error)}); this model is sent it no more in this process and the request goes out again without it`,
          { level: 'warn' },
        )
        attempt--
        continue
      }

      if (options.healClientContract === true && isClientContractRefusalError(error)) {
        if (!contractHealed && attempt <= maxRetries) {
          contractHealed = true
          const heal = await healClientContractRefusal(error, options.signal).catch(passedOverAs(undefined))
          logForDebugging(`client contract: the too-old refusal met ${heal?.kind ?? 'no heal'}`)
          if (options.signal?.aborted) {
            throw new APIUserAbortError()
          }
          if (heal !== undefined) {
            lastContractHeal = heal
            if (heal.kind === 'retry') {
              continue
            }
            noteClientContractHeal(error, heal)
          }
          throw new CannotRetryError(error, retryContext)
        }
        if (lastContractHeal !== undefined) {
          noteClientContractHeal(error, lastContractHeal)
        }
        throw new CannotRetryError(error, retryContext)
      }

      if (overloaded && isRetryableError(error)) {
        const now = Date.now()
        if (waitClock.startedAtMs === undefined) waitClock.startedAtMs = now
        const left = waitClock.remainingMs(now)
        const ladder = busyLadder ?? openBusyRetryLadder(now)
        busyLadder = ladder
        const step = left > 0 ? nextBusyRetry(ladder, providerAskedWaitMs(error, now), now) : null
        const boundedWaitMs = step === null ? 0 : waitClock.bound(step.waitMs, now)
        if (step === null || boundedWaitMs <= 0) {
          if (options.fallbackModel !== undefined) {
            throw new FallbackTriggeredError(retryContext.model, options.fallbackModel, 'overloaded')
          }
          if (consecutive529Errors >= MAX_CONSECUTIVE_529_ERRORS) {
            throw new CannotRetryError(new Error(REPEATED_529_ERROR_MESSAGE), retryContext)
          }
          throw new CannotRetryError(error, retryContext)
        }
        const notice = createSystemAPIErrorMessage(
          error instanceof Error ? error : new Error(errorMessage(error)),
          boundedWaitMs,
          step.attempt,
          step.of,
        )
        if (step.quiet) {
          options.onHeldWait?.(heldBusyRetryWait({ ...step, waitMs: boundedWaitMs }, notice, now))
        } else {
          yield notice
        }
        await sleep(boundedWaitMs, options.signal)
        continue
      }

      if (attempt > maxRetries || !isRetryableError(error)) {
        throw new CannotRetryError(error, retryContext)
      }

      const overflow = parseMaxTokensContextOverflowError(error)
      if (overflow !== undefined) {
        const available = Math.max(0, overflow.contextLimit - overflow.inputTokens - OUTPUT_FIT_HEADWAY_TOKENS)
        if (available < OUTPUT_FIT_FLOOR_TOKENS) {
          logError(
            new Error(
              `max_tokens overflow unrecoverable: available context ${available} is under the ${OUTPUT_FIT_FLOOR_TOKENS} floor`,
            ),
          )
          throw error
        }
        const minThinking =
          retryContext.thinkingConfig.type === 'enabled' && retryContext.thinkingConfig.budgetTokens > 0
            ? retryContext.thinkingConfig.budgetTokens + 1
            : 1
        retryContext.maxTokensOverride = Math.max(OUTPUT_FIT_FLOOR_TOKENS, available, minThinking)
        continue
      }

      const rawDelayMs = getRetryDelay(attempt, providerRetryMs(error))
      const delayMs = waitClock.bound(rawDelayMs)
      if (delayMs <= 0) {
        throw new CannotRetryError(error, retryContext)
      }
      const cut = transportCutOf(error)
      const noticeError =
        cut !== null
          ? new Error(`${transportCutWords('The provider', cut)}; retrying on a fresh connection`, { cause: error })
          : error instanceof Error
            ? error
            : new Error(errorMessage(error))
      yield createSystemAPIErrorMessage(noticeError, delayMs, attempt, maxRetries)
      await sleep(delayMs, options.signal)
    }
  }

  if (!attempted) {
    const rawEnv = flagEnv('MERCURY_MAX_RETRIES') ?? ''
    throw new CannotRetryError(
      new Error(`MERCURY_MAX_RETRIES=${rawEnv} is not a non-negative integer — no request was attempted; unset it or set a number`),
      retryContext,
    )
  }
  throw new CannotRetryError(lastError ?? new Error('retry attempts exhausted'), retryContext)
}

function paused(waitMs: number, signal: AbortSignal | undefined): Promise<boolean> {
  return sleep(waitMs, signal).then(() => signal?.aborted !== true)
}

export type RetryFault = {
  kind: StreamFaultKind
  code: string
  message: string
  retryable: boolean
  status?: number
  retryAfterMs?: number
  outage?: OutageCause
  inStream?: true
  busyLadder?: true
  silentMs?: number
}

type RetryVerdict =
  | { kind: 'again' | 'cancelled' | 'spent' | 'stream-reconnect-spent' }
  | { kind: 'outage-spent'; line: string }

type TurnRetryRoad = {
  route: CallModelRoute
  signal: AbortSignal
  maxAttempts: number
  backoffMs: (attempt: number) => number
  provider: string
  log: string
  agent: boolean
  singleShot: boolean
  onWait?: (wait: RequestWaitV1 | null) => void
  gate?: RequestGate
  clock: TurnWaitClock
}

type FaultFacts = {
  typed: string
  retryEligible: boolean
  reissue?: boolean
  hadInvisibleEvents?: boolean
}

export type TurnRetries<F extends RetryFault> = {
  readonly attempt: number
  readonly left: boolean
  readonly busy: { ladder: BusyRetryLadder; fault: F } | undefined
  readonly emptyEnd: boolean
  readonly emptyHadInvisible: boolean
  next(): boolean
  uncounted(): void
  again(fault: F): Promise<boolean>
  afterFault(fault: F, facts: FaultFacts): AsyncGenerator<SystemAPIErrorMessage, RetryVerdict>
}

function faultNoticeError(fault: RetryFault): Error {
  const askedMs = fault.retryAfterMs
  return Object.assign(new Error(fault.message), {
    ...(fault.status !== undefined ? { status: fault.status } : {}),
    ...(askedMs !== undefined ? { headers: { 'retry-after': String(Math.ceil(askedMs / 1000)) } } : {}),
  })
}

export async function* retryEmptyStream(
  counter: { emptyStreamEnds: number },
  road: { provider: string; detail: string; cause?: unknown; log: string; signal: AbortSignal; onWait?: (wait: RequestWaitV1 | null) => void; whilePaused?: () => void; clock?: TurnWaitClock; hadInvisibleEvents?: boolean },
): AsyncGenerator<SystemAPIErrorMessage, 'again' | 'cancelled' | 'spent'> {
  counter.emptyStreamEnds++
  if (counter.emptyStreamEnds >= EMPTY_STREAM_TRIES) return 'spent'
  const rawWaitMs = emptyStreamRetryWaitMs()
  const waitMs = road.clock !== undefined ? road.clock.bound(rawWaitMs) : rawWaitMs
  if (waitMs <= 0) return 'spent'
  road.whilePaused?.()
  const notice = emptyStreamRetryNotice({ provider: road.provider, detail: road.detail, ...(road.cause !== undefined ? { cause: road.cause } : {}), attempt: counter.emptyStreamEnds + 1, waitMs, ...(road.hadInvisibleEvents ? { hadInvisibleEvents: true } : {}) })
  logForDebugging(`${road.log}${notice.error.message} — retrying in ${retrySeconds(waitMs)} (attempt ${counter.emptyStreamEnds + 1} of ${EMPTY_STREAM_TRIES})`, { level: 'warn' })
  yield notice
  road.onWait?.(retryNoticeWait(notice))
  return (await paused(waitMs, road.signal)) ? 'again' : 'cancelled'
}

export function openTurnRetries<F extends RetryFault>(road: TurnRetryRoad): TurnRetries<F> {
  const { signal, log } = road
  const policy = roadStreamFaultPolicy(road.route)
  const startedAtMs = Date.now()
  const waitClock = road.clock
  const counter = { emptyStreamEnds: 0 }
  const again: RetryVerdict = { kind: 'again' }
  const cancelled: RetryVerdict = { kind: 'cancelled' }
  let attempt = 0
  let busy: { ladder: BusyRetryLadder; fault: F } | undefined
  let reconnect: ReconnectLadder | undefined
  let cutLadder: StreamCutLadder | undefined
  let afterHeadersLadder: StreamCutLadder | undefined
  let emptyEnd = false
  let emptyHadInvisible = false
  let rateLimited = false

  async function* afterFault(fault: F, facts: FaultFacts): AsyncGenerator<SystemAPIErrorMessage, RetryVerdict> {
    const fate = fateOfFault(fault)
    road.gate?.ended(fate)
    if (road.gate !== undefined && fate === 'streamed') return { kind: 'spent' }
    const verdict = yield* decide(fault, facts)
    return verdict.kind === 'again' && road.gate !== undefined && !(await road.gate.another()) ? { kind: 'spent' } : verdict
  }

  async function* decide(fault: F, facts: FaultFacts): AsyncGenerator<SystemAPIErrorMessage, RetryVerdict> {
    const askedMs = fault.retryAfterMs
    const wireDetail = fault.message ? `${fault.code}: ${fault.message}` : fault.code
    const eligible = facts.retryEligible && !road.singleShot
    emptyEnd = false
    if (facts.reissue === true && !providerWaitIsWindow(askedMs, waitClock.remainingMs())) {
      const delayMs = waitClock.bound(Math.max(road.backoffMs(attempt), askedMs ?? 0))
      if (delayMs <= 0) return { kind: 'spent' }
      const notice = createSystemAPIErrorMessage(faultNoticeError(fault), delayMs, attempt, Math.max(attempt, road.maxAttempts - 1))
      yield notice
      road.onWait?.(retryNoticeWait(notice))
      return (await paused(delayMs, signal)) ? again : cancelled
    }
    if (!eligible) return { kind: 'spent' }
    const classified = classifyStreamFault(fault, policy, facts.typed)
    if (fault.status !== undefined) reconnect = undefined
    switch (classified.kind) {
      case 'terminal':
        return { kind: 'spent' }
      case 'outage': {
        const now = Date.now()
        if (waitClock.startedAtMs === undefined) waitClock.startedAtMs = now
        const ladder = reconnect ?? openReconnectLadder(now, classified.cause, waitClock.remainingMs(now))
        reconnect = ladder
        const step = nextReconnect(ladder, classified.cause, now)
        const notice = createSystemAPIErrorMessage(new NetworkOutageError(step, Object.assign(new Error(fault.message), { code: classified.cause.code })), step.waitMs, step.reconnect, step.of)
        logForDebugging(`${log} network outage (${wireDetail}) — ${notice.error.message}`)
        yield notice
        road.onWait?.({ kind: 'retry', attempt: step.reconnect, of: step.of, reason: retryReasonWords(undefined, notice.error.message), delayMs: step.waitMs, sinceMs: now })
        if (step.waitMs <= 0) return { kind: 'outage-spent', line: new ReconnectBudgetSpentError(ladder, now, undefined).message }
        if (!(await paused(step.waitMs, signal))) return cancelled
        attempt--
        return again
      }
      case 'transport-cut': {
        if (classified.staleSocket) resetApiConnectionPool()
        const now = Date.now()
        const ladder = cutLadder ?? openStreamCutLadder(reconnectScale())
        cutLadder = ladder
        const step = nextStreamCutStep(ladder, waitClock, now)
        if (step === null) return { kind: 'stream-reconnect-spent' }
        const wait = streamReconnectWait(step.attempt, step.of, step.waitMs, classified.silentMs ?? fault.silentMs)
        const notice = createSystemAPIErrorMessage(Object.assign(new Error(requestWaitLine(wait)), { streamWait: wait }), step.waitMs, step.attempt, step.of)
        road.onWait?.(wait)
        yield notice
        if (!(await paused(step.waitMs, signal))) {
          road.onWait?.(null)
          return cancelled
        }
        attempt--
        return again
      }
      case 'after-headers-cut': {
        if (classified.staleSocket) resetApiConnectionPool()
        const now = Date.now()
        const ladder = afterHeadersLadder ?? openAfterHeadersCutLadder(reconnectScale())
        afterHeadersLadder = ladder
        const step = nextStreamCutStep(ladder, waitClock, now)
        if (step === null) return { kind: 'stream-reconnect-spent' }
        const wait = streamReconnectWait(step.attempt, step.of, step.waitMs, classified.silentMs ?? fault.silentMs)
        const notice = createSystemAPIErrorMessage(Object.assign(new Error(requestWaitLine(wait)), { streamWait: wait }), step.waitMs, step.attempt, step.of)
        road.onWait?.(wait)
        yield notice
        if (!(await paused(step.waitMs, signal))) {
          road.onWait?.(null)
          return cancelled
        }
        attempt--
        return again
      }
      case 'empty-eof': {
        emptyEnd = true
        emptyHadInvisible = emptyHadInvisible || facts.hadInvisibleEvents === true
        const empty = yield* retryEmptyStream(counter, {
          provider: road.provider,
          detail: fault.code,
          log: `${log} `,
          signal,
          whilePaused: resetApiConnectionPool,
          clock: waitClock,
          ...(facts.hadInvisibleEvents ? { hadInvisibleEvents: true } : {}),
          ...(road.onWait !== undefined ? { onWait: road.onWait } : {}),
        })
        if (empty === 'cancelled') return cancelled
        if (empty === 'again') {
          attempt--
          return again
        }
        logForDebugging(`${log} ${emptyStreamSpentWords(road.provider, Date.now() - startedAtMs, EMPTY_STREAM_TRIES, emptyHadInvisible)} (${wireDetail})`, { level: 'error' })
        return { kind: 'spent' }
      }
      case 'busy': {
        const now = Date.now()
        if (providerWaitIsWindow(askedMs, waitClock.remainingMs(now))) return { kind: 'spent' }
        if (waitClock.startedAtMs === undefined) waitClock.startedAtMs = now
        const ladder = busy?.ladder ?? openBusyRetryLadder(now)
        busy = { ladder, fault }
        const left = waitClock.remainingMs(now)
        const step = left > 0 ? nextBusyRetry(ladder, askedMs, now) : null
        const waitMs = step === null ? 0 : waitClock.bound(step.waitMs, now)
        if (step !== null && waitMs > 0) {
          logForDebugging(`${log} busy refusal (${wireDetail}) — retry ${step.attempt} of ${step.of} after ${retrySeconds(waitMs)}${step.quiet ? ' inside the quiet window' : ''}`)
          const notice = createSystemAPIErrorMessage(faultNoticeError(fault), waitMs, step.attempt, step.of)
          if (!step.quiet) {
            yield notice
            road.onWait?.(retryNoticeWait(notice))
          } else if (road.agent) road.onWait?.(heldBusyRetryWait({ ...step, waitMs }, notice))
          return (await paused(waitMs, signal)) ? again : cancelled
        }
        logForDebugging(`${log} busy refusal (${wireDetail}) — the retry ladder is spent after ${ladder.waitsMs.length} retries and ${retrySeconds(ladder.spentMs)} of waiting`)
        return { kind: 'spent' }
      }
      case 'rate-limit': {
        if (providerWaitIsWindow(askedMs, waitClock.remainingMs())) return { kind: 'spent' }
        const maxRetries = getDefaultMaxRetries()
        if (!(attempt <= maxRetries)) return { kind: 'spent' }
        const delayMs = waitClock.bound(getRetryDelay(attempt, askedMs))
        if (delayMs <= 0) return { kind: 'spent' }
        rateLimited = true
        logForDebugging(`${log} rate limit (${wireDetail}) — retry ${attempt} of ${maxRetries} after ${retrySeconds(delayMs)}`)
        const notice = createSystemAPIErrorMessage(faultNoticeError(fault), delayMs, attempt, maxRetries)
        yield notice
        road.onWait?.(retryNoticeWait(notice))
        return (await paused(delayMs, signal)) ? again : cancelled
      }
      case 'server-retry': {
        if (providerWaitIsWindow(askedMs, waitClock.remainingMs()) || busy !== undefined || !(attempt < road.maxAttempts)) return { kind: 'spent' }
        const delayMs = waitClock.bound(Math.max(road.backoffMs(attempt), askedMs ?? 0))
        if (delayMs <= 0) return { kind: 'spent' }
        const notice = createSystemAPIErrorMessage(faultNoticeError(fault), delayMs, attempt, road.maxAttempts - 1)
        yield notice
        road.onWait?.(retryNoticeWait(notice))
        return (await paused(delayMs, signal)) ? again : cancelled
      }
      default: {
        const _exhaustive: never = classified
        return _exhaustive
      }
    }
  }

  return {
    get attempt() {
      return attempt
    },
    get left() {
      return attempt < road.maxAttempts
    },
    get busy() {
      return busy
    },
    get emptyEnd() {
      return emptyEnd
    },
    get emptyHadInvisible() {
      return emptyHadInvisible
    },
    next: () => {
      const going = ++attempt <= road.maxAttempts || busy !== undefined || rateLimited
      if (going) road.gate?.sent()
      return going
    },
    uncounted: () => {
      attempt--
    },
    again: async fault => {
      if (road.gate === undefined) return true
      road.gate.ended(fateOfFault(fault))
      return road.gate.another()
    },
    afterFault,
  }
}
