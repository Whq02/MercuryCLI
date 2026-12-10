import { TASK_STOP_TOOL_NAME } from '../names/taskStop.js'
import type { ToolMeta } from '../toolMeta.js'

export const TASK_STOP_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TASK_STOP_TOOL_NAME,
  aliases: ['KillShell'],
  userFacingName: () => 'Stop Task',
  isReadOnly: () => false,
}
