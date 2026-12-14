import { createHash } from 'node:crypto'
import { isDeadThinkingPlaceholder } from '../../facts/deadThinkingPlaceholder.js'

export interface MessageRecord {
  role: string
  digest: string
  fields: string
  blocks: Array<{ kind: string; digest: string; index: number }>
  thinking: Array<{ digest: string; index: number }>
}

export function withoutCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCacheControl)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'cache_control') continue
      out[k] = k === 'input' || k === 'input_schema' ? v : withoutCacheControl(v)
    }
    return out
  }
  return value
}

export const isThinkingBlock = (block: unknown): boolean => {
  const type = (block as { type?: unknown } | null)?.type
  return type === 'thinking' || type === 'redacted_thinking'
}

function blockKind(block: unknown): string {
  const b = block as { type?: string; text?: unknown } | null
  if (b === null || typeof b !== 'object') return typeof block
  if (b.type === 'text') {
    const text = typeof b.text === 'string' ? b.text : ''
    if (text.startsWith('<system-reminder>')) return 'system-reminder'
    return 'text'
  }
  return b.type ?? 'block'
}

export const prefixJson = (v: unknown): string => JSON.stringify(v)
export const prefixHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

type Row = { role?: unknown; content?: unknown }

function describe(m: Row): MessageRecord {
  const indexed = Array.isArray(m.content) ? m.content.map((block, index) => ({ block, index })) : null
  const visible = indexed?.filter(({ block }) => !isThinkingBlock(block) && !isDeadThinkingPlaceholder(block))
  const content = visible ? visible.map(({ block }) => block) : m.content
  const blocks = visible
    ? visible.map(({ block, index }) => ({ kind: blockKind(block), digest: prefixHash(prefixJson(block)), index }))
    : [{ kind: typeof content === 'string' ? 'text' : 'content', digest: prefixHash(prefixJson(content)), index: 0 }]
  const thinking = (indexed ?? []).filter(({ block }) => isThinkingBlock(block)).map(({ block, index }) => ({ digest: prefixHash(prefixJson(block)), index }))
  const fields = prefixHash(prefixJson(Object.fromEntries(Object.entries(m).filter(([name]) => name !== 'content'))))
  return { role: String(m.role ?? '?'), digest: prefixHash(prefixJson({ ...m, content })), fields, blocks, thinking }
}

const lastResult = new WeakMap<object, { text: string; shape: string; record: MessageRecord }>()

export function prefixMessage(message: unknown, source?: object): MessageRecord {
  const row = withoutCacheControl(message) as Row
  if (!source || row.role !== 'user' || !Array.isArray(row.content) || row.content.length !== 1) return describe(row)
  const block = row.content[0] as { type?: unknown; content?: unknown } | null
  if (block?.type !== 'tool_result' || typeof block.content !== 'string') return describe(row)
  const shape = prefixJson({ ...row, content: [{ ...block, content: '' }] })
  const previous = lastResult.get(source)
  if (previous && previous.text === block.content && previous.shape === shape) return previous.record
  const record = describe(row)
  lastResult.set(source, { text: block.content, shape, record })
  return record
}
