import { TERMINAL_OUTPUT_TAGS } from '../message-shapes/messageTags.js'
import type { Message, UserMessage } from '../message-shapes/message.js'
import type { ContentBlockParam } from '../message-shapes/wire.js'
import type { Attachment } from '../attachment-shapes/attachmentTypes.js'
import { isOperatorTurn } from '../message-shapes/operatorTurns.js'

const TERMINAL_OUTPUT_PREFIXES = TERMINAL_OUTPUT_TAGS.map(tag => `<${tag}>`)

function textOfContent(content: string | ContentBlockParam[]): string {
  if (typeof content === 'string') return content
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text)
    else if (block.type === 'image') parts.push('[image]')
    else if (block.type === 'document') parts.push('[document]')
  }
  return parts.join('\n')
}

function isHumanOrigin(origin: { kind: string } | undefined): boolean {
  return origin === undefined || origin.kind === 'human'
}

function isTerminalOutputText(text: string): boolean {
  const head = text.trimStart()
  return TERMINAL_OUTPUT_PREFIXES.some(prefix => head.startsWith(prefix))
}

export function operatorTextOf(message: Message): string | null {
  if (message.type !== 'user') return null
  const user = message as UserMessage
  if (user.isVirtual === true) return null
  if (!isHumanOrigin(user.origin)) return null
  if (!isOperatorTurn(user)) return null
  const text = textOfContent(user.message.content)
  if (text.trim() === '' || isTerminalOutputText(text)) return null
  return text
}

export function steerTextOf(attachment: Attachment): string | null {
  if (attachment.type !== 'queued_command') return null
  if (attachment.isMeta === true) return null
  if (!isHumanOrigin(attachment.origin)) return null
  if (attachment.commandMode !== undefined && attachment.commandMode !== 'prompt') return null
  const text = textOfContent(attachment.prompt)
  return text.trim() === '' ? null : text
}
