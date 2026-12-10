import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { JOURNEY_TOOL_META } from '../../tools/kit/meta/journey.js'
import type { Input, Output } from '../../tools/journey/JourneyTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.op === 'run' && input.objective) parts.push(input.objective.slice(0, 60))
  if (input.op === 'run' && input.steps) parts.push(`(${input.steps.length} steps)`)
  if (input.op === 'status' && input.id) parts.push(input.id)
  return parts.join(' ')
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
  const shown = verbose ? lines : lines.slice(0, 14)
  return (
    <WithCardTone state={output.journeyState ?? output.outcome}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>journey {output.op}</Text>
            <Text color={tone}> {output.journeyState ?? output.outcome}</Text>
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

export const journeyToolView: ToolView<Input, Output> = {
  name: JOURNEY_TOOL_META.name,
  userFacingName: JOURNEY_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
