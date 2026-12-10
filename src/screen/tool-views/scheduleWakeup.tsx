import React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { Text } from '../themedRenderer.js'
import { truncate } from '../../platform/text/format.js'
import {
  SCHEDULE_WAKEUP_TOOL_META,
  type ScheduleWakeupMetaInput,
} from '../../tools/kit/meta/scheduleWakeup.js'
import type { WakeupOutput } from '../../tools/schedule-wakeup/ScheduleWakeupTool.js'
import type { ToolView } from './contract.js'

function renderWakeupToolUseMessage(
  input: Partial<ScheduleWakeupMetaInput>,
): React.ReactNode {
  const delay = input.delaySeconds != null ? `${input.delaySeconds}s` : ''
  const prompt = input.prompt ? `: ${truncate(input.prompt, 60, true)}` : ''
  return `${delay}${prompt}`
}

function renderWakeupResultMessage(
  output: WakeupOutput,
): React.ReactNode {
  return (
    <MessageResponse>
      <Text>
        Waking in <Text bold>{output.delaySeconds}s</Text>{' '}
        <Text dimColor>({output.humanSchedule})</Text>
      </Text>
    </MessageResponse>
  )
}

export const scheduleWakeupToolView: ToolView<ScheduleWakeupMetaInput, WakeupOutput> = {
  name: SCHEDULE_WAKEUP_TOOL_META.name,
  userFacingName: SCHEDULE_WAKEUP_TOOL_META.userFacingName,
  renderToolUseMessage: renderWakeupToolUseMessage,
  renderToolResultMessage: renderWakeupResultMessage,
}
