import { TOOL_SEARCH_TOOL_META } from '../../tools/kit/meta/toolSearch.js'
import type { ToolView } from './contract.js'

export const toolSearchToolView: ToolView = {
  name: TOOL_SEARCH_TOOL_META.name,
  userFacingName: TOOL_SEARCH_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
  renderToolUseProgressMessage: () => null,
  renderToolUseQueuedMessage: () => null,
  renderToolUseRejectedMessage: () => null,
  renderToolUseErrorMessage: () => null,
  renderToolResultMessage: () => null,
}
