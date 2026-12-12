import { formatTimeLimit } from '../../../../platform/text/format.js'
import type { Message } from '../../../../engine/message-shapes/message.js'
import { sleep } from '../../../../platform/async/sleep.js'
import { startTimeout, stopTimeout } from '../../../../platform/async/timers.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { settledFinishReason, type CompatFault, type CompatStreamEvent, type CompatStreamOptions } from '../../../roads/openaicompat/compatChatClient.js'
import type { Login, SignInIo } from '../signIn.js'
import { serverReader } from './dispatch.js'
import { END_STREAM, endStreamFault, FrameError, framed, frameReader, httpFault } from './frames.js'
import { conversationKey, runRequest, type Built, type Kept } from './history.js'
import { API, clientHeaders, ROUTES } from './identity.js'
import { usableModels, type UsableModel } from './models.js'
import { bytes, join, message, ProtoError, text, uint } from './proto.js'

const ALLOWED_TOOLS = 'mcp_tool_call,get_mcp_tools_tool_call'
const HEARTBEAT_MS = 5_000
const APPENDS_AT_ONCE = 16
const APPEND_BASE_MS = 60_000
const APPEND_BYTES_PER_SECOND = 128 * 1024
const MODELS = 'usable-models'

class AppendRefused extends Error {
  constructor(readonly fault: CompatFault) {
    super(fault.message)
  }
}

function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function modelsOf(io: SignInIo, token: string, signal: AbortSignal | undefined): Promise<UsableModel[]> {
  const kept = io.kept.take<UsableModel[]>(MODELS)
  if (kept !== undefined) return kept
  try {
    const listed = await usableModels(io, token, signal)
    io.kept.keep(MODELS, listed)
    return listed
  } catch (error) {
    passedOver(error)
    return []
  }
}

function appender(io: SignInIo, headers: Record<string, string>, requestId: string, signal: AbortSignal, failed: (fault: CompatFault) => void): { write(clientMessage: Uint8Array): void; close(): void } {
  const queue: { seqno: bigint; data: Uint8Array }[] = []
  const owner = join(message(2, text(1, requestId)))
  let next = 0n
  let flying = 0
  let closed = false
  const send = async (append: { seqno: bigint; data: Uint8Array }): Promise<void> => {
    const deadline = AbortSignal.timeout(APPEND_BASE_MS + Math.ceil(append.data.length / APPEND_BYTES_PER_SECOND) * 1000)
    const answer = await io.fetch(`${API}${ROUTES.append}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/proto' }, body: join(owner, uint(3, append.seqno), bytes(4, append.data)), signal: AbortSignal.any([signal, deadline]) })
    if (answer.ok) return void (await answer.body?.cancel())
    throw new AppendRefused(await httpFault(answer))
  }
  const pump = (): void => {
    while (!closed && flying < APPENDS_AT_ONCE && queue.length > 0) {
      const append = queue.shift()!
      flying++
      void send(append)
        .catch(error => {
          if (!closed) failed(error instanceof AppendRefused ? error.fault : { kind: 'transport-error', code: 'append', message: said(error), retryable: false })
        })
        .finally(() => {
          flying--
          pump()
        })
    }
  }
  return {
    write: clientMessage => {
      if (closed) return
      queue.push({ seqno: next++, data: clientMessage })
      pump()
    },
    close: () => {
      closed = true
      queue.length = 0
    },
  }
}

function rejected(fault: CompatFault): boolean {
  return fault.code === 'conversation-rejected'
}

export async function* cursorTurn(login: Login, options: CompatStreamOptions, messages: readonly Message[], io: SignInIo): AsyncGenerator<CompatStreamEvent> {
  const token = options.apiKey ?? login.accessToken
  const key = conversationKey(options.request, messages)
  const kept = io.kept.take<Kept>(`conversation:${key}`)
  const conversationId = io.kept.take<string>(`wire-id:${key}`) ?? key
  const usable = (await modelsOf(io, token, options.signal)).find(model => model.id === options.request.model)
  let built: Built
  try {
    built = runRequest(options.request, messages, { id: options.request.model, name: usable?.name ?? options.request.model, maxMode: usable?.maxMode ?? false, conversationId }, kept)
  } catch (error) {
    yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'invalid-request', message: said(error), retryable: false, status: 400 } }
    return
  }
  const requestId = crypto.randomUUID()
  const headers = { ...clientHeaders(token, 'application/connect+proto'), 'x-request-id': requestId, 'x-cursor-streaming': 'true', 'x-cursor-agent-allowed-tools': ALLOWED_TOOLS }
  const stop = new AbortController()
  const signal = options.signal === undefined ? stop.signal : AbortSignal.any([options.signal, stop.signal])
  let appendFault: CompatFault | undefined
  const appends = appender(io, headers, requestId, signal, fault => {
    appendFault ??= fault
    stop.abort()
  })
  const reader = serverReader({ write: appends.write, context: built.context, blobs: built.blobs })
  const idleMs = options.idleTimeoutMs
  let idle: ReturnType<typeof startTimeout> | undefined
  let silent = false
  const watch = (): void => {
    if (idle !== undefined) stopTimeout(idle)
    if (idleMs === undefined || idleMs <= 0) return
    idle = startTimeout(() => {
      silent = true
      stop.abort()
    }, idleMs)
  }
  const cut = (inStream: boolean): CompatFault | undefined =>
    appendFault ??
    (silent
      ? { kind: 'timeout', code: 'idle-timeout', message: `Cursor sent nothing for ${formatTimeLimit(idleMs ?? 0, { space: true })}`, retryable: !reader.visible(), ...(inStream ? { inStream: true as const } : {}) }
      : options.signal?.aborted === true
        ? { kind: 'cancelled', code: 'cancelled', message: inStream ? 'cancelled mid-stream' : 'cancelled before Cursor answered', retryable: false }
        : undefined)
  let fault: CompatFault | undefined
  let finished = false
  const beat = async (): Promise<void> => {
    for (;;) {
      await sleep(HEARTBEAT_MS, signal)
      if (signal.aborted) return
      appends.write(message(7, new Uint8Array(0)))
    }
  }
  try {
    void beat()
    watch()
    const opened = io.fetch(`${API}${ROUTES.run}`, { method: 'POST', headers, body: framed(text(1, requestId)), signal })
    appends.write(built.request)
    let response: Response | undefined
    try {
      response = await opened
    } catch (error) {
      fault = cut(false) ?? { kind: 'transport-error', code: 'transport', message: said(error), retryable: false }
    }
    if (response !== undefined) options.onResponseHeaders?.(response.headers, response.status)
    if (response !== undefined && !response.ok) fault = await httpFault(response)
    else if (response !== undefined && response.body === null) fault = { kind: 'transport-error', code: 'no-body', message: 'Cursor answered with no body', retryable: true }
    else if (response?.body) {
      const frames = frameReader()
      for await (const chunk of response.body) {
        watch()
        options.onStreamActivity?.(Date.now())
        for (const frame of frames.push(chunk)) {
          if ((frame.flags & END_STREAM) !== 0) {
            fault = endStreamFault(frame.payload)
            finished = true
            break
          }
          yield* reader.read(frame.payload)
        }
        if (finished) break
      }
      fault ??= cut(true) ?? (finished || reader.ended() ? undefined : { kind: 'truncated-stream', code: 'no-end', message: 'Cursor ended the stream without its end frame', retryable: !reader.visible(), inStream: true })
    }
  } catch (error) {
    fault =
      cut(true) ??
      (error instanceof FrameError || error instanceof ProtoError
        ? { kind: 'truncated-stream', code: 'damaged-frame', message: `Cursor sent a frame this client cannot read: ${said(error)}`, retryable: !reader.visible(), inStream: true }
        : { kind: 'transport-error', code: 'transport', message: said(error), retryable: false, inStream: true })
  } finally {
    if (idle !== undefined) stopTimeout(idle)
    appends.close()
    stop.abort()
  }
  if (fault !== undefined) {
    if (rejected(fault) && !reader.visible()) {
      io.kept.drop(`conversation:${key}`)
      io.kept.keep(`wire-id:${key}`, crypto.randomUUID())
      fault = { ...fault, retryable: true }
    }
    yield { type: 'stream-fault', fault }
    return
  }
  const checkpoint = reader.checkpoint()
  if (checkpoint !== undefined) {
    const blobs = new Map([...(built.resumed && kept !== undefined ? kept.blobs : []), ...reader.serverBlobs()])
    const weight = checkpoint.length + [...blobs.values()].reduce((sum, blob) => sum + blob.length, 0)
    io.kept.keep(`conversation:${key}`, { head: built.head, checkpoint, blobs } satisfies Kept, { bytes: weight })
  }
  const usage = reader.usage()
  if (usage !== undefined) yield { type: 'usage', usage }
  const calls = reader.completed()
  if (!reader.visible()) {
    yield { type: 'stream-fault', fault: { kind: 'truncated-stream', code: 'no-output', message: 'Cursor ended the reply with nothing in it', retryable: (usage?.outputTokens ?? 0) === 0 } }
    return
  }
  const reason = settledFinishReason(calls.length)
  yield { type: 'finish', reason, rawReason: reason, toolCalls: calls }
}
