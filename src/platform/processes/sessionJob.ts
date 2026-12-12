import { getMercuryHome } from '../environment/envUtils.js'
import { loadNativePack } from '../native/loader.js'
import { ownSessionJob, sessionJobMaker, sessionJobPrefix, type SessionJobMaker } from './sessionJobName.js'

export { ownSessionJob, sessionJobMaker, sessionOfJob, type SessionJobMaker } from './sessionJobName.js'

export type SessionJobs = { names: string[] } | { reason: string }

export function sessionJobsHolding(pid: number, startedAtMs?: number, homes: readonly string[] = [getMercuryHome()]): SessionJobs {
  const tty = loadNativePack('tty')
  if (tty.state !== 'ok') return { reason: tty.note }
  const own = pid === process.pid ? ownSessionJob() : undefined
  const names: string[] = []
  for (const home of homes) {
    const found = tty.addon.jobsHolding(pid, sessionJobPrefix(home), startedAtMs)
    if (found.reason !== undefined) return { reason: found.reason }
    names.push(...found.names.filter(name => name !== own))
  }
  return { names }
}

const MADE_CLOCK_SLACK_MS = 2000

export type MakerOf<T> = SessionJobMaker & { readonly of: T }
export type SessionMakers<T> = { makers: MakerOf<T>[] } | { reason: string }

export function sessionMakersAbove<T extends { readonly home: string }>(peer: { readonly pid: number; readonly startedAtMs: number }, homes: readonly T[]): SessionMakers<T> {
  const above: MakerOf<T>[] = []
  for (const of of homes) {
    const jobs = sessionJobsHolding(peer.pid, peer.startedAtMs, [of.home])
    if ('reason' in jobs) return jobs
    for (const name of jobs.names) {
      const maker = sessionJobMaker(name)
      if (maker === null) return { reason: `the job ${name} holds it and does not name the command that made it` }
      if (maker.pid !== peer.pid || peer.startedAtMs > maker.madeAtMs + MADE_CLOCK_SLACK_MS) above.push({ ...maker, of })
    }
  }
  return { makers: above.sort((a, b) => b.madeAtMs - a.madeAtMs) }
}
