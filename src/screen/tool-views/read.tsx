import * as React from 'react'

import type { Input as ReadInput, Output as ReadOutput } from '../../tools/read/ReadTool.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { extractTag } from '../../engine/message-shapes/text.js'
import { FILE_NOT_FOUND_CWD_NOTE, getDisplayPath } from '../../platform/files/file.js'
import { REMOTE_FILE_NOT_FOUND } from '../../platform/remote-file-target/target.js'
import { formatFileSize } from '../../platform/text/format.js'
import { plural } from '../../platform/text/strings.js'
import { crewmateOutputTaskId, READ_TOOL_META } from '../../tools/kit/meta/read.js'
import { resultResolvedNames } from '../../tools/kit/readResolvedNames.js'
import { ToolCardMeta, toolCardCountColor } from '../widgets/toolCardMeta.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import type { ToolView } from './contract.js'
import { FallbackToolUseErrorMessage, ShortErrorLine } from './kit/FallbackToolUseErrorMessage.js'
import { FilePathLink } from './kit/FilePathLink.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { Text } from './kit/primitives.js'

function ReadResultSummary({ output }: { output: ReadOutput }): React.ReactNode {
  const tokens = useMercuryTokens()
  switch (output.type) {
    case 'image':
      return (
        <Text color={toolCardCountColor()}>
          image
          <ToolCardMeta text={formatFileSize(output.file.originalSize)} />
        </Text>
      )
    case 'notebook': {
      const count = output.file.cells.length
      if (count === 0) return <Text color={tokens.warning}>Notebook has no cells</Text>
      return (
        <Text>
          Read <Text bold>{count}</Text> {plural(count, 'cell')}
        </Text>
      )
    }
    case 'pdf':
      return (
        <Text>
          PDF <Text color={tokens.textMuted}>({formatFileSize(output.file.originalSize)})</Text>
        </Text>
      )
    case 'parts':
      return (
        <Text>
          Read <Text bold>{output.file.count}</Text> {plural(output.file.count, 'page')}{' '}
          <Text color={tokens.textMuted}>({formatFileSize(output.file.originalSize)})</Text>
        </Text>
      )
    case 'file_unchanged':
      return <Text color={tokens.textMuted}>unchanged since last read</Text>
    case 'text': {
      const resolvedName = resultResolvedNames.get(output)
      return (
        <Text>
          Read <Text bold>{output.file.numLines}</Text> {plural(output.file.numLines, 'line')}
          {resolvedName !== undefined ? <Text color={tokens.textMuted}> ({resolvedName})</Text> : null}
        </Text>
      )
    }
  }
}

export const readToolView: ToolView<ReadInput, ReadOutput> = {
  name: READ_TOOL_META.name,
  userFacingName: READ_TOOL_META.userFacingName,
  getToolUseSummary: READ_TOOL_META.getToolUseSummary,
  getActivityDescription: READ_TOOL_META.getActivityDescription,
  renderToolUseMessage(
    input: Partial<ReadInput> | undefined,
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!input?.file_path) return null
    if (crewmateOutputTaskId(input.file_path) !== null) return ''
    const trailers: string[] = []
    if (input.pages) {
      trailers.push(`pages ${input.pages}`)
    } else if (verbose && (input.offset !== undefined || input.limit !== undefined)) {
      const start = input.offset ?? 1
      trailers.push(input.limit !== undefined ? `lines ${start}-${start + input.limit - 1}` : `from line ${start}`)
    }
    return (
      <Text>
        <FilePathLink filePath={input.file_path}>
          {verbose ? input.file_path : getDisplayPath(input.file_path)}
        </FilePathLink>
        {trailers.length > 0 ? ` · ${trailers.join(' · ')}` : null}
      </Text>
    )
  },
  renderToolUseTag(input?: Partial<ReadInput>): string | null {
    const taskId = crewmateOutputTaskId(input?.file_path)
    return taskId !== null ? taskId : null
  },
  renderToolResultMessage(output: ReadOutput | undefined): React.ReactNode {
    if (!output) return null
    return (
      <MessageResponse height={1}>
        <ReadResultSummary output={output} />
      </MessageResponse>
    )
  },
  renderToolUseErrorMessage(
    result: ToolResultBlockParam['content'],
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!verbose && typeof result === 'string' && !isDenialResultText(result)) {
      if (result.includes(FILE_NOT_FOUND_CWD_NOTE) || result.includes(REMOTE_FILE_NOT_FOUND)) {
        return <ShortErrorLine text="File not found" />
      }
      if (extractTag(result, 'tool_use_error') !== null) {
        return <ShortErrorLine text="Error reading file" />
      }
    }
    return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
  },
}
