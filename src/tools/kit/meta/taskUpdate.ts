import { TASK_UPDATE_TOOL_NAME } from '../names/taskUpdate.js'
import type { ToolMeta } from '../toolMeta.js'

export const TASK_UPDATE_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TASK_UPDATE_TOOL_NAME,
  userFacingName: () => TASK_UPDATE_TOOL_NAME,
  isReadOnly: () => false,
}
