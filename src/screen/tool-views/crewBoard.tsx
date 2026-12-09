import { boardReachWords, type BoardReach } from '../../crew/board/contracts.js'
import type { ToolView } from './contract.js'

type CrewBoardResult =
  | { reason?: unknown }
  | { events: readonly unknown[] }
  | { reach?: BoardReach }
  | Record<string, unknown>

export const crewBoardToolView: ToolView<{ op?: string }, CrewBoardResult> = {
  name: 'CrewBoard',
  userFacingName: () => 'CrewBoard',
  renderToolUseMessage(input) {
    return input?.op ?? null
  },
  renderToolResultMessage(result) {
    if (!result) return null
    if ('reason' in result) return String(result.reason ?? '')
    if ('events' in result && Array.isArray(result.events)) return `${result.events.length} posts`
    if ('reach' in result && result.reach) return `Posted · ${boardReachWords(result.reach as BoardReach)}`
    return 'Posted'
  },
}
