import type { ContentBlock as BetaContentBlock } from '../../../../engine/message-shapes/wire.js'
import type { AssistantMessage, Message } from '../../../../engine/message-shapes/message.js'
import { createAssistantAPIErrorMessage } from '../../../../engine/messages/messages.js'
import { isStreamFaultRecoveryNudgeText, streamFaultAfterPartialText } from '../../../../engine/requests/apiErrorRows.js'
import { transportCutWords, type transportCutOf } from '../../../../engine/request-parts/transportEvidence.js'
import { logForDebugging } from 'src/platform/logs/debugLog.js'
import { resetApiConnectionPool } from 'src/platform/network/proxy.js'
import { patienceSeconds } from '../../patience.js'
import type { ConnectorTextBlock } from '../connectorText.js'
import type { CallState, StreamPass } from './callState.js'

const said = (block: { type: string; text?: unknown }): boolean => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== ''

function continuesACutReply(messages: readonly Message[]): boolean {
  const asked = messages.findLast(message => message.type === 'user')
  if (asked?.type !== 'user') return false
  const content = asked.message.content
  const first = typeof content === 'string' ? content : (content[0] as { text?: unknown } | undefined)?.text
  return typeof first === 'string' && isStreamFaultRecoveryNudgeText(first)
}

export function keepsTheReply(
  messages: readonly Message[],
  newMessages: readonly AssistantMessage[],
  contentBlocks: readonly (BetaContentBlock | ConnectorTextBlock | undefined)[],
  stoppedBlockIndices: ReadonlySet<number>,
  hasTransportCut: boolean = false,
): boolean {
  if (hasTransportCut && continuesACutReply(messages)) return false
  const whole = newMessages.some(message => message.isApiErrorMessage !== true && message.message.content.some(block => block.type === 'tool_use' || said(block)))
  return whole || contentBlocks.some((block, index) => block !== undefined && !stoppedBlockIndices.has(index) && said(block))
}

export function keptReplyRow(call: CallState, pass: StreamPass, cut: ReturnType<typeof transportCutOf>, silentMs: number): AssistantMessage {
  const [code, words] = cut !== null
    ? [cut.code, cut.words]
    : pass.streamIdleAborted
      ? ['idle-timeout', `no data for ${patienceSeconds(silentMs, 'elapsed')}`]
      : ['stream-closed', 'the stream closed before the reply finished']
  if (cut !== null || pass.streamIdleAborted) resetApiConnectionPool()
  logForDebugging(`${cut !== null ? transportCutWords('Anthropic', cut) : `Anthropic: ${words}`} — the part that arrived is kept and the next request continues it on a fresh connection`, { level: 'warn' })
  const row = createAssistantAPIErrorMessage({ content: streamFaultAfterPartialText('Anthropic', code, words), error: 'unknown' })
  row.effort = call.effortOnWire
  return row
}
