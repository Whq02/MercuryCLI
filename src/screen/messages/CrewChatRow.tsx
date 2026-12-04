import React, { useCallback, useContext, useSyncExternalStore } from 'react'
import { Box, Text } from '../themedRenderer.js'
import { colorStripped } from '../renderer/colorize.js'
import { stringWidth } from '../renderer/stringWidth.js'
import type { SystemCrewChatMessage } from '../../engine/message-shapes/message.js'
import type { BoardSeat, BoardViewSnapshot } from '../../crew/board/contracts.js'
import { chatNameColor } from '../../crew/board/chat.js'
import { getFocusedSessionConnector, subscribeThroughFocused } from '../../engine/connector/focusedConnector.js'
import { noticeLines } from '../../engine/message-shapes/noticeRows.js'
import { formatClock } from '../../engine/message-shapes/replyAddress.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { useTerminalSize } from '../fullscreen-layout/useTerminalSize.js'
import { useCrewLedgerRow } from '../tasks/useCrewLedger.js'
import { useNowTick } from '../widgets/components.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { SEAT_PLATE_COLUMNS, SEAT_SIDE_JOIN, fitSeatSide, seatSideOf } from './crewSeatSide.js'
import { TranscriptLookupsContext } from './transcriptLookups.js'

function crewChatPlate(message: SystemCrewChatMessage): string {
  return message.captain ? `captain ${message.name}` : message.name
}

function readBoard(): BoardViewSnapshot | null {
  return getFocusedSessionConnector().swarmBoard?.() ?? null
}

function useBoardSeat(agent: string): BoardSeat | undefined {
  const subscribe = useCallback((listener: () => void) => subscribeThroughFocused((connector, wake) => connector.subscribeWork(wake))(listener), [])
  const board = useSyncExternalStore(subscribe, readBoard, readBoard)
  return board?.seats?.find(seat => seat.agent === agent)
}

function ChatLine({ message, expanded }: { message: SystemCrewChatMessage; expanded: boolean }): React.ReactNode {
  const tokens = useMercuryTokens()
  const name = message.authorRole === 'owner' ? tokens.textPrimary : chatNameColor(message.name, tokens, message.slot)
  const blocker = message.kind === 'blocker'
  const body = blocker ? tokens.failureText : tokens.textSecondary
  const lines = message.lifecycle?.kind === 'parked' ? noticeLines(message.lifecycle.result ?? '') : []
  const fold = lines.length === 0 ? null : `${SEAT_SIDE_JOIN}${lines.length} line${lines.length === 1 ? '' : 's'} ${expanded ? '⌄' : '›'}`
  const row = (
    <Text color={tokens.textSecondary} wrap="wrap">
      {formatClock(message.timestamp)} [<Text color={name}>{crewChatPlate(message)}</Text>] <Text color={body} bold={blocker && colorStripped()}>{stripTerminalControls(message.content)}</Text>{fold}
    </Text>
  )
  if (fold === null || !expanded) return row
  return (
    <Box flexDirection="column">
      {row}
      {lines.map((line, at) => (
        <Text key={at} dimColor wrap="wrap">{'  '}{line}</Text>
      ))}
    </Box>
  )
}

function SeatStartRow({ message, agent }: { message: SystemCrewChatMessage; agent: string }): React.ReactNode {
  const tokens = useMercuryTokens()
  const facts = useCrewLedgerRow(agent)?.facts ?? null
  const seat = useBoardSeat(agent)
  const now = useNowTick(facts?.running === true ? 1000 : null)
  const { columns } = useTerminalSize()
  const calls = useContext(TranscriptLookupsContext)
  const launching = facts !== null && facts.toolUseId !== null && calls.toolUseByToolUseID.has(facts.toolUseId) && !calls.resolvedToolUseIDs.has(facts.toolUseId)
  const words = stripTerminalControls(message.content)
  const plate = message.captain !== true && facts !== null && facts.name === message.name ? truncateToWidth(message.name, SEAT_PLATE_COLUMNS) : crewChatPlate(message)
  const room = columns - stringWidth(`${formatClock(message.timestamp)} [${plate}] ${words}${SEAT_SIDE_JOIN}`)
  const side = facts === null || launching ? null : fitSeatSide(seatSideOf(facts, seat, now), room)
  if (side === null) return <ChatLine message={message} expanded={false} />
  return (
    <Text color={tokens.textSecondary} wrap="truncate-end">
      {formatClock(message.timestamp)} [<Text color={chatNameColor(message.name, tokens, message.slot)}>{plate}</Text>] {words}<Text dimColor>{SEAT_SIDE_JOIN}{side}</Text>
    </Text>
  )
}

export function CrewChatRow({ message, expanded = false }: { message: SystemCrewChatMessage; expanded?: boolean }): React.ReactNode {
  if (message.lifecycle?.kind === 'joined' && message.agent !== undefined) return <SeatStartRow message={message} agent={message.agent} />
  return <ChatLine message={message} expanded={expanded} />
}
