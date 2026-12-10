import { createHash } from 'node:crypto'
import { getMercuryHome } from '../environment/envUtils.js'
import { foldHostPathCase } from '../host-os/paths.js'

export const HOLD_SESSION_JOB = '--hold-session-job'

export const sessionJobPrefix = (): string => `mercury-session-${createHash('sha256').update(foldHostPathCase(getMercuryHome())).digest('hex').slice(0, 12)}-`

export function sessionOfJob(name: string): number | null {
  const pid = Number(/^mercury-session-[0-9a-f]{12}-(\d+)-[0-9a-f]+$/.exec(name)?.[1])
  return Number.isInteger(pid) ? pid : null
}
