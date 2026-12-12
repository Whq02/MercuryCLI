import type { PermissionMode } from './permissions.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { getSessionKind } from '../../boot/process-state/processState.js'
import { formatLimit, minutesKnobToMs } from '../../platform/async/deadline.js'
import { DENIAL_WORKAROUND_GUIDANCE } from '../../engine/message-shapes/rejectionText.js'
import type { SessionKind } from '../../daemon/concourse-workers/sessionKind.js'

const FLOW_ASK_LIMIT_MINUTES = 10
const SOVEREIGN_ASK_LIMIT_MINUTES = 3
const CREWMATE_ASK_LIMIT_MINUTES = 10

interface AskClockSubject {
  mode: PermissionMode | string | undefined
  crewmate: boolean
  kind?: SessionKind
}

function askLimitMinutes(subject: AskClockSubject): number {
  if (subject.mode === 'flow') return FLOW_ASK_LIMIT_MINUTES
  if (subject.mode === 'sovereign') return SOVEREIGN_ASK_LIMIT_MINUTES
  return subject.crewmate ? CREWMATE_ASK_LIMIT_MINUTES : 0
}

export function askLimitMs(subject: AskClockSubject): number {
  if ((subject.kind ?? getSessionKind()) === 'oculus') return 0
  const minutes = askLimitMinutes(subject)
  if (minutes === 0) return 0
  return minutesKnobToMs(flagEnv('MERCURY_PERMISSION_ASK_EXPIRY_MINUTES'), minutes)
}

const ASK_EXPIRED_CAUSE_LEAD = 'expired unanswered after '

export function askExpiredCause(limitMs: number): string {
  return `${ASK_EXPIRED_CAUSE_LEAD}${formatLimit(limitMs, 'configured')}`
}

export function isAskExpiredCause(cause: string): boolean {
  return cause.startsWith(ASK_EXPIRED_CAUSE_LEAD)
}

export function unansweredAskRefusal(toolName: string, limitMs: number): string {
  return (
    `Permission to use ${toolName} has been denied: nobody answered the permission ask within ${formatLimit(limitMs, 'configured')}, so it expired and was refused; the action was not run. ` +
    `Work that does not depend on this action can continue. ${DENIAL_WORKAROUND_GUIDANCE}`
  )
}
