import { loadNativePack } from '../native/loader.js'
import { ownSessionJob, sessionJobMaker, sessionJobPrefix, type SessionJobMaker } from './sessionJobName.js'

export { ownSessionJob, sessionJobMaker, sessionOfJob, type SessionJobMaker } from './sessionJobName.js'

export type SessionJobs = { names: string[] } | { reason: string }

export function sessionJobsHolding(pid: number, startedAtMs?: number): SessionJobs {
  const tty = loadNativePack('tty')
  if (tty.state !== 'ok') return { reason: tty.note }
  const found = tty.addon.jobsHolding(pid, sessionJobPrefix(), startedAtMs)
  if (found.reason !== undefined) return { reason: found.reason }
  const own = pid === process.pid ? ownSessionJob() : undefined
  return { names: found.names.filter(name => name !== own) }
}

const MADE_CLOCK_SLACK_MS = 2000

export type SessionMakers = { makers: SessionJobMaker[] } | { reason: string }

export function sessionMakersAbove(peer: { readonly pid: number; readonly startedAtMs: number }): SessionMakers {
  const jobs = sessionJobsHolding(peer.pid, peer.startedAtMs)
  if ('reason' in jobs) return jobs
  const above: SessionJobMaker[] = []
  for (const name of jobs.names) {
    const maker = sessionJobMaker(name)
    if (maker === null) return { reason: `the job ${name} holds it and does not name the command that made it` }
    if (maker.pid !== peer.pid || peer.startedAtMs > maker.madeAtMs + MADE_CLOCK_SLACK_MS) above.push(maker)
  }
  return { makers: above.sort((a, b) => b.madeAtMs - a.madeAtMs) }
}
