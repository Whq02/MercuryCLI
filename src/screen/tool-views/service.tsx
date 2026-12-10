import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { SERVICE_TOOL_META } from '../../tools/kit/meta/service.js'
import type { Input, Output } from '../../tools/service/ServiceTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.name) parts.push(input.name)
  if (input.op === 'start' && input.command) {
    parts.push(`— ${input.command}${input.args?.length ? ` ${input.args.join(' ')}` : ''}`)
  }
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
  const shown = verbose ? lines : lines.slice(0, 12)
  return (
    <WithCardTone state={output.state}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>
              {output.op}
              {output.name ? ` ${output.name}` : ''}
              {output.state ? ` — ${output.state}` : ''}
            </Text>
          </Text>
          {shown.map((line, i) => (
            <Text key={i} wrap="truncate-end">
              {'  '}
              {line}
            </Text>
          ))}
          {!verbose && lines.length > shown.length ? (
            <Text color={FAINT}>{`  … +${lines.length - shown.length} lines (ctrl+o expands)`}</Text>
          ) : null}
        </Box>
      )}
    </WithCardTone>
  )
}

export const serviceToolView: ToolView<Input, Output> = {
  name: SERVICE_TOOL_META.name,
  userFacingName: SERVICE_TOOL_META.userFacingName,
  getToolUseSummary: SERVICE_TOOL_META.getToolUseSummary,
  renderToolUseMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
