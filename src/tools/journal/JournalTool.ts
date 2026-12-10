import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { JOURNAL_ENTRY_CAP, journalEnabled, type JournalStageOutcome } from '../../sessions/mneme/journal.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { JOURNAL_DESCRIPTION, JOURNAL_PROMPT, JOURNAL_TOOL_NAME } from './prompt.js'
import { JOURNAL_TOOL_META } from '../kit/meta/journal.js'

const journalSchema = lazySchema(() =>
  z.strictObject({
    entry: z
      .string()
      .describe(
        `One-sentence entry under ${JOURNAL_ENTRY_CAP} characters.`,
      ),
  }),
)
type JournalSchema = ReturnType<typeof journalSchema>
export type JournalInput = z.infer<JournalSchema>
type JournalOutput = JournalStageOutcome

function journalResultWords(output: JournalOutput): string {
  if (!output.staged) return `journal entry refused: ${output.reason}`
  return `journal entry ${output.replaced ? 'replaced' : 'staged'} (${output.chars} characters): it is written to the journal when this session ends; another ${JOURNAL_TOOL_NAME} call replaces it.`
}

export const JournalTool = listedTool({
  name: JOURNAL_TOOL_NAME,
  userFacingName: JOURNAL_TOOL_META.userFacingName,
  maxResultSizeChars: 2_000,
  get inputSchema(): JournalSchema {
    return journalSchema()
  },
  isEnabled() {
    return journalEnabled()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: JOURNAL_TOOL_META.isReadOnly,
  capability: {
    intents: ["write this session's journal entry", 'leave an account of the session for the sessions that follow'],
    units: ['memory'],
    class: 'mutation',
    cancellation: 'not-applicable',
    latency: 'fast',
    conditions: ['memory.journal set to true in /config (the session journal is off by default)'],
  },
  async description() {
    return JOURNAL_DESCRIPTION
  },
  async prompt() {
    return JOURNAL_PROMPT
  },
  mapToolResultToToolResultBlockParam(output: JournalOutput, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: journalResultWords(output),
      ...(output.staged ? {} : { is_error: true }),
    }
  },
} satisfies ListedToolDef<JournalSchema, JournalOutput>)
