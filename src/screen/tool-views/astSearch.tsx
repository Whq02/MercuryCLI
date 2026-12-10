import * as React from 'react'
import { FallbackToolUseErrorMessage, ShortErrorLine } from './kit/FallbackToolUseErrorMessage.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { Text } from '../themedRenderer.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { FILE_NOT_FOUND_CWD_NOTE } from '../../platform/files/file.js'
import { extractTag } from '../../engine/message-shapes/text.js'
import { SearchResultSummary } from './kit/SearchResultSummary.js'
import {
  AST_SEARCH_TOOL_META,
  type AstSearchMetaInput,
} from '../../tools/kit/meta/astSearch.js'
import type { ToolView } from './contract.js'

type RenderOutput = {
  mode: 'matches' | 'count'
  text: string
  matchCount: number
  fileCount: number
  shown: number
  truncated: boolean
  capped: boolean
}

function renderToolUseMessage(input: Partial<AstSearchMetaInput>, _options: { verbose: boolean }): React.ReactNode {
  if (!input.pattern) return null
  const where = [input.path, input.glob, input.lang].filter(Boolean).join(' ')
  return (
    <Text>
      {input.pattern}
      {where ? <Text dimColor> in {where}</Text> : null}
      {input.mode === 'count' ? <Text dimColor> (count)</Text> : null}
    </Text>
  )
}

function renderToolResultMessage(
  output: RenderOutput,
  _progressMessages: unknown,
  { verbose, isTranscriptMode }: { verbose: boolean; isTranscriptMode?: boolean },
): React.ReactNode {
  const revealed = verbose || isTranscriptMode === true
  return (
    <SearchResultSummary
      count={output.matchCount}
      label="matches"
      secondaryCount={output.fileCount}
      secondaryLabel="files"
      body={output.text}
      verbose={revealed}
      trailer={output.capped ? 'bound reached' : undefined}
    />
  )
}

function isResultTruncated(output: RenderOutput | undefined): boolean {
  if (!output) return false
  return output.matchCount > 0 && Boolean(output.text)
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (!verbose && typeof result === 'string' && !isDenialResultText(result)) {
    const extracted = extractTag(result, 'tool_use_error')
    if (extracted !== null) {
      if (extracted.includes(FILE_NOT_FOUND_CWD_NOTE)) return <ShortErrorLine text="File not found" />
      if (extracted.startsWith('The pattern ')) return <ShortErrorLine text="Pattern did not parse" />
      return <ShortErrorLine text="Error searching structurally" />
    }
  }
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

export const astSearchToolView: ToolView<AstSearchMetaInput, RenderOutput> = {
  name: AST_SEARCH_TOOL_META.name,
  userFacingName: AST_SEARCH_TOOL_META.userFacingName,
  getToolUseSummary: AST_SEARCH_TOOL_META.getToolUseSummary,
  getActivityDescription: AST_SEARCH_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolResultMessage,
  isResultTruncated,
  renderToolUseErrorMessage,
}
