import { createHash } from 'node:crypto'
import { directoryIdentity } from '../../daemon/control/directoryIdentity.js'
import { getMercuryHome } from '../environment/envUtils.js'

export const HOLD_SESSION_JOB = '--hold-session-job'

const OWN_JOB = Symbol.for('mercury.sessionJob')
const shared = globalThis as { [OWN_JOB]?: string }

export const sessionJobPrefix = (): string => `mercury-session-${createHash('sha256').update(directoryIdentity(getMercuryHome()).key).digest('hex').slice(0, 12)}-`

export function sessionOfJob(name: string): number | null {
  const pid = Number(/^mercury-session-[0-9a-f]{12}-(\d+)-[0-9a-f]+$/.exec(name)?.[1])
  return Number.isInteger(pid) ? pid : null
}

export function ownSessionJob(): string | undefined {
  return shared[OWN_JOB]
}

export function noteOwnSessionJob(name: string): void {
  shared[OWN_JOB] = name
}
