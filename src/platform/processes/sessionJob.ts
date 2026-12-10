import { loadNativePack } from '../native/loader.js'
import { ownSessionJob, sessionJobPrefix } from './sessionJobName.js'

export { ownSessionJob, sessionOfJob } from './sessionJobName.js'

export type SessionJobs = { names: string[] } | { reason: string }

export function sessionJobsHolding(pid: number): SessionJobs {
  const tty = loadNativePack('tty')
  if (tty.state !== 'ok') return { reason: tty.note }
  const found = tty.addon.jobsHolding(pid, sessionJobPrefix())
  if (found.reason !== undefined) return { reason: found.reason }
  const own = pid === process.pid ? ownSessionJob() : undefined
  return { names: found.names.filter(name => name !== own) }
}
