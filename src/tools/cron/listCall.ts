import type { ToolCall } from '../kit/tool.js'
import { sessionScheduleRoster, sessionScheduleRosterPushedAtMs } from '../../daemon/saturn/sessionScheduleBridge.js'
import type { SaturnFactsRowV1 } from '../../daemon/saturn/saturn.js'
import type { ListOutput } from './CronListTool.js'

const PAST_FIRE_GRACE_MS = 60_000

function pastDueFireRow(row: Pick<SaturnFactsRowV1, 'kind' | 'nextFireMs' | 'paused'>, nowMs: number): boolean {
  return row.kind === 'fire' && row.paused !== true && row.nextFireMs !== null && row.nextFireMs < nowMs - PAST_FIRE_GRACE_MS
}

export const cronListCall: ToolCall<unknown, ListOutput> = async () => {
  const roster = sessionScheduleRoster()
  const pushedAtMs = sessionScheduleRosterPushedAtMs()
  const nowMs = Date.now()
  if (roster === null) {
    return { data: { schedules: [], rosterKnown: false } }
  }
  let pastDueHidden = 0
  const schedules: ListOutput['schedules'] = []
  for (const row of roster) {
    if (pastDueFireRow(row, nowMs)) {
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
