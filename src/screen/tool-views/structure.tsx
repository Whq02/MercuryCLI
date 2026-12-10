import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { InlineChangeView } from './kit/InlineChangeView.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { STRUCTURE_TOOL_META } from '../../tools/kit/meta/structure.js'
import type { Input, Output } from '../../tools/structure/StructureTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.op === 'query' && input.select) {
    parts.push(input.select)
    if (input.name) parts.push(input.name)
    if (input.callee) parts.push(input.callee)
    if (input.module) parts.push(input.module)
  }
  if (input.op === 'preview' && input.action) parts.push(input.action)
  if (input.op === 'apply' && input.previewId) parts.push(input.previewId)
  if (input.op === 'explain' && input.matchId) parts.push(input.matchId)
  return parts.join(' ')
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

function stateWord(output: Output): string {
  if (output.op === 'preview' && output.outcome === 'succeeded') return 'proposed'
  if (output.op === 'apply' && output.outcome === 'succeeded') return 'applied'
  return output.outcome
}

function stateToneKey(output: Output): string {
  if (output.op === 'preview' && output.outcome === 'succeeded') return 'queued'
  if (output.op === 'apply' && output.outcome === 'succeeded') return 'succeeded'
  return output.outcome
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown[],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (output.changeView && output.changeView.files.some(f => f.hunks.length > 0)) {
    return <InlineChangeView data={output.changeView} verbose={verbose} />
  }
  const lines = (output.result ?? '').split('\n')
  const shown = verbose ? lines : lines.slice(0, 12)
  return (
    <WithCardTone state={stateToneKey(output)}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>structure {output.op}</Text>
            <Text color={tone}> {stateWord(output)}</Text>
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

export const structureToolView: ToolView<Input, Output> = {
  name: STRUCTURE_TOOL_META.name,
  userFacingName: STRUCTURE_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
