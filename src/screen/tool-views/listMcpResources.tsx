import * as React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { OutputLine } from '../shell-output/OutputLine.js'
import { toolCardCountColor } from '../widgets/toolCardMeta.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { Box, Text } from '../themedRenderer.js'
import { plural } from '../../platform/text/strings.js'
import { isOutputLineTruncated } from '../../tools/kit/truncatedOutput.js'
import {
  LIST_MCP_RESOURCES_TOOL_META,
  type ListMcpResourcesMetaInput,
} from '../../tools/kit/meta/listMcpResources.js'
import type { Output } from '../../tools/list-mcp-resources/ListMcpResourcesTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(input?: ListMcpResourcesMetaInput): React.ReactNode {
  return input?.server ?? 'all'
}

function ResourceListCard({
  output,
  verbose,
}: {
  output: Output
  verbose: boolean
}): React.ReactNode {
  const tokens = useMercuryTokens()
  if (output.length === 0) {
    return (
      <MessageResponse>
        <Text color={tokens.textMuted}>no resources</Text>
      </MessageResponse>
    )
  }
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          Found <Text bold color={toolCardCountColor()}>{output.length}</Text>{' '}
          {plural(output.length, 'resource')}
        </Text>
        <OutputLine content={JSON.stringify(output, null, 2)} verbose={verbose} />
      </Box>
    </MessageResponse>
  )
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown,
  { verbose, isTranscriptMode }: { verbose: boolean; isTranscriptMode?: boolean },
): React.ReactNode {
  return <ResourceListCard output={output} verbose={verbose || isTranscriptMode === true} />
}

function isResultTruncated(output: Output): boolean {
  return isOutputLineTruncated(JSON.stringify(output, null, 2))
}

export const listMcpResourcesToolView: ToolView<ListMcpResourcesMetaInput, Output> = {
  name: LIST_MCP_RESOURCES_TOOL_META.name,
  userFacingName: LIST_MCP_RESOURCES_TOOL_META.userFacingName,
  getToolUseSummary: LIST_MCP_RESOURCES_TOOL_META.getToolUseSummary,
  getActivityDescription: LIST_MCP_RESOURCES_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolResultMessage,
  isResultTruncated,
}
