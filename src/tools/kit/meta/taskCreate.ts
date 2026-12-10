import { TASK_CREATE_TOOL_NAME } from '../names/taskCreate.js'
import type { ToolMeta } from '../toolMeta.js'

export const TASK_CREATE_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TASK_CREATE_TOOL_NAME,
  userFacingName: () => TASK_CREATE_TOOL_NAME,
  isReadOnly: () => false,
}
