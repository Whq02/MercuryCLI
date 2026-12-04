import { Agent, type Dispatcher } from 'undici'
import type { AssistantMessage } from '../../../engine/message-shapes/message.js'
import { requestTurnOf } from '../../../engine/rows/request.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { buildApiAgentOptions, getApiDispatcher, getApiFetch } from '../../../platform/network/proxy.js'
import { localFetchOptions, type LocalHop } from './localFetch.js'
import { getUserAgent } from '../requestHeaders.js'
import { outageCauseOfFetchFailure } from '../../../engine/requests/reconnectLadder.js'
import { markEmptyReply, type EmptyReplyKind } from '../emptyReply.js'
import {
  createStreamActivityRelay,
  createStreamIdleWatchdog,
  firstByteBudgetMs,
  firstByteTimeoutLine,
  REAL_STREAM_TIMERS,
  streamIdleTimeoutMs,
  StreamIdleTimeoutError,
  streamIdleFaultWords,
  type RequestWaitV1,
  type StreamIdleWatchdog,
} from '../streamIdleBudget.js'
import {
  LOCAL_CAP_CODE,
  LOCAL_DEAD_SERVER_CODE,
  LOCAL_LOADING_POLL_MS,
  LOCAL_REQUEST_CAP_MS,
  localCapLine,
  localDeadServerLine,
  localPromiseExtensionMs,
  startLocalLivenessLoop,
  type LocalLivenessLoop,
} from '../localLiveness.js'
import { gibWords } from '../../local-server/localServerMemory.js'
import { localWindowLoad, type LocalWindowFit } from '../../local-server/localWindowFit.js'
import {
  describeTransportFailure,
  mapCompatHttpFailure,
  offMachineFault,
  startLocalSilenceWatch,
  type CompatChatRequest,
  type CompatFault,
  type CompatCompletedToolCall,
  type CompatStreamEvent,
  type CompatStreamOptions,
  type CompatWireMessage,
} from '../openaicompat/compatChatClient.js'
import type { ZaiContentPart } from '../zai/zaiClient.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import type { TimerHandle } from '../../../platform/async/timers.js'

const TOTAL_TIMEOUT_MS = 50 * 60_000
export const OLLAMA_WIRE_DUMP_CHARS = 2_000

export interface OllamaChatKnobs {
  numCtx?: number
  numBatch?: number
  think?: boolean | string
  keepAlive?: string | number
  fit?: LocalWindowFit
}

export const LOCAL_RUNNER_KILLED_CODE = 'local-runner-killed'

export function ollamaRunnerKilledFault(fault: CompatFault, fit: LocalWindowFit | undefined, window: number | undefined): CompatFault | undefined {
  if (fit === undefined || !/process has terminated|signal:\s*killed/i.test(fault.message)) return undefined
  const needed = localWindowLoad(fit, window ?? fit.window).totalBytes
  const free = fit.availableBytes ?? fit.usableBytes
  return {
    ...fault,
    kind: 'api-error',
    code: LOCAL_RUNNER_KILLED_CODE,
    classification: 'server_error',
    message: `the local runner was killed, probably out of memory (needed about ${gibWords(needed)}, ${gibWords(free)} free) · a smaller window in /model fits`,
    retryable: false,
  }
}

type OllamaMessage = {
  role: string
  content: string
  thinking?: string
  images?: string[]
  tool_calls?: Array<{ id?: string; function: { name: string; arguments: Record<string, unknown> } }>
  tool_call_id?: string
  tool_name?: string
}

export type OllamaFinishEvent = Extract<CompatStreamEvent, { type: 'finish' }> & { reasoningOnly?: true }

export interface OllamaStreamShape {
  rows: number
  thinkingChars: number
  contentChars: number
  replyChars: number
  toolCalls: number
  doneReason: string | null
  reasoningOnly: boolean
  ended: string
}

export function newOllamaStreamShape(): OllamaStreamShape {
  return { rows: 0, thinkingChars: 0, contentChars: 0, replyChars: 0, toolCalls: 0, doneReason: null, reasoningOnly: false, ended: 'open' }
}

export function ollamaWireDumpLine(model: string, shape: OllamaStreamShape, head: string, totalChars: number): string {
  const kept = head.replace(/\r?\n/g, '↵')
  return `[compat:local] /api/chat stream from ${model}: ${shape.rows} rows · thinking ${shape.thinkingChars} chars · content ${shape.contentChars} chars · tool calls ${shape.toolCalls} · done_reason ${shape.doneReason ?? 'none'} · ${shape.reasoningOnly ? 'reasoning-only' : 'reply'} · ended ${shape.ended} · head (first ${kept.length} of ${totalChars} chars): ${kept}`
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined
}

function unrefTimer(handle: unknown): void {
  ;(handle as { unref?: () => void } | null | undefined)?.unref?.()
}

function parsedArguments(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw.trim() === '' ? '{}' : raw)
    return rec(parsed)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function argumentsObject(raw: string): Record<string, unknown> {
  return parsedArguments(raw) ?? {}
}

function dataUrlBase64(url: string): string | undefined {
  const m = /^data:[^;]+;base64,(.+)$/s.exec(url)
  return m?.[1]
}

export function ollamaMessagesOf(messages: readonly CompatWireMessage[]): OllamaMessage[] {
  const namesByCallId = new Map<string, string>()
  for (const m of messages) {
    if (!('content' in m)) continue
    for (const call of m.tool_calls ?? []) namesByCallId.set(call.id, call.function.name)
  }
  const out: OllamaMessage[] = []
  for (const m of messages) {
    if (!('content' in m)) continue
    let content = ''
    const images: string[] = []
    const turn = requestTurnOf(m.role === 'assistant' ? 'assistant' : 'user', m.content)
    if (turn.stringContent !== undefined) content = turn.stringContent
    else {
      for (const item of turn.items) {
        if (item.type === 'text') content += item.text
        else {
          const part = item.value as ZaiContentPart
          if (part.type === 'image_url') {
            const url = part.image_url.url
            const b64 = dataUrlBase64(url)
            if (b64 !== undefined) images.push(b64)
            else content += `[image ${url}]`
          }
        }
      }
    }
    const row: OllamaMessage = { role: m.role, content }
    if (typeof m.reasoning_content === 'string' && m.reasoning_content !== '') row.thinking = m.reasoning_content
    if (images.length > 0) row.images = images
    if (m.tool_calls !== undefined && m.tool_calls.length > 0) {
      row.tool_calls = m.tool_calls.map(call => ({ id: call.id, function: { name: call.function.name, arguments: argumentsObject(call.function.arguments) } }))
    }
    if (m.role === 'tool' && m.tool_call_id !== undefined) {
      row.tool_call_id = m.tool_call_id
      const name = namesByCallId.get(m.tool_call_id)
      if (name !== undefined) row.tool_name = name
    }
    out.push(row)
  }
  return out
}

export function ollamaChatBody(request: CompatChatRequest, knobs: OllamaChatKnobs): Record<string, unknown> {
  const extra = request.extra ?? {}
  const options: Record<string, unknown> = {}
  if (knobs.numCtx !== undefined) options.num_ctx = knobs.numCtx
  if (knobs.numBatch !== undefined) options.num_batch = knobs.numBatch
  if (typeof extra.max_tokens === 'number') options.num_predict = extra.max_tokens
  return {
    model: request.model,
    messages: ollamaMessagesOf(request.messages),
    ...(request.tools !== undefined && request.tools.length > 0 ? { tools: request.tools } : {}),
    stream: true,
    truncate: false,
    ...(knobs.think !== undefined ? { think: knobs.think } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...(knobs.keepAlive !== undefined ? { keep_alive: knobs.keepAlive } : {}),
  }
}

export function ollamaChatUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/v1\/?$/, '')}/api/chat`
}

export function localApiAgentOptions(): ReturnType<typeof buildApiAgentOptions> {
  return { ...buildApiAgentOptions(), headersTimeout: LOCAL_REQUEST_CAP_MS, bodyTimeout: LOCAL_REQUEST_CAP_MS }
}

let localDispatcher: { api: unknown; agent: Dispatcher } | null = null

function localAgent(api: unknown, build: () => Dispatcher): Dispatcher {
  if (localDispatcher === null || localDispatcher.api !== api) localDispatcher = { api, agent: build() }
  return localDispatcher.agent
}

export function withLocalDispatcher(fetchOptions: Record<string, unknown>, api: unknown, build: () => Dispatcher): Record<string, unknown> {
  if (!('dispatcher' in fetchOptions) || fetchOptions.dispatcher !== api) return fetchOptions
  return { ...fetchOptions, dispatcher: localAgent(api, build) }
}

class LineSplitter {
  private buffer = ''
  push(text: string): string[] {
    this.buffer += text
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    return lines.map(line => line.trim()).filter(line => line !== '')
  }
  flush(): string[] {
    const rest = this.buffer.trim()
    this.buffer = ''
    return rest === '' ? [] : [rest]
  }
}

type RowOutcome = { events: CompatStreamEvent[]; done: boolean }

function ollamaStatus(value: unknown): number | undefined {
  const status = typeof value === 'number' ? value : typeof value === 'string' && /^\d{3}$/.test(value) ? Number(value) : undefined
  return status !== undefined && status >= 100 && status <= 599 ? status : undefined
}

function ollamaErrorFault(error: unknown): ReturnType<typeof mapCompatHttpFailure> {
  const object = rec(error)
  const message = typeof error === 'string' ? error : typeof object?.message === 'string' ? object.message : ''
  const explicitStatus = ollamaStatus(object?.code) ?? ollamaStatus(object?.status)
  const embeddedStatus = ollamaStatus(/\bcode:(\d{3})\b/.exec(message)?.[1])
  const embeddedType = /\btype:([A-Za-z0-9_-]+)/.exec(message)?.[1]
  const type = typeof object?.type === 'string' ? object.type : embeddedType
  if (explicitStatus === undefined && embeddedStatus === undefined && type !== 'server_error') {
    return { kind: 'api-error', code: 'api-error', message, retryable: false, status: 400 }
  }
  const status = explicitStatus ?? embeddedStatus ?? 500
  const mapped = mapCompatHttpFailure(status, { error: { ...object, message, ...(type !== undefined ? { type } : {}) } })
  return { ...mapped, kind: 'api-error' }
}

function decodeRow(parsed: unknown, calls: CompatCompletedToolCall[], seen: { model?: string }, shape: OllamaStreamShape): RowOutcome {
  const row = rec(parsed)
  if (row === undefined) return { events: [], done: false }
  shape.rows += 1
  const events: CompatStreamEvent[] = []
  const error = typeof row.error === 'string' && row.error !== '' || rec(row.error) !== undefined ? row.error : undefined
  if (error !== undefined) {
    events.push({ type: 'stream-fault', fault: ollamaErrorFault(error) })
    return { events, done: true }
  }
  const model = typeof row.model === 'string' ? row.model : undefined
  if (model !== undefined && model !== seen.model) {
    seen.model = model
    events.push({ type: 'served-model', model })
  }
  const message = rec(row.message)
  if (message !== undefined) {
    if (typeof message.thinking === 'string' && message.thinking !== '') {
      shape.thinkingChars += message.thinking.length
      events.push({ type: 'reasoning-delta', text: message.thinking })
    }
    if (typeof message.content === 'string' && message.content !== '') {
      shape.contentChars += message.content.length
      shape.replyChars += message.content.trim().length
      events.push({ type: 'text-delta', text: message.content })
    }
    if (Array.isArray(message.tool_calls)) {
      for (const raw of message.tool_calls) {
        const call = rec(raw)
        const fn = rec(call?.function)
        const name = typeof fn?.name === 'string' ? fn.name : ''
        const stringArgs = typeof fn?.arguments === 'string' ? fn.arguments : undefined
        const args = rec(fn?.arguments) ?? (stringArgs === undefined ? {} : parsedArguments(stringArgs))
        const index = typeof fn?.index === 'number' ? fn.index : calls.length
        const id = typeof call?.id === 'string' && call.id !== '' ? call.id : `call_${index}_${calls.length}`
        const argumentsRaw = args === undefined ? stringArgs! : JSON.stringify(args)
        const malformed = name === '' || args === undefined
        calls.push({ index, id, name, argumentsRaw, ...(malformed ? {} : { arguments: args }), malformed })
        shape.toolCalls += 1
        events.push({ type: 'tool-call-fragment', index, id, name, argumentsFragment: argumentsRaw })
      }
    }
  }
  if (row.done === true) {
    const promptTokens = typeof row.prompt_eval_count === 'number' ? row.prompt_eval_count : 0
    const outputTokens = typeof row.eval_count === 'number' ? row.eval_count : 0
    const cached = typeof row.prompt_eval_cached_count === 'number' ? row.prompt_eval_cached_count : undefined
    events.push({ type: 'usage', usage: { inputTokens: promptTokens, outputTokens, ...(cached !== undefined ? { cachedInputTokens: cached } : {}) } })
    const rawReason = typeof row.done_reason === 'string' && row.done_reason !== '' ? row.done_reason : 'stop'
    const reason = calls.length > 0 ? 'tool_calls' : rawReason === 'length' ? 'length' : rawReason === 'stop' ? 'stop' : 'other'
    shape.doneReason = rawReason
    shape.reasoningOnly = shape.thinkingChars > 0 && shape.replyChars === 0 && calls.length === 0
    const finish: OllamaFinishEvent = { type: 'finish', reason, rawReason, toolCalls: [...calls], ...(shape.reasoningOnly ? { reasoningOnly: true } : {}) }
    events.push(finish)
    return { events, done: true }
  }
  return { events, done: false }
}

function ingestMsOfDoneRow(parsed: unknown): number | null {
  const row = rec(parsed)
  const ns = row?.prompt_eval_duration
  if (typeof ns !== 'number' || !Number.isFinite(ns) || ns <= 0) return null
  return Math.max(1, Math.round(ns / 1_000_000))
}

export function ollamaEmptyReplyKind(shape: OllamaStreamShape): EmptyReplyKind | undefined {
  if (shape.ended !== 'finish' || shape.thinkingChars > 0 || shape.replyChars > 0 || shape.toolCalls > 0) return undefined
  return shape.doneReason === 'length' ? 'cap' : 'empty'
}

export function ollamaChatTransport(options: CompatStreamOptions, knobs: OllamaChatKnobs): { events: AsyncGenerator<CompatStreamEvent>; settle(messages: readonly AssistantMessage[]): void } {
  const shape = newOllamaStreamShape()
  return {
    events: streamOllamaChat(options, knobs, shape),
    settle(messages) {
      const last = messages.at(-1)
      if (last === undefined) return
      if (shape.reasoningOnly) last.reasoningOnly = true
      const empty = ollamaEmptyReplyKind(shape)
      if (empty !== undefined) markEmptyReply(last, empty)
    },
  }
}

export async function* streamOllamaChat(options: CompatStreamOptions, knobs: OllamaChatKnobs, shape: OllamaStreamShape = newOllamaStreamShape()): AsyncGenerator<CompatStreamEvent> {
  const timers = options.timers ?? REAL_STREAM_TIMERS
  let local = options.local
  const hop: LocalHop = {}
  const idleMs = options.idleTimeoutMs ?? streamIdleTimeoutMs()
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onOuterAbort, { once: true })
  const requestStartedAt = timers.now()
  const cut: { dead: { unansweredMs: number } | null; cap: boolean } = { dead: null, cap: false }
  const endTotal = (): void => {
    cut.cap = true
    controller.abort()
  }
  let totalTimer = timers.setTimeout(endTotal, local !== undefined ? local.capMs : TOTAL_TIMEOUT_MS)
  unrefTimer(totalTimer)
  let idleWatchdog: StreamIdleWatchdog | null = null
  let silenceWatch: ReturnType<typeof startLocalSilenceWatch> | null = null
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let ingestMs: number | null = null
  const calls: CompatCompletedToolCall[] = []
  const seen: { model?: string } = {}
  let head = ''
  let totalChars = 0
  let finished = false
  const fault = (f: Extract<CompatStreamEvent, { type: 'stream-fault' }>['fault']): CompatStreamEvent => {
    shape.ended = f.kind === 'cancelled' ? 'cancelled' : `fault ${f.code}`
    return { type: 'stream-fault', fault: hop.left !== undefined ? offMachineFault(f, options.url, hop.left) : f }
  }
  try {
    let response: Response
    const firstByteWait = (law: CompatStreamOptions['local']): Extract<RequestWaitV1, { kind: 'first-byte' }> => ({
      kind: 'first-byte',
      cold: options.firstByte?.cold === true,
      promptTokens: options.firstByte?.promptTokens ?? 0,
      model: options.firstByte?.model ?? law?.wireModel ?? 'the model',
      budgetMs: law !== undefined ? law.promiseMs : firstByteBudgetMs({ cold: options.firstByte?.cold === true, promptTokens: options.firstByte?.promptTokens ?? 0, idleMs }),
      sinceMs: timers.now(),
      attempt: options.firstByte?.attempt ?? 1,
      ...(law !== undefined ? { promise: true } : {}),
    })
    let wait = firstByteWait(local)
    const publish = (next: RequestWaitV1 | null): void => options.firstByte?.onWait?.(next)
    publish(wait)
    let firstByteFired = false
    let firstByteTimer: TimerHandle | null = null
    let headersLanded = false
    let ingestStartedAt = timers.now()
    let promiseLoop: LocalLivenessLoop | null = null
    let loadingHandle: TimerHandle | null = null
    const stopIngestWatch = (): void => {
      promiseLoop?.stop()
      promiseLoop = null
      if (loadingHandle !== null) {
        timers.clearTimeout(loadingHandle)
        loadingHandle = null
      }
    }
    const armFirstByte = (): void => {
      firstByteTimer = timers.setTimeout(() => {
        firstByteFired = true
        controller.abort()
      }, wait.budgetMs)
      unrefTimer(firstByteTimer)
    }
    if (local === undefined) {
      armFirstByte()
    } else {
      const law = local
      let promisedMs = law.promiseMs
      const startPromiseLoop = (): void => {
        promiseLoop?.stop()
        promiseLoop = startLocalLivenessLoop({
          timers,
          dueMs: ingestStartedAt + promisedMs - timers.now(),
          probe: () => law.seam.probe(),
          onAlive: () => {
            if (headersLanded) return null
            const sinceIngest = timers.now() - ingestStartedAt
            const extension = localPromiseExtensionMs(law.promiseMs)
            promisedMs = sinceIngest + extension
            publish({ ...wait, sinceMs: ingestStartedAt, budgetMs: promisedMs, checkedMs: sinceIngest })
            return extension
          },
          onDead: (_elapsed, unansweredMs) => {
            if (headersLanded) return
            cut.dead = { unansweredMs }
            controller.abort()
          },
        })
      }
      const watchLoading = async (): Promise<void> => {
        if (law.loadedAtSend !== false) return
        let isLoaded: boolean | null = false
        stopIngestWatch()
        const sizeGb = await law.seam.sizeGb()
        if (headersLanded) return
        publish({ ...wait, phase: 'loading', ...(sizeGb !== undefined ? { sizeGb } : {}) })
        while (!headersLanded && isLoaded === false) {
          await new Promise<void>(resolve => {
            loadingHandle = timers.setTimeout(resolve, LOCAL_LOADING_POLL_MS)
          })
          loadingHandle = null
          if (headersLanded) return
          isLoaded = await law.seam.loaded()
        }
        if (headersLanded) return
        ingestStartedAt = timers.now()
        promisedMs = law.promiseMs
        publish({ ...wait, sinceMs: ingestStartedAt, budgetMs: promisedMs })
        startPromiseLoop()
      }
      if (law.loadedAtSend !== false) startPromiseLoop()
      void watchLoading().catch(passedOverAs(undefined))
    }
    hop.onLeave = () => {
      if (local === undefined) return
      local = undefined
      stopIngestWatch()
      wait = firstByteWait(local)
      publish(wait)
      ingestStartedAt = timers.now()
      armFirstByte()
      timers.clearTimeout(totalTimer)
      totalTimer = timers.setTimeout(endTotal, TOTAL_TIMEOUT_MS)
      unrefTimer(totalTimer)
    }
    try {
      const fetchImpl = options.fetchImpl ?? getApiFetch()
      const build = (): Dispatcher => new Agent(localApiAgentOptions())
      const fetchOptions = options.fetchImpl ? {} : withLocalDispatcher(localFetchOptions(options.url, () => localAgent(getApiDispatcher(), build), hop), getApiDispatcher(), build)
      response = await fetchImpl(options.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/x-ndjson',
          ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
          'user-agent': getUserAgent(),
          ...(options.extraHeaders ?? {}),
        },
        body: JSON.stringify(ollamaChatBody(options.request, knobs)),
        signal: controller.signal,
        ...fetchOptions,
      } as RequestInit)
    } catch (error) {
      headersLanded = true
      if (firstByteTimer !== null) timers.clearTimeout(firstByteTimer)
      stopIngestWatch()
      const cancelled = options.signal?.aborted === true
      if (!cancelled && local !== undefined && cut.dead !== null) {
        yield fault({ kind: 'timeout', code: LOCAL_DEAD_SERVER_CODE, message: localDeadServerLine(local.serverWords, cut.dead.unansweredMs, 'ingesting'), retryable: false })
        return
      }
      if (!cancelled && local !== undefined && cut.cap) {
        yield fault({ kind: 'timeout', code: LOCAL_CAP_CODE, message: localCapLine(wait.model, timers.now() - requestStartedAt, 'ingesting'), retryable: false })
        return
      }
      if (!cancelled && firstByteFired) {
        yield fault({ kind: 'timeout', code: 'first-byte-timeout', message: firstByteTimeoutLine(wait), retryable: true })
        return
      }
      const outage = cancelled ? null : outageCauseOfFetchFailure(error)
      yield fault(
        cancelled
          ? { kind: 'cancelled', code: 'cancelled', message: 'cancelled before response', retryable: false }
          : { kind: 'transport-error', code: 'fetch-failed', message: describeTransportFailure(error, hop.left ?? options.url), retryable: true, ...(outage !== null ? { outage } : {}) },
      )
      return
    }
    headersLanded = true
    ingestMs = timers.now() - ingestStartedAt
    try {
      options.onResponseHeaders?.(response.headers, response.status)
    } catch (error) {
      passedOver(error)
      void 0
    }
    if (firstByteTimer !== null) timers.clearTimeout(firstByteTimer)
    stopIngestWatch()
    publish(null)
    if (!response.ok) {
      let body: unknown
      try {
        body = await response.json()
      } catch {
        body = undefined
      }
      const mapped = mapCompatHttpFailure(response.status, body, response.headers)
      yield fault(ollamaRunnerKilledFault(mapped, knobs.fit, knobs.numCtx) ?? mapped)
      return
    }
    if (!response.body) {
      yield fault({ kind: 'transport-error', code: 'no-body', message: 'response had no body', retryable: true })
      return
    }
    reader = response.body.getReader()
    const splitter = new LineSplitter()
    const watchdog = local === undefined ? createStreamIdleWatchdog({ timeoutMs: idleMs }) : null
    idleWatchdog = watchdog
    if (local !== undefined) {
      const law = local
      silenceWatch = startLocalSilenceWatch({
        timers,
        idleMs,
        probe: () => law.seam.probe(),
        onWarning: (silentMs, sinceMs) => publish({ kind: 'silence', model: wait.model, silentMs, sinceMs, answered: false, askAtMs: idleMs }),
        onAlive: (silentMs, sinceMs) => publish({ kind: 'silence', model: wait.model, silentMs, sinceMs, answered: true }),
        onResume: () => publish(null),
        onDead: (_silentMs, unansweredMs) => {
          cut.dead = { unansweredMs }
          controller.abort()
        },
      })
    }
    const relay = createStreamActivityRelay(atMs => options.onStreamActivity?.(atMs))
    readLoop: for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await (watchdog !== null ? watchdog.guard(reader.read()) : reader.read())
        watchdog?.noteActivity()
        silenceWatch?.noteActivity()
      } catch (error) {
        const isIdle = error instanceof StreamIdleTimeoutError
        const cancelled = options.signal?.aborted === true
        void reader.cancel().catch(passedOver)
        yield fault(
          cancelled
            ? { kind: 'cancelled', code: 'cancelled', message: 'cancelled mid-stream', retryable: false }
            : local !== undefined && cut.dead !== null
              ? { kind: 'timeout', code: LOCAL_DEAD_SERVER_CODE, message: localDeadServerLine(local.serverWords, cut.dead.unansweredMs, 'writing'), retryable: false }
              : local !== undefined && cut.cap
                ? { kind: 'timeout', code: LOCAL_CAP_CODE, message: localCapLine(wait.model, timers.now() - requestStartedAt, 'writing'), retryable: false }
                : isIdle
                  ? { kind: 'timeout', code: 'idle-timeout', message: streamIdleFaultWords(idleMs), retryable: true }
                  : { kind: 'transport-error', code: 'read-failed', message: error instanceof Error ? error.message : String(error), retryable: true },
        )
        return
      }
      const text = chunk.done ? '' : Buffer.from(chunk.value!).toString('utf8')
      totalChars += text.length
      if (head.length < OLLAMA_WIRE_DUMP_CHARS) head += text.slice(0, OLLAMA_WIRE_DUMP_CHARS - head.length)
      const lines = chunk.done ? splitter.flush() : splitter.push(text)
      if (lines.length > 0) relay.noteEvent()
      else relay.noteChunk()
      for (const line of lines) {
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          yield fault({ kind: 'truncated-stream', code: 'bad-json-chunk', message: `unparseable NDJSON row: ${line.slice(0, 160)}`, retryable: false })
          continue
        }
        const outcome = decodeRow(parsed, calls, seen, shape)
        for (const event of outcome.events) {
          if (event.type === 'usage' && local !== undefined && ingestMs !== null) {
            try {
              local.noteTurn({ promptTokens: event.usage.inputTokens, cachedTokens: event.usage.cachedInputTokens, ingestMs: ingestMsOfDoneRow(parsed) ?? ingestMs })
            } catch {
              ingestMs = null
            }
          }
          if (event.type === 'finish') shape.ended = 'finish'
          yield event.type === 'stream-fault' ? fault(event.fault) : event
        }
        if (outcome.done) {
          finished = true
          break readLoop
        }
      }
      if (chunk.done) break
    }
    if (!finished) {
      yield fault({ kind: 'truncated-stream', code: 'no-finish', message: 'stream ended without a done row', retryable: true })
    }
  } finally {
    timers.clearTimeout(totalTimer)
    idleWatchdog?.stop()
    silenceWatch?.stop()
    options.signal?.removeEventListener('abort', onOuterAbort)
    controller.abort()
    void reader?.cancel().catch(passedOver)
    if (shape.ended === 'open') shape.ended = options.signal?.aborted === true ? 'cancelled' : 'abandoned'
    logForDebugging(ollamaWireDumpLine(options.request.model, shape, head, totalChars))
  }
}
