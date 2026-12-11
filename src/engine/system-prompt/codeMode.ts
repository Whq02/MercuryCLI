import type { Message } from '../message-shapes/message.js'
import { isFoldBoundaryMessage } from '../message-shapes/systemMessages.js'

export function sessionHasAskedItsModel(messages: readonly Message[]): boolean {
  return messages.some(message => (message.type === 'assistant' && message.isApiErrorMessage !== true) || isFoldBoundaryMessage(message))
}
