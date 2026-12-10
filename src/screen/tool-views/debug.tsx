import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT, IVORY } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { DEBUG_TOOL_META } from '../../tools/kit/meta/debug.js'
import type { Input, Output } from '../../tools/debug/DebugTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.op === 'launch' && input.program) {
    parts.push(input.program)
    if (verbose && input.args?.length) parts.push(input.args.join(' '))
  }
  if (input.op === 'attach') {
    parts.push(input.program ?? (input.pid !== undefined ? `pid ${input.pid}` : ''))
  }
  if (input.op === 'breakpoints' && input.file) {
    const lines = input.lines ?? (input.breakpoints ?? []).map(b => b.line)
    parts.push(`${input.file}:${lines.join(',')}`)
  }
  if (input.op === 'functionBreakpoints' && input.functions) {
    parts.push(input.functions.join(','))
  }
  if (input.op === 'dataBreakpoints' && input.dataBreakpoints) {
    parts.push(input.dataBreakpoints.map(b => `${b.name}${b.accessType ? `:${b.accessType}` : ''}`).join(',') || '(clear)')
  }
  if (input.op === 'instructionBreakpoints' && input.instructionBreakpoints) {
    parts.push(input.instructionBreakpoints.map(b => `${b.instructionReference}${b.offset ? `+${b.offset}` : ''}`).join(',') || '(clear)')
  }
  if ((input.op === 'disassemble' || input.op === 'readMemory' || input.op === 'writeMemory') && input.memoryReference) {
    parts.push(input.memoryReference)
  }
  if (input.op === 'evaluate' && input.expression) parts.push(input.expression)
  if (input.session && input.session !== 'main') parts.push(`[${input.session}]`)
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
    <WithCardTone state={output.outcome}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>{output.op}</Text>
            <Text color={tone}> {output.outcome ?? ''}</Text>
            {output.debuggee ? <Text color={IVORY}> · debuggee {output.debuggee}</Text> : null}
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

export const debugToolView: ToolView<Input, Output> = {
  name: DEBUG_TOOL_META.name,
  userFacingName: DEBUG_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
