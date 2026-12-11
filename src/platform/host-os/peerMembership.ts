import { sessionMakersAbove, type SessionJobMaker } from '../processes/sessionJob.js'

export type RunnerHolding = { readonly runner: number; readonly session: string }
export type JobHolding = RunnerHolding | { readonly makers: readonly SessionJobMaker[] } | { readonly unread: string } | null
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
  return runnerAbove(above.makers.map(maker => maker.pid), runnerSession) ?? (above.makers.length === 0 ? null : { makers: above.makers })
}
