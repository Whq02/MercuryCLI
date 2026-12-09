import { truncate } from '../../../platform/text/format.js'
import { GLOB_TOOL_NAME } from '../names/glob.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface GlobMetaInput {
  pattern?: string
  path?: string
}

export const GLOB_TOOL_META: ToolMeta<GlobMetaInput> = {
  name: GLOB_TOOL_NAME,
  userFacingName: () => 'Search',
  getToolUseSummary(input) {
    if (!input?.pattern) return null
    return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
  },
  isReadOnly: () => true,
  isSearchOrReadCommand: () => ({ isSearch: true, isRead: false }),
}
