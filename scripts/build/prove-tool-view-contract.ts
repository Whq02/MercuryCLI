#!/usr/bin/env bun
import { checkToolViewContract, runToolCardCoverageGate } from '../lib/toolViewParity.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('── tool-view boundary contract, reachability graph & self-measuring coverage gate ──')
const result = await checkToolViewContract()
check(
  `registered tool views, single-source meta, stripped dynamic views, sentinel identity, and ${result.graphChecked} module-graph reachability proofs (${result.checkedViews} view(s))`,
  result.failures.length === 0,
  result.failures.join('; '),
)

const cov = runToolCardCoverageGate()
const pct = cov.totalLines > 0 ? ((100 * cov.reachedLines) / cov.totalLines).toFixed(1) : '0.0'
check(
  `dump-tool-cards runs all declared tools + wrappers with 0 errors (${cov.targetFiles} drawing files, ${cov.reachedLines}/${cov.totalLines} lines = ${pct}%)`,
  cov.status === 0 && cov.targetFiles >= 95 && cov.reachedLines > 5500,
  cov.detail,
)
check(
  'every unreached line in target drawing files is listed with a reason in toolCardCoverageExceptions.ts',
  cov.status === 0 && cov.unexplainedLines.length === 0,
  `unexplained (${cov.unexplainedLines.length}): ${cov.unexplainedLines.slice(0, 20).join(', ')}`,
)
check(
  'no stale exception ranges in toolCardCoverageExceptions.ts (all listed ranges still have unreached lines)',
  cov.status === 0 && cov.staleExceptions.length === 0,
  `stale (${cov.staleExceptions.length}): ${cov.staleExceptions.slice(0, 20).join(', ')}`,
)
check(
  'no migrated file under src/screen/tool-views/** carries a kind-(b) unmigrated range (except accepted Stage-0 shared-kit deferrals)',
  cov.status === 0 && cov.forbiddenUnmigratedInViews.length === 0,
  `forbidden (${cov.forbiddenUnmigratedInViews.length}): ${cov.forbiddenUnmigratedInViews.slice(0, 20).join(', ')}`,
)

if (failures > 0) {
  console.log(`❌ tool-view contract FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('✅ tool-view contract PASS')
process.exit(0)
