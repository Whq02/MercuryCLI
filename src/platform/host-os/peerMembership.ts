import { sessionJobsHolding, sessionOfJob } from '../processes/sessionJob.js'

export type RunnerHolding = { readonly runner: number; readonly session: string }
export type HoldingRead = (pid: number, forebears: readonly number[], runnerSession: (pid: number) => string | undefined) => RunnerHolding | { readonly unread: string } | undefined

const byAncestry: HoldingRead = (_pid, forebears, runnerSession) => {
  for (const runner of forebears) {
    const session = runnerSession(runner)
    if (session !== undefined) return { runner, session }
  }
  return undefined
}

const byJob: HoldingRead = (pid, _forebears, runnerSession) => {
  const jobs = sessionJobsHolding(pid)
  if ('reason' in jobs) return { unread: jobs.reason }
  for (const job of jobs.names) {
    const runner = sessionOfJob(job)
    const session = runner === null ? undefined : runnerSession(runner)
    if (runner !== null && session !== undefined) return { runner, session }
  }
  return undefined
}

const HOLDING_READS: Readonly<Record<'darwin' | 'linux' | 'win32', HoldingRead>> = { darwin: byAncestry, linux: byAncestry, win32: byJob }

export function holdingRunner(platform: NodeJS.Platform = process.platform): HoldingRead {
  return Object.hasOwn(HOLDING_READS, platform) ? HOLDING_READS[platform as keyof typeof HOLDING_READS] : byAncestry
}
