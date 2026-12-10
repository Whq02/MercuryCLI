import { TASK_LIST_TOOL_META } from '../../tools/kit/meta/taskList.js'
import type { ToolView } from './contract.js'

export const taskListToolView: ToolView = {
  name: TASK_LIST_TOOL_META.name,
  userFacingName: TASK_LIST_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
}
