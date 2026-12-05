import type { SignInModel } from '../signIn.js'

export type InferenceRegion = 'global' | 'us' | 'eu'

const VERSION = '1.7.1'
export const DROID = 'You are Droid, an AI software engineering agent built by Factory.'
const OPENAI_PLATFORM = 'org-bHuLtG1fGmYk5YaOihAAXFBw'
const LOCKED_UPSTREAMS: ReadonlySet<string> = new Set(['xai', 'google'])
const OPENAI_UPSTREAMS: ReadonlySet<string> = new Set(['openai', 'azure_openai'])

export const RESPONSES = /^(?:gpt-|grok-)/
export const GEMINI = /^gemini-/

export const SEATS: readonly { model: SignInModel; upstreams: Readonly<Partial<Record<InferenceRegion, string>>> }[] = [
  { model: { id: 'kimi-k3', contextWindow: 196608, maxOutputTokens: 65536, images: true, efforts: ['low', 'high', 'max'] }, upstreams: { global: 'fireworks', us: 'baseten' } },
  { model: { id: 'glm-5.3', contextWindow: 908928, maxOutputTokens: 131072, efforts: ['low', 'high', 'max'] }, upstreams: { global: 'fireworks', us: 'baseten', eu: 'mistral' } },
  { model: { id: 'gpt-6.1-sol', contextWindow: 922000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, upstreams: { global: 'openai', us: 'openai', eu: 'openai' } },
  { model: { id: 'gpt-6-luna', contextWindow: 922000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, upstreams: { global: 'openai', us: 'openai', eu: 'openai' } },
  { model: { id: 'gpt-5.5', contextWindow: 922000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh'] }, upstreams: { global: 'openai', us: 'openai', eu: 'openai' } },
  { model: { id: 'grok-4.7', contextWindow: 436644, maxOutputTokens: 63356, images: true, efforts: ['low', 'medium', 'high', 'xhigh'] }, upstreams: { global: 'xai', us: 'xai' } },
  { model: { id: 'gemini-3.8-flash', contextWindow: 1000000, maxOutputTokens: 65536, images: true, efforts: ['low', 'medium', 'high'] }, upstreams: { global: 'google', us: 'google', eu: 'google' } },
  { model: { id: 'gemini-3.1-pro-preview', contextWindow: 1000000, maxOutputTokens: 65536, images: true, efforts: ['low', 'medium', 'high'] }, upstreams: { global: 'google' } },
]

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function parsed(text: string): Row | undefined {
  try {
    return record(JSON.parse(text))
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

export function identityHeaders(org: string | undefined): Readonly<Record<string, string>> {
  return { 'user-agent': `factory-cli/${VERSION}`, 'x-client-version': VERSION, 'x-factory-client': 'cli', 'x-factory-request-surface': 'cli_tui', ...(org !== undefined ? { 'x-factory-org-id': org } : {}) }
}

export function upstreamOf(model: string, region: InferenceRegion): string {
  const seat = SEATS.find(each => each.model.id === model)
  const upstream = seat === undefined ? 'fireworks' : seat.upstreams[region]
  if (upstream === undefined) throw new Error(`Factory does not serve ${model} in this account's region; choose another model.`)
  return upstream
}

export async function sessionOf(key: unknown): Promise<string> {
  if (typeof key !== 'string' || key === '') return crypto.randomUUID()
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))).slice(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function withDroid(text: unknown): string {
  return typeof text === 'string' && text !== '' ? `${DROID}\n\n${text}` : DROID
}

function chatBody(body: Row, upstream: string): Row {
  const messages = (body.messages as unknown[]).map(record)
  const named = new Map<string, string>()
  for (const message of messages) for (const call of Array.isArray(message.tool_calls) ? message.tool_calls.map(record) : []) if (typeof call.id === 'string' && typeof record(call.function).name === 'string') named.set(call.id, String(record(call.function).name))
  const shaped = messages.map(message => (String(body.model).startsWith('kimi-') && message.role === 'tool' && message.name === undefined && typeof message.tool_call_id === 'string' && named.has(message.tool_call_id) ? { ...message, name: named.get(message.tool_call_id) } : message))
  const first = shaped[0]
  const system = first?.role === 'system' && typeof first.content === 'string' ? [{ ...first, content: withDroid(first.content) }, ...shaped.slice(1)] : [{ role: 'system', content: DROID }, ...shaped]
  return { ...body, messages: system, ...(typeof body.reasoning_effort === 'string' && upstream === 'fireworks' ? { reasoning_history: 'preserved' } : {}) }
}

function responsesBody(body: Row, upstream: string, session: string): Row {
  const model = String(body.model)
  const gpt = model.startsWith('gpt-')
  const tools = Array.isArray(body.tools) ? body.tools.map(tool => ({ ...record(tool), strict: false })) : []
  const reasoning = record(body.reasoning)
  const { max_output_tokens: _withheld, ...kept } = body
  return {
    ...(gpt ? kept : body),
    instructions: withDroid(body.instructions),
    ...(tools.length > 0 ? { tools, parallel_tool_calls: true, ...(gpt && body.tool_choice === undefined ? { tool_choice: 'auto' } : {}) } : {}),
    ...(typeof reasoning.effort === 'string' && !model.startsWith('grok-') ? { reasoning: { ...reasoning, summary: 'auto' } } : {}),
    ...(gpt ? { text: { ...record(body.text), verbosity: 'low' }, safety_identifier: session, ...(upstream === 'openai' ? { prompt_cache_retention: '24h' } : {}) } : {}),
  }
}

export function routingHeaders(upstream: string, session: string, answered: boolean): Readonly<Record<string, string>> {
  return {
    'x-api-provider': upstream,
    'x-provider-routing-source': answered || LOCKED_UPSTREAMS.has(upstream) ? 'session_lock' : 'registry_default',
    'x-session-id': session,
    'x-assistant-message-id': crypto.randomUUID(),
    ...(OPENAI_UPSTREAMS.has(upstream) ? { 'openai-platform': OPENAI_PLATFORM } : {}),
  }
}

export async function droidTurn(text: string, region: InferenceRegion): Promise<{ body: string; headers: Readonly<Record<string, string>> } | undefined> {
  const body = parsed(text)
  if (body === undefined || typeof body.model !== 'string') return undefined
  const upstream = upstreamOf(body.model, region)
  const session = await sessionOf(body.prompt_cache_key)
  const rows = Array.isArray(body.messages) ? body.messages : Array.isArray(body.input) ? body.input : []
  const answered = rows.some(row => record(row).role === 'assistant' || record(row).type === 'function_call')
  const shaped = Array.isArray(body.messages) ? chatBody(body, upstream) : responsesBody(body, upstream, session)
  return { body: JSON.stringify(shaped), headers: routingHeaders(upstream, session, answered) }
}
