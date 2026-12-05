import React from 'react'
import { Box, Text } from '../themedRenderer.js'
import type { NoticeBlock } from '../../engine/message-shapes/noticeRows.js'
import { noticeCarriesOwnClock, noticePlate } from '../../engine/message-shapes/noticeRows.js'
import { NameplateClock, useMessageMeta } from './TranscriptNameplate.js'

const CLOCK_COLUMN = ' '.repeat(9)

export function UserNoticeMessage({
  addMargin,
  blocks,
  arrivedAt,
  deliveredAt,
  expanded = false,
  fold = false,
  plateRuns,
  outcomeColor,
}: {
  addMargin?: boolean
  blocks: NoticeBlock[]
  arrivedAt?: string | null
  deliveredAt?: string | null
  expanded?: boolean
  fold?: boolean
  plateRuns?: ReadonlyArray<{ text: string; color: string | undefined }>
  outcomeColor?: string
}): React.ReactNode {
  const meta = useMessageMeta()
  return (
    <Box marginTop={addMargin ? 1 : 0} flexDirection="column">
      {blocks.map((block, index) => {
        const clock = block.kind === 'outside-report' ? null : index === 0 ? <NameplateClock /> : <Text>{CLOCK_COLUMN}</Text>
        const plate = noticePlate(block, meta?.timestamp)
        const plateText = index === 0 && plateRuns !== undefined
          ? plateRuns.map((run, at) => <Text key={at} color={run.color} dimColor={run.color === undefined}>{run.text}</Text>)
          : <Text dimColor>{plate}</Text>
        const outcome = block.kind === 'task' && block.outcome !== undefined
          ? <Text><Text dimColor>{' · '}</Text><Text color={outcomeColor} dimColor={outcomeColor === undefined}>{block.outcome}</Text></Text>
          : null
        if (block.kind === 'crew-board') return <Text key={index} dimColor wrap="truncate-end">{clock}{plate}</Text>
        const arrival = index === 0 && !noticeCarriesOwnClock(block) && arrivedAt ? ` · arrived ${arrivedAt}` : ''
        const delivery = index === 0 && !noticeCarriesOwnClock(block) && deliveredAt ? ` · delivered ${deliveredAt}` : ''
        const count = block.kind === 'monitor'
          ? block.count ?? block.lines.length
          : block.kind === 'task' && block.count === null
            ? null
            : block.lines.length
        const counted = fold && count !== null ? ` · ${count} line${count === 1 ? '' : 's'}` : ''
        const last = block.kind === 'monitor' && block.last !== undefined ? ` · last: ${block.last}` : ''
        const tail = `${arrival}${delivery}${fold && block.lines.length > 0 ? expanded ? ' ⌄' : ' ›' : ''}`
        const suffix = `${counted}${last}${tail}`
        return (
          <Box key={index} flexDirection="column">
            {fold && !expanded ? (
              <Box flexDirection="row">
                <Box flexShrink={0}><Text>{clock}</Text></Box>
                <Box flexShrink={1} minWidth={0}><Text wrap="truncate-end">{plateText}</Text></Box>
                {outcome !== null ? <Box flexShrink={0}>{outcome}</Box> : null}
                <Box flexShrink={0}><Text dimColor>{counted}</Text></Box>
                {last !== '' ? (
                  <Box flexShrink={1} minWidth={0}>
                    <Text dimColor wrap="truncate-end">{last}</Text>
                  </Box>
                ) : null}
                <Box flexShrink={0}><Text dimColor>{tail}</Text></Box>
              </Box>
            ) : <Text>{clock}{plateText}{outcome}<Text dimColor>{suffix}</Text></Text>}
            {(!fold || expanded) && block.lines.map((line, at) => (
              <Text key={at} dimColor wrap="wrap">{'  '}{line}</Text>
            ))}
          </Box>
        )
      })}
    </Box>
  )
}

export default UserNoticeMessage
