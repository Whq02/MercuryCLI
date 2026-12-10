import { TASK_GET_TOOL_NAME } from '../names/taskGet.js'
import type { ToolMeta } from '../toolMeta.js'

export const TASK_GET_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TASK_GET_TOOL_NAME,
  userFacingName: () => TASK_GET_TOOL_NAME,
  isReadOnly: () => true,
}
