import { randomUUID } from 'node:crypto'
import type { Message } from '../../../engine/message-shapes/message.js'
import { geminiInteractionsUsage } from './geminiInteractionsUsage.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { outageCauseOfFetchFailure } from '../../../engine/requests/reconnectLadder.js'
import { isPermanentFetchFailure } from '../streamFaultPolicy.js'
import {
  createStreamActivityRelay, createStreamIdleWatchdog, firstByteBudgetMs, firstByteTimeoutLine, streamIdleTimeoutMs, StreamIdleTimeoutError, streamIdleFaultWords,
  SILENT_AFTER_HEADERS_CODE, silentAfterHeadersFaultWords,
  type RequestWaitV1, type StreamIdleWatchdog,
} from '../streamIdleBudget.js'
import { SseDecoder } from '../sseDecoder.js'
import {
  describeTransportFailure, mapCompatHttpFailure,
  type CompatCompletedToolCall, type CompatFault, type CompatStreamEvent, type CompatStreamOptions,
} from '../openaicompat/compatChatClient.js'
import { buildGeminiInteractionsRequest, geminiSentRoad, nestGeminiResultMedia, type GeminiInteractionsRequest, type GeminiInteractionsRoad, type GeminiInteractionsStep, type GeminiInteractionsTurn } from './geminiInteractionsCodec.js'
import { classifyGeminiAiPlanRefusal, GEMINI_AI_PLAN_LIMITED_WAIT_MS, googleErrorBody, googleErrorStatus, type GeminiAiPlanRefusal } from './geminiAiPlanRefusals.js'
import { maskGeminiSecrets } from './geminiAccounts.js'
import { getUserAgent } from '../requestHeaders.js'
import { googleRedirectWords, isGoogleRedirect } from './geminiRedirect.js'
import { dumpGeminiWire } from './geminiClient.js'
import { pinGeminiFiles } from './geminiFiles.js'
import { fitWireImages } from '../../../engine/message-shapes/imageRequestFit.js'
import { GEMINI_IMAGE_LIMITS } from '../mediaLimits.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'

const GEMINI_AI_PLAN_ANSWER_MS = 60 * 60_000

export function geminiInteractionsUrl(base: string): string {
  return `${base.replace(/\/+$/, '')}/interactions:createPerUserQuota`
}

export function geminiKeyInteractionsUrl(base: string): string {
  return `${base.replace(/\/+$/, '')}/interactions`
}

function geminiAiPlanUserAgent(version: string = MACRO.VERSION): string {
  return `mercury/${/^\d+\.\d+\.\d+/.exec(version)?.[0] ?? '0.0.0'}`
}

type GeminiInteractionsStreamOptions = CompatStreamOptions & {
  messages: readonly Message[]
  road: GeminiInteractionsRoad
  onTurn(turn: GeminiInteractionsTurn): void
} & ({ apiKeyHeader: true } | { apiKeyHeader?: false; onRefusal(refusal: GeminiAiPlanRefusal): void })

type OpenStep =
  | { kind: 'thought'; step: Extract<GeminiInteractionsStep, { type: 'thought' }> }
  | { kind: 'text'; step: Extract<GeminiInteractionsStep, { type: 'model_output' }> }
  | { kind: 'call'; step: Extract<GeminiInteractionsStep, { type: 'function_call' }>; raw: string }
  | { kind: 'search'; step: Extract<GeminiInteractionsStep, { type: 'tool_search_call' | 'tool_search_result' }> }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function isSearchStep(type: unknown): type is 'tool_search_call' | 'tool_search_result' {
  return type === 'tool_search_call' || type === 'tool_search_result'
}

function stepKindOf(type: unknown): OpenStep['kind'] | undefined {
  return type === 'thought' ? 'thought' : type === 'model_output' ? 'text' : type === 'function_call' ? 'call' : isSearchStep(type) ? 'search' : undefined
}

function stepKindOfDelta(type: unknown): OpenStep['kind'] | undefined {
  return type === 'text' ? 'text' : type === 'arguments_delta' ? 'call' : type === 'thought_summary' || type === 'thought_signature' ? 'thought' : isSearchStep(type) ? 'search' : undefined
}

function withFields(step: Record<string, unknown>, fields: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(fields)) if (name !== 'type' && !(name === 'signature' && value === '')) step[name] = value
}

function refusalFault(options: GeminiInteractionsStreamOptions, safe: (value: string) => string, httpStatus: number, text: string, headers?: Headers): CompatFault {
  const body = googleErrorBody(text)
  const status = googleErrorStatus(body, httpStatus)
  const base = mapCompatHttpFailure(status, body ?? { message: text || `HTTP ${status}` }, headers)
  if (options.apiKeyHeader) return { ...base, message: safe(base.message) }
  const refusal = classifyGeminiAiPlanRefusal({ status, text, model: options.request.model, ...(base.retryAfterMs !== undefined ? { retryAfterMs: base.retryAfterMs } : {}) })
  options.onRefusal({
    ...refusal,
    said: safe(refusal.said),
    ...(refusal.link !== undefined ? { link: safe(refusal.link) } : {}),
  })
  const fault: CompatFault = { ...base, message: safe(base.message) }
  delete fault.retryAfterMs
  switch (refusal.case) {
    case 'limited':
      return { ...fault, retryable: true, classification: 'rate_limit', retryAfterMs: base.retryAfterMs ?? GEMINI_AI_PLAN_LIMITED_WAIT_MS }
    case 'daily-limit':
      return { ...fault, retryable: false, classification: 'rate_limit' }
    case 'no-plan':
      return { ...fault, retryable: false, classification: 'billing_error' }
    case 'permission-off':
    case 'client-refused':
    case 'signed-out':
      return { ...fault, retryable: false, classification: 'authentication_failed' }
    case 'location':
    case 'model-not-served':
      return { ...fault, retryable: false, classification: 'invalid_request' }
    case 'other':
      return base.retryAfterMs !== undefined ? { ...fault, retryAfterMs: base.retryAfterMs } : fault
  }
}

export async function* streamGeminiInteractions(options: GeminiInteractionsStreamOptions): AsyncGenerator<CompatStreamEvent> {
  const idleMs = options.apiKeyHeader ? options.idleTimeoutMs ?? streamIdleTimeoutMs() : Math.max(options.idleTimeoutMs ?? 0, GEMINI_AI_PLAN_ANSWER_MS)
  const budgetMs = options.apiKeyHeader ? firstByteBudgetMs({ cold: options.firstByte?.cold === true, promptTokens: options.firstByte?.promptTokens ?? 0, idleMs }) : GEMINI_AI_PLAN_ANSWER_MS
  const controller = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const abort = () => { controller.abort(); void reader?.cancel().catch(passedOver) }
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) controller.abort()
  let watchdog: StreamIdleWatchdog | undefined
  let firstTimer: ReturnType<typeof setTimeout> | undefined
  let firstByteFired = false
  let headersReceived = false
  let tokenWait = true
  const steps: GeminiInteractionsStep[] = []
  const open = new Map<number, OpenStep>()
  const calls: CompatCompletedToolCall[] = []
  let status: string | undefined
  let failed = false
  let summarySeen = false
  let firstSignature: string | undefined
  let withheldSaid = false
  function* sayWithheld(): Generator<CompatStreamEvent> {
    if (withheldSaid || summarySeen || firstSignature === undefined) return
    withheldSaid = true
    yield { type: 'reasoning-withheld', signature: firstSignature }
  }
  const wait: Extract<RequestWaitV1, { kind: 'first-byte' }> = {
    kind: 'first-byte', cold: options.firstByte?.cold === true, promptTokens: options.firstByte?.promptTokens ?? 0,
    model: options.firstByte?.model ?? options.request.model, budgetMs, sinceMs: Date.now(), attempt: options.firstByte?.attempt ?? 1,
  }
  const safe = (value: string): string => {
    const masked = maskGeminiSecrets(value)
    return options.apiKey ? masked.split(options.apiKey).join('«masked»') : masked
  }
  const startStep = (index: number, kind: OpenStep['kind'], raw: Record<string, unknown>): OpenStep => {
    if (kind === 'search') {
      const step = { type: raw.type } as Extract<OpenStep, { kind: 'search' }>['step']
      withFields(step as Record<string, unknown>, raw)
      const opened: OpenStep = { kind, step }
      open.set(index, opened)
      steps.push(step)
      return opened
    }
    const signature = typeof raw.signature === 'string' && raw.signature !== '' ? raw.signature : undefined
    if (signature !== undefined) firstSignature ??= signature
    let opened: OpenStep
    if (kind === 'thought') opened = { kind, step: { type: 'thought', ...(signature !== undefined ? { signature } : {}) } }
    else if (kind === 'text') opened = { kind, step: { type: 'model_output', content: [] } }
    else {
      const given = typeof raw.id === 'string' && raw.id !== '' ? raw.id : undefined
      const args = record(raw.arguments)
      opened = { kind, step: { type: 'function_call', id: given ?? `gemini_${randomUUID()}`, name: typeof raw.name === 'string' ? raw.name : '', arguments: {}, ...(signature !== undefined ? { signature } : {}) }, raw: args !== undefined && Object.keys(args).length > 0 ? JSON.stringify(args) : '' }
    }
    open.set(index, opened)
    steps.push(opened.step)
    return opened
  }
  function* appendSummary(opened: Extract<OpenStep, { kind: 'thought' }>, text: string): Generator<CompatStreamEvent> {
    if (text === '') return
    summarySeen = true
    const summary = opened.step.summary ?? (opened.step.summary = [])
    const last = summary.at(-1)
    if (last) last.text += text
    else summary.push({ type: 'text', text })
    yield { type: 'reasoning-delta', text }
  }
  function* appendText(opened: Extract<OpenStep, { kind: 'text' }>, text: string): Generator<CompatStreamEvent> {
    if (text === '') return
    const last = opened.step.content.at(-1)
    if (last) last.text += text
    else opened.step.content.push({ type: 'text', text })
    yield* sayWithheld()
    yield { type: 'text-delta', text }
  }
  function* stopStep(index: number): Generator<CompatStreamEvent> {
    const opened = open.get(index)
    if (!opened) return
    open.delete(index)
    if (opened.kind !== 'call') return
    const { step } = opened
    if (calls.some(call => call.id === step.id)) {
      failed = true
      yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'duplicate-tool-call', message: 'Gemini repeated a function call id', retryable: false } }
      return
    }
    let parsed: unknown = {}
    let malformed = step.name === ''
    if (opened.raw !== '') {
      try {
        parsed = JSON.parse(opened.raw)
      } catch {
        malformed = true
        parsed = undefined
      }
    }
    if (record(parsed) === undefined) malformed = true
    step.arguments = parsed ?? {}
    calls.push({ index: calls.length, id: step.id, name: step.name, argumentsRaw: opened.raw === '' ? '{}' : opened.raw, ...(parsed !== undefined ? { arguments: parsed } : {}), malformed })
    yield { type: 'tool-call-fragment', index: calls.length - 1, id: step.id, name: step.name, argumentsFragment: opened.raw === '' ? '{}' : opened.raw }
  }
  function* decode(raw: unknown): Generator<CompatStreamEvent> {
    const event = record(raw)
    if (!event) {
      failed = true
      yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'invalid-gemini-response', message: 'Gemini returned a non-object stream event', retryable: false } }
      return
    }
    const index = typeof event.index === 'number' ? event.index : undefined
    switch (event.event_type) {
      case 'step.start': {
        const step = record(event.step)
        const kind = stepKindOf(step?.type)
        if (index === undefined || !step || kind === undefined) {
          failed = true
          yield { type: 'stream-fault', fault: { kind: 'provider-termination', code: 'unsupported-gemini-content', message: `Gemini returned a step this chat cannot display (${String(step?.type)})`, retryable: false } }
          return
        }
        if (open.has(index)) return
        const opened = startStep(index, kind, step)
        if (opened.kind === 'thought') for (const part of Array.isArray(step.summary) ? step.summary : []) yield* appendSummary(opened, String(record(part)?.text ?? ''))
        if (opened.kind === 'text') for (const part of Array.isArray(step.content) ? step.content : []) yield* appendText(opened, String(record(part)?.text ?? ''))
        return
      }
      case 'step.delta': {
        const delta = record(event.delta)
        const kind = stepKindOfDelta(delta?.type)
        if (index === undefined || !delta) return
        if (delta.type === 'text_annotation_delta') return
        if (kind === undefined) {
          failed = true
          yield { type: 'stream-fault', fault: { kind: 'provider-termination', code: 'unsupported-gemini-content', message: `Gemini returned content this chat cannot display (${String(delta.type)})`, retryable: false } }
          return
        }
        const opened = open.get(index) ?? startStep(index, kind, kind === 'search' ? { type: delta.type } : {})
        if (opened.kind === 'search') {
          if (opened.step.type === delta.type) withFields(opened.step as Record<string, unknown>, delta)
          return
        }
        if (delta.type === 'thought_signature') {
          const signature = typeof delta.signature === 'string' && delta.signature !== '' ? delta.signature : undefined
          if (signature === undefined || opened.kind === 'text') return
          opened.step.signature = signature
          if (opened.kind === 'thought') firstSignature ??= signature
          return
        }
        if (delta.type === 'thought_summary' && opened.kind === 'thought') yield* appendSummary(opened, String(record(delta.content)?.text ?? ''))
        else if (delta.type === 'text' && opened.kind === 'text') yield* appendText(opened, typeof delta.text === 'string' ? delta.text : '')
        else if (delta.type === 'arguments_delta' && opened.kind === 'call' && typeof delta.arguments === 'string') opened.raw += delta.arguments
        return
      }
      case 'step.stop':
        if (index !== undefined) yield* stopStep(index)
        return
      case 'interaction.completed': {
        for (const key of [...open.keys()].sort((a, b) => a - b)) yield* stopStep(key)
        const interaction = record(event.interaction)
        status = typeof interaction?.status === 'string' ? interaction.status : 'unknown'
        const usage = record(interaction?.usage)
        if (usage) yield { type: 'usage', usage: geminiInteractionsUsage(usage, { steps, request: options.request, promptTokens: options.firstByte?.promptTokens }) }
        if (status === 'failed' || status === 'cancelled') {
          failed = true
          const errors: unknown[] = Array.isArray(interaction?.errors) ? interaction.errors : []
          const words = errors.flatMap(item => {
            const message = record(item)?.message
            return typeof message === 'string' && message.trim() !== '' ? [message.trim()] : []
          }).join('; ')
          yield { type: 'stream-fault', fault: { kind: 'provider-termination', code: `status:${status}`, message: safe(`Gemini ended the interaction ${status}${words ? `: ${words}` : ''}`), retryable: false } }
        }
        return
      }
      case 'error':
        failed = true
        yield { type: 'stream-fault', fault: { ...refusalFault(options, safe, 500, JSON.stringify(event)), inStream: true } }
        return
      default:
        return
    }
  }
  try {
    if (controller.signal.aborted) {
      yield { type: 'stream-fault', fault: { kind: 'cancelled', code: 'cancelled', message: 'cancelled before request', retryable: false } }
      return
    }
    let request: GeminiInteractionsRequest
    try {
      request = buildGeminiInteractionsRequest(options.request, options.messages, geminiSentRoad(options.road, options.deferral))
    } catch (error) {
      yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'gemini-request-codec', message: safe(error instanceof Error ? error.message : String(error)), retryable: false } }
      return
    }
    const pinned = options.apiKeyHeader ? await pinGeminiFiles(request, { interactionsUrl: options.url, apiKey: options.apiKey ?? '', signal: controller.signal, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) }) : { request, pinnedSources: new Map<string, string>() }
    const fitted = fitWireImages(pinned.request, GEMINI_IMAGE_LIMITS).request
    const body = JSON.stringify(options.road.responseMedia === undefined ? fitted : nestGeminiResultMedia(fitted, options.messages, options.road.responseMedia, pinned.pinnedSources))
    if (options.apiKeyHeader) dumpGeminiWire(options.url, options.request.model, body)
    options.firstByte?.onWait?.(wait)
    firstTimer = startTimeout(() => { firstByteFired = true; controller.abort() }, budgetMs)
    firstTimer.unref?.()
    const response = await (options.fetchImpl ?? getApiFetch())(options.url, {
      method: 'POST',
      headers: options.apiKeyHeader
        ? { 'content-type': 'application/json', accept: 'text/event-stream', 'x-goog-api-key': options.apiKey ?? '', 'user-agent': getUserAgent() }
        : { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${options.apiKey ?? ''}`, 'user-agent': geminiAiPlanUserAgent() },
      body, signal: controller.signal, redirect: options.apiKeyHeader ? 'manual' : 'error',
      ...(options.fetchImpl ? {} : getProxyFetchOptions()),
    })
    headersReceived = true
    stopTimeout(firstTimer)
    options.firstByte?.onWait?.(response.ok ? { ...wait, phase: 'tokens' } : null)
    options.onResponseHeaders?.(response.headers, response.status)
    if (isGoogleRedirect(response.status)) {
      await response.body?.cancel().catch(passedOver)
      yield { type: 'stream-fault', fault: { kind: 'http-error', status: response.status, code: `http-${response.status}`, retryable: false, classification: 'invalid_request', message: googleRedirectWords(response.status, 'MERCURY_GEMINI_API_BASE') } }
      return
    }
    watchdog = createStreamIdleWatchdog({ timeoutMs: idleMs, silentAfterHeadersMs: response.ok && options.apiKeyHeader ? options.silentAfterHeadersMs ?? null : null })
    if (!response.ok) {
      const text = await watchdog.guard(response.text())
      yield { type: 'stream-fault', fault: refusalFault(options, safe, response.status, text, response.headers) }
      return
    }
    if (!response.body) {
      yield { type: 'stream-fault', fault: { kind: 'transport-error', code: 'no-body', message: 'response had no body', retryable: true } }
      return
    }
    reader = response.body.getReader()
    const decoder = new SseDecoder()
    const relay = createStreamActivityRelay(at => options.onStreamActivity?.(at))
    for (;;) {
      const chunk = await watchdog.guard(reader.read())
      if (!chunk.done && chunk.value.byteLength > 0) watchdog.noteActivity()
      const events = chunk.done ? decoder.flush() : decoder.push(Buffer.from(chunk.value))
      if (events.some(event => event.kind === 'event')) relay.noteEvent()
      else relay.noteChunk()
      for (const event of events) {
        if (event.kind === 'fault') {
          failed = true
          if (calls.length > 0) options.onTurn({ wire: 'interactions', model: options.request.model, parts: steps, calls: calls.map(call => ({ id: call.id, name: call.name })), projection: '' })
          yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'sse-dangling-event', message: 'Gemini ended with an incomplete stream event', retryable: false }, ...(calls.length > 0 ? { settledToolCalls: [...calls] } : {}) }
          continue
        }
        if (event.event.data.trim() === '[DONE]') continue
        let value: unknown
        try { value = JSON.parse(event.event.data) }
        catch {
          failed = true
          if (calls.length > 0) options.onTurn({ wire: 'interactions', model: options.request.model, parts: steps, calls: calls.map(call => ({ id: call.id, name: call.name })), projection: '' })
          yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'bad-json-chunk', message: 'Gemini returned an invalid JSON stream event', retryable: false }, ...(calls.length > 0 ? { settledToolCalls: [...calls] } : {}) }
          continue
        }
        for (const decoded of decode(value)) {
          if (tokenWait && (decoded.type === 'text-delta' || decoded.type === 'reasoning-delta' || decoded.type === 'reasoning-withheld' || decoded.type === 'tool-call-fragment')) {
            tokenWait = false
            options.firstByte?.onWait?.(null)
          }
          yield decoded
        }
      }
      if (chunk.done) break
    }
    if (failed) return
    if (status === undefined) {
      if (calls.length > 0) options.onTurn({ wire: 'interactions', model: options.request.model, parts: steps, calls: calls.map(call => ({ id: call.id, name: call.name })), projection: '' })
      yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'no-finish', message: 'Gemini ended without interaction.completed', retryable: true }, ...(calls.length > 0 ? { settledToolCalls: [...calls] } : {}) }
      return
    }
    if (options.signal?.aborted) return
    if (status !== 'completed' && status !== 'requires_action' && status !== 'incomplete') {
      yield { type: 'stream-fault', fault: { kind: 'provider-termination', code: `status:${status}`, message: `Gemini ended the interaction with status ${status}`, retryable: false } }
      return
    }
    yield* sayWithheld()
    options.onTurn({ wire: 'interactions', model: options.request.model, parts: steps, calls: calls.map(call => ({ id: call.id, name: call.name })), projection: '' })
    yield { type: 'finish', reason: status === 'incomplete' ? 'length' : calls.length > 0 ? 'tool_calls' : 'stop', rawReason: status, toolCalls: calls }
  } catch (error) {
    const cancelled = options.signal?.aborted === true
    const idle = error instanceof StreamIdleTimeoutError
    const outage = cancelled || firstByteFired || idle || headersReceived ? null : outageCauseOfFetchFailure(error)
    if (!cancelled && calls.length > 0) options.onTurn({ wire: 'interactions', model: options.request.model, parts: steps, calls: calls.map(call => ({ id: call.id, name: call.name })), projection: '' })
    yield { type: 'stream-fault', fault: cancelled
      ? { kind: 'cancelled', code: 'cancelled', message: 'cancelled', retryable: false }
      : firstByteFired
        ? { kind: 'timeout', code: 'first-byte-timeout', message: firstByteTimeoutLine(wait), retryable: true }
        : idle && error.noBytes
          ? { kind: 'timeout', code: SILENT_AFTER_HEADERS_CODE, silentMs: error.silentMs, message: silentAfterHeadersFaultWords(wait.model, error.silentMs, wait.promptTokens), retryable: true }
          : idle
            ? { kind: 'timeout', code: 'idle-timeout', silentMs: error.silentMs, message: streamIdleFaultWords(idleMs), retryable: true }
            : { kind: headersReceived ? 'truncated-stream' : 'transport-error', code: headersReceived ? 'read-failed' : 'fetch-failed', message: safe(describeTransportFailure(error, options.url)), retryable: headersReceived || !isPermanentFetchFailure(error), ...(outage !== null ? { outage } : {}) },
      ...(!cancelled && calls.length > 0 ? { settledToolCalls: [...calls] } : {}),
    }
  } finally {
    if (firstTimer) stopTimeout(firstTimer)
    options.firstByte?.onWait?.(null)
    watchdog?.stop()
    options.signal?.removeEventListener('abort', abort)
    abort()
  }
}
