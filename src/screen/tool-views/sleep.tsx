import { Text } from '../themedRenderer.js'
import {
  paintedSleepWait,
  SLEEP_TOOL_META,
  TRACKED_SETTLE_MODEL_TAIL,
  type SleepMetaInput,
} from '../../tools/kit/meta/sleep.js'
import type { ToolView } from './contract.js'

type SleepOutput = {
  message: string
  slept_seconds: number
  interrupted: boolean
  clamped?: string
}

export const sleepToolView: ToolView<SleepMetaInput, SleepOutput> = {
  name: SLEEP_TOOL_META.name,
  userFacingName: SLEEP_TOOL_META.userFacingName,
  getActivityDescription: SLEEP_TOOL_META.getActivityDescription,
  renderToolUseMessage: input => paintedSleepWait(input?.seconds) ?? '',
  renderToolResultMessage(output: SleepOutput) {
    const shown = output.message.endsWith(TRACKED_SETTLE_MODEL_TAIL)
      ? output.message.slice(0, -TRACKED_SETTLE_MODEL_TAIL.length)
      : output.message
    return (
      <Text color={output.interrupted ? 'warning' : undefined} dimColor={!output.interrupted}>
        {shown}
      </Text>
    )
  },
}
