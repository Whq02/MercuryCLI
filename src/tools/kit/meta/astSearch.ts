import { truncate } from '../../../platform/text/format.js'
import { AST_SEARCH_TOOL_NAME } from '../names/astSearch.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface AstSearchMetaInput {
  pattern?: string
  path?: string
  glob?: string
  lang?: string
  mode?: string
}

export const AST_SEARCH_TOOL_META: ToolMeta<AstSearchMetaInput> = {
  name: AST_SEARCH_TOOL_NAME,
  userFacingName: () => 'Structural search',
  getToolUseSummary(input) {
    if (!input?.pattern) return null
    return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
  },
  getActivityDescription(input) {
    return input?.pattern ? `Searching for the shape ${input.pattern}` : 'Searching structurally'
  },
  isReadOnly: () => true,
  isSearchOrReadCommand: () => ({ isSearch: true, isRead: false }),
}
