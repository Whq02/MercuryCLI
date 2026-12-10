import type { ContentBlockParam } from '../../engine/message-shapes/wire.js'

export const IMAGE_TOKEN_ESTIMATE = 1600
const DEFAULT_BYTES_PER_TOKEN = 4

export type MCPToolResult = string | ContentBlockParam[] | undefined

export function getContentSizeEstimate(content: MCPToolResult): number {
  if (content === undefined) return 0
  if (typeof content === 'string') {
    return Math.round(content.length / DEFAULT_BYTES_PER_TOKEN)
  }
  let total = 0
  for (const block of content) {
    if (block.type === 'text') {
      total += Math.round(block.text.length / DEFAULT_BYTES_PER_TOKEN)
    } else if (block.type === 'image') {
      total += IMAGE_TOKEN_ESTIMATE
    }
  }
  return total
}
