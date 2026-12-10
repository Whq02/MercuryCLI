import * as React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { Text } from '../themedRenderer.js'
import { truncateToWidthNoEllipsis } from '../../platform/text/format.js'
import { TASK_STOP_TOOL_META } from '../../tools/kit/meta/taskStop.js'
import type { Output } from '../../tools/task-stop/TaskStopTool.js'
import type { ToolView } from './contract.js'

const MAX_COMMAND_LINES = 2
const MAX_COMMAND_COLUMNS = 160

function renderToolUseMessage(): React.ReactNode {
  return ''
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown,
  { verbose }: { verbose: boolean },
): React.ReactNode {
  const command = output.command ?? ''
  let shown = command
  if (!verbose) {
    shown = truncateToWidthNoEllipsis(command.split('\n').slice(0, MAX_COMMAND_LINES).join('\n'), MAX_COMMAND_COLUMNS).trim()
  }
  if (output.already_finished) {
    return (
      <MessageResponse>
        <Text>
          {shown}
          {shown !== command ? '… already ' : ' already '}
          {output.already_finished}
        </Text>
      </MessageResponse>
    )
  }
  const suffix = shown !== command ? '… stopped' : ' stopped'
  const ended = output.processes_ended
  const survivors = output.process_survivors
  const countClause =
    ended !== undefined
      ? ` · ended ${ended} process${ended === 1 ? '' : 'es'}${survivors ? ` (${survivors} unconfirmed)` : ''}`
      : ''
  return (
    <MessageResponse>
      <Text>
        {shown}
        {suffix}
        {countClause}
      </Text>
    </MessageResponse>
  )
}

export const taskStopToolView: ToolView<Record<string, unknown>, Output> = {
  name: TASK_STOP_TOOL_META.name,
  aliases: TASK_STOP_TOOL_META.aliases,
  userFacingName: TASK_STOP_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolResultMessage,
}
