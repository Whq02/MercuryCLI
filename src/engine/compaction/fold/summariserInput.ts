import type { CanUseToolFn } from '../../../tools/kit/tool.js'
import type { Message, UserMessage } from '../../message-shapes/message.js'
import { boundHookContext } from '../../../integrations/event-hooks/contextBound.js'
import { isFoldBoundaryMessage } from '../../messages/messages.js'
import { PTL_TRUNCATION_MARKER, LEGACY_PTL_TRUNCATION_MARKER } from './foldLimits.js'

function boundedHookInstructions(hookInstructions: string | undefined): string | undefined {
  const words = hookInstructions?.trim() ?? ''
  return words === '' ? undefined : boundHookContext(words, 'compaction-before-instructions').text
}

export function mergeHookInstructions(
  userInstructions?: string,
  hookInstructions?: string,
): string | undefined {
  const user = userInstructions?.trim() ?? ''
  const hook = boundedHookInstructions(hookInstructions)
  if (user !== '' && hook !== undefined) return `${user}\n\n${hook}`
  if (user !== '') return user
  return hook
}

export function isPtlMarkerMessage(message: Message): boolean {
  if (message.type !== 'user') return false
  const user = message
  return (
    user.isMeta === true &&
    (user.message.content === PTL_TRUNCATION_MARKER || user.message.content === LEGACY_PTL_TRUNCATION_MARKER)
  )
}

export function isFoldCapsuleMessage(message: Message): boolean {
  return (
    isFoldBoundaryMessage(message) ||
    (message.type === 'user' && message.isCompactSummary === true)
  )
}

export function stripImagesFromMessages(messages: Message[]): Message[] {
  return messages.map(message => {
    if (message.type !== 'user') return message
    const content = (message as UserMessage).message.content
    if (!Array.isArray(content)) return message
    let touched = false
    const mapBlock = (block: unknown): unknown => {
      const record = block as { type?: string; content?: unknown }
      if (record.type === 'image') {
        touched = true
        return { type: 'text', text: '[image]' }
      }
      if (record.type === 'document') {
        touched = true
        return { type: 'text', text: '[document]' }
      }
      if (record.type === 'tool_result' && Array.isArray(record.content)) {
        const inner = record.content.map(mapBlock)
        return touched ? { ...record, content: inner } : block
      }
      return block
    }
    const rebuilt = content.map(mapBlock)
    if (!touched) return message
    return { ...message, message: { ...(message as UserMessage).message, content: rebuilt } } as Message
  })
}

export function createFoldCanUseTool(): CanUseToolFn {
  return async () => ({
    behavior: 'deny',
    message: 'Tool use is not allowed during compaction.',
    decisionReason: {
      type: 'other',
      reason: 'The compaction agent should only produce a text summary.',
    },
  })
}
