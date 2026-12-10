import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { ToolCardMeta, toolCardCountColor } from '../widgets/toolCardMeta.js'
import { formatFileSize } from '../../platform/text/format.js'
import { WEB_FETCH_TOOL_META, type WebFetchMetaInput } from '../../tools/kit/meta/webFetch.js'
import type { Output } from '../../tools/web-fetch/WebFetchTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(input: Partial<WebFetchMetaInput>, { verbose }: { verbose: boolean }): React.ReactNode {
  if (!input.url) return null
  if (!verbose) return input.url
  return [`url: ${input.url}`, ...(input.prompt ? [`prompt: ${input.prompt}`] : [])].join('\n')
}

function FetchingIndicator(): React.ReactElement {
  return (
    <MessageResponse height={1}>
      <Text dimColor>Fetching…</Text>
    </MessageResponse>
  )
}

function renderToolUseProgressMessage(): React.ReactNode {
  return <FetchingIndicator />
}

function renderToolResultMessage(
  output: Output,
  _progress: unknown,
  { verbose }: { verbose: boolean },
): React.ReactNode {
  const statusMeta = output.codeText ? `${output.code} ${output.codeText}` : String(output.code)
  const summary = (
    <MessageResponse>
      <Text>
        Received{' '}
        <Text bold color={toolCardCountColor()}>
          {formatFileSize(output.bytes)}
        </Text>
        <ToolCardMeta text={statusMeta} />
      </Text>
    </MessageResponse>
  )
  if (!verbose) return summary
  return (
    <Box flexDirection="column">
      {summary}
      <Text>{output.result}</Text>
    </Box>
  )
}

export const webFetchToolView: ToolView<WebFetchMetaInput, Output> = {
  name: WEB_FETCH_TOOL_META.name,
  userFacingName: WEB_FETCH_TOOL_META.userFacingName,
  getToolUseSummary: WEB_FETCH_TOOL_META.getToolUseSummary,
  getActivityDescription: WEB_FETCH_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolResultMessage,
  renderToolUseQueuedMessage: () => null,
  renderToolUseRejectedMessage: () => null,
  renderToolUseErrorMessage: () => null,
}
