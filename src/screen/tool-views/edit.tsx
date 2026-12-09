import * as React from 'react'

import type { FileEditInput, FileEditOutput } from '../../tools/edit/schema.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import type { SettledToolUseHead } from '../../tools/kit/tool.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { consentContentWidth } from '../../permissions/cards/consentBodyBudget.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { firstLineOf } from '../../platform/text/strings.js'
import { EDIT_TOOL_META } from '../../tools/kit/meta/edit.js'
import { toolErrorReason } from '../../tools/kit/toolErrorReason.js'
import { HighlightedCode } from '../highlighted-code/HighlightedCode.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import type { ToolView } from './contract.js'
import { EditDiff } from './kit/EditDiff.js'
import { EditUpdatedMessage, updatedHead } from './kit/EditUpdatedMessage.js'
import { FallbackToolUseErrorMessage, ShortErrorLine } from './kit/FallbackToolUseErrorMessage.js'
import { FallbackToolUseRejectedMessage } from './kit/FallbackToolUseRejectedMessage.js'
import { FilePathLink } from './kit/FilePathLink.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { Text } from './kit/primitives.js'

function NoChangeMessage({ filePath }: { filePath: string }): React.ReactNode {
  const tokens = useMercuryTokens()
  return (
    <MessageResponse>
      <Text color={tokens.textMuted}>
        No changes — {getDisplayPath(filePath)} already matches the requested content
      </Text>
    </MessageResponse>
  )
}

export const editToolView: ToolView<FileEditInput, FileEditOutput> = {
  name: EDIT_TOOL_META.name,
  userFacingName: EDIT_TOOL_META.userFacingName,
  getToolUseSummary: EDIT_TOOL_META.getToolUseSummary,
  getActivityDescription: EDIT_TOOL_META.getActivityDescription,
  renderToolUseMessage(
    input: Partial<FileEditInput> | undefined,
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!input?.file_path) return null
    return (
      <FilePathLink filePath={input.file_path}>
        {verbose ? input.file_path : getDisplayPath(input.file_path)}
      </FilePathLink>
    )
  },
  settledToolUseHead(
    input: Partial<FileEditInput> | undefined,
    output: FileEditOutput | undefined,
  ): SettledToolUseHead | null {
    if (!output || output.noChange) return null
    return updatedHead(input?.old_string === '' ? 'Created' : 'Updated', output.filePath, output.structuredPatch)
  },
  renderToolResultMessage(
    output: FileEditOutput | undefined,
    _progressMessages: unknown,
    { verbose, style, isTranscriptMode }: { verbose: boolean; style?: 'condensed' | 'default'; isTranscriptMode?: boolean },
  ): React.ReactNode {
    if (!output) return null
    if (output.noChange) {
      return <NoChangeMessage filePath={output.filePath} />
    }
    return (
      <EditUpdatedMessage
        filePath={output.filePath}
        structuredPatch={output.structuredPatch}
        firstLine={firstLineOf(output.originalFile)}
        fileContent={output.originalFile}
        verbose={verbose}
        style={style === 'condensed' ? 'condensed' : undefined}
        headSettles={!verbose && isTranscriptMode !== true}
      />
    )
  },
  renderToolUseRejectedMessage(
    input?: Partial<FileEditInput>,
    options?: { verbose?: boolean; width?: number | string },
  ): React.ReactNode {
    if (!input?.file_path) {
      return <FallbackToolUseRejectedMessage />
    }
    const availableWidth =
      typeof options?.width === 'number' ? consentContentWidth(options.width) : undefined
    if (input.old_string === '') {
      return (
        <MessageResponse>
          <HighlightedCode
            code={input.new_string ?? ''}
            filePath={input.file_path}
            width={availableWidth}
          />
        </MessageResponse>
      )
    }
    return (
      <EditDiff
        file_path={input.file_path}
        edits={[
          {
            old_string: input.old_string,
            new_string: input.new_string,
            replace_all: input.replace_all,
          },
        ]}
        availableWidth={availableWidth}
      />
    )
  },
  renderToolUseErrorMessage(
    result: ToolResultBlockParam['content'],
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!verbose && typeof result === 'string' && !isDenialResultText(result)) {
      return <ShortErrorLine text={toolErrorReason(result, 'Error editing file')} />
    }
    return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
  },
}
