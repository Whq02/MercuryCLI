import * as React from 'react'
import { Text } from '../themedRenderer.js'
import { oneLineCommandDisplay, TOOL_USE_LINE_MAX_CHARS } from '../../tools/kit/commandDisplay.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { ShellProgressMessage } from '../shell-output/ShellProgressMessage.js'
import BashToolResultMessage, { type BashResultContent } from './kit/BashToolResultMessage.js'
import { isSedInPlaceEdit, parseSedEditCommand } from '../../platform/shell/bash/sedEditParser.js'
import { extractBashCommentLabel } from '../../platform/shell/bash/commentLabel.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { isFullscreenActive } from '../fullscreen-layout/fullscreen.js'
import { isOutputLineTruncated } from '../../tools/kit/truncatedOutput.js'
import { BASH_TOOL_META, type BashMetaInput } from '../../tools/kit/meta/bash.js'
import type { ProgressMessage } from '../../engine/message-shapes/message.js'
import type { BashProgress } from '../../tools/kit/toolProgress.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import type { ToolView } from './contract.js'

type BashInput = BashMetaInput & {
  timeout?: number
}

function renderToolUseMessage(
  input: Partial<BashInput>,
  { verbose }: { theme?: unknown; verbose: boolean; commands?: unknown },
): React.ReactNode {
  const command = input.command
  if (!command) return null
  if (isSedInPlaceEdit(command)) {
    const info = parseSedEditCommand(command)
    if (info !== null) {
      return verbose ? info.filePath : getDisplayPath(info.filePath)
    }
  }
  if (verbose) return command
  if (isFullscreenActive()) {
    const label = extractBashCommentLabel(command)
    if (label !== undefined) {
      return label.length > TOOL_USE_LINE_MAX_CHARS
        ? `${label.slice(0, TOOL_USE_LINE_MAX_CHARS).trimEnd()}…`
        : label
    }
  }
  return oneLineCommandDisplay(command)
}

function renderToolUseProgressMessage(
  progressMessages: ProgressMessage<BashProgress>[],
  {
    verbose,
  }: {
    tools?: unknown
    verbose: boolean
    terminalSize?: { columns: number; rows: number }
    inProgressToolCallCount?: number
    isTranscriptMode?: boolean
  },
): React.ReactNode {
  const latest = progressMessages[progressMessages.length - 1]?.data
  if (!latest) {
    return (
      <MessageResponse height={1}>
        <Text color={FAINT} dimColor>
          running…
        </Text>
      </MessageResponse>
    )
  }
  return (
    <ShellProgressMessage
      output={latest.output}
      fullOutput={latest.fullOutput}
      elapsedTimeSeconds={latest.elapsedTimeSeconds}
      totalLines={latest.totalLines}
      totalBytes={latest.totalBytes}
      timeoutMs={latest.timeoutMs}
      taskId={latest.taskId}
      verbose={verbose}
    />
  )
}

function renderToolUseQueuedMessage(): React.ReactNode {
  return (
    <Text color={FAINT} dimColor>
      waiting…
    </Text>
  )
}

function renderToolResultMessage(
  content: BashResultContent,
  progressMessages: ProgressMessage<BashProgress>[],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  const timeoutMs = progressMessages[progressMessages.length - 1]?.data?.timeoutMs
  return (
    <BashToolResultMessage
      content={content}
      verbose={verbose}
      timeoutMs={timeoutMs}
    />
  )
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { progressMessagesForMessage?: unknown; tools?: unknown; verbose: boolean },
): React.ReactNode {
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

function isResultTruncated(output: BashResultContent): boolean {
  return isOutputLineTruncated(output.stdout) || isOutputLineTruncated(output.stderr)
}

export const bashToolView: ToolView<BashInput, BashResultContent, BashProgress> = {
  name: BASH_TOOL_META.name,
  userFacingName: BASH_TOOL_META.userFacingName,
  getToolUseSummary: BASH_TOOL_META.getToolUseSummary,
  getActivityDescription: BASH_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolUseQueuedMessage,
  renderToolResultMessage,
  renderToolUseErrorMessage,
  isResultTruncated,
}
