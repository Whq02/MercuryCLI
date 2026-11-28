import assert from 'node:assert/strict'
import { median } from './support.ts'

type Run = { metrics: Record<string, number> }

export function fiveRunMedians(runs: ReadonlyArray<Run>): Record<string, number> {
  assert.equal(runs.length, 5, 'five complete runs are required for each build')
  const keys = Object.keys(runs[0]!.metrics).sort()
  assert.ok(keys.length > 0, 'a measured metric set is required')
  for (const run of runs) {
    assert.deepEqual(Object.keys(run.metrics).sort(), keys, 'every run must carry every metric')
    for (const value of Object.values(run.metrics)) assert.ok(Number.isFinite(value) && value >= 0, 'invalid measured value')
  }
  return Object.fromEntries(keys.map(key => [key, median(runs.map(run => run.metrics[key]!))]))
}

type CostRow =
  | { kind: 'exact'; metric: string; base: number; tip: number; pass: boolean }
  | { kind: 'measured'; metric: string; base: number; tip: number }

export function costRows(base: Record<string, number>, tip: Record<string, number>): CostRow[] {
  assert.deepEqual(Object.keys(tip).sort(), Object.keys(base).sort(), 'base and tip must measure the same metrics')
  assert.ok(Object.keys(base).length > 0, 'no empty comparison')
  return Object.keys(base).sort().map((metric): CostRow => {
    const before = base[metric]!
    const after = tip[metric]!
    assert.ok(Number.isFinite(before) && before >= 0 && Number.isFinite(after) && after >= 0, 'invalid comparison value')
    return metric.endsWith('Ms') ? { kind: 'measured', metric, base: before, tip: after } : { kind: 'exact', metric, base: before, tip: after, pass: after <= before }
  })
}
