import { sessionMakersAbove } from '../processes/sessionJob.js'

export type RunnerHolding = { readonly runner: number; readonly session: string }
export type JobHolding = RunnerHolding | { readonly command: number } | { readonly unread: string } | null
type RunnerSession = (pid: number) => string | undefined

export function runnerAbove(above: readonly number[], runnerSession: RunnerSession): RunnerHolding | undefined {
  for (const runner of above) {
    const session = runnerSession(runner)
    if (session !== undefined) return { runner, session }
  }
  return undefined
}

export function heldByJob(peer: { readonly pid: number; readonly startedAtMs: number }, runnerSession: RunnerSession): JobHolding {
  const above = sessionMakersAbove(peer)
  if ('reason' in above) return { unread: above.reason }
  return runnerAbove(above.makers, runnerSession) ?? (above.makers[0] === undefined ? null : { command: above.makers[0] })
}
