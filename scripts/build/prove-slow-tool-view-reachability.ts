#!/usr/bin/env bun
import { checkToolViewReachability } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── tool-view module-graph reachability (single multi-entry Bun.build) ──')
const reach = await checkToolViewReachability()
check(
  `module-graph reachability proofs across ${reach.graphChecked} entrypoints (single multi-entry Bun.build)`,
  reach.failures.length === 0,
  reach.failures.join('; '),
)

if (failures > 0) {
  console.log(`❌ tool-view reachability FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view reachability PASS')
process.exit(0)
