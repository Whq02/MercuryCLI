import type { ToolCall } from '../kit/tool.js'
import { getSessionId } from '../../boot/process-state/processState.js'
import { stageJournalEntry, type JournalStageOutcome } from '../../sessions/mneme/journal.js'
import type { JournalInput } from './JournalTool.js'

export const journalCall: ToolCall<JournalInput, JournalStageOutcome> = async input => {
  return { data: stageJournalEntry(String(getSessionId()), input.entry) }
}
