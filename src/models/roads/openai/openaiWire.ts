
import type { ResponsesNamedToolChoice } from '../toolRules.js'
import type { StreamCutForensicsV1 } from './streamCutForensics.js'
import { requestCarriesCacheBreakpoint } from './openaiCacheBreakpoint.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { captureRejectedOpenaiRequest } from '../../../engine/requests/dumpPrompts.js'
import { getOwnerContext } from '../../../engine/run-owner/ownerContext.js'
import type { OutageCause } from '../../../engine/requests/reconnectLadder.js'
import { retryAfterHeaderMs, retryAfterSaysNow, retryBeyondClock } from '../../../engine/requests/retryAfter.js'
import { providerWaitWords } from '../../../engine/requests/recoveryBudget.js'
import { isTemporaryStreamError } from '../temporaryStreamError.js'
import type { TextPhase } from '../../../engine/message-shapes/wire.js'


export interface OpenaiFunctionTool {
  type: 'function'
  name: string
  description?: string
  parameters: unknown
  strict?: boolean
  defer_loading?: boolean
}

export interface OpenaiToolSearchTool {
  type: 'tool_search'
}

export interface OpenaiToolSearchCallItem {
  type: 'tool_search_call'
  id?: string
  call_id?: string | null
  execution?: string
  status?: string
  arguments?: unknown
  [key: string]: unknown
}

export interface OpenaiToolSearchOutputItem {
  type: 'tool_search_output'
  id?: string
  call_id?: string | null
  execution?: string
  status?: string
  tools?: unknown[]
  [key: string]: unknown
}

export interface OpenaiWebSearchTool {
  type: 'web_search'
  filters?: { allowed_domains: string[] } | { blocked_domains: string[] }
}

export interface OpenaiAdditionalToolsItem {
  type: 'additional_tools'
  role: 'developer'
  tools: OpenaiFunctionTool[]
}

export interface OpenaiPromptCacheBreakpoint {
  mode: 'explicit'
  ttl?: '30m' | '12h'
}

export interface OpenaiMessageItem {
  type: 'message'
  role: 'user' | 'assistant' | 'system' | 'developer'
  content: Array<
    | { type: 'input_text'; text: string; prompt_cache_breakpoint?: OpenaiPromptCacheBreakpoint }
    | { type: 'output_text'; text: string }
    | { type: 'input_image'; image_url: string; detail?: 'low' | 'high' | 'auto' }
    | { type: 'input_file'; filename: string; file_data: string }
  >
  phase?: TextPhase
}

interface OpenaiFunctionCallItem {
  type: 'function_call'
  call_id: string
  name: string
  arguments: string
  id?: string
}

type OpenaiFunctionCallOutputPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string; detail?: 'low' | 'high' | 'auto' }
  | { type: 'input_file'; filename: string; file_data: string }

interface OpenaiFunctionCallOutputItem {
  type: 'function_call_output'
  call_id: string
  output: string | OpenaiFunctionCallOutputPart[]
}

interface OpenaiReasoningItem {
  type: 'reasoning'
  id?: string
  summary: Array<{ type: 'summary_text'; text: string }>
  content?: unknown[]
  encrypted_content?: string
}

export type OpenaiInputItem =
  | OpenaiMessageItem
  | OpenaiFunctionCallItem
  | OpenaiFunctionCallOutputItem
  | OpenaiReasoningItem
  | OpenaiToolSearchCallItem
  | OpenaiToolSearchOutputItem
  | OpenaiAdditionalToolsItem

export interface OpenaiResponsesRequest {
  model: string
  instructions?: string
  input: OpenaiInputItem[]
  tools?: Array<OpenaiFunctionTool | OpenaiWebSearchTool | OpenaiToolSearchTool>
  tool_choice?: 'auto' | 'none' | ResponsesNamedToolChoice
  parallel_tool_calls?: boolean
  reasoning?: { effort?: string; summary?: 'auto' | 'concise' | 'detailed' }
  store: boolean
  stream: true
  include?: string[]
  prompt_cache_key?: string
  text?: {
    verbosity?: 'low' | 'medium' | 'high'
    format?: {
      type: 'json_schema'
      name: string
      schema: { [key: string]: unknown }
      strict?: boolean
    }
  }
  max_output_tokens?: number
  max_tool_calls?: number
}


export interface OpenaiUsage {
  serviceTier?: 'fast' | 'priority'
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  cacheWriteInputTokens?: number
  cacheWrite12hInputTokens?: number
  reasoningOutputTokens?: number
}

export interface OpenaiCompletedToolCall {
  callId: string
  itemId?: string
  name: string
  argumentsRaw: string
  arguments?: unknown
  malformed: boolean
}

export type OpenaiFinishReason = 'completed' | 'tool_calls' | 'max_output_tokens' | 'content_filter' | 'other-incomplete'

export interface OpenaiFault {
  kind:
    | 'http-error'
    | 'api-error'
    | 'response-failed'
    | 'truncated-stream'
    | 'timeout'
    | 'cancelled'
    | 'transport-error'
    | 'usage-limit'
  code: string
  message: string
  wireMessage?: string
  capturePath?: string
  retryable: boolean
  silentMs?: number
  inStream?: true
  resetsAtMs?: number
  stated?: true
  retryAfterMs?: number
  retryBeyondClock?: true
  status?: number
  forensics?: StreamCutForensicsV1
  outage?: OutageCause
}

interface OpenaiInputTransformation {
  id: string
  action: string
  reason: string
  type: string
}

const PROVIDER_WORD_LIMIT = 64
const TRANSFORMATION_ROWS_LISTED = 32
const TRANSFORMATION_WORDS_TALLIED = 8

function providerWord(value: unknown, absent: string): string {
  if (typeof value !== 'string') return absent
  const clean = value.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
  return clean === '' ? absent : clean.slice(0, PROVIDER_WORD_LIMIT).toWellFormed()
}

function readInputTransformations(response: Record<string, unknown> | undefined): OpenaiInputTransformation[] {
  const rows = Array.isArray(response?.input_transformations) ? response.input_transformations : []
  const out: OpenaiInputTransformation[] = []
  for (const raw of rows) {
    const row = asRecord(raw)
    if (!row) continue
    out.push({
      id: providerWord(row.id, 'unnamed'),
      action: providerWord(row.action, 'removed'),
      reason: providerWord(row.reason, 'unstated'),
      type: providerWord(row.type, 'reasoning'),
    })
  }
  return out
}

function tallyWords(words: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  const ranked = [...counts].sort((a, b) => b[1] - a[1])
  const rest = ranked.slice(TRANSFORMATION_WORDS_TALLIED).reduce((sum, [, count]) => sum + count, 0)
  return [...ranked.slice(0, TRANSFORMATION_WORDS_TALLIED).map(([word, count]) => `${word} ${count}`), ...(rest > 0 ? [`others ${rest}`] : [])].join(', ')
}

export function inputTransformationsLine(model: string, rows: readonly OpenaiInputTransformation[]): string {
  const reasoning = rows.filter(row => row.type === 'reasoning')
  const others = rows.filter(row => row.type !== 'reasoning')
  const counted = [
    ...(reasoning.length > 0 ? [`${reasoning.length} reasoning item${reasoning.length === 1 ? '' : 's'}`] : []),
    ...(others.length > 0 ? [`${others.length} item${others.length === 1 ? '' : 's'} of another type (${tallyWords(others.map(row => row.type))})`] : []),
  ].join(' and ')
  const listed = rows.slice(0, TRANSFORMATION_ROWS_LISTED).map(row => `${row.type === 'reasoning' ? '' : `${row.type} `}${row.id} ${row.action} ${row.reason}`)
  const more = rows.length - listed.length
  return `[openai] input_transformations on ${model}: the provider lists ${counted} of this request (${tallyWords(rows.map(row => row.action))}; ${tallyWords(rows.map(row => row.reason))}): ${listed.join('; ')}${more > 0 ? `; and ${more} more` : ''}`
}

export type OpenaiStreamEvent =
  | { type: 'response-id'; id: string }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'text-delta'; text: string }
  | { type: 'refusal-delta'; text: string }
  | { type: 'text-item-start'; phase?: TextPhase }
  | { type: 'text-item-done'; phase?: TextPhase }
  | { type: 'tool-args-start'; itemId: string; callId: string; name: string }
  | { type: 'tool-args-delta'; itemId: string; delta: string }
  | { type: 'tool-args-done'; itemId: string; argsRaw: string }
  | { type: 'usage'; usage: OpenaiUsage }
  | { type: 'web-search-call'; id: string; query?: string }
  | {
      type: 'finish'
      reason: OpenaiFinishReason
      toolCalls: OpenaiCompletedToolCall[]
      webSearchCalls: Array<{ id: string; query?: string }>
      citations: Array<{ url: string; title: string }>
      reasoningItems: OpenaiReasoningItem[]
      orderedItems: OpenaiInputItem[]
      finalText: string
      refusalText: string
      unknownItemTypes: string[]
      incompleteDetail?: string
      responseId?: string
      inputTransformations?: OpenaiInputTransformation[]
    }
  | {
      type: 'stream-fault'
      fault: OpenaiFault
      settledItems?: OpenaiInputItem[]
    }

interface OpenaiFailureCaptureContext {
  request?: unknown
  headers?: Record<string, string>
  url?: string
}

function formatExtraBodyClause(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.replace(/[{}]/g, '').trim()
    return trimmed === '' ? undefined : trimmed
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map(item => {
        const rec = asRecord(item)
        if (rec !== undefined) {
          const loc = Array.isArray(rec.loc) ? rec.loc.map(String).join('.') : typeof rec.loc === 'string' ? rec.loc : undefined
          const msg = typeof rec.msg === 'string' ? rec.msg : typeof rec.message === 'string' ? rec.message : undefined
          if (loc && msg) return `${loc}: ${msg}`
          if (msg) return msg
        }
        return typeof item === 'string' ? item : undefined
      })
      .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
    return parts.length > 0 ? parts.join('; ').replace(/[{}]/g, '').trim() : undefined
  }
  return undefined
}

export function mapOpenaiHttpFailure(
  status: number,
  body: unknown,
  headers?: { get(name: string): string | null } | null,
  capture?: OpenaiFailureCaptureContext | OpenaiResponsesRequest,
): OpenaiFault {
  const o = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : undefined
  const err =
    typeof o?.error === 'object' && o.error !== null ? (o.error as Record<string, unknown>) : undefined
  const code = typeof err?.code === 'string' ? err.code : undefined
  const errType = typeof err?.type === 'string' ? err.type : undefined
  const rawPrimary =
    err?.message ??
    (typeof o?.detail === 'string' ? o.detail : formatExtraBodyClause(o?.detail)) ??
    (typeof o?.message === 'string' ? o.message : undefined) ??
    (typeof o?.error === 'string' ? o.error : undefined) ??
    `HTTP ${status}`
  const primary = String(rawPrimary)
  const extraParts: string[] = []
  if (status >= 400 && status < 500 && status !== 429) {
    for (const candidate of [err?.detail, err?.details, o?.detail, o?.message]) {
      const text = formatExtraBodyClause(candidate)
      if (text !== undefined && text !== primary && !primary.includes(text) && !extraParts.includes(text)) {
        extraParts.push(text)
      }
    }
    const param = formatExtraBodyClause(err?.param ?? o?.param)
    if (param !== undefined && !primary.includes(param) && !extraParts.some(p => p.includes(param))) {
      extraParts.push(`param ${param}`)
    }
  }
  const wireMessage = extraParts.length > 0 ? `${primary} — ${extraParts.join('; ')}` : primary
  const retryable = isTemporaryStreamError({ code, type: errType, error_type: o?.error_type ?? err?.error_type ?? asRecord(err?.metadata)?.error_type, message: wireMessage, status })
  const beyond = retryBeyondClock(headers)
  if (beyond && (status === 429 || retryable)) {
    return {
      kind: status === 429 ? 'usage-limit' : 'http-error',
      code: code || errType ? `openai-${code ?? errType}` : `http-${status}`,
      message: `${status === 429 ? 'rate limited — ' : ''}${beyond} — ${wireMessage}`,
      retryable: false,
      retryBeyondClock: true,
      status,
    }
  }
  if (status === 429) {
    const now = Date.now()
    const retryAfterHeader = headers?.get('retry-after') ?? undefined
    const asked = retryAfterHeaderMs(retryAfterHeader) ?? (retryAfterSaysNow(retryAfterHeader, now) ? 0 : undefined)
    const bodySeconds = err?.resets_in_seconds ?? o?.resets_in_seconds
    const seconds = typeof bodySeconds === 'number' && Number.isFinite(bodySeconds) && bodySeconds >= 0 ? bodySeconds : undefined
    const planType = err?.plan_type ?? o?.plan_type
    const bands = ['primary', 'secondary'].map(name => ({
      name,
      minutes: Number(headers?.get(`x-codex-${name}-window-minutes`)),
      used: Number(headers?.get(`x-codex-${name}-used-percent`)),
    }))
    const reached = bands.filter(b => Number.isFinite(b.used) && b.used >= 100)
    const planNamed = code === 'usage_limit_reached' || errType === 'usage_limit_reached' || (typeof planType === 'string' && planType !== '') || reached.length > 0
    const shortBodyWait = seconds !== undefined && seconds <= 3600
    let waitMs = asked ?? (seconds !== undefined ? seconds * 1000 : undefined)
    if (waitMs === undefined && planNamed) {
      const weekly = /\bweek(?:ly)?\b|\b7[ -]?days?\b/i.test(wireMessage)
      const short = /\b5[ -]?(?:h|hours?)\b/i.test(wireMessage)
      const named = weekly
        ? bands.find(b => Number.isFinite(b.minutes) && b.minutes >= 6 * 24 * 60)?.name ?? 'secondary'
        : short ? bands.find(b => b.minutes === 5 * 60)?.name ?? 'primary' : undefined
      const stated = bands.filter(b => headers?.get(`x-codex-${b.name}-reset-after-seconds`))
      const selected = named ?? (reached.length === 1 ? reached[0]!.name : stated.length === 1 ? stated[0]!.name : undefined)
      if (selected !== undefined) {
        const rawReset = headers?.get(`x-codex-${selected}-reset-after-seconds`)
        const resetSeconds = rawReset ? Number(rawReset) : Number.NaN
        if (Number.isFinite(resetSeconds) && resetSeconds >= 0) waitMs = resetSeconds * 1000
      }
    }
    if (waitMs === undefined) {
      for (const header of ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
        const raw = headers?.get(header)
        const resetSeconds = raw ? Number(raw) : Number.NaN
        if (Number.isFinite(resetSeconds) && resetSeconds > 0) {
          waitMs = resetSeconds * 1000
          break
        }
      }
    }
    const isWindow = asked === undefined && !shortBodyWait && planNamed
    const label = typeof planType === 'string' && planType !== '' ? planType : 'usage'
    const words = isWindow
      ? `the ${label} window is reached${waitMs !== undefined ? ` — resets in ${providerWaitWords(waitMs)}` : ' — no reset stated'}`
      : waitMs === 0
        ? 'rate limited — the provider says retry now'
        : `rate limited${waitMs !== undefined ? ` — the provider asks for ${providerWaitWords(waitMs)}` : ''}`
    return {
      kind: 'usage-limit',
      code: code || errType ? `openai-${code ?? errType}` : 'http-429',
      message: `${words} — ${wireMessage}`,
      retryable,
      ...(waitMs !== undefined ? { resetsAtMs: now + waitMs, retryAfterMs: waitMs } : {}),
      ...(planNamed && asked === undefined ? { stated: true as const } : {}),
      status,
    }
  }
  const captureContext: OpenaiFailureCaptureContext | undefined =
    capture !== undefined && typeof capture === 'object' && capture !== null && 'request' in capture
      ? (capture as OpenaiFailureCaptureContext)
      : capture !== undefined
        ? { request: capture }
        : undefined
  const capturePath =
    status >= 400 &&
    status < 500 &&
    status !== 401 &&
    status !== 402 &&
    status !== 403 &&
    captureContext?.request !== undefined &&
    getOwnerContext()?.relay === undefined &&
    !isSelfRecovering4xx(status, code, wireMessage, captureContext.request)
      ? captureRejectedOpenaiRequest({
          status,
          request: captureContext.request,
          ...(captureContext.headers !== undefined ? { headers: captureContext.headers } : {}),
          ...(captureContext.url !== undefined ? { url: captureContext.url } : {}),
          responseBody: body,
        })
      : null
  const message = capturePath ? `${wireMessage} (request captured: ${capturePath})` : wireMessage
  if (code || errType) {
    return {
      kind: 'api-error',
      code: `openai-${code ?? errType}`,
      message,
      ...(wireMessage !== message ? { wireMessage } : {}),
      ...(capturePath ? { capturePath } : {}),
      retryable,
      status,
    }
  }
  return {
    kind: 'http-error',
    code: `http-${status}`,
    message,
    ...(wireMessage !== message ? { wireMessage } : {}),
    ...(capturePath ? { capturePath } : {}),
    retryable,
    status,
  }
}

function isSelfRecovering4xx(
  status: number,
  code: string | undefined,
  wireMessage: string,
  request: unknown,
): boolean {
  if (status !== 400) return false
  if (code === 'invalid_value' && /Invalid value: '[^']+'\. Supported values are: /.test(wireMessage)) {
    return true
  }
  const reqObj = asRecord(request)
  if (
    reqObj !== undefined &&
    Array.isArray(reqObj.input) &&
    /encrypted reasoning or compaction content from multiple providers/i.test(wireMessage) &&
    reqObj.input.some(item => {
      const rec = asRecord(item)
      return rec?.type === 'reasoning' && typeof rec.encrypted_content === 'string'
    })
  ) {
    return true
  }
  if (/prompt_cache_breakpoint/.test(wireMessage) && requestCarriesCacheBreakpoint(request)) {
    return true
  }
  if (
    Array.isArray(reqObj?.tools) &&
    /tool_search|defer_loading/i.test(wireMessage) &&
    reqObj.tools.some(t => asRecord(t)?.type === 'tool_search')
  ) {
    return true
  }
  return false
}


function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined
}

function readMessagePhase(item: Record<string, unknown>): TextPhase | undefined {
  return item.phase === 'commentary' || item.phase === 'final_answer' ? item.phase : undefined
}

type ArgSchema = Record<string, unknown>

const ARG_SCHEMA_ARMS = ['anyOf', 'oneOf', 'allOf'] as const

function objectArmsOf(schemas: readonly ArgSchema[]): ArgSchema[] {
  const arms: ArgSchema[] = []
  const visit = (node: ArgSchema, depth: number): void => {
    if (depth > 8) return
    if (asRecord(node.properties) !== undefined) {
      arms.push(node)
      return
    }
    for (const key of ARG_SCHEMA_ARMS) {
      const list = node[key]
      if (!Array.isArray(list)) continue
      for (const arm of list) {
        const record = asRecord(arm)
        if (record !== undefined) visit(record, depth + 1)
      }
    }
  }
  for (const schema of schemas) visit(schema, 0)
  return arms
}

function itemSchemasOf(schemas: readonly ArgSchema[]): ArgSchema[] {
  const items: ArgSchema[] = []
  const visit = (node: ArgSchema, depth: number): void => {
    if (depth > 8) return
    const own = asRecord(node.items)
    if (own !== undefined) items.push(own)
    for (const key of ARG_SCHEMA_ARMS) {
      const list = node[key]
      if (!Array.isArray(list)) continue
      for (const arm of list) {
        const record = asRecord(arm)
        if (record !== undefined) visit(record, depth + 1)
      }
    }
  }
  for (const schema of schemas) visit(schema, 0)
  return items
}

function openToExtraKeys(arm: ArgSchema): boolean {
  return arm.additionalProperties === true || asRecord(arm.additionalProperties) !== undefined
}

function stripNullsBySchemas(value: unknown, schemas: readonly ArgSchema[], depth: number): unknown {
  if (depth > 32) return value
  if (Array.isArray(value)) {
    const items = itemSchemasOf(schemas)
    return items.length === 0 ? value : value.map(item => stripNullsBySchemas(item, items, depth + 1))
  }
  const record = asRecord(value)
  if (record === undefined) return value
  const arms = objectArmsOf(schemas)
  if (arms.length === 0) return value
  const out: Record<string, unknown> = {}
  for (const [key, v] of Object.entries(record)) {
    const declaring = arms.filter(arm => Object.prototype.hasOwnProperty.call(arm.properties as ArgSchema, key))
    if (v === null) {
      if (declaring.length === 0) {
        if (arms.some(openToExtraKeys)) out[key] = v
        continue
      }
      const optionalSomewhere = declaring.some(arm => !(Array.isArray(arm.required) && arm.required.includes(key)))
      if (!optionalSomewhere) out[key] = v
      continue
    }
    const children = declaring.map(arm => asRecord((arm.properties as ArgSchema)[key])).filter((child): child is ArgSchema => child !== undefined)
    out[key] = children.length === 0 ? v : stripNullsBySchemas(v, children, depth + 1)
  }
  return out
}

export function stripNullArgs(parsed: unknown, schema?: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return parsed
  const root = asRecord(schema)
  if (root !== undefined && objectArmsOf([root]).length > 0) return stripNullsBySchemas(parsed, [root], 0)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (v !== null) out[k] = v
  }
  return out
}

function parseToolCall(item: Record<string, unknown>): OpenaiCompletedToolCall {
  const rawArgs = typeof item.arguments === 'string' ? item.arguments : ''
  const callId = typeof item.call_id === 'string' ? item.call_id : ''
  const name = typeof item.name === 'string' ? item.name : ''
  let parsed: unknown
  let malformed = false
  const raw = rawArgs.trim() === '' ? '{}' : rawArgs
  try {
    parsed = stripNullArgs(JSON.parse(raw))
  } catch {
    malformed = true
  }
  if (!callId || !name) malformed = true
  return {
    callId: callId || `missing-call-id`,
    ...(typeof item.id === 'string' ? { itemId: item.id } : {}),
    name,
    argumentsRaw: rawArgs,
    ...(malformed ? {} : { arguments: parsed }),
    malformed,
  }
}

function parseReasoningItem(item: Record<string, unknown>): OpenaiReasoningItem {
  const summaryRaw = Array.isArray(item.summary) ? item.summary : []
  const summary: OpenaiReasoningItem['summary'] = []
  for (const s of summaryRaw) {
    const rec = asRecord(s)
    if (rec?.type === 'summary_text' && typeof rec.text === 'string') {
      summary.push({ type: 'summary_text', text: rec.text })
    }
  }
  return {
    type: 'reasoning',
    ...(typeof item.id === 'string' ? { id: item.id } : {}),
    summary,
    ...(Array.isArray(item.content) ? { content: item.content } : {}),
    ...(typeof item.encrypted_content === 'string'
      ? { encrypted_content: item.encrypted_content }
      : {}),
  }
}

function parseUsage(usage: Record<string, unknown>, tier: unknown): OpenaiUsage {
  const inputDetails = asRecord(usage.input_tokens_details)
  const outputDetails = asRecord(usage.output_tokens_details)
  const writeDetails = asRecord(inputDetails?.cache_write_tokens_details)
  const written30m = typeof writeDetails?.ttl_30m_tokens === 'number' ? writeDetails.ttl_30m_tokens : undefined
  const written12h = typeof writeDetails?.ttl_12h_tokens === 'number' ? writeDetails.ttl_12h_tokens : undefined
  const written =
    typeof inputDetails?.cache_write_tokens === 'number'
      ? inputDetails.cache_write_tokens
      : written30m !== undefined || written12h !== undefined
        ? (written30m ?? 0) + (written12h ?? 0)
        : undefined
  return {
    ...(tier === 'fast' || tier === 'priority' ? { serviceTier: tier } : {}),
    inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
    outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
    ...(typeof inputDetails?.cached_tokens === 'number'
      ? { cachedInputTokens: inputDetails.cached_tokens }
      : {}),
    ...(written !== undefined ? { cacheWriteInputTokens: written } : {}),
    ...(written12h !== undefined ? { cacheWrite12hInputTokens: written12h } : {}),
    ...(typeof outputDetails?.reasoning_tokens === 'number'
      ? { reasoningOutputTokens: outputDetails.reasoning_tokens }
      : {}),
  }
}

let bareStreamErrors = 0

const ordinal = (n: number): string => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`)

function bareStreamErrorFault(nth: number): OpenaiFault {
  return {
    kind: 'response-failed',
    code: 'openai-stream-error',
    message: `the provider ended the stream with an error carrying no reason — no code, no message (the ${ordinal(nth)} this session)`,
    retryable: true,
  }
}

function finishReasonOf(
  terminal: 'response.completed' | 'response.failed' | 'response.incomplete',
  response: Record<string, unknown> | undefined,
  toolCalls: number,
): { reason: OpenaiFinishReason; incompleteDetail: string | undefined } {
  let reason: OpenaiFinishReason
  let incompleteDetail: string | undefined
  if (terminal === 'response.incomplete') {
    const details = asRecord(response?.incomplete_details)
    const raw = typeof details?.reason === 'string' ? details.reason : ''
    incompleteDetail = raw === '' ? 'no reason stated' : raw
    reason =
      raw === 'max_output_tokens'
        ? 'max_output_tokens'
        : raw === 'content_filter'
          ? 'content_filter'
          : 'other-incomplete'
  } else {
    reason = toolCalls > 0 ? 'tool_calls' : 'completed'
  }
  return { reason, incompleteDetail }
}

export class ResponsesStreamFold {
  finished = false
  private bareStreamError: OpenaiFault | null = null
  takeBareStreamError(): OpenaiFault | null {
    const held = this.bareStreamError
    this.bareStreamError = null
    return held
  }
  settledItems(): OpenaiInputItem[] {
    return [...this.orderedItems]
  }
  private responseId: string | undefined
  private toolCalls: OpenaiCompletedToolCall[] = []
  private argDeltas = new Map<string, string>()
  private toolIdentity = new Map<string, { callId: string; name: string }>()
  private reasoningItems: OpenaiReasoningItem[] = []
  private orderedItems: OpenaiInputItem[] = []
  private textParts: string[] = []
  private refusalParts: string[] = []
  private pendingRefusalChars = 0
  private unknownItemTypes = new Set<string>()
  private webSearchCalls: Array<{ id: string; query?: string }> = []
  private citations: Array<{ url: string; title: string }> = []
  private citationUrls = new Set<string>()
  private usage: OpenaiUsage | undefined
  private streamedTextChars = 0
  private settledTextChars = 0
  private reasoningTextStreamed = new Set<string>()
  private summaries = new Map<string, { index: number; parts: Map<number, string> }>()
  private summaryTail = ''

  private appendSummary(out: OpenaiStreamEvent[], parts: Map<number, string>, index: number, value: unknown, complete: boolean): void {
    if (typeof value !== 'string' || value === '') return
    const prior = parts.get(index) ?? ''
    if (complete && !value.startsWith(prior)) return
    const text = complete ? value.slice(prior.length) : value
    if (!text) return
    parts.set(index, prior + text)
    let gap = ''
    if (!prior && this.summaryTail) {
      const boundary = this.summaryTail + text.slice(0, 2)
      if (!boundary.includes('\n\n')) gap = this.summaryTail.endsWith('\n') || text.startsWith('\n') ? '\n' : '\n\n'
    }
    out.push({ type: 'reasoning-delta', text: gap + text })
    this.summaryTail = (this.summaryTail + text).slice(-2)
  }

  fold(parsed: unknown): OpenaiStreamEvent[] {
    const out: OpenaiStreamEvent[] = []
    const o = asRecord(parsed)
    if (!o) return out
    const eventType = typeof o.type === 'string' ? o.type : ''

    switch (eventType) {
      case 'response.created': {
        const response = asRecord(o.response)
        const id = typeof response?.id === 'string' ? response.id : undefined
        if (id && !this.responseId) {
          this.responseId = id
          out.push({ type: 'response-id', id })
        }
        break
      }
      case 'response.output_text.delta': {
        if (typeof o.delta === 'string' && o.delta !== '') {
          this.summaryTail = ''
          this.streamedTextChars += o.delta.length
          out.push({ type: 'text-delta', text: o.delta })
        }
        break
      }
      case 'response.reasoning_summary_part.added':
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_summary_text.done':
      case 'response.reasoning_summary_part.done': {
        const id = typeof o.item_id === 'string' ? o.item_id : ''
        const summary = this.summaries.get(id) ?? { index: 0, parts: new Map<number, string>() }
        this.summaries.set(id, summary)
        if (typeof o.summary_index === 'number') summary.index = o.summary_index
        else if (eventType === 'response.reasoning_summary_part.added') summary.index = summary.parts.size
        if (eventType === 'response.reasoning_summary_part.added') break
        const part = asRecord(o.part)
        const delta = eventType === 'response.reasoning_summary_text.delta'
        const text = delta ? o.delta : eventType === 'response.reasoning_summary_text.done' ? o.text : part?.type === 'summary_text' ? part.text : undefined
        this.appendSummary(out, summary.parts, summary.index, text, !delta)
        break
      }
      case 'response.reasoning_text.delta': {
        if (typeof o.delta === 'string' && o.delta !== '') {
          if (typeof o.item_id === 'string') this.reasoningTextStreamed.add(o.item_id)
          out.push({ type: 'reasoning-delta', text: o.delta })
        }
        break
      }
      case 'response.refusal.delta': {
        if (typeof o.delta === 'string' && o.delta !== '') {
          this.pendingRefusalChars += o.delta.length
          out.push({ type: 'refusal-delta', text: o.delta })
        }
        break
      }
      case 'response.output_item.added': {
        const item = asRecord(o.item)
        if (item?.type === 'message' || item?.type === 'function_call') this.summaryTail = ''
        if (item?.type === 'function_call') {
          const itemId = typeof item.id === 'string' ? item.id : ''
          const callId = typeof item.call_id === 'string' ? item.call_id : ''
          const name = typeof item.name === 'string' ? item.name : ''
          if (itemId && callId && name) {
            this.toolIdentity.set(itemId, { callId, name })
            out.push({ type: 'tool-args-start', itemId, callId, name })
          }
        } else if (item?.type === 'message') {
          const phase = readMessagePhase(item)
          out.push({ type: 'text-item-start', ...(phase ? { phase } : {}) })
        }
        break
      }
      case 'response.function_call_arguments.delta': {
        const itemId = typeof o.item_id === 'string' ? o.item_id : ''
        const delta = typeof o.delta === 'string' ? o.delta : ''
        if (itemId && delta) {
          this.argDeltas.set(itemId, (this.argDeltas.get(itemId) ?? '') + delta)
          if (this.toolIdentity.has(itemId)) {
            out.push({ type: 'tool-args-delta', itemId, delta })
          }
        }
        return out
      }
      case 'response.output_item.done': {
        const item = asRecord(o.item)
        const itemType = typeof item?.type === 'string' ? item.type : ''
        if (!item) break
        if (itemType === 'function_call') {
          const itemId = typeof item.id === 'string' ? item.id : ''
          const doneArgs = typeof item.arguments === 'string' ? item.arguments.trim() : ''
          if (doneArgs === '' && itemId && this.argDeltas.has(itemId)) {
            item.arguments = this.argDeltas.get(itemId)!
          }
          if (itemId) this.argDeltas.delete(itemId)
          const call = parseToolCall(item)
          this.toolCalls.push(call)
          if (itemId && this.toolIdentity.has(itemId)) {
            this.toolIdentity.delete(itemId)
            out.push({ type: 'tool-args-done', itemId, argsRaw: call.argumentsRaw })
          }
          if (!call.malformed) {
            this.orderedItems.push({
              type: 'function_call',
              call_id: call.callId,
              name: call.name,
              arguments: call.argumentsRaw.trim() === '' ? '{}' : call.argumentsRaw,
              ...(call.itemId ? { id: call.itemId } : {}),
            })
          }
        } else if (itemType === 'reasoning') {
          const reasoning = parseReasoningItem(item)
          this.reasoningItems.push(reasoning)
          this.orderedItems.push(reasoning)
          const itemId = typeof item.id === 'string' ? item.id : ''
          const key = this.summaries.has(itemId) ? itemId : ''
          const parts = this.summaries.get(key)?.parts ?? new Map<number, string>()
          this.summaries.delete(key)
          if (!this.reasoningTextStreamed.has(itemId)) {
            reasoning.summary.forEach((part, index) => this.appendSummary(out, parts, index, part.text, true))
          }
          if (parts.size === 0 && !this.reasoningTextStreamed.has(itemId)) {
            for (const part of Array.isArray(item.content) ? item.content : []) {
              const rec = asRecord(part)
              if (rec?.type === 'reasoning_text' && typeof rec.text === 'string' && rec.text !== '') {
                out.push({ type: 'reasoning-delta', text: rec.text })
              }
            }
          }
          if (itemId) this.reasoningTextStreamed.delete(itemId)
        } else if (itemType === 'message') {
          this.summaryTail = ''
          const content = Array.isArray(item.content) ? item.content : []
          const itemTexts: string[] = []
          for (const part of content) {
            const rec = asRecord(part)
            if (rec?.type === 'output_text' && typeof rec.text === 'string') {
              this.textParts.push(rec.text)
              itemTexts.push(rec.text)
              for (const raw of Array.isArray(rec.annotations) ? rec.annotations : []) {
                const annotation = asRecord(raw)
                if (annotation?.type === 'url_citation' && typeof annotation.url === 'string') {
                  this.addCitation(annotation.url, typeof annotation.title === 'string' ? annotation.title : '')
                }
              }
            } else if (rec?.type === 'refusal' && typeof rec.refusal === 'string') {
              this.refusalParts.push(rec.refusal)
              const suffix = rec.refusal.slice(this.pendingRefusalChars)
              this.pendingRefusalChars = Math.max(0, this.pendingRefusalChars - rec.refusal.length)
              if (suffix !== '') out.push({ type: 'refusal-delta', text: suffix })
            }
          }
          const joinedItemText = itemTexts.join('')
          if (joinedItemText.length > 0) {
            const alreadyStreamed = Math.max(
              0,
              Math.min(joinedItemText.length, this.streamedTextChars - this.settledTextChars),
            )
            const unstreamed = joinedItemText.slice(alreadyStreamed)
            if (unstreamed !== '') {
              this.streamedTextChars += unstreamed.length
              out.push({ type: 'text-delta', text: unstreamed })
            }
            this.settledTextChars += joinedItemText.length
          }
          const phase = readMessagePhase(item)
          if (itemTexts.length > 0) {
            this.orderedItems.push({
              type: 'message',
              role: 'assistant',
              content: itemTexts.map(text => ({ type: 'output_text' as const, text })),
              ...(phase ? { phase } : {}),
            })
          }
          out.push({ type: 'text-item-done', ...(phase ? { phase } : {}) })
        } else if (itemType === 'web_search_call') {
          const id = typeof item.id === 'string' && item.id !== '' ? item.id : `ws_${this.webSearchCalls.length + 1}`
          const action = asRecord(item.action)
          const query = typeof action?.query === 'string' && action.query !== '' ? action.query : undefined
          this.webSearchCalls.push({ id, ...(query !== undefined ? { query } : {}) })
          out.push({ type: 'web-search-call', id, ...(query !== undefined ? { query } : {}) })
        } else if (itemType === 'tool_search_call' || itemType === 'tool_search_output') {
          this.orderedItems.push({ ...item, type: itemType } as OpenaiToolSearchCallItem | OpenaiToolSearchOutputItem)
        } else if (itemType !== '') {
          this.unknownItemTypes.add(itemType)
        }
        break
      }
      case 'response.output_text.annotation.added': {
        const annotation = asRecord(o.annotation)
        if (annotation?.type === 'url_citation' && typeof annotation.url === 'string') {
          this.addCitation(annotation.url, typeof annotation.title === 'string' ? annotation.title : '')
        }
        break
      }
      case 'response.completed':
      case 'response.failed':
      case 'response.incomplete': {
        this.bareStreamError = null
        const response = asRecord(o.response)
        const usage = asRecord(response?.usage)
        if (usage) {
          this.usage = parseUsage(usage, response?.service_tier)
          out.push({ type: 'usage', usage: this.usage })
        }
        if (eventType === 'response.failed') {
          const error = asRecord(response?.error)
          const code = typeof error?.code === 'string' || typeof error?.code === 'number' ? String(error.code) : 'response-failed'
          out.push({
            type: 'stream-fault',
            fault: {
              kind: 'response-failed',
              code: `openai-${code}`,
              message: String(error?.message ?? 'the provider marked the response failed'),
              retryable: isTemporaryStreamError({ ...error, error_type: response?.error_type ?? error?.error_type ?? asRecord(error?.metadata)?.error_type }),
              inStream: true,
              ...(typeof error?.code === 'number' ? { status: error.code } : {}),
            },
          })
        }
        this.finished = true
        out.push(this.buildFinish(eventType, response))
        break
      }
      case 'response.error':
      case 'error': {
        try {
          logForDebugging(`[openai-wire] raw stream error event: ${JSON.stringify(o)}`)
        } catch {
          logForDebugging('[openai-wire] raw stream error event: <unserializable>')
        }
        const error = asRecord(o.error) ?? o
        const hadCode = typeof error.code === 'string' || typeof error.code === 'number'
        const code = hadCode ? String(error.code) : 'stream-error'
        const hadMessage = error.message !== undefined && error.message !== null
        const type = error === o ? undefined : error.type
        const errorType = o.error_type ?? error.error_type ?? asRecord(error.metadata)?.error_type
        if (!hadCode && !hadMessage && typeof type !== 'string' && typeof errorType !== 'string') {
          bareStreamErrors += 1
          this.bareStreamError = bareStreamErrorFault(bareStreamErrors)
          break
        }
        out.push({
          type: 'stream-fault',
          fault: {
            kind: 'response-failed',
            code: `openai-${code}`,
            message: hadMessage ? String(error.message) : 'the provider sent a stream error event with no message',
            retryable: isTemporaryStreamError({ ...error, type, error_type: errorType }),
            inStream: true,
            ...(typeof error.code === 'number' ? { status: error.code } : {}),
          },
        })
        break
      }
      default:
        break
    }
    return out
  }

  private buildFinish(
    terminal: 'response.completed' | 'response.failed' | 'response.incomplete',
    response: Record<string, unknown> | undefined,
  ): Extract<OpenaiStreamEvent, { type: 'finish' }> {
    const { reason, incompleteDetail } = finishReasonOf(terminal, response, this.toolCalls.length)
    const inputTransformations = readInputTransformations(response)
    return {
      type: 'finish',
      reason,
      toolCalls: [...this.toolCalls],
      reasoningItems: [...this.reasoningItems],
      orderedItems: [...this.orderedItems],
      finalText: this.textParts.join(''),
      refusalText: this.refusalParts.join(''),
      unknownItemTypes: [...this.unknownItemTypes],
      webSearchCalls: [...this.webSearchCalls],
      citations: [...this.citations],
      ...(incompleteDetail !== undefined ? { incompleteDetail } : {}),
      ...(this.responseId ? { responseId: this.responseId } : {}),
      ...(inputTransformations.length > 0 ? { inputTransformations } : {}),
    }
  }

  private addCitation(url: string, title: string): void {
    if (this.citationUrls.has(url)) return
    this.citationUrls.add(url)
    this.citations.push({ url, title })
  }
}
