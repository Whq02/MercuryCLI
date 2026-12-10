import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { INSPECT_TOOL_META } from '../../tools/kit/meta/inspect.js'
import type { Input, Output } from '../../tools/inspect/InspectTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  return input.ref ?? null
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
  const shown = verbose ? lines : lines.slice(0, 10)
  return (
    <WithCardTone state={output.state}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>{output.state === 'ok' ? (output.title ?? output.ref) : output.state}</Text>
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

export const inspectToolView: ToolView<Input, Output> = {
  name: INSPECT_TOOL_META.name,
  userFacingName: INSPECT_TOOL_META.userFacingName,
  getToolUseSummary: INSPECT_TOOL_META.getToolUseSummary,
  renderToolUseMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
