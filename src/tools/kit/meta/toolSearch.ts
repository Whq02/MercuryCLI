import { TOOL_SEARCH_TOOL_NAME } from '../names/toolSearch.js'
import type { ToolMeta } from '../toolMeta.js'

export const TOOL_SEARCH_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TOOL_SEARCH_TOOL_NAME,
  userFacingName: () => '',
  isReadOnly: () => true,
}
