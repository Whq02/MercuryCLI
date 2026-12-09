#!/usr/bin/env bun
import { checkToolViewContract } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── tool-view boundary contract & single-source metadata parity ──')
const result = await checkToolViewContract()
check(`registered tool views match TOOL_META and live tools (${result.checkedViews} view(s) checked)`, result.failures.length === 0, result.failures.join('; '))

if (failures > 0) {
  console.log(`❌ tool-view contract FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view contract PASS')
process.exit(0)
