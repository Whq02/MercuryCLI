#!/usr/bin/env bun
import { checkRoleFilesHoldNoReact, checkToolViewReachability } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── what loading the tool list loads (import statements, one Bun.build) ──')
const reach = await checkToolViewReachability()
check(
  `loading the tool list loads no tool view and no permission card (${reach.modulesLoaded} modules)`,
  reach.failures.length === 0,
  reach.failures.join('; '),
)

console.log('── what a role\'s own file holds (what its entry imports, then import statements and require()) ──')
const roles = await checkRoleFilesHoldNoReact()
check(
  `a runner's and a daemon's own file holds no React (runner ${roles.modulesHeld.runner} modules, daemon ${roles.modulesHeld.daemon})`,
  roles.failures.length === 0,
  roles.failures.slice(0, 6).join('; '),
)

if (failures > 0) {
  console.log(`❌ tool-view reachability FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view reachability PASS')
process.exit(0)
