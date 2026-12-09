import * as React from 'react'

import type { Input as GlobInput, Output as GlobOutput } from '../../tools/glob/GlobTool.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { truncate } from '../../platform/text/format.js'
import { GLOB_TOOL_META } from '../../tools/kit/toolMeta.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../../tools/kit/toolLimits.js'
import { Text } from '../themedRenderer.js'
import type { ToolView } from './contract.js'
import { renderSearchToolUseErrorMessage } from './grep.js'
import { SearchResultSummary } from './kit/SearchResultSummary.js'

export const globToolView: ToolView<GlobInput, GlobOutput> = {
  name: GLOB_TOOL_META.name,
  userFacingName: () => 'Search',
  getToolUseSummary(input?: Partial<GlobInput>): string | null {
    if (!input?.pattern) return null
    return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
  },
  renderToolUseMessage(
    input: Partial<GlobInput> | undefined,
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!input?.pattern) return null
    if (input.path) {
      const shown = verbose ? input.path : getDisplayPath(input.path)
      return (
        <Text>
          {input.pattern}
          <Text dimColor> in {shown}</Text>
        </Text>
      )
    }
    return input.pattern
  },
  renderToolResultMessage(
    output: GlobOutput | undefined,
    _progressMessages: unknown,
    opts: { verbose: boolean; isTranscriptMode?: boolean },
  ): React.ReactNode {
    if (!output) return null
    const revealed = (opts.verbose || opts.isTranscriptMode === true) && output.filenames.length > 0
    return (
      <SearchResultSummary
        count={output.numFiles}
        label="files"
        body={output.filenames.length > 0 ? output.filenames.join('\n') : undefined}
        verbose={revealed}
        trailer={output.durationMs > 0 ? `${Math.round(output.durationMs)}ms` : undefined}
      />
    )
  },
  isResultTruncated(output: GlobOutput | undefined): boolean {
    if (!output) return false
    return output.filenames.length > 0
  },
  renderToolUseErrorMessage: renderSearchToolUseErrorMessage,
}
