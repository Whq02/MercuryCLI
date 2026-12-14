import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT, IVORY } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { TEST_TOOL_META } from '../../tools/kit/meta/test.js'
import type { Input, Output } from '../../tools/test/TestTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.op === 'reproduce' && input.example?.call) parts.push(input.example.call)
  if (input.op === 'compare') parts.push(...[input.baseline, input.runId].filter(id => id !== undefined))
  if (input.node) parts.push(input.node)
  else if (input.path) parts.push(input.path)
  if (input.changed) parts.push('changed')
  if (input.profile) parts.push(input.profile)
  if (input.framework) parts.push(`[${input.framework}]`)
  return parts.join(' ')
}

export function renderTestToolUseProgressMessage(
  progress: Array<{ data?: { type?: string; line?: string } }>,
): React.ReactNode {
  const latest = [...progress].reverse().find(p => p.data?.type === 'test_progress')
  if (!latest?.data?.line) return null
  return (
    <Box>
      <Text color={FAINT}>{latest.data.line}</Text>
    </Box>
  )
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown[],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  const lines = (output.result ?? '').split('\n')
  const shown = verbose ? lines : lines.slice(0, 12)
  const counts = output.record?.counts
  return (
    <WithCardTone state={output.outcome}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>{output.op}</Text>
            <Text color={tone}> {output.outcome ?? ''}</Text>
            {counts ? (
              <Text color={IVORY}>
                {' '}· {counts.passed} passed
                {counts.failed ? ` · ${counts.failed} failed` : ''}
                {counts.errored ? ` · ${counts.errored} errored` : ''}
                {counts.skipped ? ` · ${counts.skipped} skipped` : ''}
              </Text>
            ) : null}
          </Text>
          {shown.map((line, i) => (
            <Text key={i} wrap="truncate-end">
              {line || ' '}
            </Text>
          ))}
          {!verbose && lines.length > shown.length ? (
            <Text dimColor>… +{lines.length - shown.length} lines (ctrl+o expands)</Text>
          ) : null}
        </Box>
      )}
    </WithCardTone>
  )
}

export const testToolView: ToolView<Input, Output> = {
  name: TEST_TOOL_META.name,
  userFacingName: TEST_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseProgressMessage: renderTestToolUseProgressMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
