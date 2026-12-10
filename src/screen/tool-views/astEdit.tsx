import * as React from 'react'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { InlineChangeView } from './kit/InlineChangeView.js'
import type { InlineChangeViewData } from '../../tools/kit/inlineChangeViewData.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { AST_EDIT_TOOL_META, type AstEditMetaInput } from '../../tools/kit/meta/astEdit.js'
import type { ToolView } from './contract.js'

type RenderOutput = {
  state: 'dry-run' | 'applied' | 'no-change' | 'no-matches'
  text: string
  matchCount: number
  fileCount: number
  changeView?: InlineChangeViewData
}

function renderToolUseMessage(input: Partial<AstEditMetaInput>, _options: { verbose: boolean }): React.ReactNode {
  const where = [input.path, input.glob].filter(Boolean).join(' ')
  if (input.rules?.length) {
    const first = input.rules[0]
    const more = input.rules.length > 1 ? ` +${input.rules.length - 1} more` : ''
    return (
      <Text>
        {first?.pattern ?? `${input.rules.length} rules`}
        {first?.pattern !== undefined ? (
          <>
            <Text dimColor> → </Text>
            {first.rewrite === '' ? <Text dimColor>(delete)</Text> : first.rewrite}
          </>
        ) : null}
        {more ? <Text dimColor>{more}</Text> : null}
        {where ? <Text dimColor> in {where}</Text> : null}
        <Text dimColor> {input.apply ? '(apply)' : '(dry run)'}</Text>
      </Text>
    )
  }
  if (!input.pattern) return null
  return (
    <Text>
      {input.pattern}
      <Text dimColor> → </Text>
      {input.rewrite === '' ? <Text dimColor>(delete)</Text> : input.rewrite}
      {where ? <Text dimColor> in {where}</Text> : null}
      <Text dimColor> {input.apply ? '(apply)' : '(dry run)'}</Text>
    </Text>
  )
}

function stateWord(output: RenderOutput): string {
  switch (output.state) {
    case 'dry-run':
      return 'proposed'
    case 'applied':
      return 'applied'
    case 'no-matches':
      return 'no matches'
    default:
      return 'no change'
  }
}

function toneKey(output: RenderOutput): string {
  switch (output.state) {
    case 'dry-run':
      return 'queued'
    case 'applied':
      return 'succeeded'
    default:
      return 'no-change'
  }
}

function renderToolResultMessage(
  output: RenderOutput,
  _progressMessages: unknown[],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  if (output.changeView && output.changeView.files.some(f => f.hunks.length > 0)) {
    return <InlineChangeView data={output.changeView} verbose={verbose} />
  }
  const lines = (output.text ?? '').split('\n')
  const shown = verbose ? lines : lines.slice(0, 12)
  return (
    <WithCardTone state={toneKey(output)}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>structural edit</Text>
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

function renderToolUseRejectedMessage(): React.ReactNode {
  return <Text dimColor>Structural edit not applied (declined)</Text>
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { verbose }: { verbose: boolean },
): React.ReactNode {
  return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
}

export const astEditToolView: ToolView<AstEditMetaInput, RenderOutput> = {
  name: AST_EDIT_TOOL_META.name,
  userFacingName: AST_EDIT_TOOL_META.userFacingName,
  getToolUseSummary: AST_EDIT_TOOL_META.getToolUseSummary,
  getActivityDescription: AST_EDIT_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolResultMessage,
  renderToolUseRejectedMessage,
  renderToolUseErrorMessage,
}
