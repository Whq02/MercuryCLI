import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { conflictNotice } from '../../sessions/mneme/mnemeContradiction.js'
import {
  CORRECT_TOOL_META,
  RECALL_TOOL_META,
  REFLECT_TOOL_META,
  RETAIN_TOOL_META,
} from '../../tools/kit/meta/memory.js'
import type {
  CorrectToolOutput,
  RecallOutput,
  ReflectOutput,
  RetainOutput,
} from '../../tools/memory/MemoryTools.js'
import type { ToolView } from './contract.js'

function renderMemoryToolUse(
  verb: 'retain' | 'recall' | 'reflect' | 'correct',
  input?: Record<string, unknown>,
): string {
  if (!input) return ''
  switch (verb) {
    case 'retain': {
      const items = input.items
      return Array.isArray(items) ? `${items.length} fact(s)` : ''
    }
    case 'recall':
      return String(input.query ?? input.read ?? '')
    case 'reflect':
      return String(input.query ?? '')
    case 'correct':
      return `${String(input.op ?? '')} ${String(input.id ?? '')}`
  }
}

function conflictLines(outcomes: readonly RetainOutput['outcomes'][number][]): string[] {
  const lines: string[] = []
  for (const outcome of outcomes) {
    if (outcome.status === 'refused' && outcome.conflict !== undefined) lines.push(conflictNotice(outcome.conflict))
  }
  return lines
}

function renderRetainResult(output?: RetainOutput): React.ReactNode {
  if (!output) return null
  const conflicts = conflictLines(output.outcomes)
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text>
          {output.refused > 0 ? (
            <Text color="warning">
              {output.stored} stored · {output.refused} REFUSED
            </Text>
          ) : (
            <Text color="success">{output.stored} stored</Text>
          )}
          <Text dimColor>{output.shelf ? (output.shelf.landed ? ' (pinned rule on the shelf)' : ' (pinned rule waits for the next maintenance pass)') : ' (pending until consolidation)'}</Text>
        </Text>
        {conflicts.map((line, index) => (
          <Text key={index} color="warning" wrap="truncate-end">
            {line}
          </Text>
        ))}
      </Box>
    </MessageResponse>
  )
}

function renderRecallResult(output?: RecallOutput): React.ReactNode {
  if (!output) return null
  if (output.kind === 'record') {
    return (
      <MessageResponse>
        <Text dimColor>{output.found ? `read ${output.id}` : `not found: ${output.id}`}</Text>
      </MessageResponse>
    )
  }
  return (
    <MessageResponse>
      <Box flexDirection="column">
        <Text dimColor>
          {output.pointers.length === 0 ? 'no memory matched' : `${output.pointers.length} pointer(s)`}
        </Text>
        {output.pointers.slice(0, 5).map((pointer, index) => (
          <Text key={index} dimColor wrap="truncate-end">
            [{pointer.id}] {pointer.kind} · {pointer.title}
          </Text>
        ))}
      </Box>
    </MessageResponse>
  )
}

function renderReflectResult(output?: ReflectOutput): React.ReactNode {
  if (!output) return null
  return (
    <MessageResponse>
      <Box flexDirection="column">
        {output.mode === 'synthesis' ? (
          <>
            <Text wrap="wrap">{output.answer}</Text>
            <Text dimColor>cited: {output.citedIds?.join(', ')}</Text>
          </>
        ) : (
          <Text dimColor>no synthesis — {output.degradedReason}</Text>
        )}
      </Box>
    </MessageResponse>
  )
}

function renderCorrectResult(output?: CorrectToolOutput): React.ReactNode {
  if (!output) return null
  return (
    <MessageResponse>
      {output.ok && 'draft' in output ? (
        <Text>
          <Text color="success">{output.op}</Text>
          <Text dimColor>
            {' '}
            {output.newId !== null ? `draft ${output.targetId} → ${output.newId}` : `draft ${output.targetId} struck`} (no history: a draft)
          </Text>
        </Text>
      ) : output.ok ? (
        <Text>
          <Text color="success">{output.op}</Text>
          <Text dimColor>
            {' '}
            seq {output.targetSeq} → {output.newSeq} (history retained)
          </Text>
        </Text>
      ) : output.code === 'user-kept-rule' ? (
        <Text>rule kept</Text>
      ) : (
        <Box flexDirection="column">
          <Text color="warning">
            {output.op} refused ({output.code})
          </Text>
          {output.conflict !== undefined ? (
            <Text color="warning" wrap="truncate-end">
              {conflictNotice(output.conflict)}
            </Text>
          ) : null}
        </Box>
      )}
    </MessageResponse>
  )
}

export const retainToolView: ToolView<Record<string, unknown>, RetainOutput> = {
  name: RETAIN_TOOL_META.name,
  userFacingName: RETAIN_TOOL_META.userFacingName,
  renderToolUseMessage: input => renderMemoryToolUse('retain', input),
  renderToolResultMessage: renderRetainResult,
}

export const recallToolView: ToolView<Record<string, unknown>, RecallOutput> = {
  name: RECALL_TOOL_META.name,
  userFacingName: RECALL_TOOL_META.userFacingName,
  renderToolUseMessage: input => renderMemoryToolUse('recall', input),
  renderToolResultMessage: renderRecallResult,
}

export const reflectToolView: ToolView<Record<string, unknown>, ReflectOutput> = {
  name: REFLECT_TOOL_META.name,
  userFacingName: REFLECT_TOOL_META.userFacingName,
  renderToolUseMessage: input => renderMemoryToolUse('reflect', input),
  renderToolResultMessage: renderReflectResult,
}

export const correctToolView: ToolView<Record<string, unknown>, CorrectToolOutput> = {
  name: CORRECT_TOOL_META.name,
  userFacingName: CORRECT_TOOL_META.userFacingName,
  renderToolUseMessage: input => renderMemoryToolUse('correct', input),
  renderToolResultMessage: renderCorrectResult,
}
