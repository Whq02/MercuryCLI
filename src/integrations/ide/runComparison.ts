import * as path from 'node:path'
import { CASE_CAP, type TestCaseResult, type TestRunRecord } from './pythonTests.js'

type ReproducerSight = 'reported' | 'other' | 'unexpected'

export interface CaseSeen {
  outcome: TestCaseResult['outcome']
  message?: string
  reproducer?: { saw: ReproducerSight; detail: string }
}

export type CaseTransition = 'now-passing' | 'now-failing' | 'same-failure' | 'other-failure' | 'passing' | 'not-compared'

export interface CaseComparison {
  id: string
  transition: CaseTransition
  earlier?: CaseSeen
  later?: CaseSeen
  note?: string
}

export type ComparedRun = Pick<TestRunRecord, 'id' | 'framework' | 'selection' | 'counts'> & { tree: string | null }

export type RunComparison =
  | { state: 'incomparable'; reason: string }
  | { state: 'compared'; earlier: ComparedRun; later: ComparedRun; cases: CaseComparison[]; pinned: string | null; unshown: string[] }

const TRANSITIONS: ReadonlyArray<readonly [CaseTransition, string]> = [
  ['now-passing', 'now passing'],
  ['now-failing', 'now failing'],
  ['same-failure', 'still failing, the same failure'],
  ['other-failure', 'still failing, another failure'],
  ['passing', 'passing in both'],
  ['not-compared', 'not compared'],
]
const LISTED = 20
const REPRODUCER = /reproducer:(reported|other|unexpected)-behaviour([^\n]*)/g
const REPRODUCER_WORDS: Record<ReproducerSight, string> = {
  reported: "the example's reported behaviour",
  other: "another result than the example's reported behaviour",
  unexpected: 'a result other than the expected one (the example reports no observed behaviour)',
}

function failureSeen(row: TestCaseResult | undefined): CaseSeen {
  const token = [...(row?.message ?? '').matchAll(REPRODUCER)].at(-1)
  return {
    outcome: row?.outcome === 'errored' ? 'errored' : 'failed',
    ...(row?.message ? { message: row.message } : {}),
    ...(token !== undefined ? { reproducer: { saw: token[1] as ReproducerSight, detail: token[2]!.trim().slice(0, 200) } } : {}),
  }
}

function caseOutcomes(record: TestRunRecord): Map<string, CaseSeen> | null {
  const named = record.identities
  if (named === undefined) return null
  const rowOf = (id: string): TestCaseResult | undefined =>
    record.cases.find(row => row.id === id) ??
    record.cases.find(row => row.file !== undefined && `${row.file}::${row.id}` === id) ??
    record.cases.find(row => id.endsWith(`::${row.id}`))
  const seen = new Map<string, CaseSeen>()
  for (const id of named.passed) seen.set(id, { outcome: 'passed' })
  for (const id of named.failed) seen.set(id, failureSeen(rowOf(id)))
  for (const row of record.cases) {
    if (seen.has(row.id)) continue
    if (row.outcome === 'skipped') seen.set(row.id, { outcome: 'skipped' })
    if (row.outcome === 'errored') seen.set(row.id, failureSeen(row))
  }
  return seen.size > 0 ? seen : null
}

function unnamedWhy(record: TestRunRecord): string {
  const ran = record.counts.passed + record.counts.failed + record.counts.errored
  if (record.verdict === 'no-match' || record.verdict === 'zero-run') return `${record.id} matched no test`
  if (ran > CASE_CAP) return `${record.id} ran ${ran} cases and a record names at most ${CASE_CAP}: select the tests to compare`
  return record.identities === undefined ? `${record.id} was recorded without case names` : `${record.id} ran no test`
}

function failing(seen: CaseSeen): boolean {
  return seen.outcome === 'failed' || seen.outcome === 'errored'
}

function compareCase(id: string, earlier: CaseSeen | undefined, later: CaseSeen | undefined): CaseComparison {
  const both = { ...(earlier ? { earlier } : {}), ...(later ? { later } : {}) }
  if (earlier === undefined || later === undefined) return { id, transition: 'not-compared', ...both, note: `ran only in the ${earlier ? 'earlier' : 'later'} run` }
  if (earlier.outcome === 'skipped' || later.outcome === 'skipped') {
    return { id, transition: 'not-compared', ...both, note: `skipped in ${earlier.outcome === later.outcome ? 'both runs' : `the ${earlier.outcome === 'skipped' ? 'earlier' : 'later'} run`}` }
  }
  if (!failing(earlier)) return { id, transition: failing(later) ? 'now-failing' : 'passing', ...both }
  if (!failing(later)) return { id, transition: 'now-passing', ...both }
  return { id, transition: earlier.outcome === later.outcome && (earlier.message ?? '') === (later.message ?? '') ? 'same-failure' : 'other-failure', ...both }
}

function known(tree: TestRunRecord['tree']): tree is string {
  return typeof tree === 'string' && tree !== ''
}

function pinnedFacts(earlier: TestRunRecord, later: TestRunRecord): { pinned: string | null; unshown: string | null } {
  const unpinned = [earlier, later].filter(record => record.sources === undefined).map(record => record.id)
  if (unpinned.length > 0) return { pinned: null, unshown: `that the tests are the same: ${unpinned.join(' and ')} pinned no test file (a run pins the file its path or node names)` }
  const before = earlier.sources!
  const after = later.sources!
  const files = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
  const changed = files.filter(file => before[file] !== undefined && after[file] !== undefined && before[file] !== after[file])
  if (changed.length > 0) return { pinned: null, unshown: `that the tests are the same: ${changed.join(', ')} changed between the runs` }
  const apart = files.filter(file => before[file] === undefined || after[file] === undefined)
  if (apart.length > 0) return { pinned: null, unshown: `that the tests are the same: only one of the runs pinned ${apart.join(', ')}` }
  return { pinned: files.map(file => `${file} (sha256 ${after[file]!.slice(0, 12)})`).join(', '), unshown: null }
}

function comparedRun(record: TestRunRecord): ComparedRun {
  return { id: record.id, framework: record.framework, selection: record.selection, counts: record.counts, tree: known(record.tree) ? record.tree : null }
}

export function compareRuns(one: TestRunRecord, other: TestRunRecord): RunComparison {
  if (one.id === other.id) return { state: 'incomparable', reason: `${one.id} is one run: a run is not compared with itself` }
  const [earlier, later] = one.startedAt <= other.startedAt ? [one, other] : [other, one]
  if (earlier.framework !== later.framework) return { state: 'incomparable', reason: `${earlier.id} ran ${earlier.framework} and ${later.id} ran ${later.framework}` }
  if (path.resolve(earlier.cwd) !== path.resolve(later.cwd)) return { state: 'incomparable', reason: `${earlier.id} ran in ${earlier.cwd} and ${later.id} in ${later.cwd}` }
  const before = caseOutcomes(earlier)
  const after = caseOutcomes(later)
  if (before === null || after === null) {
    return { state: 'incomparable', reason: [before === null ? unnamedWhy(earlier) : null, after === null ? unnamedWhy(later) : null].filter(Boolean).join('; ') }
  }
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort()
  if (!ids.some(id => before.has(id) && after.has(id))) return { state: 'incomparable', reason: `${earlier.id} and ${later.id} ran no test in common` }
  const order = TRANSITIONS.map(([transition]) => transition)
  const cases = ids.map(id => compareCase(id, before.get(id), after.get(id))).sort((a, b) => order.indexOf(a.transition) - order.indexOf(b.transition))
  const { pinned, unshown: unpinned } = pinnedFacts(earlier, later)
  const unshown: string[] = []
  if (known(earlier.tree) && known(later.tree)) {
    if (earlier.tree === later.tree) unshown.push(`an effect of a change: both runs saw the same tree (${later.tree.slice(0, 12)})`)
  } else {
    unshown.push(`that the code differs between the runs: ${[earlier, later].filter(record => !known(record.tree)).map(record => record.id).join(' and ')} recorded no tree (no git repository, or the tree was not measured)`)
  }
  if (unpinned !== null) unshown.push(unpinned)
  for (const record of [earlier, later]) {
    if (record.verdictNote) unshown.push(`that ${record.id} ran cleanly: ${record.verdictNote}`)
  }
  return { state: 'compared', earlier: comparedRun(earlier), later: comparedRun(later), cases, pinned, unshown }
}

export function pickBaseline(later: TestRunRecord, recorded: readonly TestRunRecord[]): { baseline: TestRunRecord } | { none: string } {
  const cases = caseOutcomes(later)
  if (cases === null) return { none: unnamedWhy(later) }
  const earlier = recorded
    .filter(record => record.id !== later.id && record.startedAt <= later.startedAt && record.framework === later.framework && path.resolve(record.cwd) === path.resolve(later.cwd))
    .filter(record => [...(caseOutcomes(record)?.keys() ?? [])].some(id => cases.has(id)))
    .sort((a, b) => b.startedAt - a.startedAt)
  const baseline = earlier.find(record => known(record.tree) && known(later.tree) && record.tree !== later.tree) ?? earlier.find(record => !known(record.tree) || !known(later.tree))
  if (baseline !== undefined) return { baseline }
  return { none: earlier.length > 0 ? `the ${earlier.length} earlier run(s) of these tests saw the same tree as ${later.id}` : `no earlier run of the tests of ${later.id} is recorded` }
}

function failureWords(seen: CaseSeen): string {
  if (seen.reproducer !== undefined) return `${REPRODUCER_WORDS[seen.reproducer.saw]}${seen.reproducer.detail ? ` (${seen.reproducer.detail})` : ''}`
  const lines = (seen.message ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  return lines.length > 0 ? lines.slice(-2).join(' · ').slice(0, 240) : 'no failure text recorded'
}

function runLine(when: string, run: ComparedRun): string {
  const c = run.counts
  return `${when} ${run.id}: ${run.selection} — ${c.passed} passed · ${c.failed} failed · ${c.skipped} skipped · ${c.errored} errored · ${run.tree !== null ? `tree ${run.tree.slice(0, 12)}` : 'no tree recorded'}`
}

function caseLines(item: CaseComparison): string[] {
  if (item.transition === 'not-compared') return [`  ${item.id}: ${item.note}`]
  const lines = [`  ${item.id}: ${item.earlier!.outcome} → ${item.later!.outcome}`]
  if (failing(item.earlier!)) lines.push(`    earlier failure: ${failureWords(item.earlier!)}`)
  if (failing(item.later!) && item.transition !== 'same-failure') lines.push(`    later failure: ${failureWords(item.later!)}`)
  return lines
}

export function comparisonWords(comparison: RunComparison): string {
  if (comparison.state === 'incomparable') return `not comparable: ${comparison.reason} — nothing is compared`
  const { earlier, later, cases, unshown } = comparison
  const count = (...transitions: CaseTransition[]): number => cases.filter(item => transitions.includes(item.transition)).length
  return [
    `compare ${earlier.id} → ${later.id} · ${later.framework}`,
    runLine('earlier', earlier),
    runLine('later', later),
    ...(comparison.pinned !== null ? [`test files unchanged between the runs: ${comparison.pinned}`] : []),
    ...unshown.map(words => `not shown: ${words}`),
    ...TRANSITIONS.flatMap(([transition, words]) => {
      const items = cases.filter(item => item.transition === transition)
      return items.length === 0 ? [] : [`${words} (${items.length}):`, ...items.slice(0, LISTED).flatMap(caseLines), ...(items.length > LISTED ? [`  (+${items.length - LISTED} more)`] : [])]
    }),
    `result: ${count('now-passing')} now passing · ${count('now-failing')} now failing · ${count('same-failure', 'other-failure')} still failing · ${count('passing')} passing in both · ${count('not-compared')} not compared${unshown.length > 0 ? ` · ${unshown.length} not shown` : ''}`,
  ].join('\n')
}
