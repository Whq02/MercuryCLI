#!/usr/bin/env bun
import { checkToolViewContract } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── tool-view contract (the registry, the views of tools made at run time) ──')
const result = await checkToolViewContract()
check(
  `every registered view resolves to its declared tool under its name, and a tool made at run time is drawn (${result.checkedViews} view(s))`,
  result.failures.length === 0,
  result.failures.join('; '),
)

if (failures > 0) {
  console.log(`❌ tool-view contract FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view contract PASS')
process.exit(0)
