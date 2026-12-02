import { resolve } from 'node:path'
import { registerOwnerScopedStore } from '../../engine/run-owner/ownerLifecycle.js'
import { MAIN_LANE, isOwnerKey, parseOwnerKey, type OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { OwnerScopedStore } from '../../engine/run-owner/ownerScopedStore.js'
import { processOwnerForLane } from '../../engine/run-owner/resolveOwner.js'
import { subscribeToolWrites } from '../../integrations/lsp/LSPDiagnosticRegistry.js'
import { findGitRoot } from '../../platform/git/gitRoot.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { observedTestResults, type DiagnosticFact, type TestRunFact } from '../payloads/observed.js'
import type { ObservedPayload } from '../payloads/contracts.js'
import type { TakenCitation } from './citations.js'

const BASELINE_FILES = 256
const BASELINE_BYTES = 4 * 1024 * 1024
const TEST_RUNS_KEPT = 4
const NOTED_KEPT = 8

export type CheckedFile = { path: string; absolute: string; reportedAt: number }
export type SettledRecords = { payloads: ObservedPayload[]; diagnostics: { servers: string[]; errors: DiagnosticFact[]; checked: CheckedFile[] } | null }

type Observed = {
  baselines: Map<string, string | null>
  baselineBytes: number
  testRuns: Map<string, { record: ObservedPayload<'test_results'>; takenAt: number }>
  noted: ObservedPayload[]
  cited: { record: string; citations: TakenCitation[] } | null
  version: number
  settled: ({ stamp: string } & SettledRecords) | null
}

const store = new OwnerScopedStore<Observed>({
  name: 'observed-payloads',
  create: () => ({ baselines: new Map(), baselineBytes: 0, testRuns: new Map(), noted: [], cited: null, version: 0, settled: null }),
  cap: 32,
})
registerOwnerScopedStore(store)

function helperLane(owner: OwnerKey | undefined): owner is OwnerKey {
  return owner !== undefined && isOwnerKey(owner) && parseOwnerKey(owner).lane !== MAIN_LANE
}

subscribeToolWrites(write => {
  if (!helperLane(write.owner)) return
  const state = store.get(write.owner)
  const path = resolve(write.path)
  state.version++
  if (state.baselines.has(path)) return
  const bytes = write.before === null ? 0 : write.before.length
  if (state.baselines.size >= BASELINE_FILES || state.baselineBytes + bytes > BASELINE_BYTES) {
    logForDebugging(`observed payloads: no first-write copy kept for ${path} (the helper's ${BASELINE_FILES} files or ${BASELINE_BYTES} bytes are full); its symbols will not be compared`)
    return
  }
  state.baselines.set(path, write.before)
  state.baselineBytes += bytes
})

export function contentBeforeFirstWrite(owner: OwnerKey, path: string): { known: true; text: string | null } | { known: false } {
  const baselines = store.peek(owner)?.baselines
  const key = resolve(path)
  return baselines?.has(key) ? { known: true, text: baselines.get(key) ?? null } : { known: false }
}

function mendedBy(earlier: ObservedPayload<'test_results'>, passing: ReadonlySet<string>): boolean {
  return earlier.failures.length > 0 && (earlier.omittedFailures ?? 0) === 0 && earlier.failures.every(failure => passing.has(failure.node))
}

export function testRunStanding(run: Pick<ObservedPayload<'test_results'>, 'passed' | 'failed' | 'errored' | 'exitCode' | 'verdict'>): 'failed' | 'skipped' | 'passed' {
  if (run.failed > 0 || (run.errored ?? 0) > 0) return 'failed'
  if (run.verdict !== undefined) return 'skipped'
  if (run.exitCode !== 0 && run.exitCode !== undefined) return 'failed'
  return run.passed === 0 ? 'skipped' : 'passed'
}

export function noteObservedTestRun(owner: OwnerKey, record: TestRunFact & { selection: string; startedAt?: number }): void {
  let taken: ObservedPayload<'test_results'>
  try {
    taken = observedTestResults(record, findGitRoot(record.cwd) ?? record.cwd)
  } catch (error) {
    logForDebugging(`observed payloads: the test run ${record.id} is left out of the record: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const state = store.get(owner)
  const scope = `${record.cwd}\u0000${record.framework}\u0000`
  const key = `${scope}${record.selection}`
  const passing = new Set(record.cases.filter(entry => entry.outcome === 'passed').map(entry => entry.id))
  for (const [kept, earlier] of [...state.testRuns]) {
    if (kept === key || (kept.startsWith(scope) && mendedBy(earlier.record, passing))) state.testRuns.delete(kept)
  }
  state.testRuns.set(key, { record: taken, takenAt: record.startedAt ?? Date.now() })
  while (state.testRuns.size > TEST_RUNS_KEPT) {
    const kept = [...state.testRuns.keys()]
    state.testRuns.delete(kept.find(candidate => testRunStanding(state.testRuns.get(candidate)!.record) === 'passed') ?? kept[0]!)
  }
  state.version++
}

export function observedTestRuns(owner: OwnerKey): ObservedPayload<'test_results'>[] {
  return [...(store.peek(owner)?.testRuns.values() ?? [])].reverse().map(kept => kept.record)
}

export function testRunTakenAt(owner: OwnerKey, runId: string): number | undefined {
  for (const kept of store.peek(owner)?.testRuns.values() ?? []) if (kept.record.runId === runId) return kept.takenAt
  return undefined
}

export function noteObservedPayloads(agentId: string, payloads: readonly ObservedPayload[]): void {
  if (payloads.length === 0) return
  const state = store.get(processOwnerForLane(agentId))
  state.noted = [...state.noted, ...payloads].slice(-NOTED_KEPT)
}

export function notedPayloads(owner: OwnerKey): ObservedPayload[] {
  return [...(store.peek(owner)?.noted ?? [])].reverse()
}

export function keepCitations(owner: OwnerKey, record: string, citations: TakenCitation[]): void {
  store.get(owner).cited = citations.length === 0 ? null : { record, citations }
}

export function citationsTaken(owner: OwnerKey): { record: string; citations: TakenCitation[] } | null {
  return store.peek(owner)?.cited ?? null
}

export function observedVersion(owner: OwnerKey): number {
  return store.peek(owner)?.version ?? 0
}

export function settledRecords(owner: OwnerKey, stamp: string): SettledRecords | null {
  const settled = store.peek(owner)?.settled
  return settled !== null && settled !== undefined && settled.stamp === stamp ? settled : null
}

export function keepSettledRecords(owner: OwnerKey, stamp: string, records: SettledRecords): void {
  store.get(owner).settled = { stamp, ...records }
}
