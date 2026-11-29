import { gunzipSync } from 'node:zlib'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getProductUserAgent } from '../requestHeaders.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { outageCauseOfFetchFailure } from '../../../engine/requests/reconnectLadder.js'
import {
  createStreamActivityRelay, createStreamIdleWatchdog, firstByteBudgetMs,
  firstByteTimeoutLine, streamIdleTimeoutMs, StreamIdleTimeoutError, streamIdleFaultWords,
  SILENT_AFTER_HEADERS_CODE, silentAfterHeadersFaultWords,
  type RequestWaitV1, type StreamIdleWatchdog,
} from '../streamIdleBudget.js'
import {
  describeTransportFailure, mapCompatHttpFailure,
  type CompatCompletedToolCall, type CompatFault, type CompatStreamEvent, type CompatStreamOptions,
} from '../openaicompat/compatChatClient.js'
import { isRecord } from '../../../platform/primitives/isRecord.js'
import { safeParseJSON } from '../../../platform/storage/json.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { devinWireCredential } from './devinAccounts.js'
import { ConnectFrameReader, connectFrame, connectStreamError, connectUnaryError, type ConnectError } from './devinFrames.js'
import { decodeDevinChatResponse, devinUnaryRequest, encodeDevinChatRequest, type DevinTurn } from './devinCodec.js'

const CHAT_PATH = '/exa.api_server_pb.ApiServerService/GetChatMessage'
export const DEVIN_CUT_STREAM_POLICY = 'stop'
const UNARY_TIMEOUT_MS = 30_000

const CONNECT_HTTP_STATUS: Readonly<Record<string, number>> = {
  invalid_argument: 400,
  unauthenticated: 401,
  permission_denied: 403,
  not_found: 404,
  resource_exhausted: 429,
  internal: 500,
  unavailable: 503,
  deadline_exceeded: 504,
}

function connectFault(error: ConnectError, status: number): CompatFault {
  const mapped = mapCompatHttpFailure(status, { message: error.message || error.code })
  return { ...mapped, code: `connect-${error.code}`, ...(status === 401 ? { classification: 'authentication_failed' as const } : {}) }
}

function devinHeaders(token: string, contentType: string): Record<string, string> {
  const credential = devinWireCredential(token)
  return {
    'content-type': contentType,
    'connect-protocol-version': '1',
    authorization: `Basic ${credential}-${credential}`,
    'user-agent': getProductUserAgent(),
  }
}

export class DevinUnaryError extends Error {
  constructor(readonly status: number, readonly connect: ConnectError | undefined) {
    super(`HTTP ${status}${connect ? ` ${connect.code}${connect.message ? `: ${connect.message}` : ''}` : ''}`)
  }
}

export async function devinUnaryCall(opts: { base: string; path: string; token: string; identity: 'cli' | 'catalogue'; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<Buffer> {
  const response = await fetchWithProviderDeadline(opts.fetchImpl ?? getApiFetch(), 'devin', UNARY_TIMEOUT_MS, `${opts.base}${opts.path}`, {
    method: 'POST',
    headers: { ...devinHeaders(opts.token, 'application/proto'), accept: '*/*' },
    body: devinUnaryRequest(opts.token, opts.identity),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
  } as RequestInit)
  if (!response.ok) throw new DevinUnaryError(response.status, connectUnaryError(await response.text()))
  const body = Buffer.from(await response.arrayBuffer())
  return body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body
}

export type DevinStreamOptions = CompatStreamOptions & { turn: Omit<DevinTurn, 'token' | 'modelUid'> }

interface OpenToolCall {
  id: string
  name: string
  argumentsRaw: string
}

function completedToolCalls(calls: readonly OpenToolCall[]): CompatCompletedToolCall[] {
  return calls.map((call, index) => {
    const parsed = safeParseJSON(call.argumentsRaw.trim() === '' ? '{}' : call.argumentsRaw, false)
    const malformed = !isRecord(parsed) || call.id === '' || call.name === ''
    return { index, id: call.id || `missing-id-${index}`, name: call.name, argumentsRaw: call.argumentsRaw, ...(malformed ? {} : { arguments: parsed }), malformed }
  })
}

export async function* streamDevinChat(options: DevinStreamOptions): AsyncGenerator<CompatStreamEvent> {
  const idleMs = options.idleTimeoutMs ?? streamIdleTimeoutMs()
  const controller = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const abort = (): void => { controller.abort(); void reader?.cancel().catch(passedOver) }
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) controller.abort()
  let watchdog: StreamIdleWatchdog | undefined
  let firstTimer: ReturnType<typeof startTimeout> | undefined
  let firstByteFired = false
  let headersReceived = false
  const token = options.apiKey ?? ''
  const safe = (value: string): string => (token === '' ? value : value.split(token).join('«masked»'))
  const budgetMs = firstByteBudgetMs({ cold: options.firstByte?.cold === true, promptTokens: options.firstByte?.promptTokens ?? 0, idleMs })
  const wait: Extract<RequestWaitV1, { kind: 'first-byte' }> = {
    kind: 'first-byte', cold: options.firstByte?.cold === true, promptTokens: options.firstByte?.promptTokens ?? 0,
    model: options.firstByte?.model ?? options.request.model, budgetMs, sinceMs: Date.now(), attempt: options.firstByte?.attempt ?? 1,
  }
  try {
    if (controller.signal.aborted) {
      yield { type: 'stream-fault', fault: { kind: 'cancelled', code: 'cancelled', message: 'cancelled before request', retryable: false } }
      return
    }
    let body: Buffer
    try {
      body = connectFrame(encodeDevinChatRequest(options.request, { ...options.turn, token, modelUid: options.request.model }))
    } catch (error) {
      yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'devin-request-codec', message: safe(error instanceof Error ? error.message : String(error)), retryable: false } }
      return
    }
    options.firstByte?.onWait?.(wait)
    firstTimer = startTimeout(() => { firstByteFired = true; controller.abort() }, budgetMs)
    firstTimer.unref?.()
    const response = await (options.fetchImpl ?? getApiFetch())(options.url, {
      method: 'POST',
      headers: { ...devinHeaders(token, 'application/connect+proto'), 'accept-encoding': 'identity', 'connect-accept-encoding': 'gzip', ...options.extraHeaders },
      body,
      signal: controller.signal,
      ...(options.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
    headersReceived = true
    stopTimeout(firstTimer)
    options.firstByte?.onWait?.(response.ok ? { ...wait, phase: 'tokens' } : null)
    options.onResponseHeaders?.(response.headers, response.status)
    watchdog = createStreamIdleWatchdog({ timeoutMs: idleMs, silentAfterHeadersMs: response.ok ? options.silentAfterHeadersMs ?? null : null })
    if (!response.ok) {
      const refused = connectUnaryError(safe(await watchdog.guard(response.text())))
      yield { type: 'stream-fault', fault: refused ? connectFault(refused, response.status) : mapCompatHttpFailure(response.status, null, response.headers) }
      return
    }
    if (!response.body) {
      yield { type: 'stream-fault', fault: { kind: 'transport-error', code: 'no-body', message: 'response had no body', retryable: true } }
      return
    }
    reader = response.body.getReader()
    const frames = new ConnectFrameReader()
    const relay = createStreamActivityRelay(at => options.onStreamActivity?.(at))
    const calls: OpenToolCall[] = []
    let finish: 'length' | 'content_filter' | undefined
    let served: string | undefined
    let ended = false
    let tokenWait = true
    for (;;) {
      const chunk = await watchdog.guard(reader.read())
      if (chunk.done) break
      if (chunk.value.byteLength === 0) continue
      watchdog.noteActivity()
      const arrived = frames.push(chunk.value)
      if (arrived.length > 0) relay.noteEvent()
      else relay.noteChunk()
      for (const frame of arrived) {
        if (frame.endStream) {
          const refused = connectStreamError(frame.payload)
          if (refused) {
            yield { type: 'stream-fault', fault: { ...connectFault({ ...refused, message: safe(refused.message) }, CONNECT_HTTP_STATUS[refused.code] ?? 500), inStream: true } }
            return
          }
          ended = true
          continue
        }
        const delta = decodeDevinChatResponse(frame.payload)
        if (tokenWait && (delta.text !== '' || delta.thinking !== '' || delta.toolCalls.length > 0)) {
          tokenWait = false
          options.firstByte?.onWait?.(null)
        }
        if (delta.servedModel !== undefined && delta.servedModel !== served) {
          served = delta.servedModel
          yield { type: 'served-model', model: served }
        }
        if (delta.thinking !== '') yield { type: 'reasoning-delta', text: delta.thinking }
        if (delta.text !== '') yield { type: 'text-delta', text: delta.text }
        for (const part of delta.toolCalls) {
          const opened = part.id !== '' && !calls.some(call => call.id === part.id)
          if (opened) calls.push({ id: part.id, name: part.name, argumentsRaw: '' })
          const index = part.id === '' ? calls.length - 1 : calls.findIndex(call => call.id === part.id)
          const call = calls[index]
          if (call === undefined) continue
          if (part.name !== '') call.name = part.name
          const fragment = part.argumentsJson.startsWith(call.argumentsRaw) ? part.argumentsJson.slice(call.argumentsRaw.length) : part.argumentsJson
          call.argumentsRaw += fragment
          if (opened || fragment !== '') yield { type: 'tool-call-fragment', index, ...(opened ? { id: call.id, name: call.name } : {}), argumentsFragment: fragment }
        }
        if (delta.finish !== undefined) finish = delta.finish
        if (delta.usage !== undefined) yield { type: 'usage', usage: delta.usage }
      }
    }
    if (!ended) {
      yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'no-end-stream', message: 'Devin closed the stream without its end frame', retryable: true } }
      return
    }
    if (options.signal?.aborted) return
    const reason = calls.length > 0 ? 'tool_calls' : finish ?? 'stop'
    yield { type: 'finish', reason, rawReason: reason, toolCalls: completedToolCalls(calls) }
  } catch (error) {
    const cancelled = options.signal?.aborted === true
    const idle = error instanceof StreamIdleTimeoutError
    const outage = cancelled || firstByteFired || idle || headersReceived ? null : outageCauseOfFetchFailure(error)
    yield { type: 'stream-fault', fault: cancelled
      ? { kind: 'cancelled', code: 'cancelled', message: 'cancelled', retryable: false }
      : firstByteFired
        ? { kind: 'timeout', code: 'first-byte-timeout', message: firstByteTimeoutLine(wait), retryable: true }
        : idle && error.noBytes
          ? { kind: 'timeout', code: SILENT_AFTER_HEADERS_CODE, silentMs: error.silentMs, message: silentAfterHeadersFaultWords(wait.model, error.silentMs, wait.promptTokens), retryable: true }
          : idle
            ? { kind: 'timeout', code: 'idle-timeout', silentMs: error.silentMs, message: streamIdleFaultWords(idleMs), retryable: true }
            : { kind: headersReceived ? 'truncated-stream' : 'transport-error', code: headersReceived ? 'read-failed' : 'fetch-failed', message: safe(describeTransportFailure(error, options.url)), retryable: true, ...(outage !== null ? { outage } : {}) } }
  } finally {
    if (firstTimer) stopTimeout(firstTimer)
    options.firstByte?.onWait?.(null)
    watchdog?.stop()
    options.signal?.removeEventListener('abort', abort)
    abort()
  }
}

export function devinChatUrl(base: string): string {
  return `${base}${CHAT_PATH}`
}
