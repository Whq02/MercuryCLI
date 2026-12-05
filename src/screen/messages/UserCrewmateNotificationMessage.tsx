import React from 'react'
import type { TextBlockParam } from '../../engine/message-shapes/wire.js'
import { extractTag } from '../../engine/messages/messages.js'
import { FOLDED_COUNT_TAG, foldedSummaryRuns } from '../messages-list/foldShellNotices.js'
import { useSessionAccent } from '../widgets/sessionAccent.js'
import { ROW_SECOND_CLOCK_GAP_MS, taskNoticeBlock } from '../../engine/message-shapes/noticeRows.js'
import { UserNoticeMessage } from './UserNoticeMessage.js'
import { formatClock, MessageMetaProvider, useMessageMeta } from './TranscriptNameplate.js'
function statusColor(status: string | null, accent: string): string {
  switch (status) {
    case 'completed':
      return 'success'
    case 'failed':
      return 'error'
    case 'killed':
      return 'warning'
    default:
      return accent
  }
}

export function partialResultOf(text: string): string | null {
  if (extractTag(text, FOLDED_COUNT_TAG) !== null) return null
  const status = extractTag(text, 'status')
  if (status !== 'failed' && status !== 'killed') return null
  const result = extractTag(text, 'result')
  return result !== null && result !== '' ? result : null
}

export function UserCrewmateNotificationMessage({
  addMargin,
  param,
  arrivedAt,
  completedAt,
  deliveredAt,
  expanded = false,
}: {
  addMargin?: boolean
  param: TextBlockParam
  arrivedAt?: string | null
  completedAt?: string
  deliveredAt?: string
  expanded?: boolean
}): React.ReactNode {
  const { accent } = useSessionAccent()
  const meta = useMessageMeta()
  const block = taskNoticeBlock(param.text)
  if (block === null) return null
  const partial = partialResultOf(param.text)
  const lines = partial === null ? block.lines : [`partial result kept (${partial.length} chars) — send it a message to resume`, ...block.lines]
  const status = extractTag(param.text, 'status')
  const crewmate = block.plate.startsWith('[Crewmate]')
  const runColor = (said: string | null): string | undefined =>
    said === null ? undefined : crewmate ? statusColor(said, accent) : said === 'completed' ? 'success' : said === 'failed' ? 'error' : undefined
  const runs = extractTag(param.text, FOLDED_COUNT_TAG) !== null
    ? foldedSummaryRuns(block.plate)
    : block.outcome !== undefined
      ? [{ text: `${block.plate} · `, status: null }, { text: block.outcome, status }]
      : [{ text: block.plate, status: status === 'failed' ? status : null }]
  const useCompletion = crewmate && completedAt !== undefined && Number.isFinite(Date.parse(completedAt))
  const deliveryGap = useCompletion ? Date.parse(deliveredAt ?? '') - Date.parse(completedAt) : Number.NaN
  const deliveredClock = !meta?.queued && Number.isFinite(deliveryGap) && deliveryGap >= ROW_SECOND_CLOCK_GAP_MS ? formatClock(deliveredAt) : null
  const body = <UserNoticeMessage addMargin={addMargin} blocks={[{ ...block, lines }]} arrivedAt={useCompletion ? null : arrivedAt} deliveredAt={deliveredClock} expanded={expanded} fold plateRuns={runs.map(run => ({ text: run.text, color: runColor(run.status) }))} />
  return useCompletion ? (
    <MessageMetaProvider message={{ type: 'user', timestamp: completedAt, ...(meta?.queued ? { queued: true, heldFor: meta.heldFor } : {}) }}>
      {body}
    </MessageMetaProvider>
  ) : body
}

export default UserCrewmateNotificationMessage
