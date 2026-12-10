import { TASK_GET_TOOL_META } from '../../tools/kit/meta/taskGet.js'
import type { ToolView } from './contract.js'

export const taskGetToolView: ToolView = {
  name: TASK_GET_TOOL_META.name,
  userFacingName: TASK_GET_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
}
