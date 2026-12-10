import * as React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { Text } from '../themedRenderer.js'
import { RESUME_CREWMATE_TOOL_META } from '../../tools/kit/meta/resumeCrewmate.js'
import type { CrewMessageInput, MessageOutput } from '../../tools/resume-crewmate/crewAddress.js'
import type { ToolView } from './contract.js'

function renderToolResultMessage(
  content: MessageOutput | string,
  _progressMessages: unknown,
  _options: { verbose: boolean },
): React.ReactNode {
  let output: MessageOutput | undefined
  if (typeof content === 'string') {
    try {
      output = JSON.parse(content) as MessageOutput
    } catch {
      return (
        <MessageResponse>
          <Text dimColor>{content}</Text>
        </MessageResponse>
      )
    }
  } else {
    output = content
  }
  if (!output) return null
  return (
    <MessageResponse>
      <Text dimColor>{output.message}</Text>
    </MessageResponse>
  )
}

export const resumeCrewmateToolView: ToolView<CrewMessageInput, MessageOutput | string> = {
  name: RESUME_CREWMATE_TOOL_META.name,
  userFacingName: RESUME_CREWMATE_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
  renderToolResultMessage,
}
