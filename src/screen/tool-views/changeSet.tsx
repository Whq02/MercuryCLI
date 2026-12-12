import React from 'react'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { InlineChangeView } from './kit/InlineChangeView.js'
import { WithCardTone } from '../widgets/toolCardGrammar.js'
import { Box, Text } from '../themedRenderer.js'
import { CHANGESET_TOOL_META } from '../../tools/kit/meta/changeSet.js'
import type { Input, Output } from '../../tools/change-set/ChangeSetTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(
  input: Partial<Input>,
  _opts: { verbose: boolean },
): React.ReactNode {
  if (!input.op) return null
  const parts: string[] = [input.op]
  if (input.changes && input.changes.length > 0) {
    parts.push(`${input.changes.length} file${input.changes.length === 1 ? '' : 's'}`)
    const carried: Array<[number, string, string]> = [
      [input.changes.reduce((n, c) => n + (c.op === 'create' ? 0 : c.hunks?.length ?? 0), 0), 'hunk', 'hunks'],
      [input.changes.reduce((n, c) => n + (c.op === 'create' ? 0 : c.edits?.length ?? 0), 0), 'edit', 'edits'],
      [input.changes.filter(c => c.op === 'create').length, 'creation', 'creations'],
      [input.changes.filter(c => c.op === 'move').length, 'move', 'moves'],
      [input.changes.filter(c => c.op === 'delete').length, 'deletion', 'deletions'],
    ]
    for (const [count, one, many] of carried) if (count > 0) parts.push(`${count} ${count === 1 ? one : many}`)
  } else if (typeof input.patch === 'string' && input.patch.length > 0) {
    const files = new Set([...input.patch.matchAll(/^(?:file|create)\s+(\S+)(?=\s|$)/gm)].map(m => m[1])).size
    const ops = [...input.patch.matchAll(/^(create|replace|replace-block|insert|insert-after-block|prepend|delete|cut|paste|move-to|delete-file)\b/gm)].length
    parts.push(files > 0 ? `patch · ${files} file${files === 1 ? '' : 's'}` : 'patch')
    if (ops > 0) parts.push(`${ops} op${ops === 1 ? '' : 's'}`)
  }
  if (input.plan_id) parts.push(input.plan_id)
  return parts.join(' · ')
}

function renderToolUseRejectedMessage(): React.ReactNode {
  return (
    <Text color={FAINT}>change set not applied — the aggregate decision was declined; nothing was written</Text>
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
  if (output.changeView) {
    const view = <InlineChangeView data={output.changeView} verbose={verbose} />
    if (!output.creations && !output.parseErrors) return view
    return (
      <Box flexDirection="column">
        {output.creations?.map(file => <Text key={file}>{file}</Text>)}
        {output.parseErrors?.map(error => <Text key={error}>{error}</Text>)}
        {view}
      </Box>
    )
  }
  const lines = (output.result ?? '').split('\n')
  const shown = verbose ? lines : lines.slice(0, 12)
  return (
    <WithCardTone state={output.outcome}>
      {({ glyph, tone }) => (
        <Box flexDirection="column">
          <Text>
            <Text color={tone}>{glyph} </Text>
            <Text color={FAINT}>changeset {output.op}</Text>
            <Text color={tone}> {output.outcome}</Text>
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

export const changeSetToolView: ToolView<Input, Output> = {
  name: CHANGESET_TOOL_META.name,
  userFacingName: CHANGESET_TOOL_META.userFacingName,
  getToolUseSummary: CHANGESET_TOOL_META.getToolUseSummary,
  getActivityDescription: CHANGESET_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolUseRejectedMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
