import * as React from 'react'

import type { FileWriteInput, Output as WriteOutput } from '../../tools/write/WriteTool.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import type { SettledToolUseHead } from '../../tools/kit/tool.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { FileTooLargeError, readFileInRange } from '../../platform/files/readFileInRange.js'
import { isRemotePath } from '../../platform/remote-file-target/target.js'
import { getPatchForDisplay } from '../../platform/text/diff.js'
import { countCharInString, firstLineOf, plural } from '../../platform/text/strings.js'
import { WRITE_TOOL_META } from '../../tools/kit/meta/write.js'
import { isSqliteRowTarget } from '../../tools/kit/sqliteRowTarget.js'
import { toolErrorReason } from '../../tools/kit/toolErrorReason.js'
import { useLoad } from '../effects/effects.js'
import { useTerminalSize } from '../fullscreen-layout/useTerminalSize.js'
import { HighlightedCode } from '../highlighted-code/HighlightedCode.js'
import { CtrlOToExpand } from '../messages/CtrlOToExpand.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import type { ToolView } from './contract.js'
import { EditUpdatedMessage, updatedHead } from './kit/EditUpdatedMessage.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FileEditToolUseRejectedMessage } from './kit/FileEditToolUseRejectedMessage.js'
import { FilePathLink } from './kit/FilePathLink.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { Box, Text } from './kit/primitives.js'

const MAX_LINES_TO_RENDER = 10
const MAX_REJECTED_DIFF_BYTES = 1024 * 1024

function countActualLines(content: string): number {
  if (content === '') return 0
  const newlines = countCharInString(content, '\n')
  return content.endsWith('\n') ? newlines : newlines + 1
}

function NoChangeResult({ filePath }: { filePath: string }): React.ReactNode {
  const tokens = useMercuryTokens()
  return (
    <MessageResponse>
      <Text color={tokens.textMuted}>
        No changes — {getDisplayPath(filePath)} already matches the provided content
      </Text>
    </MessageResponse>
  )
}

function CreateResult({
  filePath,
  content,
  verbose,
  condensed,
}: {
  filePath: string
  content: string
  verbose: boolean
  condensed: boolean
}): React.ReactNode {
  const { columns } = useTerminalSize()
  const tokens = useMercuryTokens()
  const lineCount = countActualLines(content)
  const codeWidth = Math.max(20, columns - 6)

  if (!verbose) {
    if (condensed) return null
    if (content === '') {
      return (
        <MessageResponse>
          <Text color={tokens.textMuted}>(empty file)</Text>
        </MessageResponse>
      )
    }
    const hiddenLines = Math.max(0, lineCount - MAX_LINES_TO_RENDER)
    return (
      <MessageResponse>
        <Box flexDirection="column">
          <HighlightedCode
            code={content.split('\n').slice(0, MAX_LINES_TO_RENDER).join('\n')}
            filePath={filePath}
            width={codeWidth}
          />
          {hiddenLines > 0 ? (
            <Text color={tokens.textMuted}>
              +{hiddenLines} more {plural(hiddenLines, 'line')} <CtrlOToExpand />
            </Text>
          ) : null}
        </Box>
      </MessageResponse>
    )
  }

  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          <Text color={tokens.failureText}>Wrote</Text> <Text bold>{lineCount}</Text> {plural(lineCount, 'line')} to {getDisplayPath(filePath)}
          {isSqliteRowTarget(filePath) ? ' · not checkpointed' : ''}
        </Text>
        {content === '' ? (
          <Text color={tokens.textMuted}>(empty file)</Text>
        ) : (
          <HighlightedCode code={content} filePath={filePath} width={codeWidth} />
        )}
      </Box>
    </MessageResponse>
  )
}

type RejectedPreviewState =
  | { kind: 'loading' }
  | { kind: 'create' }
  | { kind: 'update'; originalContent: string; patch: ReturnType<typeof getPatchForDisplay> }
  | { kind: 'error' }

function RejectedWritePreview({
  filePath,
  content,
  verbose,
}: {
  filePath: string
  content: string
  verbose: boolean
}): React.ReactNode {
  const tokens = useMercuryTokens()
  const remote = isRemotePath(filePath)
  const [state, setState] = React.useState<RejectedPreviewState>(() =>
    remote ? { kind: 'create' } : { kind: 'loading' },
  )

  useLoad(signal => {
    if (remote) {
      setState({ kind: 'create' })
      return
    }
    setState({ kind: 'loading' })
    return readFileInRange(filePath, 0, undefined, MAX_REJECTED_DIFF_BYTES, signal).then(
      result => {
        if (signal.aborted) return
        const originalContent = result.content
        const patch = getPatchForDisplay({
          filePath,
          fileContents: originalContent,
          edits: [{ old_string: originalContent, new_string: content }],
        })
        setState({ kind: 'update', originalContent, patch })
      },
      error => {
        if (signal.aborted) return
        if (isENOENT(error) || error instanceof FileTooLargeError) {
          setState({ kind: 'create' })
        } else {
          setState({ kind: 'error' })
        }
      },
    )
  }, [filePath, content, remote])

  if (state.kind === 'error') {
    return (
      <MessageResponse>
        <Text color={tokens.textMuted}>no changes</Text>
      </MessageResponse>
    )
  }
  if (state.kind === 'update') {
    return (
      <FileEditToolUseRejectedMessage
        file_path={filePath}
        operation="update"
        patch={state.patch}
        firstLine={firstLineOf(content)}
        fileContent={state.originalContent}
        style="condensed"
        verbose={verbose}
      />
    )
  }
  return (
    <FileEditToolUseRejectedMessage
      file_path={filePath}
      operation="write"
      content={content}
      firstLine={firstLineOf(content)}
      verbose={verbose}
    />
  )
}

function WriteShortErrorLine({ text }: { text: string }): React.ReactNode {
  const tokens = useMercuryTokens()
  return (
    <MessageResponse>
      <Text color={tokens.warning}>{text}</Text>
    </MessageResponse>
  )
}

export const writeToolView: ToolView<FileWriteInput, WriteOutput> = {
  name: WRITE_TOOL_META.name,
  userFacingName: WRITE_TOOL_META.userFacingName,
  getToolUseSummary: WRITE_TOOL_META.getToolUseSummary,
  getActivityDescription: WRITE_TOOL_META.getActivityDescription,
  renderToolUseMessage(
    input: Partial<FileWriteInput> | undefined,
    _options: { verbose: boolean },
  ): React.ReactNode {
    if (!input?.file_path) return null
    return (
      <FilePathLink filePath={input.file_path}>
        {getDisplayPath(input.file_path)}
      </FilePathLink>
    )
  },
  settledToolUseHead(
    _input: Partial<FileWriteInput> | undefined,
    output: WriteOutput | undefined,
  ): SettledToolUseHead | null {
    if (!output) return null
    if (output.type === 'update') return updatedHead('Updated', output.filePath, output.structuredPatch)
    if (output.type !== 'create') return null
    const lineCount = countActualLines(output.content)
    return {
      verb: 'Wrote',
      count: lineCount,
      words: `${plural(lineCount, 'line')} to`,
      ...(isSqliteRowTarget(output.filePath) ? { note: 'not checkpointed' } : {}),
    }
  },
  isResultTruncated(output: WriteOutput | undefined): boolean {
    if (!output || output.type !== 'create') return false
    return countActualLines(output.content) > MAX_LINES_TO_RENDER
  },
  renderToolResultMessage(
    output: WriteOutput | undefined,
    _progressMessages: unknown,
    {
      verbose,
      style,
      isTranscriptMode,
    }: { verbose: boolean; style?: 'condensed' | 'default'; isTranscriptMode?: boolean },
  ): React.ReactNode {
    if (!output) return null
    const effectiveVerbose = verbose || isTranscriptMode === true
    if (output.type === 'delete' || output.type === 'not-found') {
      const head =
        output.type === 'delete'
          ? 'Deleted one SQLite row'
          : 'Row not found'
      return (
        <MessageResponse>
          <Text>
            {head} — {getDisplayPath(output.filePath)}
            {output.content !== '' ? ` · ${output.content}` : ''}
            {output.type === 'delete' ? ' · not checkpointed' : ''}
          </Text>
        </MessageResponse>
      )
    }
    if (output.type === 'no-change') {
      return <NoChangeResult filePath={output.filePath} />
    }
    if (output.type === 'update') {
      return (
        <EditUpdatedMessage
          filePath={output.filePath}
          structuredPatch={output.structuredPatch}
          firstLine={firstLineOf(output.content)}
          fileContent={output.originalFile ?? ''}
          verbose={effectiveVerbose}
          headSettles={!effectiveVerbose}
          {...(style === 'condensed' ? { style: 'condensed' as const } : {})}
        />
      )
    }
    return (
      <CreateResult
        filePath={output.filePath}
        content={output.content}
        verbose={effectiveVerbose}
        condensed={style === 'condensed'}
      />
    )
  },
  renderToolUseRejectedMessage(
    input?: Partial<FileWriteInput>,
    options?: { verbose?: boolean },
  ): React.ReactNode {
    if (!input?.file_path || input.content === undefined) return null
    return (
      <RejectedWritePreview
        filePath={input.file_path}
        content={input.content}
        verbose={options?.verbose ?? false}
      />
    )
  },
  renderToolUseErrorMessage(
    result: ToolResultBlockParam['content'],
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!verbose && typeof result === 'string' && !isDenialResultText(result)) {
      return <WriteShortErrorLine text={toolErrorReason(result, 'Error writing file')} />
    }
    return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
  },
}
