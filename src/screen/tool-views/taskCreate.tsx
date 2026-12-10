import { TASK_CREATE_TOOL_META } from '../../tools/kit/meta/taskCreate.js'
import type { ToolView } from './contract.js'

export const taskCreateToolView: ToolView = {
  name: TASK_CREATE_TOOL_META.name,
  userFacingName: TASK_CREATE_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
}
