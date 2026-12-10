import { getInitialSettings } from '../../platform/settings/settings.js'
import { getRelevantTips } from './tipRegistry.js'
import { getSessionsSinceLastShown, recordTipShown } from './tipHistory.js'
import type { Tip, TipContext } from './types.js'

export const SHORTEST_TIP_WAIT_MS = 5 * 60 * 1000
export const LONGEST_TIP_WAIT_MS = 15 * 60 * 1000

function selectTipWithLongestTimeSinceShown(tips: Tip[]): Tip | undefined {
  if (tips.length === 0) return undefined
  if (tips.length === 1) return tips[0]
  let selected = tips[0]!
  let maxSessions = getSessionsSinceLastShown(selected.id)
  for (let i = 1; i < tips.length; i++) {
    const tip = tips[i]!
    const sessions = getSessionsSinceLastShown(tip.id)
    if (sessions > maxSessions) {
      selected = tip
      maxSessions = sessions
    }
  }
  return selected
}

export type TurnTip = (now: number, context: TipContext, show: (content: string) => boolean) => Promise<void>

export function tipPacing(startedAt: number, random: () => number = Math.random): TurnTip {
  const drawWait = (): number => SHORTEST_TIP_WAIT_MS + random() * (LONGEST_TIP_WAIT_MS - SHORTEST_TIP_WAIT_MS)
  let waitEndsAt = startedAt + drawWait()
  return async (now, context, show) => {
    if (now < waitEndsAt || getInitialSettings().activity?.tips?.enabled === false) return
    const tip = selectTipWithLongestTimeSinceShown(await getRelevantTips(context))
    if (tip === undefined) return
    const content = await tip.content({ theme: context.theme })
    if (now < waitEndsAt || !show(content)) return
    waitEndsAt = now + drawWait()
    recordTipShown(tip.id)
  }
}
