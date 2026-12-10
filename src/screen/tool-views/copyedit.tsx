import { COPYEDIT_TOOL_META } from '../../tools/kit/meta/copyedit.js'
import type { ToolView } from './contract.js'
import { renderToolResultMessage, renderToolUseMessage } from './mcp.js'

export const copyeditToolView: ToolView = {
  name: COPYEDIT_TOOL_META.name,
  userFacingName: COPYEDIT_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolResultMessage,
}
