import { TASK_UPDATE_TOOL_META } from '../../tools/kit/meta/taskUpdate.js'
import type { ToolView } from './contract.js'

export const taskUpdateToolView: ToolView = {
  name: TASK_UPDATE_TOOL_META.name,
  userFacingName: TASK_UPDATE_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
  renderToolUseProgressMessage: () => null,
  renderToolUseQueuedMessage: () => null,
  renderToolUseRejectedMessage: () => null,
  renderToolUseErrorMessage: () => null,
  renderToolResultMessage: () => null,
}
