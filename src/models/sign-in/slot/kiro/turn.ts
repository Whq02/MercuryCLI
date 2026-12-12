import { formatTimeLimit } from '../../../../platform/text/format.js'
import type { Message } from '../../../../engine/message-shapes/message.js'
import { startTimeout, stopTimeout } from '../../../../platform/async/timers.js'
import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import { settledFinishReason, type CompatCompletedToolCall, type CompatFault, type CompatStreamEvent, type CompatStreamOptions, type CompatUsage } from '../../../roads/openaicompat/compatChatClient.js'
import type { Login, SignInIo } from '../signIn.js'
import { runtimeBase } from './addresses.js'
import { FrameError, frames, type Frame } from './eventStream.js'
import { serviceHeaders } from './identity.js'
import { kiroRequest } from './request.js'

interface PendingTool {
  index: number
  id: string
  name: string
  fragments: string
  snapshot?: Record<string, unknown>
  done: boolean
}

const PAYLOAD = new TextDecoder('utf-8', { fatal: true })
const ERROR_BODY_BYTES = 64 * 1024
const IN_STREAM_STATUS: Readonly<Record<string, number>> = {
  accessdeniedexception: 403,
  internalserverexception: 500,
  internalservererror: 500,
  modeltimeoutexception: 408,
  serviceunavailableexception: 503,
  throttlingerror: 429,
  throttlingexception: 429,
}
const READ_EVENTS = new Set(['initial-response', 'metadataEvent', 'reasoningContentEvent', 'assistantResponseEvent', 'toolUseEvent', 'meteringEvent'])

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function words(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function payloadOf(bytes: Uint8Array): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(PAYLOAD.decode(bytes)))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return undefined
    throw error
  }
}

function codeOf(value: unknown): string | undefined {
  return words(value)?.split('#').at(-1)
}

function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function retryAfterMs(headers: Headers): number | undefined {
  const seconds = Number(headers.get('retry-after'))
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined
}

async function httpFault(response: Response): Promise<CompatFault> {
  const text = (await response.text().catch(passedOverAs(''))).slice(0, ERROR_BODY_BYTES)
  let body: Record<string, unknown> | undefined
  try {
    body = record(JSON.parse(text))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    body = undefined
  }
  const code = codeOf(body?.__type) ?? codeOf(body?.code)
  const detail = words(body?.message) ?? words(body?.reason) ?? words(record(body?.error)?.message) ?? (text.trim().slice(0, 300) || undefined)
  const message = `Kiro HTTP ${response.status}${code !== undefined ? ` ${code}` : ''}${detail !== undefined ? `: ${detail}` : ''}`
  if (response.status === 413 || body?.reason === 'CONTENT_LENGTH_EXCEEDS_THRESHOLD' || text.includes('Input is too long.')) {
    return { kind: 'api-error', code: 'context_length_exceeded', message, retryable: false, status: response.status === 413 ? 413 : 400 }
  }
  const wait = retryAfterMs(response.headers)
  return {
    kind: code !== undefined ? 'api-error' : 'http-error',
    code: code !== undefined ? `api-${code}` : `http-${response.status}`,
    message,
    retryable: body?.reason === 'INSUFFICIENT_MODEL_CAPACITY' || response.status === 408 || response.status === 429 || response.status >= 500,
    status: response.status,
    ...(wait !== undefined ? { retryAfterMs: wait } : {}),
  }
}

function frameFault(frame: Frame, billed: boolean): CompatFault {
  const payload = payloadOf(frame.payload) ?? {}
  const code = frame.headers[':exception-type'] ?? frame.headers[':error-code'] ?? codeOf(payload.code) ?? codeOf(payload.__type) ?? 'KIRO_EVENTSTREAM_ERROR'
  const detail = words(payload.message) ?? frame.headers[':error-message']
  const status = IN_STREAM_STATUS[code.toLowerCase()] ?? (payload.reason === 'INSUFFICIENT_MODEL_CAPACITY' ? 429 : undefined)
  return {
    kind: 'api-error',
    code: `api-${code}`,
    message: `Kiro ${code}${detail !== undefined ? `: ${detail}` : ''}`,
    retryable: !billed && status !== undefined && (status === 408 || status === 429 || status >= 500),
    inStream: true,
    ...(status !== undefined ? { status } : {}),
  }
}

function usageOf(tokens: Record<string, unknown>): CompatUsage {
  const of = (value: unknown): number => (typeof value === 'number' && value >= 0 ? value : 0)
  const read = of(tokens.cacheReadInputTokens)
  const written = of(tokens.cacheWriteInputTokens)
  return { inputTokens: of(tokens.uncachedInputTokens) + read + written, outputTokens: of(tokens.outputTokens), cachedInputTokens: read, cacheWriteInputTokens: written }
}

function completed(tool: PendingTool): CompatCompletedToolCall {
  const raw = tool.snapshot !== undefined && tool.fragments.trim() === '' ? JSON.stringify(tool.snapshot) : tool.fragments
  try {
    const parsed: unknown = JSON.parse(raw.trim() === '' ? '{}' : raw)
    return record(parsed) !== undefined ? { index: tool.index, id: tool.id, name: tool.name, argumentsRaw: raw, arguments: parsed, malformed: false } : { index: tool.index, id: tool.id, name: tool.name, argumentsRaw: raw, malformed: true }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { index: tool.index, id: tool.id, name: tool.name, argumentsRaw: raw, malformed: true }
  }
}

export async function* kiroTurn(login: Login, region: string, options: CompatStreamOptions, messages: readonly Message[], io: SignInIo): AsyncGenerator<CompatStreamEvent> {
  let body: string
  try {
    body = JSON.stringify(kiroRequest(options.request, messages, login.fields?.profileArn, crypto.randomUUID()))
  } catch (error) {
    yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'invalid-request', message: said(error), retryable: false, status: 400 } }
    return
  }
  const quiet = new AbortController()
  const idleMs = options.idleTimeoutMs
  let idle: ReturnType<typeof startTimeout> | undefined
  let silent = false
  const watch = (): void => {
    if (idle !== undefined) stopTimeout(idle)
    if (idleMs === undefined || idleMs <= 0) return
    idle = startTimeout(() => {
      silent = true
      quiet.abort()
    }, idleMs)
    idle.unref?.()
  }
  const signal = options.signal === undefined ? quiet.signal : AbortSignal.any([quiet.signal, options.signal])
  const tools = new Map<string, PendingTool>()
  let visible = false
  let billed = false
  let stopReason: string | undefined
  let refused = false
  let tokens: Record<string, unknown> | undefined
  const cut = (inStream: boolean): CompatFault | undefined =>
    silent
      ? { kind: 'timeout', code: 'idle-timeout', message: `Kiro sent nothing for ${formatTimeLimit(idleMs ?? 0, { space: true })}`, retryable: !billed && !visible, ...(inStream ? { inStream: true as const } : {}) }
      : options.signal?.aborted === true
        ? { kind: 'cancelled', code: 'cancelled', message: inStream ? 'cancelled mid-stream' : 'cancelled before Kiro answered', retryable: false }
        : undefined
  try {
    watch()
    let response: Response
    try {
      response = await io.fetch(`${runtimeBase(region)}/`, { method: 'POST', headers: serviceHeaders('GenerateAssistantResponse', options.apiKey ?? login.accessToken), body, signal })
    } catch (error) {
      yield { type: 'stream-fault', fault: cut(false) ?? { kind: 'transport-error', code: 'transport', message: said(error), retryable: false } }
      return
    }
    options.onResponseHeaders?.(response.headers, response.status)
    if (!response.ok) {
      yield { type: 'stream-fault', fault: await httpFault(response) }
      return
    }
    if (response.body === null) {
      yield { type: 'stream-fault', fault: { kind: 'transport-error', code: 'no-body', message: 'Kiro answered with no body', retryable: true } }
      return
    }
    for await (const frame of frames(response.body, signal)) {
      watch()
      options.onStreamActivity?.(Date.now())
      const kind = frame.headers[':message-type']
      if (kind === 'exception' || kind === 'error') {
        yield { type: 'stream-fault', fault: frameFault(frame, billed || visible) }
        return
      }
      const type = frame.headers[':event-type']
      if (kind !== 'event' || type === undefined || !READ_EVENTS.has(type)) continue
      const event = payloadOf(frame.payload)
      if (event === undefined) {
        yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'malformed-event', message: `Kiro sent a ${type} that is not JSON`, retryable: false, inStream: true } }
        return
      }
      if (type === 'initial-response' || type === 'metadataEvent') {
        stopReason = words(event.stopReason) ?? stopReason
        if (record(record(event.stopDetails)?.refusal) !== undefined) refused = true
        tokens = record(event.tokenUsage) ?? tokens
      } else if (type === 'reasoningContentEvent') {
        const text = words(event.text)
        if (text !== undefined) {
          visible = true
          yield { type: 'reasoning-delta', text }
        }
      } else if (type === 'assistantResponseEvent') {
        const text = typeof event.content === 'string' ? event.content : ''
        if (text !== '') {
          visible = true
          yield { type: 'text-delta', text }
        }
      } else if (type === 'toolUseEvent') {
        const id = words(event.toolUseId)
        if (id === undefined) {
          yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'malformed-event', message: 'Kiro sent a tool call with no id', retryable: false, inStream: true } }
          return
        }
        let tool = tools.get(id)
        if (tool === undefined) {
          const name = words(event.name)
          if (name === undefined) {
            yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'malformed-event', message: `Kiro started the tool call ${id} with no name`, retryable: false, inStream: true } }
            return
          }
          tool = { index: tools.size, id, name, fragments: '', done: false }
          tools.set(id, tool)
          visible = true
          yield { type: 'tool-call-fragment', index: tool.index, id, name, argumentsFragment: '' }
        }
        if (typeof event.input === 'string' && event.input !== '' && !tool.done) {
          tool.fragments += event.input
          yield { type: 'tool-call-fragment', index: tool.index, id, name: tool.name, argumentsFragment: event.input }
        } else if (record(event.input) !== undefined && !tool.done) tool.snapshot = record(event.input)
        if (event.stop === true && !tool.done) {
          tool.done = true
          if (tool.fragments.trim() === '' && tool.snapshot !== undefined) yield { type: 'tool-call-fragment', index: tool.index, id, name: tool.name, argumentsFragment: JSON.stringify(tool.snapshot) }
        }
      } else if (type === 'meteringEvent') billed = true
    }
    const stopped = cut(true)
    if (stopped !== undefined) {
      yield { type: 'stream-fault', fault: stopped }
      return
    }
  } catch (error) {
    yield {
      type: 'stream-fault',
      fault:
        cut(true) ??
        (error instanceof FrameError
          ? { kind: 'truncated-stream', code: error.truncated ? 'truncated-frame' : 'damaged-frame', message: error.message, retryable: error.truncated && !billed && !visible, inStream: true }
          : { kind: 'transport-error', code: 'transport', message: said(error), retryable: false, inStream: true }),
    }
    return
  } finally {
    if (idle !== undefined) stopTimeout(idle)
  }
  if (tokens !== undefined) yield { type: 'usage', usage: usageOf(tokens) }
  const filtered = stopReason === 'CONTENT_FILTERED' || refused
  const truncated = stopReason === 'MAX_TOKENS' || stopReason === 'LENGTH'
  const calls = [...tools.values()].filter(tool => tool.done || !(filtered || truncated)).map(completed)
  if (!visible) {
    yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'no-output', message: 'Kiro ended the reply with nothing in it', retryable: !billed } }
    return
  }
  const reason = filtered ? 'content_filter' : truncated ? 'length' : settledFinishReason(calls.length)
  yield { type: 'finish', reason, rawReason: stopReason ?? reason, toolCalls: calls }
}
