import { JOURNAL_TOOL_NAME } from '../names/journal.js'
import type { ToolMeta } from '../toolMeta.js'

export const JOURNAL_TOOL_META: ToolMeta<{ entry?: string }> = {
  name: JOURNAL_TOOL_NAME,
  userFacingName: () => JOURNAL_TOOL_NAME,
  isReadOnly: () => false,
}
