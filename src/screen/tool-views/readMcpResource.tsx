import * as React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { OutputLine } from '../shell-output/OutputLine.js'
import { toolCardCountColor } from '../widgets/toolCardMeta.js'
import { Box, Text } from '../themedRenderer.js'
import { plural } from '../../platform/text/strings.js'
import { isOutputLineTruncated } from '../../tools/kit/truncatedOutput.js'
import {
  READ_MCP_RESOURCE_TOOL_META,
  type ReadMcpResourceMetaInput,
} from '../../tools/kit/meta/readMcpResource.js'
import type { Output } from '../../tools/read-mcp-resource/ReadMcpResourceTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(input?: ReadMcpResourceMetaInput): React.ReactNode {
  if (!input?.server || !input?.uri) return null
  return `Read resource "${input.uri}" from server "${input.server}"`
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown,
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (!Array.isArray(output?.contents) || output.contents.length === 0) {
    return (
      <MessageResponse>
        <Text dimColor>(No content)</Text>
      </MessageResponse>
    )
  }
  const count = output.contents.length
  return (
    <Box flexDirection="column">
      <MessageResponse>
        <Text>
          Read{' '}
          <Text bold color={toolCardCountColor()}>
            {count}
          </Text>{' '}
          {plural(count, 'item')}
        </Text>
      </MessageResponse>
      <OutputLine content={JSON.stringify(output, null, 2)} verbose={verbose} />
    </Box>
  )
}

function isResultTruncated(output: Output): boolean {
  return isOutputLineTruncated(JSON.stringify(output, null, 2))
}

export const readMcpResourceToolView: ToolView<ReadMcpResourceMetaInput, Output> = {
  name: READ_MCP_RESOURCE_TOOL_META.name,
  userFacingName: READ_MCP_RESOURCE_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolResultMessage,
  isResultTruncated,
}
