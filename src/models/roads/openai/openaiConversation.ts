import { createHash } from 'node:crypto'
import { getSessionId } from '../../../boot/process-state/processState.js'
import { openaiHost } from './openaiHost.js'
import type { OpenaiAccountSourceKind } from './openaiAccounts.js'

export function openaiConversationHeaders(source: OpenaiAccountSourceKind, seat: string | undefined): Record<string, string> {
  if (source !== 'chatgpt-subscription' || openaiHost() !== 'first-party') return {}
  const digest = createHash('sha256').update(`${getSessionId()}\u0000${seat ?? ''}`).digest('hex')
  return { 'session-id': `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}` }
}
