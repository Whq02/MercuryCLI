import { MONITOR_TOOL_NAME } from '../names/monitor.js'
import type { ToolMeta } from '../toolMeta.js'

export interface MonitorMetaInput {
  command?: unknown
  description?: string
}

export const MONITOR_TOOL_META: ToolMeta<MonitorMetaInput> = {
  name: MONITOR_TOOL_NAME,
  userFacingName: () => 'Monitor',
  getActivityDescription(input) {
    return input?.description ? `Monitoring: ${input.description}` : 'Monitoring'
  },
  isReadOnly: () => false,
}
