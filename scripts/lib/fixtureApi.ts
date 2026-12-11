
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'

export type FixtureUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export type ScriptedTurn = ScriptedTurnBody & { whenModel?: string; whenBody?: string; whenSaid?: string }

export function saidBlock(words: string): string {
  return JSON.stringify({ text: words }).slice(1, -1)
}

export const HANDOFF_ASK_MARK = 'Leave one note for the next session'

export function handoffTurn(text: string = 'The note for the next session.'): Extract<ScriptedTurn, { kind: 'text' }> {
  return { kind: 'text', text, whenBody: HANDOFF_ASK_MARK }
}

export function isHandoffRequest(request: { body: unknown; raw?: string }): boolean {
  return (request.raw ?? JSON.stringify(request.body ?? null)).includes(HANDOFF_ASK_MARK)
}

export const TITLE_ASK_MARK = 'Write a concise title for this coding session'

const REPAIR_ASK_HEAD = 'StructuredOutput repair '
const REPAIR_TOOL = 'StructuredOutput'
type RepairBlock = { type?: string; text?: string; tool_use_id?: string }
type RepairItem = { role?: string; content?: unknown }

function textsOfItem(item: RepairItem | undefined): string[] {
  if (item === undefined) return []
  if (typeof item.content === 'string') return [item.content]
  return Array.isArray(item.content) ? (item.content as RepairBlock[]).flatMap(block => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])) : []
}

function minimalInstanceOf(schema: unknown, depth = 0): unknown {
  if (typeof schema !== 'object' || schema === null || depth > 8) return null
  const rule = schema as Record<string, unknown>
  if ('const' in rule) return rule.const
  if (Array.isArray(rule.enum) && rule.enum.length > 0) return rule.enum[0]
  for (const key of ['anyOf', 'oneOf']) {
    const choices = rule[key]
    if (Array.isArray(choices) && choices.length > 0) return minimalInstanceOf(choices[0], depth + 1)
  }
  const type = Array.isArray(rule.type) ? rule.type[0] : rule.type
  if (type === 'object' || (type === undefined && rule.properties !== undefined)) {
    const properties = (rule.properties ?? {}) as Record<string, unknown>
    return Object.fromEntries(((rule.required ?? []) as string[]).map(name => [name, minimalInstanceOf(properties[name], depth + 1)]))
  }
  if (type === 'array') return Array.from({ length: Number(rule.minItems ?? 0) }, () => minimalInstanceOf(rule.items, depth + 1))
  if (type === 'string') return 'x'.repeat(Number(rule.minLength ?? 0))
  if (type === 'integer' || type === 'number') return Number(rule.minimum ?? 0)
  if (type === 'boolean') return false
  return null
}

function reportBefore(items: RepairItem[]): string {
  for (let at = items.length - 1; at >= 0; at--) {
    if (items[at]!.role !== 'assistant') continue
    const said = textsOfItem(items[at]).join('').trim()
    if (said !== '') return said
  }
  return ''
}

const CONTRACT_LINE = `call ${REPAIR_TOOL} once as your last step`
type OutcomeRequest = { system?: unknown; messages?: RepairItem[]; tools?: Array<{ name?: string; input_schema?: unknown }> }

function smallestCallOf(request: OutcomeRequest | null, report: string): Record<string, unknown> | null {
  const tool = request?.tools?.find(offered => offered.name === REPAIR_TOOL)
  if (tool === undefined) return null
  const call = minimalInstanceOf(tool.input_schema)
  if (typeof call !== 'object' || call === null) return null
  const answer = call as Record<string, unknown>
  if (typeof answer.summary === 'string') answer.summary = report.slice(0, 500)
  return answer
}

const carriesAPost = (item: RepairItem): boolean => textsOfItem(item).some(text => /crew-board-event:[^\n]*\n\{"eventId"/.test(text))

function calledInThisRun(items: RepairItem[]): boolean {
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.role === 'user' && (carriesAPost(item) || textsOfItem(item).some(text => !text.trimStart().startsWith('<system-reminder>')))) return false
    if (item.role === 'assistant' && Array.isArray(item.content) && (item.content as Array<{ type?: string; name?: string }>).some(block => block.type === 'tool_use' && block.name === REPAIR_TOOL)) return true
  }
  return false
}

export function compliantRepairOf(body: unknown, repairCallIds: ReadonlySet<string>): { call: Record<string, unknown> } | { closing: string } | null {
  const request = body as OutcomeRequest | null
  const items = Array.isArray(request?.messages) ? request.messages : []
  const last = items.at(-1)
  if (last?.role !== 'user') return null
  const spoken = textsOfItem(last).filter(text => !text.trimStart().startsWith('<system-reminder>'))
  if (Array.isArray(last.content) && (last.content as RepairBlock[]).some(block => block.type === 'tool_result' && repairCallIds.has(String(block.tool_use_id)))) return spoken.length > 0 || carriesAPost(last) ? null : { closing: reportBefore(items) }
  if (!spoken.some(text => text.trimStart().startsWith(REPAIR_ASK_HEAD))) return null
  const call = smallestCallOf(request, reportBefore(items))
  return call === null ? null : { call }
}

export function compliantCallBeside(body: unknown, prose: string): Record<string, unknown> | null {
  const request = body as OutcomeRequest | null
  const system = typeof request?.system === 'string' ? request.system : Array.isArray(request?.system) ? (request.system as RepairBlock[]).map(block => block.text ?? '').join('\n') : ''
  if (!system.includes(CONTRACT_LINE) || prose.trim() === '') return null
  if (calledInThisRun(Array.isArray(request?.messages) ? request.messages : [])) return null
  return smallestCallOf(request, prose)
}

type ScriptedTurnBody =
  | {
      kind: 'text'
      text: string
      stopReason?: string
      usage?: FixtureUsage
      thinking?: string
      inputTransformations?: unknown[]
      model?: string
      signature?: string
    }
  | {
      kind: 'tool_use'
      name: string
      input: Record<string, unknown>
      id?: string
      preText?: string
      thinking?: string
      inputTransformations?: unknown[]
      model?: string
      signature?: string
      usage?: FixtureUsage
    }
  | { kind: 'error'; status: number; errorType: string; message: string; headers?: Record<string, string> }
  | { kind: 'hang'; deltas: string[] }
  | { kind: 'paced'; deltas: string[]; gapMs: number; stopReason?: string; startDelayMs?: number; settleDelayMs?: number; gate?: Promise<void>; usage?: FixtureUsage }
  | { kind: 'die'; deltas: string[]; settled?: Array<string | { thinking: string }>; gapMs?: number; inputTransformations?: unknown[] }
  | {
      kind: 'paced_tool_use'
      preDeltas: string[]
      gapMs: number
      tools: { name: string; input: Record<string, unknown>; id?: string }[]
      inputGapMs?: number
      inputChunks?: number
    }
  | {
      kind: 'stream'
      blocks: { type: 'thinking' | 'text'; deltas: string[] }[]
      gapMs: number
      stopReason?: string
      headerDelayMs?: number
      firstChunkDelayMs?: number
      usage?: FixtureUsage
      model?: string
      tools?: { name: string; input: Record<string, unknown>; id?: string; rawInput?: string }[]
    }

export interface CapturedRequest {
  path: string
  method: string
  headers: Record<string, string>
  body: unknown
  raw: string
}

export interface UsageEndpointControl {
  mode: 'ok' | 'error' | 'hang'
  status: number
  payload: (n: number, bearer?: string) => unknown
  next?: (n: number) => void
  rateLimit?: { limit: number; windowMs: number; retryAfterS?: number }
}

export interface UsageRequestRecord {
  at: number
  mode: UsageEndpointControl['mode']
  n: number
  status: number
  headers: { 'user-agent'?: string; 'content-type'?: string; 'anthropic-beta'?: string; authScheme?: string }
}

export interface FixtureApi {
  port: number
  url: string
  requests: CapturedRequest[]
  usage: UsageEndpointControl
  usageRequests: UsageRequestRecord[]
  pacedEmits: { turn: number; index: number; text: string; at: number }[]
  toolEmits: { turn: number; name: string; id: string; at: number }[]
  toolInputEmits: { turn: number; id: string; chunk: number; at: number }[]
  streamEmits: {
    turn: number
    blockIndex: number
    blockType: 'thinking' | 'text'
    index: number
    text: string
    at: number
  }[]
  messageRequests(): CapturedRequest[]
  refusals: { request: number; message: string }[]
  destroyedReplays(): number
  messageRequestStarted(n: number): Promise<void>
  sawClientAbort(): boolean
  close(): Promise<void>
}

function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function messageStart(id: string, usage?: FixtureUsage, inputTransformations?: unknown[], model?: string): string {
  return sseEvent('message_start', {
    type: 'message_start',
    message: {
      id,
      type: 'message',
      role: 'assistant',
      model: model ?? 'claude-opus-4-8',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      ...(inputTransformations !== undefined ? { input_transformations: inputTransformations } : {}),
      usage: {
        input_tokens: usage?.input_tokens ?? 25,
        output_tokens: 1,
        ...(usage?.cache_read_input_tokens !== undefined
          ? { cache_read_input_tokens: usage.cache_read_input_tokens }
          : {}),
        ...(usage?.cache_creation_input_tokens !== undefined
          ? { cache_creation_input_tokens: usage.cache_creation_input_tokens }
          : {}),
      },
    },
  })
}

function textBlocks(text: string, index = 0): string {
  return (
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'text', text: '' },
    }) +
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'text_delta', text },
    }) +
    sseEvent('content_block_stop', { type: 'content_block_stop', index })
  )
}

function toolUseBlocks(
  id: string,
  name: string,
  input: Record<string, unknown>,
  index: number,
  rawInput?: string,
): string {
  return (
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id, name, input: {} },
    }) +
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: rawInput ?? JSON.stringify(input) },
    }) +
    sseEvent('content_block_stop', { type: 'content_block_stop', index })
  )
}

function messageEnd(stopReason: string, usage?: FixtureUsage): string {
  return (
    sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: usage?.output_tokens ?? 12 },
    }) + sseEvent('message_stop', { type: 'message_stop' })
  )
}

function thinkingBlockStart(index: number): string {
  return sseEvent('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: { type: 'thinking', thinking: '' },
  })
}

function thinkingDelta(index: number, text: string): string {
  return sseEvent('content_block_delta', {
    type: 'content_block_delta',
    index,
    delta: { type: 'thinking_delta', thinking: text },
  })
}

function signatureDelta(index: number, signature = 'fixture-signature'): string {
  return sseEvent('content_block_delta', {
    type: 'content_block_delta',
    index,
    delta: { type: 'signature_delta', signature },
  })
}

function signedThinkingBlock(index: number, text: string, signature?: string): string {
  return (
    thinkingBlockStart(index) +
    thinkingDelta(index, text) +
    signatureDelta(index, signature) +
    sseEvent('content_block_stop', { type: 'content_block_stop', index })
  )
}

export function renderTurn(turn: ScriptedTurn, msgSeq: number): string {
  const id = `msg_fixture_${msgSeq}`
  switch (turn.kind) {
    case 'text': {
      let body = messageStart(id, turn.usage, turn.inputTransformations, turn.model)
      let index = 0
      if (turn.thinking !== undefined) {
        body += signedThinkingBlock(index, turn.thinking, turn.signature)
        index++
      }
      body += textBlocks(turn.text, index)
      body += messageEnd(turn.stopReason ?? 'end_turn', turn.usage)
      return body
    }
    case 'tool_use': {
      let body = messageStart(id, turn.usage, turn.inputTransformations, turn.model)
      let index = 0
      if (turn.thinking !== undefined) {
        body += signedThinkingBlock(index, turn.thinking, turn.signature)
        index++
      }
      if (turn.preText) {
        body += textBlocks(turn.preText, index)
        index++
      }
      body += toolUseBlocks(
        turn.id ?? `toolu_fixture_${msgSeq}`,
        turn.name,
        turn.input,
        index,
      )
      body += messageEnd('tool_use', turn.usage)
      return body
    }
    case 'error':
    case 'hang':
    case 'paced':
    case 'die':
    case 'paced_tool_use':
    case 'stream':
      throw new Error(`renderTurn: ${turn.kind} is handled by the server, not rendered`)
  }
}

function stripCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCacheControl)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'cache_control') continue
      out[k] = k === 'input' || k === 'input_schema' ? v : stripCacheControl(v)
    }
    return out
  }
  return value
}

const BOUND_SIGNATURE_PREFIX = 'fixture-signature:'

function withoutThinking(message: unknown): unknown {
  const row = message as { content?: unknown }
  if (!row || !Array.isArray(row.content)) return message
  return { ...row, content: row.content.filter(b => { const t = (b as { type?: string }).type; return t !== 'thinking' && t !== 'redacted_thinking' }) }
}

function referencedToolNames(messages: unknown[]): Set<string> {
  const names = new Set<string>()
  for (const message of messages) {
    const content = (message as { content?: unknown } | null)?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      const b = block as { type?: string; name?: unknown; tool_name?: unknown; content?: unknown }
      if (b.type === 'tool_use' && typeof b.name === 'string') names.add(b.name)
      if (b.type === 'tool_reference' && typeof b.tool_name === 'string') names.add(b.tool_name)
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        for (const inner of b.content) {
          const r = inner as { type?: string; tool_name?: unknown }
          if (r.type === 'tool_reference' && typeof r.tool_name === 'string') names.add(r.tool_name)
        }
      }
    }
  }
  return names
}

function boundTools(tools: unknown, messages: unknown[]): unknown[] {
  if (!Array.isArray(tools)) return []
  const referenced = referencedToolNames(messages)
  return tools.filter(tool => {
    const t = tool as { name?: unknown; defer_loading?: unknown }
    return t.defer_loading !== true || (typeof t.name === 'string' && referenced.has(t.name))
  })
}

export function prefixHashOf(body: { system?: unknown; tools?: unknown }, messages: unknown[]): string {
  const material = JSON.stringify(stripCacheControl({ system: body.system, tools: boundTools(body.tools, messages), messages: messages.map(withoutThinking) }))
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

export function bindingRefusalOf(body: unknown, drops: unknown[]): string | null {
  const behavior = (body as { thinking?: { block_binding?: { prefix_mismatch_behavior?: unknown } } } | null)?.thinking?.block_binding?.prefix_mismatch_behavior
  if (behavior !== 'error' || drops.length === 0) return null
  const first = drops[0] as { path?: string; reason?: string }
  return `${first.path ?? 'messages'}: the thinking block's ${first.reason === 'model_binding_mismatch' ? 'model' : 'prefix'} binding does not match this request (${first.reason ?? 'binding_mismatch'}); set thinking.block_binding.prefix_mismatch_behavior to "drop_block" to drop it instead`
}

function chainHashOf(seen: readonly string[]): string {
  return createHash('sha256').update(seen.join('\u001e')).digest('hex').slice(0, 16)
}

function readThinkingBlocks(messages: readonly unknown[]): Array<{ path: string; signature: string | null }> {
  const out: Array<{ path: string; signature: string | null }> = []
  messages.forEach((message, i) => {
    const row = message as { role?: string; content?: unknown }
    if (row.role !== 'assistant' || !Array.isArray(row.content)) return
    row.content.forEach((block, j) => {
      const b = block as { type?: string; signature?: unknown }
      if (b.type !== 'thinking' && b.type !== 'redacted_thinking') return
      out.push({ path: `messages.${i}.content.${j}`, signature: typeof b.signature === 'string' && b.signature.startsWith(BOUND_SIGNATURE_PREFIX) ? b.signature : null })
    })
  })
  return out
}

export function boundSignature(body: { system?: unknown; tools?: unknown; messages?: unknown[]; model?: string }, dropped: readonly unknown[] = []): string {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const droppedPaths = new Set(dropped.map(d => String((d as { path?: unknown }).path ?? '')))
  const seen = readThinkingBlocks(messages).filter(block => block.signature !== null && !droppedPaths.has(block.path)).map(block => block.signature!)
  return `${BOUND_SIGNATURE_PREFIX}${prefixHashOf(body, messages)}:${String(body.model ?? '')}:${chainHashOf(seen)}`
}

export function countTokensFixtureFigure(raw: string): number {
  return Math.ceil(Buffer.byteLength(raw, 'utf8') / 4)
}

export function bindingDropsFor(current: unknown): unknown[] {
  const cur = current as { system?: unknown; tools?: unknown; messages?: unknown[]; model?: string } | null
  if (!cur || !Array.isArray(cur.messages)) return []
  const dropped: unknown[] = []
  const seen: string[] = []
  cur.messages.forEach((message, i) => {
    const row = message as { role?: string; content?: unknown }
    if (row.role !== 'assistant' || !Array.isArray(row.content)) return
    row.content.forEach((block, j) => {
      const b = block as { type?: string; signature?: unknown }
      if (b.type !== 'thinking' && b.type !== 'redacted_thinking') return
      if (typeof b.signature !== 'string' || !b.signature.startsWith(BOUND_SIGNATURE_PREFIX)) return
      const [, mintedHash, mintedModel, mintedChain] = b.signature.split(':')
      if (mintedModel !== String(cur.model ?? '')) {
        dropped.push({ type: 'thinking_dropped', path: `messages.${i}.content.${j}`, reason: 'model_binding_mismatch' })
        return
      }
      if (mintedHash !== prefixHashOf(cur, cur.messages!.slice(0, i)) || (mintedChain !== undefined && mintedChain !== chainHashOf(seen))) {
        dropped.push({ type: 'thinking_dropped', path: `messages.${i}.content.${j}`, reason: 'prefix_binding_mismatch' })
        return
      }
      seen.push(b.signature)
    })
  })
  return dropped
}

function maxOutputTokensCap(model: string): number {
  const id = model.toLowerCase()
  if (id.includes('haiku-4-5')) return 64_000
  return 128_000
}

export function apiRefusalOf(body: unknown): string | null {
  const request = body as { model?: string; max_tokens?: number; messages?: unknown[] } | null
  if (!request || !Array.isArray(request.messages)) return null
  const messages = request.messages as Array<{ role?: string; content?: unknown }>
  if (messages.length === 0) return 'messages: at least one message is required'
  if (messages[0]!.role !== 'user') return 'messages: first message must use the "user" role'
  const cap = maxOutputTokensCap(String(request.model ?? ''))
  if (typeof request.max_tokens === 'number' && request.max_tokens > cap) {
    return `max_tokens: ${request.max_tokens} > ${cap}, which is the maximum allowed number of output tokens for ${String(request.model)}`
  }
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!
    const final = i === messages.length - 1
    const content = message.content
    if (message.role === 'assistant') {
      if (Array.isArray(content) && content.length === 0 && !final) {
        return `messages.${i}: all messages must have non-empty content except for the optional final assistant message`
      }
      if (Array.isArray(content)) {
        const blocks = content as Array<{ type?: string; signature?: unknown; id?: string }>
        const last = blocks[blocks.length - 1]
        if (!final && last !== undefined && (last.type === 'thinking' || last.type === 'redacted_thinking')) {
          return `messages.${i}: assistant message must not end with a thinking block`
        }
        for (let j = 0; j < blocks.length; j++) {
          const block = blocks[j]!
          if (block.type === 'thinking' && typeof block.signature !== 'string') {
            return `messages.${i}.content.${j}: thinking block is missing its signature`
          }
          if (block.type === 'tool_use') {
            const next = messages[i + 1]
            const results = Array.isArray(next?.content) ? (next!.content as Array<{ type?: string; tool_use_id?: string }>) : []
            if (!results.some(r => r.type === 'tool_result' && r.tool_use_id === block.id)) {
              return `messages.${i + 1}: tool_use ids were found without tool_result blocks immediately after: ${String(block.id)}. Each tool_use block must have a corresponding tool_result block in the next message.`
            }
          }
        }
      }
    }
  }
  return null
}

const KNOWN_BETA_VALUES: ReadonlySet<string> = new Set([
  'claude-code-20250219',
  'context-1m-2025-08-07',
  'structured-outputs-2025-12-15',
  'advanced-tool-use-2025-11-20',
  'thinking-binding-controls-2026-08-01',
  'thinking-display-updates-2026-08-18',
  'mid-conversation-output-config-2026-07-01',
  'oauth-2025-04-20',
  'token-counting-2024-11-01',
  'mcp-servers-2025-12-04',
])

export async function startFixtureApi(
  turns: ScriptedTurn[],
  opts?: {
    apiChecks?: boolean
    destroyOnKeepAliveReuse?: boolean
    bindingCheck?: boolean
    messageHeaders?: Record<string, string>
    jsonForNonStream?: boolean
    captureAllHeaders?: boolean
    repairAsks?: 'script'
  },
): Promise<FixtureApi> {
  const queue = [...turns]
  const repairCallIds = new Set<string>()
  const requests: CapturedRequest[] = []
  const usage: UsageEndpointControl = { mode: 'ok', status: 500, payload: () => ({}) }
  const usageRequests: FixtureApi['usageRequests'] = []
  const admittedUsageAt: number[] = []
  let usageWaitUntil = 0
  const refusals: { request: number; message: string }[] = []
  const messagesServedBySocket = new WeakMap<object, number>()
  let destroyedReplays = 0
  const pacedEmits: FixtureApi['pacedEmits'] = []
  const toolEmits: FixtureApi['toolEmits'] = []
  const toolInputEmits: FixtureApi['toolInputEmits'] = []
  const streamEmits: FixtureApi['streamEmits'] = []
  let msgSeq = 0
  let clientAborted = false
  const started = new Map<number, () => void>()
  const startedPromises = new Map<number, Promise<void>>()
  const openResponses = new Set<import('node:http').ServerResponse>()

  const startedPromise = (n: number): Promise<void> => {
    let p = startedPromises.get(n)
    if (!p) {
      p = new Promise<void>(resolve => started.set(n, resolve))
      startedPromises.set(n, p)
    }
    return p
  }

  const server: Server = createServer((req, res) => {
    if (opts?.destroyOnKeepAliveReuse && (req.url ?? '').includes('/v1/messages')) {
      const served = messagesServedBySocket.get(req.socket) ?? 0
      if (served >= 1) {
        destroyedReplays++
        req.socket.destroy()
        return
      }
      messagesServedBySocket.set(req.socket, served + 1)
    }
    const rawChunks: Buffer[] = []
    req.on('data', c => rawChunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(rawChunks).toString('utf8')
      let body: unknown = null
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        body = { unparseable: raw.slice(0, 200) }
      }
      const headers: Record<string, string> = {}
      for (const name of opts?.captureAllHeaders ? Object.keys(req.headers) : ['anthropic-beta', 'anthropic-version', 'user-agent', 'x-app', 'content-type']) {
        const value = req.headers[name]
        if (typeof value === 'string') headers[name] = value
      }
      requests.push({ path: req.url ?? '', method: req.method ?? '', headers, body, raw })

      if ((req.url ?? '').includes('/api/oauth/usage')) {
        const n = usageRequests.length + 1
        usage.next?.(n)
        const now = Date.now()
        const authorization = req.headers.authorization
        const record: UsageRequestRecord = {
          at: now,
          mode: usage.mode,
          n,
          status: 200,
          headers: {
            ...(typeof headers['user-agent'] === 'string' ? { 'user-agent': headers['user-agent'] } : {}),
            ...(typeof headers['content-type'] === 'string' ? { 'content-type': headers['content-type'] } : {}),
            ...(typeof headers['anthropic-beta'] === 'string' ? { 'anthropic-beta': headers['anthropic-beta'] } : {}),
            ...(typeof authorization === 'string' && authorization !== '' ? { authScheme: authorization.split(' ')[0] ?? '' } : {}),
          },
        }
        usageRequests.push(record)
        const limiter = usage.rateLimit
        if (limiter !== undefined) {
          const inWindow = admittedUsageAt.filter(at => now - at < limiter.windowMs)
          const refused = now < usageWaitUntil || inWindow.length >= limiter.limit
          if (refused) {
            if (limiter.retryAfterS !== undefined) usageWaitUntil = now + limiter.retryAfterS * 1000
            record.status = 429
            res.writeHead(429, {
              'content-type': 'application/json',
              ...(limiter.retryAfterS !== undefined ? { 'retry-after': String(limiter.retryAfterS) } : {}),
            })
            res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'fixture usage endpoint: too many requests' } }))
            return
          }
          admittedUsageAt.push(now)
        }
        if (usage.mode === 'hang') {
          openResponses.add(res)
          req.socket.on('close', () => openResponses.delete(res))
          return
        }
        if (usage.mode === 'error') {
          record.status = usage.status
          res.writeHead(usage.status, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `fixture usage endpoint answered ${usage.status}` } }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(usage.payload(n, typeof authorization === 'string' ? authorization : undefined)))
        return
      }

      if (!(req.url ?? '').includes('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }

      if ((req.url ?? '').includes('/v1/messages/count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ input_tokens: countTokensFixtureFigure(raw) }))
        return
      }

      const unknownBetas = (typeof req.headers['anthropic-beta'] === 'string' ? req.headers['anthropic-beta'] : '').split(',').map(value => value.trim()).filter(value => value !== '' && !KNOWN_BETA_VALUES.has(value))
      if (unknownBetas.length > 0) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: `Unexpected value(s) ${unknownBetas.map(value => `\`${value}\``).join(', ')} for the \`anthropic-beta\` header. Please consult our documentation at platform.claude.com/docs or try again without the header.` },
          }),
        )
        return
      }

      msgSeq++
      for (const [name, value] of Object.entries(opts?.messageHeaders ?? {})) res.setHeader(name, value)
      const requestedModel =
        typeof (body as { model?: unknown })?.model === 'string'
          ? ((body as { model: string }).model)
          : ''
      const bodyText = JSON.stringify(body ?? null)
      const gated = (candidate: ScriptedTurn): boolean =>
        candidate.whenModel !== undefined || candidate.whenBody !== undefined || candidate.whenSaid !== undefined
      const admits = (candidate: ScriptedTurn): boolean =>
        (candidate.whenModel === undefined || requestedModel.includes(candidate.whenModel)) &&
        (candidate.whenBody === undefined || bodyText.includes(candidate.whenBody)) &&
        (candidate.whenSaid === undefined || bodyText.includes(saidBlock(candidate.whenSaid)))
      const repair = opts?.repairAsks === 'script' ? null : compliantRepairOf(body, repairCallIds)
      const titleAsk = bodyText.includes(TITLE_ASK_MARK)
      let pick = repair !== null ? -1 : queue.findIndex(candidate => gated(candidate) && admits(candidate) && (candidate.whenBody === TITLE_ASK_MARK) === titleAsk)
      if (pick === -1 && repair === null && !titleAsk) {
        pick = queue.findIndex(candidate => !gated(candidate))
      }
      let turn = pick === -1 ? undefined : queue.splice(pick, 1)[0]
      if (repair !== null && 'call' in repair) {
        const id = `toolu_fixture_repair_${msgSeq}`
        repairCallIds.add(id)
        turn = { kind: 'tool_use', name: REPAIR_TOOL, id, input: repair.call, ...(requestedModel !== '' ? { model: requestedModel } : {}) }
      } else if (repair !== null) {
        turn = { kind: 'text', text: repair.closing === '' ? 'Done.' : repair.closing, ...(requestedModel !== '' ? { model: requestedModel } : {}) }
      } else if (opts?.repairAsks !== 'script' && turn !== undefined && turn.kind === 'text' && turn.stopReason === undefined) {
        const beside = compliantCallBeside(body, turn.text)
        if (beside !== null) {
          const id = `toolu_fixture_outcome_${msgSeq}`
          turn = { kind: 'tool_use', name: REPAIR_TOOL, id, input: beside, preText: turn.text, ...(turn.thinking !== undefined ? { thinking: turn.thinking } : {}), ...(turn.model !== undefined ? { model: turn.model } : {}), ...(turn.usage !== undefined ? { usage: turn.usage } : {}), ...(turn.signature !== undefined ? { signature: turn.signature } : {}), ...(turn.inputTransformations !== undefined ? { inputTransformations: turn.inputTransformations } : {}) }
        }
      }
      if (opts?.apiChecks) {
        const refusal = apiRefusalOf(body)
        if (refusal !== null) {
          if (turn !== undefined) queue.unshift(turn)
          refusals.push({ request: msgSeq, message: refusal })
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: refusal } }))
          return
        }
      }
      if (opts?.bindingCheck && turn !== undefined && (turn.kind === 'text' || turn.kind === 'tool_use')) {
        const held = bindingDropsFor(body)
        const judged = turn.inputTransformations === undefined ? held : turn.inputTransformations
        const refusal = bindingRefusalOf(body, judged)
        if (refusal !== null) {
          queue.unshift(turn)
          refusals.push({ request: msgSeq, message: refusal })
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: refusal } }))
          return
        }
        turn = {
          ...turn,
          signature: boundSignature(body as { system?: unknown; tools?: unknown; messages?: unknown[]; model?: string }, held),
          ...(turn.inputTransformations === undefined ? { inputTransformations: judged } : {}),
        }
      }
      started.get(msgSeq)?.()
      void startedPromise(msgSeq)
      started.get(msgSeq)?.()

      if (!turn) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: titleAsk
                ? 'the fixture script gives no session title — a turn with whenBody TITLE_ASK_MARK gives one'
                : 'fixture script exhausted — the run made more model turns than scripted',
            },
          }),
        )
        return
      }
      if (turn.kind === 'error') {
        res.writeHead(turn.status, { 'content-type': 'application/json', ...(turn.headers ?? {}) })
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: turn.errorType, message: turn.message },
          }),
        )
        return
      }
      if (opts?.jsonForNonStream && turn.kind === 'text' && (body as { stream?: unknown })?.stream !== true) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: `msg_fixture_${msgSeq}`,
            type: 'message',
            role: 'assistant',
            model: turn.model ?? requestedModel,
            content: [{ type: 'text', text: turn.text }],
            stop_reason: turn.stopReason ?? 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: turn.usage?.input_tokens ?? 25, output_tokens: turn.usage?.output_tokens ?? 12 },
          }),
        )
        return
      }
      const writeSseHead = (): void => {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
        })
      }
      const holdsHeaders =
        (turn.kind === 'paced' && Boolean(turn.startDelayMs || turn.gate)) ||
        (turn.kind === 'stream' && Boolean(turn.headerDelayMs))
      if (!holdsHeaders) writeSseHead()
      if (turn.kind === 'hang') {
        openResponses.add(res)
        res.write(messageStart(`msg_fixture_${msgSeq}`))
        res.write(
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          }),
        )
        for (const d of turn.deltas ?? []) {
          res.write(
            sseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: d },
            }),
          )
        }
        const markAborted = (): void => {
          clientAborted = true
          openResponses.delete(res)
        }
        res.on('close', markAborted)
        res.on('error', markAborted)
        req.socket.on('close', markAborted)
        req.socket.on('error', markAborted)
        return
      }
      if (turn.kind === 'die') {
        const settled = turn.settled ?? []
        const dying = settled.length
        const opening = [
          messageStart(`msg_fixture_${msgSeq}`, undefined, turn.inputTransformations),
          ...settled.flatMap((block, index) =>
            typeof block === 'string'
              ? [
                  sseEvent('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }),
                  sseEvent('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block } }),
                  sseEvent('content_block_stop', { type: 'content_block_stop', index }),
                ]
              : [signedThinkingBlock(index, block.thinking)],
          ),
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: dying,
            content_block: { type: 'text', text: '' },
          }),
        ]
        const deltaFrames = (turn.deltas ?? []).map(d =>
          sseEvent('content_block_delta', {
            type: 'content_block_delta',
            index: dying,
            delta: { type: 'text_delta', text: d },
          }),
        )
        if (dying === 0 && !turn.gapMs) {
          for (const frame of [...opening, ...deltaFrames]) res.write(frame)
          res.destroy()
          return
        }
        res.write(opening.join(''))
        const gap = turn.gapMs ?? 0
        const closeAfterMs = 150
        if (gap === 0) {
          res.write(deltaFrames.join(''))
          setTimeout(() => req.socket.end(), closeAfterMs)
        } else {
          deltaFrames.forEach((frame, i) => {
            setTimeout(() => {
              if (!res.destroyed && !res.socket?.destroyed) res.write(frame)
            }, gap * (i + 1))
          })
          setTimeout(() => req.socket.end(), gap * (deltaFrames.length + 1) + closeAfterMs)
        }
        return
      }
      if (turn.kind === 'paced_tool_use') {
        const turnNo = msgSeq
        openResponses.add(res)
        res.write(messageStart(`msg_fixture_${msgSeq}`))
        res.write(
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          }),
        )
        let i = 0
        const tick = setInterval(() => {
          if (res.destroyed || res.socket?.destroyed) {
            clearInterval(tick)
            openResponses.delete(res)
            return
          }
          if (i >= turn.preDeltas.length) {
            clearInterval(tick)
            res.write(sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }))
            if (turn.inputGapMs === undefined) {
              turn.tools.forEach((tool, ti) => {
                const id = tool.id ?? `toolu_fixture_${turnNo}_${ti}`
                res.write(toolUseBlocks(id, tool.name, tool.input, ti + 1))
                toolEmits.push({ turn: turnNo, name: tool.name, id, at: Date.now() })
              })
              res.end(messageEnd('tool_use'))
              openResponses.delete(res)
              return
            }
            const frames: { write: string; emit?: () => void }[] = []
            turn.tools.forEach((tool, ti) => {
              const id = tool.id ?? `toolu_fixture_${turnNo}_${ti}`
              const index = ti + 1
              const json = JSON.stringify(tool.input)
              const size = Math.ceil(json.length / Math.max(1, Math.min(turn.inputChunks ?? 4, json.length)))
              frames.push({ write: sseEvent('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: tool.name, input: {} } }) })
              for (let chunk = 0; chunk * size < json.length; chunk++) {
                frames.push({ write: sseEvent('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(chunk * size, (chunk + 1) * size) } }), emit: () => toolInputEmits.push({ turn: turnNo, id, chunk, at: Date.now() }) })
              }
              frames.push({ write: sseEvent('content_block_stop', { type: 'content_block_stop', index }), emit: () => toolEmits.push({ turn: turnNo, name: tool.name, id, at: Date.now() }) })
            })
            const inputGapMs = turn.inputGapMs
            frames.forEach((frame, fi) => {
              setTimeout(() => {
                if (res.destroyed || res.socket?.destroyed) return
                res.write(frame.write)
                frame.emit?.()
                if (fi === frames.length - 1) {
                  res.end(messageEnd('tool_use'))
                  openResponses.delete(res)
                }
              }, inputGapMs * (fi + 1))
            })
            return
          }
          const text = turn.preDeltas[i]!
          try {
            res.write(
              sseEvent('content_block_delta', {
                type: 'content_block_delta',
                index: 0,
                delta: { type: 'text_delta', text },
              }),
            )
            pacedEmits.push({ turn: turnNo, index: i, text, at: Date.now() })
          } catch {
            clearInterval(tick)
            openResponses.delete(res)
            return
          }
          i++
        }, turn.gapMs)
        return
      }
      if (turn.kind === 'stream') {
        const turnNo = msgSeq
        type PlannedChunk = {
          payload: string
          emit?: { blockIndex: number; blockType: 'thinking' | 'text'; index: number; text: string }
          tool?: { name: string; id: string }
        }
        const chunks: PlannedChunk[] = [
          { payload: messageStart(`msg_fixture_${msgSeq}`, turn.usage, undefined, turn.model) },
        ]
        turn.blocks.forEach((block, bi) => {
          chunks.push({
            payload:
              block.type === 'thinking'
                ? thinkingBlockStart(bi)
                : sseEvent('content_block_start', {
                    type: 'content_block_start',
                    index: bi,
                    content_block: { type: 'text', text: '' },
                  }),
          })
          block.deltas.forEach((text, di) => {
            chunks.push({
              payload:
                block.type === 'thinking'
                  ? thinkingDelta(bi, text)
                  : sseEvent('content_block_delta', {
                      type: 'content_block_delta',
                      index: bi,
                      delta: { type: 'text_delta', text },
                    }),
              emit: { blockIndex: bi, blockType: block.type, index: di, text },
            })
          })
          if (block.type === 'thinking') chunks.push({ payload: signatureDelta(bi) })
          chunks.push({
            payload: sseEvent('content_block_stop', { type: 'content_block_stop', index: bi }),
          })
        })
        const streamTools = turn.tools ?? []
        streamTools.forEach((tool, ti) => {
          const id = tool.id ?? `toolu_fixture_${turnNo}_${ti}`
          chunks.push({ payload: toolUseBlocks(id, tool.name, tool.input, turn.blocks.length + ti, tool.rawInput), tool: { name: tool.name, id } })
        })
        const streamStop = turn.stopReason ?? (streamTools.length > 0 ? 'tool_use' : 'end_turn')
        const pump = (): void => {
          openResponses.add(res)
          let i = 0
          const tick = setInterval(() => {
            if (res.destroyed || res.socket?.destroyed) {
              clearInterval(tick)
              openResponses.delete(res)
              return
            }
            if (i >= chunks.length) {
              clearInterval(tick)
              res.end(messageEnd(streamStop, turn.usage))
              openResponses.delete(res)
              return
            }
            const chunk = chunks[i]!
            try {
              res.write(chunk.payload)
              if (chunk.emit) streamEmits.push({ turn: turnNo, ...chunk.emit, at: Date.now() })
              if (chunk.tool) toolEmits.push({ turn: turnNo, name: chunk.tool.name, id: chunk.tool.id, at: Date.now() })
            } catch {
              clearInterval(tick)
              openResponses.delete(res)
              return
            }
            i++
          }, turn.gapMs)
        }
        const startBody = (): void => {
          if (turn.firstChunkDelayMs) {
            res.flushHeaders()
            const hold = setTimeout(() => {
              if (res.destroyed || res.socket?.destroyed) return
              pump()
            }, turn.firstChunkDelayMs)
            hold.unref?.()
          } else {
            pump()
          }
        }
        if (turn.headerDelayMs) {
          const hold = setTimeout(() => {
            if (res.destroyed || res.socket?.destroyed) return
            writeSseHead()
            startBody()
          }, turn.headerDelayMs)
          hold.unref?.()
        } else {
          startBody()
        }
        return
      }
      if (turn.kind === 'paced') {
        const turnNo = msgSeq
        const serve = (): void => {
        openResponses.add(res)
        res.write(messageStart(`msg_fixture_${msgSeq}`, turn.usage))
        res.write(
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          }),
        )
        let i = 0
        const tick = setInterval(() => {
          if (res.destroyed || res.socket?.destroyed) {
            clearInterval(tick)
            openResponses.delete(res)
            return
          }
          if (i >= turn.deltas.length) {
            clearInterval(tick)
            const finish = (): void => {
              if (res.destroyed || res.socket?.destroyed) {
                openResponses.delete(res)
                return
              }
              res.write(sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }))
              res.end(messageEnd(turn.stopReason ?? 'end_turn', turn.usage))
              openResponses.delete(res)
            }
            if (turn.settleDelayMs) {
              const hold = setTimeout(finish, turn.settleDelayMs)
              hold.unref?.()
            } else {
              finish()
            }
            return
          }
          const text = turn.deltas[i]!
          try {
            res.write(
              sseEvent('content_block_delta', {
                type: 'content_block_delta',
                index: 0,
                delta: { type: 'text_delta', text },
              }),
            )
            pacedEmits.push({ turn: turnNo, index: i, text, at: Date.now() })
          } catch {
            clearInterval(tick)
            openResponses.delete(res)
            return
          }
          i++
        }, turn.gapMs)
        }
        if (turn.gate) {
          openResponses.add(res)
          void turn.gate.then(() => {
            if (res.destroyed || res.socket?.destroyed) {
              openResponses.delete(res)
              return
            }
            writeSseHead()
            serve()
          })
        } else if (turn.startDelayMs) {
          const hold = setTimeout(() => {
            if (res.destroyed || res.socket?.destroyed) return
            writeSseHead()
            serve()
          }, turn.startDelayMs)
          hold.unref?.()
        } else {
          serve()
        }
        return
      }

      res.end(renderTurn(turn, msgSeq))
    })
  })

  if (process.env.FIXTURE_DEBUG) {
    let cn = 0
    server.on('connection', socket => {
      const id = ++cn
      console.error(`[fixture] conn#${id} open`)
      socket.once('data', (b: Buffer) =>
        console.error(`[fixture] conn#${id} first-bytes: ${JSON.stringify(b.subarray(0, 120).toString('utf8'))}`),
      )
      socket.on('close', () => console.error(`[fixture] conn#${id} closed`))
    })
  }

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    usage,
    usageRequests,
    pacedEmits,
    toolEmits,
    toolInputEmits,
    streamEmits,
    messageRequests: () => requests.filter(r => r.path.includes('/v1/messages')),
    refusals,
    destroyedReplays: () => destroyedReplays,
    messageRequestStarted: startedPromise,
    sawClientAbort: () => clientAborted,
    close: async () => {
      for (const res of openResponses) res.destroy()
      openResponses.clear()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}
