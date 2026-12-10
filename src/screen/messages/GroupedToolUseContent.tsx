import React from 'react'
import { Box } from '../themedRenderer.js'
import type {
  GroupedToolUseMessage,
  ProgressMessage,
} from '../../engine/message-shapes/message.js'
import type { Tools } from '../../tools/kit/tool.js'
import { findToolByName } from '../../tools/kit/tool.js'
import type { MessageLookups } from '../../engine/messages/lookups.js'
import {
  getEphemeralProgressFrame,
  useEphemeralProgressVersion,
} from '../app-state/ephemeralProgressStore.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { ToolRowLead, toolRowStateOf } from './ToolRowLead.js'
import { TranscriptNameplate } from './TranscriptNameplate.js'
import { viewMethodOf } from '../tool-views/registry.js'

export function GroupedToolUseContent({
  message,
  tools,
  lookups,
  inProgressToolUseIDs,
  shouldAnimate = false,
}: {
  message: GroupedToolUseMessage
  tools: Tools
  lookups: MessageLookups
  inProgressToolUseIDs: Set<string>
  shouldAnimate?: boolean
}): React.ReactNode {
  const memberIds: string[] = []
  for (const member of message.messages) {
    const first = member.message.content[0]
    if (first && first.type === 'tool_use') {
      memberIds.push(first.id)
    }
  }
  useEphemeralProgressVersion(memberIds)

  const tool = findToolByName(tools, message.toolName)
  const renderGrouped = viewMethodOf(tool, 'renderGroupedToolUse')
  if (!renderGrouped) {
    return null
  }

  const items = message.messages.flatMap(member => {
    const toolUse = member.message.content[0]
    if (!toolUse || toolUse.type !== 'tool_use') return []
    const id = toolUse.id
    const recorded = lookups.progressMessagesByToolUseID.get(id) ?? []
    const ephemeral = getEphemeralProgressFrame(id)
    const progressMessages: ProgressMessage[] =
      ephemeral !== undefined ? [...recorded, ephemeral] : recorded
    const resultHolder = lookups.toolResultByToolUseID.get(id)
    const resultMessage = resultHolder?.type === 'user' ? resultHolder : undefined
    const rawResult = resultMessage?.toolUseResult
    return [
      {
        toolUse,
        isResolved: lookups.resolvedToolUseIDs.has(id),
        isErrored: lookups.erroredToolUseIDs.has(id),
        isDenied: lookups.deniedToolUseIDs.has(id),
        isInProgress: inProgressToolUseIDs.has(id),
        progressMessages,
        resultMessage,
        rawResult,
      },
    ]
  })

  const content = renderGrouped(items, {
    tools,
    shouldAnimate,
    message,
  })
  if (content === null || content === undefined) {
    return null
  }

  const allResolved =
    items.length > 0 &&
    items.every(item => item.isResolved || item.rawResult !== undefined)
  const anyErrored = items.some(
    item =>
      item.isErrored ||
      (isRecord(item.rawResult) && item.rawResult['status'] === 'failed'),
  )
  const anyDenied = items.some(item => item.isDenied)

  return (
    <Box>
      <Box flexShrink={0}>
        <ToolRowLead
          state={toolRowStateOf({
            resolved: allResolved,
            errored: anyErrored,
            denied: anyDenied,
          })}
        />
      </Box>
      <Box flexShrink={0}>
        <TranscriptNameplate />
      </Box>
      <Box flexDirection="column" flexGrow={1} minWidth={0}>
        {content}
      </Box>
    </Box>
  )
}
