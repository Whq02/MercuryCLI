import * as React from 'react'

import type { Input as GrepInput, Output as GrepOutput } from '../../tools/grep/GrepTool.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { extractTag } from '../../engine/messages/messages.js'
import { FILE_NOT_FOUND_CWD_NOTE } from '../../platform/files/file.js'
import { truncate } from '../../platform/text/format.js'
import { GREP_TOOL_META } from '../../tools/kit/toolMeta.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../../tools/kit/toolLimits.js'
import { Text } from '../themedRenderer.js'
import type { ToolView } from './contract.js'
import { FallbackToolUseErrorMessage, ShortErrorLine } from './kit/FallbackToolUseErrorMessage.js'
import { SearchResultSummary } from './kit/SearchResultSummary.js'

export function renderSearchToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (!verbose && typeof result === 'string' && !isDenialResultText(result)) {
    const extracted = extractTag(result, 'tool_use_error')
    if (extracted !== null) {
      if (extracted.includes(FILE_NOT_FOUND_CWD_NOTE)) {
        return <ShortErrorLine text="File not found" />
      }
      return <ShortErrorLine text="Error searching files" />
    }
  }
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

export const grepToolView: ToolView<GrepInput, GrepOutput> = {
  name: GREP_TOOL_META.name,
  userFacingName: () => 'Search',
  getToolUseSummary(input?: Partial<GrepInput>): string | null {
    if (!input?.pattern) return null
    return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
  },
  getActivityDescription(input?: Partial<GrepInput>): string {
    return input?.pattern ? `Searching for ${input.pattern}` : 'Searching'
  },
  renderToolUseMessage(
    input: Partial<GrepInput> | undefined,
    _options: { verbose: boolean },
  ): React.ReactNode {
    if (!input?.pattern) return null
    if (input.path) {
      return (
        <Text>
          {input.pattern}
          <Text dimColor> in {input.path}</Text>
        </Text>
      )
    }
    return input.pattern
  },
  renderToolResultMessage(
    output: GrepOutput | undefined,
    _progressMessages: unknown,
    { verbose, isTranscriptMode }: { verbose: boolean; isTranscriptMode?: boolean },
  ): React.ReactNode {
    if (!output) return null
    const revealed = verbose || isTranscriptMode === true
    const page =
      output.appliedLimit === undefined
        ? undefined
        : `${output.appliedOffset !== undefined && output.appliedOffset > 0 ? 'one page' : 'first page'}, more exist`
    switch (output.mode) {
      case 'content':
        return (
          <SearchResultSummary
            count={output.numLines ?? 0}
            label="lines"
            body={output.content}
            verbose={revealed}
            trailer={page}
          />
        )
      case 'count':
        return (
          <SearchResultSummary
            count={output.numMatches ?? 0}
            label="matches"
            secondaryCount={output.numFiles}
            secondaryLabel="files"
            body={output.content}
            verbose={revealed}
            trailer={page}
          />
        )
      default:
        return (
          <SearchResultSummary
            count={output.numFiles}
            label="files"
            body={output.filenames.join('\n')}
            verbose={revealed}
            trailer={page}
          />
        )
    }
  },
  isResultTruncated(output: GrepOutput | undefined): boolean {
    if (!output) return false
    switch (output.mode) {
      case 'content':
        return (output.numLines ?? 0) > 0 && Boolean(output.content)
      case 'count':
        return (output.numMatches ?? 0) > 0 && Boolean(output.content)
      default:
        return output.numFiles > 0 && output.filenames.length > 0
    }
  },
  renderToolUseErrorMessage: renderSearchToolUseErrorMessage,
}
