import assert from 'node:assert/strict'
import { reconcileChecks, type CheckObservation, type CheckTarget } from '../../src/platform/verification/checkCoverage.ts'

const suite = 'suite'
const selected = 'selected'
const changes = ['fail suite', 'fail selected', 'pass suite', 'pass selected', 'incomplete', 'different file', 'overlap', 'stale']
const coverage = (all: boolean, passed: string[], failed: string[], complete = true) => ({ framework: 'node-test', all, passed, failed, complete })
const whole = ['left::sum', 'right::sum', 'right::sum']
let orders = 0

function explore(events: string[], pending: CheckObservation[], open: Set<string>): void {
  if (!events.length) orders++
  const at = changes.length - events.length + 1
  for (const action of events) {
    const expected = new Set(open)
    if (action === 'fail suite') expected.add(suite)
    if (action === 'fail selected') expected.add(selected)
    if (action === 'pass suite') expected.clear()
    if (action === 'pass selected') expected.delete(selected)
    const narrow = action.endsWith('selected') || action === 'different file'
    const failed = action.startsWith('fail')
    const check: CheckTarget = {
      dir: 'root', tree: null, scope: 'Test', command: narrow ? selected : suite,
      startedAt: action === 'overlap' ? 0 : at,
      tests: failed
        ? coverage(!narrow, narrow ? [] : whole.slice(1), [whole[0]!])
        : coverage(!narrow, action === 'different file' ? ['other::sum'] : narrow ? whole.slice(0, 1) : whole, [], action !== 'incomplete'),
    }
    const step = { at, kind: 'test', outcome: failed ? 'failed' : 'ok', check } as const
    const { outstanding, resolved } = reconcileChecks(pending, step, () => action !== 'stale')
    assert.equal(resolved, failed ? 0 : open.size - expected.size, action)
    assert.equal(outstanding.length, expected.size, action)
    for (const row of outstanding) assert.ok(expected.has(row.check!.command!), action)
    explore(events.filter(next => next !== action), outstanding, expected)
  }
}

explore(changes, [], new Set())
const base = { dir: 'root', tree: null, command: 'run', scope: 'test' }
function clears(before: CheckTarget, after: CheckTarget): boolean {
  const prior: CheckObservation = { at: 1, kind: 'test', outcome: 'failed', check: before }
  return reconcileChecks([prior], { at: 2, kind: 'test', outcome: 'ok', check: after }, () => true).resolved === 1
}
assert.ok(clears(base, base))
assert.ok(!clears(base, { ...base, command: 'run subset' }))
assert.ok(!clears(base, { ...base, dir: 'elsewhere' }))
assert.ok(!clears({ ...base, gate: { id: 'soak', minRuns: 2 } }, base))
assert.ok(!clears({ ...base, tests: coverage(true, ['duplicate'], ['duplicate']) }, { ...base, tests: coverage(true, ['duplicate'], []) }))
assert.ok(clears({ ...base, scope: 'fold:left' }, { ...base, scope: 'fold:left', command: 'combined', covered: ['run'] }))
console.log(`PASS: ${orders} orders of wide, selected, incomplete, overlapping, stale and unrelated checks; exact command, gate, location, duplicate case and fold coverage`)
