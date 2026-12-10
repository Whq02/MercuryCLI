import * as React from 'react'
import { Text } from '../themedRenderer.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { JOURNAL_TOOL_META } from '../../tools/kit/meta/journal.js'
import type { JournalStageOutcome } from '../../sessions/mneme/journal.js'
import type { ToolView } from './contract.js'

function renderJournalToolUse(input?: Record<string, unknown>): string {
  return typeof input?.entry === 'string' ? `${input.entry.trim().length} characters` : ''
}

function renderJournalResult(output?: JournalStageOutcome): React.ReactNode {
  if (!output) return null
  return (
    <MessageResponse>
      {output.staged ? (
        <Text color="success">{`entry ${output.replaced ? 'replaced' : 'staged'} · written to the journal at session end`}</Text>
      ) : (
        <Text color="warning">{`refused — ${output.reason}`}</Text>
      )}
    </MessageResponse>
  )
}

export const journalToolView: ToolView<Record<string, unknown>, JournalStageOutcome> = {
  name: JOURNAL_TOOL_META.name,
  userFacingName: JOURNAL_TOOL_META.userFacingName,
  renderToolUseMessage: input => renderJournalToolUse(input),
  renderToolResultMessage: renderJournalResult,
}
