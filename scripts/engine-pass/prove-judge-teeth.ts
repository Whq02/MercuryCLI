import assert from 'node:assert/strict'
import { costRows, fiveRunMedians } from './cost-comparison.ts'

const runs = [5, 1, 4, 2, 3].map(ms => ({ metrics: { timeMs: ms, bytes: 100 } }))
assert.deepEqual(fiveRunMedians(runs), { bytes: 100, timeMs: 3 })
assert.throws(() => fiveRunMedians(runs.slice(1)), /five complete/)
assert.throws(() => fiveRunMedians([...runs, runs[0]!]), /five complete/)
assert.throws(() => fiveRunMedians(runs.map(() => ({ metrics: {} }))), /metric set/)
assert.throws(() => fiveRunMedians(runs.map((run, index) => index ? run : { metrics: { bytes: 100 } })), /every metric/)
for (const value of [NaN, Infinity, -1]) {
  assert.throws(() => fiveRunMedians(runs.map((run, index) => index ? run : { metrics: { timeMs: value, bytes: 100 } })), /invalid measured/)
}
const judged = (base: Record<string, number>, tip: Record<string, number>): Array<[string, boolean | 'measured']> => costRows(base, tip).map(row => [row.metric, row.kind === 'exact' ? row.pass : 'measured'])
assert.deepEqual(judged({ bytes: 100, timeMs: 3 }, { bytes: 100, timeMs: 3 }), [['bytes', true], ['timeMs', 'measured']], 'an equal byte count must pass costRows in scripts/engine-pass/cost-comparison.ts')
assert.deepEqual(judged({ bytes: 100, timeMs: 3 }, { bytes: 99, timeMs: 2 }), [['bytes', true], ['timeMs', 'measured']], 'a smaller byte count must pass costRows in scripts/engine-pass/cost-comparison.ts')
assert.deepEqual(judged({ bytes: 100 }, { bytes: 101 }), [['bytes', false]], 'one byte more must fail costRows in scripts/engine-pass/cost-comparison.ts')
assert.deepEqual(judged({ timeMs: 3 }, { timeMs: 300 }), [['timeMs', 'measured']], 'a time is measured and never judged by costRows in scripts/engine-pass/cost-comparison.ts')
assert.throws(() => costRows({ bytes: 100, timeMs: 3 }, { bytes: 100 }), /same metrics/)
assert.throws(() => costRows({}, {}), /empty/)
assert.throws(() => costRows({ bytes: 100 }, { bytes: NaN }), /invalid comparison/)
console.log('[PASS] judge teeth: five complete runs, equal metric sets, finite readings; a byte count refuses a one-byte increase; a time is measured and never judged')
