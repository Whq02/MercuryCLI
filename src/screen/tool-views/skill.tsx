import * as React from 'react'
import { NestedRowsProvider } from '../messages/CtrlOToExpand.js'
import { Byline } from '../theme/Byline.js'
import { FallbackToolUseErrorMessage } from './kit/FallbackToolUseErrorMessage.js'
import { isDenialResultText } from '../../engine/message-shapes/rejectionText.js'
import { FallbackToolUseRejectedMessage } from './kit/FallbackToolUseRejectedMessage.js'
import { Message as MessageComponent } from '../messages/Message.js'
import { MessageResponse } from './kit/MessageResponse.js'
import { Box, Text } from '../themedRenderer.js'
import type { Tools } from '../../tools/kit/tool.js'
import type { ProgressMessage } from '../../engine/message-shapes/message.js'
import type { SkillToolProgress } from '../../tools/kit/toolProgress.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { buildNestedLookups } from '../../engine/messages/lookups.js'
import { plural } from '../../platform/text/strings.js'
import { SKILL_TOOL_META } from '../../tools/kit/meta/skill.js'
import type { Output } from '../../tools/skill/SkillTool.js'
import type { ToolView } from './contract.js'

const VISIBLE_PROGRESS_TAIL = 3
const EMPTY_SET: Set<string> = new Set()

function SkillHeader({ name }: { name: string }): React.ReactNode {
  return <Text>{name}</Text>
}

function renderToolUseMessage(input?: { skill?: string }): React.ReactNode {
  if (!input?.skill) return null
  return <SkillHeader name={input.skill} />
}

function renderToolResultMessage(output: Output): React.ReactNode {
  if (output.status === 'forked') {
    return (
      <MessageResponse height={1}>
        <Byline>Done</Byline>
      </MessageResponse>
    )
  }
  const parts = ['Skill loaded']
  const toolCount = output.allowedTools?.length ?? 0
  if (toolCount > 0) parts.push(`${plural(toolCount, 'allowed tool')}`)
  if (output.model && output.model !== 'default') parts.push(`model: ${output.model}`)
  return (
    <MessageResponse height={1}>
      <Byline>{parts.join(' · ')}</Byline>
    </MessageResponse>
  )
}

function ProgressRows({
  progressMessages,
  tools,
  verbose,
}: {
  progressMessages: readonly ProgressMessage<SkillToolProgress>[]
  tools: Tools
  verbose: boolean
}): React.ReactNode {
  const rows = progressMessages.filter(row => Boolean(row.data?.message))
  if (rows.length === 0) {
    return (
      <MessageResponse height={1}>
        <Text dimColor>Initializing skill…</Text>
      </MessageResponse>
    )
  }
  const visible = verbose ? rows : rows.slice(-VISIBLE_PROGRESS_TAIL)
  const hidden = rows.length - visible.length
  const { lookups } = buildNestedLookups(rows.map(row => ({ message: row.data.message })))
  return (
    <NestedRowsProvider>
      <MessageResponse>
        <Box flexDirection="column">
          {hidden > 0 ? (
            <Text dimColor>{`+${hidden} more ${plural(hidden, 'tool use')}`}</Text>
          ) : null}
          {visible.map((row, index) => (
            <Box key={row.uuid ?? index} height={1} overflow="hidden">
              <MessageComponent
                message={row.data.message}
                tools={tools}
                commands={[]}
                verbose={verbose}
                addMargin={false}
                shouldAnimate={false}
                shouldShowDot={false}
                isTranscriptMode={false}
                isStatic={true}
                style="condensed"
                inProgressToolUseIDs={EMPTY_SET}
                progressMessagesForMessage={[]}
                lookups={lookups}
              />
            </Box>
          ))}
        </Box>
      </MessageResponse>
    </NestedRowsProvider>
  )
}

function renderToolUseProgressMessage(
  progressMessages: readonly ProgressMessage<SkillToolProgress>[],
  { tools, verbose }: { tools: Tools; verbose: boolean },
): React.ReactNode {
  return <ProgressRows progressMessages={progressMessages ?? []} tools={tools} verbose={verbose} />
}

function renderToolUseRejectedMessage(
  _input: unknown,
  { progressMessagesForMessage, tools, verbose }: { progressMessagesForMessage?: ProgressMessage<SkillToolProgress>[]; tools: Tools; verbose: boolean },
): React.ReactNode {
  return (
    <Box flexDirection="column">
      <ProgressRows progressMessages={progressMessagesForMessage ?? []} tools={tools} verbose={verbose} />
      <FallbackToolUseRejectedMessage />
    </Box>
  )
}

function renderToolUseErrorMessage(
  result: ToolResultBlockParam['content'],
  { progressMessagesForMessage, tools, verbose }: { progressMessagesForMessage?: ProgressMessage<SkillToolProgress>[]; tools: Tools; verbose: boolean },
): React.ReactNode {
  if (typeof result === 'string' && isDenialResultText(result) && (progressMessagesForMessage ?? []).length === 0) {
    return <FallbackToolUseErrorMessage result={result} verbose={verbose} />
  }
  return (
    <Box flexDirection="column">
      <ProgressRows progressMessages={progressMessagesForMessage ?? []} tools={tools} verbose={verbose} />
      <FallbackToolUseErrorMessage result={result} verbose={verbose} />
    </Box>
  )
}

export const skillToolView: ToolView<{ skill?: string }, Output, SkillToolProgress> = {
  name: SKILL_TOOL_META.name,
  userFacingName: SKILL_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolUseProgressMessage,
  renderToolUseRejectedMessage,
  renderToolUseErrorMessage,
  renderToolResultMessage,
}
