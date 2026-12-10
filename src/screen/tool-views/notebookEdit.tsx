import * as React from 'react'

import type { Output as NotebookEditOutput } from '../../tools/notebook-edit/NotebookEditTool.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { extractTag } from '../../engine/message-shapes/text.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { NOTEBOOK_EDIT_TOOL_META } from '../../tools/kit/meta/notebookEdit.js'
import { HighlightedCode } from '../highlighted-code/HighlightedCode.js'
import type { ToolView } from './contract.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FilePathLink } from './kit/FilePathLink.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { NotebookEditRejectedMessage } from './kit/NotebookEditRejectedMessage.js'
import { Box, Text } from './kit/primitives.js'

type NotebookEditUiInput = {
  notebook_path?: string
  cell_id?: string
  new_source?: string
  cell_type?: 'code' | 'markdown'
  edit_mode?: 'replace' | 'insert' | 'delete'
}

const VERBOSE_SOURCE_PREVIEW_CHARS = 30

function NotebookShortErrorLine({ text }: { text: string }): React.ReactNode {
  return (
    <MessageResponse height={1}>
      <Text color="error">{text}</Text>
    </MessageResponse>
  )
}

function ResultCard({ output }: { output: NotebookEditOutput }): React.ReactNode {
  if (output.error) {
    return (
      <MessageResponse height={1}>
        <Text color="error">{output.error}</Text>
      </MessageResponse>
    )
  }
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          Updated cell <Text bold>{output.cell_id}</Text>:
        </Text>
        <Box marginLeft={2}>
          <HighlightedCode code={output.new_source} filePath="notebook.py" />
        </Box>
      </Box>
    </MessageResponse>
  )
}

export const notebookEditToolView: ToolView<NotebookEditUiInput, NotebookEditOutput> = {
  name: NOTEBOOK_EDIT_TOOL_META.name,
  userFacingName: NOTEBOOK_EDIT_TOOL_META.userFacingName,
  getToolUseSummary: NOTEBOOK_EDIT_TOOL_META.getToolUseSummary,
  getActivityDescription: NOTEBOOK_EDIT_TOOL_META.getActivityDescription,
  renderToolUseMessage(
    input?: NotebookEditUiInput,
    options?: { verbose?: boolean },
  ): React.ReactNode {
    if (!input?.notebook_path || input.new_source === undefined || !input.cell_type) return null
    if (!options?.verbose) {
      return (
        <Text>
          {}
          <FilePathLink filePath={input.notebook_path}>
            {getDisplayPath(input.notebook_path)}
          </FilePathLink>
          @{input.cell_id}
        </Text>
      )
    }
    return (
      <Text>
        <FilePathLink filePath={input.notebook_path} />@{input.cell_id},{' '}
        content: {input.new_source.slice(0, VERBOSE_SOURCE_PREVIEW_CHARS)}…, cell_type: {input.cell_type},
        edit_mode: {input.edit_mode ?? 'replace'}
      </Text>
    )
  },
  renderToolUseRejectedMessage(
    input?: NotebookEditUiInput,
    options?: { verbose?: boolean },
  ): React.ReactNode {
    return (
      <NotebookEditRejectedMessage
        notebook_path={input?.notebook_path ?? ''}
        cell_id={input?.cell_id}
        new_source={input?.new_source ?? ''}
        cell_type={input?.cell_type}
        edit_mode={input?.edit_mode}
        verbose={options?.verbose ?? false}
      />
    )
  },
  renderToolUseErrorMessage(
    result: ToolResultBlockParam['content'],
    { verbose }: { verbose: boolean },
  ): React.ReactNode {
    if (!verbose && typeof result === 'string' && !isDenialResultText(result) && extractTag(result, 'tool_use_error') !== null) {
      return <NotebookShortErrorLine text="Error editing notebook" />
    }
    return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
  },
  renderToolResultMessage(output: NotebookEditOutput | undefined): React.ReactNode {
    if (!output) return null
    return <ResultCard output={output} />
  },
}
