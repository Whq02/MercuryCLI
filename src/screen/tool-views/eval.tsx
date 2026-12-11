
import * as React from 'react'
import { isAbsolute } from 'node:path'
import { Box, Text } from '../themedRenderer.js'
import { Message as MessageComponent } from '../messages/Message.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { CtrlOToExpand, NestedRowsProvider } from '../messages/CtrlOToExpand.js'
import { FallbackToolUseRejectedMessage } from './kit/FallbackToolUseRejectedMessage.js'
import { ShellTimeDisplay } from '../shell-output/ShellTimeDisplay.js'
import type { ProgressMessage } from '../../engine/message-shapes/message.js'
import type { EvalToolProgress } from '../../tools/kit/toolProgress.js'
import type { Tools } from '../../tools/kit/tool.js'
import { buildNestedLookups } from '../../engine/messages/messages.js'
import { evalCallLine, type EvalToolOutput } from '../../tools/eval/EvalTool.js'
import { formatDuration } from '../../platform/text/format.js'
import { getDisplayPath } from '../../platform/files/file.js'
import { EVAL_TOOL_META, type EvalMetaInput } from '../../tools/kit/meta/eval.js'
import type { ToolView } from './contract.js'

const EMPTY_SET: Set<string> = new Set()

function evalProgressOf(progressMessages: readonly ProgressMessage[]): EvalToolProgress[] {
  const out: EvalToolProgress[] = []
  for (const message of progressMessages) {
    const data = message.data as { type?: string } | undefined
    if (data?.type === 'eval_progress') out.push(data as EvalToolProgress)
  }
  return out
}

function renderEvalToolUseMessage(
  input?: Partial<EvalMetaInput>,
  options?: { verbose?: boolean },
): string {
  if (!input) return ''
  const parts: string[] = []
  if (input.language) parts.push(input.language)
  if (input.title) parts.push(input.title)
  else if (typeof input.code === 'string') {
    const firstLine = input.code.split('\n').find(line => line.trim()) ?? ''
    parts.push(firstLine.trim().slice(0, 60))
  }
  if (input.reset) parts.push('(reset)')
  const heading = parts.join(' · ')
  return options?.verbose && input.code ? `${heading}\n${input.code}` : heading
}

function renderEvalProgressMessage(
  progressMessages: readonly ProgressMessage[],
  options: { tools?: Tools; verbose?: boolean },
): React.ReactNode {
  const events = evalProgressOf(progressMessages)
  if (events.length === 0) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>Starting kernel…</Text>
      </MessageResponse>
    )
  }
  const nested = events.filter(
    (e): e is Extract<EvalToolProgress, { kind: 'nested' }> => e.kind === 'nested',
  )
  const lastOutput = [...events].reverse().find(e => e.kind === 'output')
  const running = [...events].reverse().find(e => e.kind === 'running')
  const time = running !== undefined && running.kind === 'running' ? <ShellTimeDisplay elapsedTimeSeconds={running.elapsedSeconds} timeoutMs={running.budgetMs} /> : null
  const outputTail = lastOutput !== undefined && lastOutput.kind === 'output' && lastOutput.tail.trim() ? lastOutput.tail : running?.kind === 'running' && running.tail !== undefined && running.tail.trim() ? running.tail : null
  if (nested.length === 0 && outputTail === null) {
    return (
      <MessageResponse height={1}>
        <Box gap={1}>
          <Text dimColor>running…</Text>
          {time}
        </Box>
      </MessageResponse>
    )
  }
  const { lookups } = buildNestedLookups(nested)
  const shown = nested.slice(-4)
  return (
    <Box flexDirection="column">
      {nested.length > shown.length ? (
        <Text dimColor>
          +{nested.length - shown.length} earlier bridge call(s) <CtrlOToExpand />
        </Text>
      ) : null}
      <NestedRowsProvider>
        {shown.map((row, index) => (
          <MessageResponse key={index}>
            <MessageComponent
              message={row.message}
              tools={options.tools ?? []}
              commands={[]}
              verbose={false}
              addMargin={false}
              shouldAnimate={false}
              shouldShowDot={false}
              isTranscriptMode={false}
              isStatic={true}
              inProgressToolUseIDs={EMPTY_SET}
              progressMessagesForMessage={[]}
              lookups={lookups}
            />
          </MessageResponse>
        ))}
      </NestedRowsProvider>
      {outputTail !== null ? (
        <MessageResponse>
          <Box flexDirection="column">
            {outputTail
              .split('\n')
              .slice(-5)
              .map((line, index) => (
                <Text key={index} dimColor wrap="truncate-end">
                  {line}
                </Text>
              ))}
            {time !== null ? (
              <Box gap={1}>
                <Text dimColor>running…</Text>
                {time}
              </Box>
            ) : null}
          </Box>
        </MessageResponse>
      ) : null}
    </Box>
  )
}

const PREVIEW_LINES = 10

function renderEvalResultMessage(
  output?: EvalToolOutput,
  _progressMessages?: readonly ProgressMessage[],
  options?: { verbose?: boolean },
): React.ReactNode {
  if (!output) return null
  const verbose = options?.verbose === true
  const chips: string[] = []
  if (output.status === 'cancelled') chips.push('cancelled')
  if (output.status === 'error') chips.push('error')
  if (output.stdout.truncated || output.stderr.truncated) chips.push('truncated')
  if (output.spillPath) chips.push('spilled')
  const bodyParts: string[] = []
  if (output.stdout.text.trim()) bodyParts.push(output.stdout.text)
  if (output.stderr.text.trim()) bodyParts.push(output.stderr.text)
  if (output.resultRepr) bodyParts.push(`⇒ ${output.resultRepr}`)
  if (output.error) bodyParts.push(`${output.error.name}: ${output.error.value}`)
  const body = bodyParts.join('\n')
  const lines = body.split('\n').filter(line => line.length > 0)
  const shown = verbose ? lines : lines.slice(0, PREVIEW_LINES)
  const hidden = lines.length - shown.length
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          <Text color={output.status === 'ok' ? 'success' : output.status === 'cancelled' ? 'warning' : 'error'}>
            {output.status === 'ok' ? 'ran' : output.status}
          </Text>
          <Text dimColor>
            {' '}
            · {output.language} · cell {output.executionCount}
            {chips.length > 0 ? ` · ${chips.join(' · ')}` : ''}
            {output.displays.length > 0 ? ` · ${output.displays.length} display(s)` : ''}
          </Text>
        </Text>
        {shown.map((line, index) => (
          <Text key={index} dimColor wrap="truncate-end">
            {line}
          </Text>
        ))}
        {hidden > 0 ? (
          <Text dimColor>
            … +{hidden} more line(s) <CtrlOToExpand />
          </Text>
        ) : null}
        {verbose
          ? output.annotations.map((note, index) => (
              <Text key={`a${index}`} dimColor italic>
                {note}
              </Text>
            ))
          : null}
        {verbose
          ? (output.bridgeTools?.made ?? []).map((call, index) => (
              <Text key={`c${index}`} dimColor wrap="truncate-end">
                {evalCallLine({ ...call, target: isAbsolute(call.target) ? getDisplayPath(call.target) : call.target })} · {call.outcome === 'ok' ? (call.ms < 1000 ? `${call.ms}ms` : formatDuration(call.ms)) : call.outcome}
              </Text>
            ))
          : null}
      </Box>
    </MessageResponse>
  )
}

function renderEvalRejectedMessage(): React.ReactNode {
  return <FallbackToolUseRejectedMessage />
}

export const evalToolView: ToolView<EvalMetaInput, EvalToolOutput> = {
  name: EVAL_TOOL_META.name,
  userFacingName: EVAL_TOOL_META.userFacingName,
  getActivityDescription: EVAL_TOOL_META.getActivityDescription,
  isResultTruncated: (output: EvalToolOutput) => output.stdout.truncated || output.stderr.truncated,
  renderToolUseMessage: renderEvalToolUseMessage,
  renderToolUseProgressMessage: renderEvalProgressMessage,
  renderToolUseRejectedMessage: renderEvalRejectedMessage,
  renderToolResultMessage: renderEvalResultMessage,
}
