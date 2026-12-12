import type { ToolCall, ToolUseContext } from '../kit/tool.js'
import { isSaturnOrigin } from '../../engine/message-shapes/noticeRows.js'
import { sessionScheduleRoster, sessionScheduleRosterPushedAtMs } from '../../daemon/saturn/sessionScheduleBridge.js'
import type { SaturnFactsRowV1 } from '../../daemon/saturn/saturn.js'
import type { ListOutput } from './CronListTool.js'

const PAST_FIRE_GRACE_MS = 60_000

function deliveredFireRow(row: Pick<SaturnFactsRowV1, 'id' | 'kind' | 'nextFireMs' | 'paused'>, nowMs: number, messages: ToolUseContext['messages']): boolean {
  const due = row.nextFireMs
  if (row.kind !== 'fire' || row.paused || due === null || due >= nowMs - PAST_FIRE_GRACE_MS) return false
  return messages.some(message => message.type === 'user' && isSaturnOrigin(message.origin) && message.origin.scheduleId === row.id && Date.parse(message.origin.firedAt) >= due)
}

export const cronListCall: ToolCall<unknown, ListOutput> = async (_, context) => {
  const roster = sessionScheduleRoster()
  const pushedAtMs = sessionScheduleRosterPushedAtMs()
  const nowMs = Date.now()
  if (roster === null) {
    return { data: { schedules: [], rosterKnown: false } }
  }
  let pastDueHidden = 0
  const schedules: ListOutput['schedules'] = []
  for (const row of roster) {
    if (deliveredFireRow(row, nowMs, context.messages)) {
      pastDueHidden += 1
      continue
    }
    schedules.push({
      id: row.id,
      when: row.when,
      kind: row.kind,
      nextFireMs: row.nextFireMs,
      ...(row.paused === true ? { paused: true } : {}),
      ...(row.title !== undefined ? { title: row.title } : {}),
    })
  }
  return {
    data: {
      schedules,
      rosterKnown: true,
      ...(pushedAtMs !== null ? { pushedAtMs } : {}),
      ...(pastDueHidden > 0 ? { pastDueHidden } : {}),
    },
  }
}
