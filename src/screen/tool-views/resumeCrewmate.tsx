import * as React from 'react'

import { MessageResponse } from '../kit/MessageResponse.js'
import { Text } from '../../screen/themedRenderer.js'
import type { CrewMessageInput, MessageOutput } from './crewAddress.js'

export function renderToolUseMessage(_input?: Partial<CrewMessageInput>): React.ReactNode {
  return null
}

export function renderToolResultMessage(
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
