import { TURN_HISTORY_ROW_KINDS, type TurnHistoryRowKind } from '../../src/engine/loop/turn/turnHistory.ts'

export { TURN_HISTORY_ROW_KINDS, type TurnHistoryRowKind }

export function missingTurnHistoryRowKinds(covered: ReadonlySet<string>): string[] {
  return TURN_HISTORY_ROW_KINDS.filter(kind => !covered.has(kind))
}
