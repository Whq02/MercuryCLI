import { oneLineCommandDisplay } from '../../tools/kit/commandDisplay.js'
import { MONITOR_TOOL_META, type MonitorMetaInput } from '../../tools/kit/meta/monitor.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input?: MonitorMetaInput,
  options?: { verbose?: boolean },
): string {
  const command =
    typeof input?.command === 'string'
      ? options?.verbose
        ? input.command
        : oneLineCommandDisplay(input.command)
      : ''
  return input?.description ? `${command} — ${input.description}` : command
}

export const monitorToolView: ToolView<MonitorMetaInput> = {
  name: MONITOR_TOOL_META.name,
  userFacingName: MONITOR_TOOL_META.userFacingName,
  getActivityDescription: MONITOR_TOOL_META.getActivityDescription,
  renderToolUseMessage,
}
