import { TASK_LIST_TOOL_NAME } from '../names/taskList.js'
import type { ToolMeta } from '../toolMeta.js'

export const TASK_LIST_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TASK_LIST_TOOL_NAME,
  userFacingName: () => TASK_LIST_TOOL_NAME,
  isReadOnly: () => true,
}
