import { createHash, randomBytes } from 'node:crypto'
import { directoryIdentity } from '../../daemon/control/directoryIdentity.js'
import { getMercuryHome } from '../environment/envUtils.js'

export const HOLD_SESSION_JOB = '--hold-session-job'

const OWN_JOB = Symbol.for('mercury.sessionJob')
const shared = globalThis as { [OWN_JOB]?: string }

export const sessionJobPrefix = (home: string = getMercuryHome()): string => `mercury-session-${createHash('sha256').update(directoryIdentity(home).key).digest('hex').slice(0, 12)}-`

export const newSessionJobName = (): string => `${sessionJobPrefix()}${Date.now()}-${process.pid}-${randomBytes(8).toString('hex')}`

export type SessionJobMaker = { readonly pid: number; readonly madeAtMs: number }

export function sessionJobMaker(name: string): SessionJobMaker | null {
  const [, madeAtMs, pid] = /^mercury-session-[0-9a-f]{12}-(\d+)-(\d+)-[0-9a-f]+$/.exec(name) ?? []
  return madeAtMs === undefined || pid === undefined ? null : { pid: Number(pid), madeAtMs: Number(madeAtMs) }
}

export function sessionOfJob(name: string): number | null {
  return sessionJobMaker(name)?.pid ?? null
}

export function ownSessionJob(): string | undefined {
  return shared[OWN_JOB]
}

export function noteOwnSessionJob(name: string): void {
  shared[OWN_JOB] = name
}
