import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { oneLineCommandDisplay } from '../../tools/kit/commandDisplay.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { ShellProgressMessage } from '../shell-output/ShellProgressMessage.js'
import { ShellTimeDisplay } from '../shell-output/ShellTimeDisplay.js'
import { OutputLine } from '../shell-output/OutputLine.js'
import { isOutputLineTruncated } from '../../tools/kit/truncatedOutput.js'
import { POWERSHELL_TOOL_META, type PowerShellMetaInput } from '../../tools/kit/meta/powershell.js'
import type { ProgressMessage } from '../../engine/message-shapes/message.js'
import type { PowerShellProgress } from '../../tools/kit/toolProgress.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import type { ToolView } from './contract.js'

type PSResult = {
  stdout: string
  stderr: string
  interrupted?: boolean
  isImage?: boolean
  backgroundTaskId?: string
  returnCodeInterpretation?: string
}

function renderToolUseMessage(
  input: Partial<PowerShellMetaInput>,
  { verbose }: { verbose: boolean; theme?: unknown },
): React.ReactNode {
  const command = input.command
  if (!command) return null
  if (verbose) return command
  return <Text>{oneLineCommandDisplay(command)}</Text>
}

function renderToolUseProgressMessage(
  progressMessages: ProgressMessage<PowerShellProgress>[],
  { verbose }: { tools?: unknown; verbose: boolean; terminalSize?: { columns: number; rows: number }; inProgressToolCallCount?: number },
): React.ReactNode {
  const latest = progressMessages[progressMessages.length - 1]?.data
  if (!latest) return <Text color={FAINT} dimColor>running…</Text>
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
  return <Text color={FAINT} dimColor>waiting…</Text>
}

function renderToolResultMessage(
  content: PSResult,
  progressMessages: ProgressMessage<PowerShellProgress>[],
  { verbose }: { verbose: boolean; theme?: unknown; tools?: unknown; style?: unknown },
): React.ReactNode {
  const timeoutMs = progressMessages[progressMessages.length - 1]?.data?.timeoutMs
  if (content.isImage) {
    return <Text color={FAINT} dimColor>[image data detected and sent to Mercury]</Text>
  }
  const stdout = content.stdout ?? ''
  const stderr = content.stderr ?? ''
  const stdoutEmpty = stdout.trim() === ''
  const stderrBlank = stderr.trim() === ''
  return (
    <Box flexDirection="column">
      {!stdoutEmpty && <OutputLine content={stdout} verbose={verbose} />}
      {!stderrBlank && <OutputLine content={stderr} verbose={verbose} isError />}
      {stdoutEmpty && stderrBlank && <EmptyRow content={content} />}
      {typeof timeoutMs === 'number' && timeoutMs > 0 && <ShellTimeDisplay timeoutMs={timeoutMs} />}
    </Box>
  )
}

function EmptyRow({ content }: { content: PSResult }): React.ReactNode {
  if (content.backgroundTaskId) {
    return (
      <MessageResponse height={1}>
        <Text color={FAINT} dimColor>
          Running in the background
        </Text>
      </MessageResponse>
    )
  }
  if (content.interrupted) {
    return (
      <MessageResponse height={1}>
        <Text color={FAINT} dimColor>
          Interrupted
        </Text>
      </MessageResponse>
    )
  }
  return (
    <MessageResponse height={1}>
      <Text color={FAINT} dimColor>
        {content.returnCodeInterpretation ?? '(No output)'}
      </Text>
    </MessageResponse>
  )
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean; progressMessagesForMessage?: unknown; tools?: unknown },
): React.ReactNode {
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

function isResultTruncated(output: PSResult): boolean {
  return isOutputLineTruncated(output.stdout) || isOutputLineTruncated(output.stderr)
}

export const powershellToolView: ToolView<PowerShellMetaInput, PSResult, PowerShellProgress> = {
  name: POWERSHELL_TOOL_META.name,
  userFacingName: POWERSHELL_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolUseQueuedMessage,
  renderToolResultMessage,
  renderToolUseErrorMessage,
  isResultTruncated,
}
