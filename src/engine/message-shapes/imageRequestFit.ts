import type { Message } from './message.js'
import type { ImageLimits } from '../../models/roads/mediaLimits.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'

export const IMAGE_ELIDED_TEXT = 'image elided from this request; Read it again if needed'

type ImageSlot = { parts: unknown[]; index: number; image: Record<string, unknown>; marker: Record<string, unknown> }

export function fitWireImages<T>(request: T, limits: Pick<ImageLimits, 'maxImagesPerRequest' | 'maxRequestBytes'>): { request: T; removed: number } {
  const slots: ImageSlot[] = []
  const walk = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) {
      let parts: unknown[] | undefined
      for (let index = 0; index < value.length; index++) {
        const item = value[index]
        const block = item !== null && typeof item === 'object' ? item as Record<string, unknown> : undefined
        const image = block && (block.type === 'image' || block.type === 'input_image' || block.type === 'image_url' || (block.inlineData as { mimeType?: string } | undefined)?.mimeType?.startsWith('image/'))
        if (image && ['content', 'output', 'parts'].includes(key)) {
          parts ??= value.slice()
          slots.push({ parts, index, image: block, marker: key === 'parts' ? { text: IMAGE_ELIDED_TEXT } : { type: block.type === 'input_image' ? 'input_text' : 'text', text: IMAGE_ELIDED_TEXT } })
        } else {
          const child = walk(item, key)
          if (child !== item) {
            parts ??= value.slice()
            parts[index] = child
          }
        }
      }
      return parts ?? value
    }
    if (value === null || typeof value !== 'object') return value
    const row = value as Record<string, unknown>
    let copy: Record<string, unknown> | undefined
    for (const name of Object.keys(row)) {
      if (!['messages', 'input', 'contents', 'content', 'output', 'parts', 'request', 'functionResponse'].includes(name)) continue
      const child = walk(row[name], name)
      if (child === row[name]) continue
      copy ??= { ...row }
      copy[name] = child
    }
    return copy ?? row
  }
  const projected = walk(request) as T
  if (slots.length === 0) return { request, removed: 0 }
  const before = Buffer.byteLength(JSON.stringify(request))
  let bytes = before
  let removed = 0
  for (const slot of slots) {
    if (slots.length - removed <= limits.maxImagesPerRequest && bytes <= limits.maxRequestBytes) break
    slot.parts[slot.index] = slot.marker
    bytes += Buffer.byteLength(JSON.stringify(slot.marker)) - Buffer.byteLength(JSON.stringify(slot.image))
    removed++
  }
  const result = removed === 0 ? request : projected
  bytes = removed === 0 ? before : Buffer.byteLength(JSON.stringify(result))
  logForDebugging(`request images: ${slots.length} before, ${slots.length - removed} sent; body bytes: ${before} before, ${bytes} sent; ${removed} images elided`)
  return { request: result, removed }
}

export function fitToolResultImages<M extends Message>(messages: M[], fits: (rows: M[]) => boolean): { messages: M[]; removed: number } {
  let projected = messages
  let removed = 0
  if (fits(projected)) return { messages, removed }
  for (let rowIndex = 0; rowIndex < messages.length; rowIndex++) {
    const row = messages[rowIndex]
    if (row?.type !== 'user' || !Array.isArray(row.message.content)) continue
    for (let blockIndex = 0; blockIndex < row.message.content.length; blockIndex++) {
      const block = row.message.content[blockIndex]
      if (block?.type !== 'tool_result' || !Array.isArray(block.content)) continue
      const content = [...block.content]
      for (let partIndex = 0; partIndex < content.length; partIndex++) {
        if (content[partIndex]?.type !== 'image') continue
        content[partIndex] = { type: 'text', text: IMAGE_ELIDED_TEXT }
        const current = projected[rowIndex]
        if (current?.type !== 'user' || !Array.isArray(current.message.content)) continue
        const blocks = [...current.message.content]
        blocks[blockIndex] = { ...block, content: [...content] }
        projected = [...projected]
        projected[rowIndex] = { ...current, message: { ...current.message, content: blocks } }
        removed++
        if (fits(projected)) return { messages: projected, removed }
      }
    }
  }
  return { messages: projected, removed }
}
