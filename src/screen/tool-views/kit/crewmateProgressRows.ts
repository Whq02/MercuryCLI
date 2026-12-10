import type {
  AssistantMessage,
  NormalizedUserMessage,
  ProgressMessage,
} from '../../../engine/message-shapes/message.js'
import type { Tools } from '../../../tools/kit/tool.js'
import { closeNoteRowsHeld } from '../../../crew/crewmates/crewmateTranscriptReader.js'
import type { OutcomeDrawing } from '../../../tools/structured-output/contract.js'

export const VISIBLE_TAIL = 3

export type CrewmateProgressData = {
  type?: string
  message?: AssistantMessage | NormalizedUserMessage
  prompt?: string
  agentId?: string
  outcomeDrawing?: OutcomeDrawing
}

export type CrewmateProgressDataWithMessage = CrewmateProgressData & {
  message: AssistantMessage | NormalizedUserMessage
}

function hasProgressMessage(
  data: CrewmateProgressData | undefined,
): data is CrewmateProgressDataWithMessage {
  return Boolean(data && data.message)
}

type ProgressRow = { progress: ProgressMessage; data: CrewmateProgressDataWithMessage }

export function messagesOf(progressMessages: readonly ProgressMessage[]): ProgressRow[] {
  const rows: ProgressRow[] = []
  for (const progress of progressMessages) {
    const data = (progress as { data?: CrewmateProgressData }).data
    if (!hasProgressMessage(data)) continue
    rows.push({ progress, data })
  }
  return closeNoteRowsHeld(rows, rows.find(row => row.data.outcomeDrawing !== undefined)?.data.outcomeDrawing, {
    of: row => row.data.message,
    with: (row, message) => ({ ...row, data: { ...row.data, message } }),
  })
}

export function displayRowsOf(rows: readonly ProgressRow[]): ProgressRow[] {
  return rows.filter(row => row.data.message.type !== 'user')
}

function hasToolUseBlock(
  message: AssistantMessage | NormalizedUserMessage,
): boolean {
  if (message.type !== 'assistant') return false
  const content = message.message.content
  return Array.isArray(content) && content.some(block => block.type === 'tool_use')
}

export function hiddenToolUsesIn(display: readonly ProgressRow[]): number {
  if (display.length <= VISIBLE_TAIL) return 0
  return display
    .slice(0, display.length - VISIBLE_TAIL)
    .filter(row => hasToolUseBlock(row.data.message)).length
}

export function hiddenCrewmateToolUses(
  progressMessages: readonly ProgressMessage[],
  tools: Tools,
): number {
  void tools
  return hiddenToolUsesIn(displayRowsOf(messagesOf(progressMessages)))
}
