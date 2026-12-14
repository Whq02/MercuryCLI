import type { ToolCheck } from '../../tools/kit/tool.js'

export type VerificationState = 'verified' | 'stale' | 'failed' | 'unverified' | 'partial'

export interface CheckTarget {
  dir: string
  tree: string | null
  startedAt?: number
  command?: string
  scope?: string
  covered?: string[]
  tests?: ToolCheck['tests']
  gate?: { id: string; minRuns: number }
}

export function isTestCoverage(value: unknown): value is NonNullable<CheckTarget['tests']> {
  const t = value as Partial<NonNullable<CheckTarget['tests']>> | null
  return !!t && typeof t.framework === 'string' && typeof t.all === 'boolean' && typeof t.complete === 'boolean' &&
    Array.isArray(t.passed) && t.passed.every(id => typeof id === 'string') &&
    Array.isArray(t.failed) && t.failed.every(id => typeof id === 'string')
}

export interface CheckObservation {
  kind: string
  at: number
  outcome: 'ok' | 'failed' | 'indeterminate' | 'info'
  check?: CheckTarget
}

function containsCases(passed: readonly string[], required: readonly string[]): boolean {
  const available = new Map<string, number>()
  for (const id of passed) available.set(id, (available.get(id) ?? 0) + 1)
  for (const id of required) {
    const n = available.get(id) ?? 0
    if (!n) return false
    available.set(id, n - 1)
  }
  return true
}

function covers(failure: CheckObservation, pass: CheckObservation): boolean {
  const prior = failure.check
  const next = pass.check
  if (prior?.command === undefined) return true
  if (!next || prior.dir !== next.dir || prior.scope !== next.scope || failure.kind !== pass.kind) return false
  if (prior.gate && (prior.gate.id !== next.gate?.id || prior.gate.minRuns > next.gate.minRuns)) return false
  if (next.scope?.startsWith('fold:') && next.covered?.includes(prior.command)) return true
  const tests = prior.tests
  const green = next.tests
  if (!tests || !green) return !tests && prior.command === next.command
  if (tests.framework !== green.framework || green.failed.length || !containsCases(green.passed, tests.failed)) return false
  const namesOnly = tests.framework === 'cargo'
  if (!green.all && (tests.all || (namesOnly && prior.command !== next.command))) return false
  if (!tests.complete || tests.failed.length === 0) return prior.command === next.command
  if (!green.complete) return false
  return containsCases(green.passed, [...tests.passed, ...tests.failed])
}

export function reconcileChecks<T extends CheckObservation>(
  pending: readonly T[], step: T, current: () => boolean,
): { outstanding: T[]; resolved: number } {
  if (step.outcome === 'failed' || step.outcome === 'indeterminate') {
    const outstanding = [...pending]
    const same = outstanding.findIndex(f => f.kind === step.kind && f.check?.command === step.check?.command &&
      f.check?.dir === step.check?.dir && f.check?.scope === step.check?.scope && JSON.stringify(f.check?.tests) === JSON.stringify(step.check?.tests))
    if (same >= 0) outstanding[same] = step
    else outstanding.push(step)
    return { outstanding, resolved: 0 }
  }
  if (!pending.length || step.outcome !== 'ok' || !step.check) {
    return { outstanding: [...pending], resolved: 0 }
  }
  const start = step.check.startedAt ?? step.at
  const outstanding = pending.filter(failure => start < failure.at || !covers(failure, step))
  if (outstanding.length < pending.length && !current()) return { outstanding: [...pending], resolved: 0 }
  return { outstanding, resolved: pending.length - outstanding.length }
}

export function selectionNote(target?: CheckTarget): string | undefined {
  if (!target?.tests) return target?.scope === 'Test' ? 'case coverage unknown' : undefined
  if (!target.tests.complete) return 'incomplete case records'
  return target.tests.all ? undefined : 'selected tests only'
}

export function resolutionNote(count: number): string {
  return `resolved ${count} earlier failure${count === 1 ? '' : 's'}`
}
