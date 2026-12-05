export type {
  PermissionAllowDecision,
  PermissionAskDecision,
  PermissionDenyDecision,
  PermissionDecision,
  PermissionDecisionReason,
  PermissionMetadata,
  PermissionResult,
} from './permissions.js'
import type { PermissionAskDecision, PermissionBehavior, PermissionResult } from './permissions.js'

export function uncheckedAsk(reason: string, message: string = reason): PermissionAskDecision {
  return { behavior: 'ask', message, decisionReason: { type: 'safetyCheck', reason, operatorOnly: true, unchecked: true } }
}

export function uncheckedReason(result: PermissionResult): string | null {
  const reason = result.behavior === 'ask' ? result.decisionReason : undefined
  return reason?.type === 'safetyCheck' && reason.unchecked === true ? reason.reason : null
}

export function getRuleBehaviorDescription(behavior: PermissionBehavior | 'passthrough'): string {
  switch (behavior) {
    case 'allow':
      return 'allowed'
    case 'deny':
      return 'denied'
    case 'ask':
    case 'passthrough':
      return 'asked for confirmation for'
  }
}
