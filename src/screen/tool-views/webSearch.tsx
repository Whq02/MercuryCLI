import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { ToolCardMeta, toolCardCountColor } from '../widgets/toolCardMeta.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import {
  PROVIDER_SEARCH_TOOL_META,
  viaChip,
  WEB_SEARCH_TOOL_META,
  type WebSearchMetaInput,
} from '../../tools/kit/meta/webSearch.js'
import type { ProgressMessage } from '../../engine/message-shapes/message.js'
import type { WebSearchProgress } from '../../tools/kit/toolProgress.js'
import { plural } from '../../platform/text/strings.js'
import type { Output } from '../../tools/web-search/WebSearchTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(input: Partial<WebSearchMetaInput>, { verbose }: { verbose: boolean }): React.ReactNode {
  if (!input.query) return null
  const quoted = `"${input.query}"`
  if (!verbose) return quoted
  return [
    quoted,
    ...(input.allowed_domains?.length ? [`allowed domains: ${input.allowed_domains.join(', ')}`] : []),
    ...(input.blocked_domains?.length ? [`blocked domains: ${input.blocked_domains.join(', ')}`] : []),
  ].join('\n')
}

function SearchProgress({ data }: { data: WebSearchProgress }): React.ReactElement | null {
  const tokens = useMercuryTokens()
  if (data.type === 'query_update') {
    return <Text color={tokens.textMuted}>Searching: {data.query}</Text>
  }
  if (data.type === 'search_results_received') {
    return (
      <Text color={tokens.textMuted}>
        {data.resultCount} {plural(data.resultCount, 'result')} for {data.query}
      </Text>
    )
  }
  return null
}

function renderToolUseProgressMessage(
  progressMessages: ProgressMessage<WebSearchProgress>[],
): React.ReactNode {
  const last = progressMessages[progressMessages.length - 1]
  if (!last?.data) return null
  return <SearchProgress data={last.data} />
}

function formatDuration(seconds: number): string {
  return seconds >= 1 ? `${Math.round(seconds)}s` : `${Math.round(seconds * 1000)}ms`
}

function SearchResultLine({ output }: { output: Output }): React.ReactElement {
  const tokens = useMercuryTokens()
  let searchCount = 0
  let hitCount = 0
  for (const entry of output.results) {
    if (entry != null && typeof entry !== 'string') {
      searchCount += 1
      hitCount += entry.content.length
    }
  }
  const metaParts: string[] = [formatDuration(output.durationSeconds)]
  if (hitCount > 0) {
    metaParts.push(`${hitCount} ${plural(hitCount, 'result')}`)
  }
  if (output.via && output.tier) {
    metaParts.push(viaChip(output.via, output.tier))
  }
  const summary = (
    <MessageResponse height={1}>
      <Text>
        Did{' '}
        <Text bold color={toolCardCountColor()}>
          {searchCount}
        </Text>{' '}
        {plural(searchCount, 'search', 'searches')}
        <ToolCardMeta
          text={`${metaParts.join(' · ')}${output.cached ? ' · from the session cache' : ''}`}
        />
      </Text>
    </MessageResponse>
  )
  if (!output.hint) return summary
  return (
    <Box flexDirection="column">
      {summary}
      <MessageResponse height={1}>
        <Text color={tokens.textMuted}>{output.hint}</Text>
      </MessageResponse>
    </Box>
  )
}

function renderToolResultMessage(output: Output): React.ReactNode {
  return <SearchResultLine output={output} />
}

const SHARED_SEARCH_VIEW = {
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolResultMessage,
  renderToolUseQueuedMessage: () => null,
  renderToolUseRejectedMessage: () => null,
  renderToolUseErrorMessage: () => null,
}

export const webSearchToolView: ToolView<WebSearchMetaInput, Output, WebSearchProgress> = {
  name: WEB_SEARCH_TOOL_META.name,
  userFacingName: WEB_SEARCH_TOOL_META.userFacingName,
  getToolUseSummary: WEB_SEARCH_TOOL_META.getToolUseSummary,
  getActivityDescription: WEB_SEARCH_TOOL_META.getActivityDescription,
  ...SHARED_SEARCH_VIEW,
}

export const providerSearchToolView: ToolView<WebSearchMetaInput, Output, WebSearchProgress> = {
  name: PROVIDER_SEARCH_TOOL_META.name,
  userFacingName: PROVIDER_SEARCH_TOOL_META.userFacingName,
  getToolUseSummary: PROVIDER_SEARCH_TOOL_META.getToolUseSummary,
  getActivityDescription: PROVIDER_SEARCH_TOOL_META.getActivityDescription,
  ...SHARED_SEARCH_VIEW,
}
