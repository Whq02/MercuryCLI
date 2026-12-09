import { truncate } from '../../../platform/text/format.js'
import { GREP_TOOL_NAME } from '../names/grep.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface GrepMetaInput {
  pattern?: string
  path?: string
}

export const GREP_TOOL_META: ToolMeta<GrepMetaInput> = {
  name: GREP_TOOL_NAME,
  userFacingName: () => 'Search',
  getToolUseSummary(input) {
    if (!input?.pattern) return null
    return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
  },
  getActivityDescription(input) {
    return input?.pattern ? `Searching for ${input.pattern}` : 'Searching'
  },
  isReadOnly: () => true,
  isSearchOrReadCommand: () => ({ isSearch: true, isRead: false }),
}
