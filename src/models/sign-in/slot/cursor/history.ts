import { createHash } from 'node:crypto'
import type { Message } from '../../../../engine/message-shapes/message.js'
import type { CompatChatRequest, CompatTool } from '../../../roads/openaicompat/compatChatClient.js'
import { bytes, encodeValue, fields, flag, join, message, raw, text, uint, type Json } from './proto.js'

export const PROVIDER = 'mercury'

export interface Kept {
  head: string
  checkpoint: Uint8Array
  blobs: Map<string, Uint8Array>
}

export interface Built {
  request: Uint8Array
  context: Uint8Array
  blobs: Map<string, Uint8Array>
  head: string
  resumed: boolean
}

export interface Routed {
  id: string
  name: string
  maxMode: boolean
  conversationId: string
}

interface Image {
  mime: string
  data: string
}

interface Call {
  id: string
  name: string
  args: { [key: string]: Json }
}

type Item = { role: 'user'; text: string; images: Image[] } | { role: 'assistant'; text: string; calls: Call[] } | { role: 'tool'; id: string; text: string; error: boolean }

type Part = { type?: unknown; text?: unknown; image_url?: { url?: unknown } }

const NO_SYSTEM = 'You are a helpful assistant.'
const RULE_FROM_USER = 2
const REBUILT: ReadonlySet<number> = new Set([1, 2, 8])
const UTF8 = new TextEncoder()

function digest(data: Uint8Array | string): Buffer {
  return createHash('sha256').update(data).digest()
}

export function steadyUuid(seed: string): string {
  const hex = digest(seed).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function callId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
}

function json(value: unknown): Json {
  const plain: unknown = JSON.parse(JSON.stringify(value ?? null) ?? 'null')
  return plain as Json
}

function argumentsOf(raw: string): { [key: string]: Json } {
  try {
    const parsed = json(JSON.parse(raw.trim() === '' ? '{}' : raw))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return {}
  }
}

function partsOf(content: unknown): { text: string; images: Image[] } {
  if (typeof content === 'string') return { text: content.toWellFormed(), images: [] }
  if (!Array.isArray(content)) return { text: '', images: [] }
  const texts: string[] = []
  const images: Image[] = []
  for (const part of content as Part[]) {
    if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
    else if (part.type === 'image_url') {
      const match = typeof part.image_url?.url === 'string' ? /^data:([^;,]+);base64,(.*)$/s.exec(part.image_url.url) : null
      if (match === null) throw new Error('Cursor takes an image only as a data address, not as an address on the web')
      images.push({ mime: match[1]!, data: match[2]! })
    }
  }
  return { text: texts.join('\n').toWellFormed(), images }
}

function failedCalls(messages: readonly Message[]): Set<string> {
  const failed = new Set<string>()
  for (const entry of messages) {
    if (entry.type !== 'user' || typeof entry.message.content === 'string') continue
    for (const block of entry.message.content) if (block.type === 'tool_result' && block.is_error === true) failed.add(callId(block.tool_use_id))
  }
  return failed
}

function itemsOf(request: CompatChatRequest, failed: ReadonlySet<string>): { systems: string[]; items: Item[] } {
  const systems: string[] = []
  const items: Item[] = []
  for (const entry of request.messages) {
    if ('tools' in entry) continue
    if (entry.role === 'system') {
      const { text: words } = partsOf(entry.content)
      if (words.trim() !== '') systems.push(words)
    } else if (entry.role === 'user') items.push({ role: 'user', ...partsOf(entry.content) })
    else if (entry.role === 'tool') {
      const { text: words, images } = partsOf(entry.content)
      const id = callId(entry.tool_call_id ?? '')
      items.push({ role: 'tool', id, text: words !== '' ? words : images.length > 0 ? '(an image)' : '', error: failed.has(id) })
    } else {
      const calls = (entry.tool_calls ?? []).map(call => ({ id: callId(call.id), name: call.function.name, args: argumentsOf(call.function.arguments) }))
      const words = partsOf(entry.content).text
      if (words !== '' || calls.length > 0) items.push({ role: 'assistant', text: words, calls })
    }
  }
  return { systems, items }
}

function selected(images: readonly Image[]): Uint8Array {
  if (images.length === 0) return new Uint8Array(0)
  return message(3, join(...images.map(image => message(1, join(text(2, crypto.randomUUID()), text(7, image.mime), bytes(8, Buffer.from(image.data, 'base64')))))))
}

function userMessage(item: Extract<Item, { role: 'user' }>, messageId: string): Uint8Array {
  return join(text(1, item.text), text(2, messageId), selected(item.images))
}

function toolStep(call: Call, result: Extract<Item, { role: 'tool' }> | undefined): Uint8Array {
  const args = join(...Object.entries(call.args).map(([name, value]) => message(2, join(text(1, name), bytes(2, encodeValue(value))))))
  const mcpArgs = join(text(1, call.name), args, text(3, call.id), text(4, PROVIDER), text(5, call.name))
  const outcome = result === undefined ? new Uint8Array(0) : message(2, result.error ? message(2, text(1, result.text)) : message(1, join(message(1, message(1, text(1, result.text))), flag(2, false))))
  return message(2, join(message(15, join(message(1, mcpArgs), outcome)), text(57, call.id)))
}

function orphanText(result: Extract<Item, { role: 'tool' }>): string {
  return `${result.error ? '[Tool Error]' : '[Tool Result]'}\n${result.text || '(empty result)'}`
}

function rootEntries(history: readonly Item[], results: ReadonlyMap<string, Extract<Item, { role: 'tool' }>>, issued: ReadonlySet<string>): unknown[] {
  const entries: unknown[] = []
  const names = new Map<string, string>()
  for (const item of history) {
    if (item.role === 'user') {
      const content = [...(item.text.trim() !== '' ? [{ type: 'text', text: item.text.trim() }] : []), ...item.images.map(image => ({ type: 'image', image: `data:${image.mime};base64,${image.data}`, mediaType: image.mime }))]
      if (content.length > 0) entries.push({ role: 'user', content })
    } else if (item.role === 'assistant') {
      for (const call of item.calls) names.set(call.id, call.name)
      entries.push({ role: 'assistant', content: [...(item.text !== '' ? [{ type: 'text', text: item.text }] : []), ...item.calls.map(call => ({ type: 'tool-call', toolCallId: call.id, toolName: call.name, args: call.args }))] })
    } else if (!issued.has(item.id)) entries.push({ role: 'assistant', content: [{ type: 'text', text: orphanText(item) }] })
    else if (results.get(item.id) === item) entries.push({ role: 'tool', id: item.id, content: [{ type: 'tool-result', toolName: names.get(item.id) ?? '', toolCallId: item.id, result: item.text, ...(item.error ? { isError: true } : {}) }] })
  }
  return entries
}

function turnsOf(history: readonly Item[], results: ReadonlyMap<string, Extract<Item, { role: 'tool' }>>, issued: ReadonlySet<string>, store: (data: Uint8Array) => Uint8Array): Uint8Array[] {
  const turns: Uint8Array[] = []
  let at = 0
  while (at < history.length) {
    const opening = history[at++]!
    if (opening.role !== 'user') continue
    if (opening.text.trim() === '' && opening.images.length === 0) continue
    const userId = store(userMessage(opening, steadyUuid(`u:${turns.length}:${opening.text}`)))
    const steps: Uint8Array[] = []
    for (; at < history.length && history[at]!.role !== 'user'; at++) {
      const item = history[at]!
      if (item.role === 'tool') {
        if (!issued.has(item.id)) steps.push(store(message(1, text(1, orphanText(item)))))
        continue
      }
      if (item.role !== 'assistant') continue
      if (item.text !== '') steps.push(store(message(1, text(1, item.text))))
      for (const call of item.calls) steps.push(store(toolStep(call, results.get(call.id))))
    }
    turns.push(store(message(1, join(bytes(1, userId), ...steps.map(step => bytes(2, step))))))
  }
  return turns
}

function toolDefinition(tool: CompatTool): Uint8Array {
  const schema = json(tool.function.parameters)
  const shaped: Json = typeof schema === 'object' && schema !== null && !Array.isArray(schema) ? schema : { type: 'object', properties: {}, required: [] }
  return join(text(1, tool.function.name), text(2, tool.function.description ?? ''), bytes(3, encodeValue(shaped)), text(4, PROVIDER), text(5, tool.function.name))
}

function sideFields(checkpoint: Uint8Array): Uint8Array {
  return join(...fields(checkpoint).filter(field => !REBUILT.has(field.no)).map(raw))
}

export function runRequest(request: CompatChatRequest, messages: readonly Message[], routed: Routed, kept: Kept | undefined): Built {
  const { systems, items } = itemsOf(request, failedCalls(messages))
  const blobs = new Map<string, Uint8Array>()
  const store = (data: Uint8Array): Uint8Array => {
    const id = digest(data)
    blobs.set(id.toString('hex'), data)
    return Uint8Array.from(id)
  }
  const head = digest(systems.join('\u0000')).toString('hex')
  const last = items.at(-1)
  const active = last?.role === 'user' ? last : undefined
  const history = active === undefined ? items : items.slice(0, -1)
  const results = new Map(history.flatMap(item => (item.role === 'tool' ? [[item.id, item] as const] : [])))
  const issued = new Set(history.flatMap(item => (item.role === 'assistant' ? item.calls.map(call => call.id) : [])))
  const root = [...(systems.length > 0 ? systems : [NO_SYSTEM]).map(content => store(UTF8.encode(JSON.stringify({ role: 'system', content }))))]
  const entries = rootEntries(history, results, issued)
  if (entries.length > 0 && systems.length > 0) entries.unshift({ role: 'user', content: `<rules>\n${systems.join('\n\n')}\n</rules>` })
  root.push(...entries.map(entry => store(UTF8.encode(JSON.stringify(entry)))))
  const turns = turnsOf(history, results, issued, store)
  const resumed = kept !== undefined && kept.head === head
  if (resumed) for (const [id, data] of kept.blobs) if (!blobs.has(id)) blobs.set(id, data)
  const state = join(resumed ? sideFields(kept.checkpoint) : new Uint8Array(0), ...root.map(id => bytes(1, id)), ...turns.map(id => bytes(8, id)))
  const action = active === undefined ? message(2, new Uint8Array(0)) : message(1, message(1, userMessage(active, crypto.randomUUID())))
  const details = join(text(1, routed.id), text(3, routed.id), text(4, routed.name), flag(7, routed.maxMode))
  const requested = join(text(1, routed.id), flag(2, routed.maxMode))
  const run = join(message(1, state), message(2, action), message(3, details), text(5, routed.conversationId), message(9, requested))
  const rules = systems.map((content, index) => message(2, join(text(1, `/mercury/system-prompt/${index}.mdc`), text(2, content), message(3, message(1, new Uint8Array(0))), uint(4, RULE_FROM_USER))))
  const tools = (request.tools ?? []).map(tool => message(7, toolDefinition(tool)))
  return { request: message(1, run), context: join(...rules, ...tools), blobs, head, resumed }
}

export function conversationKey(request: CompatChatRequest, messages: readonly Message[]): string {
  const opening = messages.find(entry => entry.type === 'user')
  const first = request.messages.find(entry => !('tools' in entry) && entry.role === 'user')
  return steadyUuid(`${opening?.uuid ?? ''}\u0000${first !== undefined && !('tools' in first) ? JSON.stringify(first.content) : ''}`)
}
