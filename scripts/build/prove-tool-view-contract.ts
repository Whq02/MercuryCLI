#!/usr/bin/env bun
import { checkToolViewContract } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── tool-view boundary contract & module-graph reachability ──')
const result = await checkToolViewContract()
check(
  `registered tool views, single-source meta, stripped dynamic views, sentinel identity, and ${result.graphChecked} module-graph reachability proofs (${result.checkedViews} view(s))`,
  result.failures.length === 0,
  result.failures.join('; '),
)

if (failures > 0) {
  console.log(`❌ tool-view contract FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view contract PASS')
process.exit(0)
