import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { GIT_TOOL_META } from '../../tools/kit/meta/git.js'
import type { Input, Output } from '../../tools/git/GitTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.op === 'diff' && input.scope) parts.push(input.scope)
  if (input.op === 'show' && input.sha) parts.push(input.sha.slice(0, 8))
  if (input.op === 'plan' && input.groups) parts.push(`${input.groups.length} group(s)`)
  if ((input.op === 'apply' || input.op === 'verify') && input.planId) parts.push(input.planId)
  if ((input.op === 'stage' || input.op === 'restore') && input.files) parts.push(input.files.join(' '))
  if (input.op === 'resolve' && input.path) parts.push(input.path)
  if (input.op === 'resolve' && input.resolutions) {
    parts.push(`${input.resolutions.length} region(s)`)
    if (input.resolutionPreview) parts.push(`\nExact replacements (JSON strings):\n${input.resolutionPreview}`)
  }
  return parts.join(' ')
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

function stateWord(output: Output): string {
  if (output.op === 'plan' && output.outcome === 'succeeded') return 'proposed'
  if (output.op === 'apply' && output.outcome === 'succeeded') return 'applied'
  return output.outcome
}

function stateToneKey(output: Output): string {
  if (output.op === 'plan' && output.outcome === 'succeeded') return 'queued'
  if (output.op === 'apply' && output.outcome === 'succeeded') return 'succeeded'
  return output.outcome
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown[],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  const lines = (output.result ?? '').split('\n')
  const shown = verbose ? lines : lines.slice(0, 12)
  return (
    <WithCardTone state={stateToneKey(output)}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>git {output.op}</Text>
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

export const gitToolView: ToolView<Input, Output> = {
  name: GIT_TOOL_META.name,
  userFacingName: GIT_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
