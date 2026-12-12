import { sessionMakersAbove, type MakerOf } from '../processes/sessionJob.js'

export type RunnerHolding = { readonly runner: number; readonly session: string }
export type JobHolding<T> = RunnerHolding | { readonly makers: readonly MakerOf<T>[] } | { readonly unread: string } | null
type RunnerSession = (pid: number) => string | undefined

export function runnerAbove(above: readonly number[], runnerSession: RunnerSession): RunnerHolding | undefined {
  for (const runner of above) {
    const session = runnerSession(runner)
    if (session !== undefined) return { runner, session }
  }
  return undefined
}

export function heldByJob<T extends { readonly home: string }>(peer: { readonly pid: number; readonly startedAtMs: number }, runnerSession: RunnerSession, homes: readonly T[]): JobHolding<T> {
  const above = sessionMakersAbove(peer, homes)
  if ('reason' in above) return { unread: above.reason }
  return runnerAbove(above.makers.map(maker => maker.pid), runnerSession) ?? (above.makers.length === 0 ? null : { makers: above.makers })
}
