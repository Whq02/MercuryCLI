#!/usr/bin/env bun
import { checkToolViewContract, runToolCardDumpSmoke } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── tool-view boundary contract, reachability graph & full card-dump smoke ──')
const result = await checkToolViewContract()
check(
  `registered tool views, single-source meta, sentinel identity, and ${result.graphChecked} module-graph reachability proofs (${result.checkedViews} view(s))`,
  result.failures.length === 0,
  result.failures.join('; '),
)

const dump = runToolCardDumpSmoke()
check(
  `dump-tool-cards renders all base tools + screen wrappers with 0 schema/render errors (tools=${dump.toolCount}, errors=${dump.errorCount})`,
  dump.status === 0 && dump.toolCount >= 57 && dump.errorCount === 0,
  dump.detail,
)
check(
  'Grep and Glob render from registry and _wrappers renders cleanly',
  dump.grepSource === 'registry' && dump.globSource === 'registry' && dump.wrappersBytes > 1000,
  `Grep=${dump.grepSource} Glob=${dump.globSource} wrappers=${dump.wrappersBytes}`,
)

if (failures > 0) {
  console.log(`❌ tool-view contract FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view contract PASS')
process.exit(0)
