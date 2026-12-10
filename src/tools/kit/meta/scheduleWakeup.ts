import { SCHEDULE_WAKEUP_TOOL_NAME } from '../names/scheduleWakeup.js'
import type { ToolMeta } from '../toolMeta.js'

export interface ScheduleWakeupMetaInput {
  delaySeconds?: number
  prompt?: string
}

export const SCHEDULE_WAKEUP_TOOL_META: ToolMeta<ScheduleWakeupMetaInput> = {
  name: SCHEDULE_WAKEUP_TOOL_NAME,
  userFacingName: () => SCHEDULE_WAKEUP_TOOL_NAME,
  isReadOnly: () => false,
}
