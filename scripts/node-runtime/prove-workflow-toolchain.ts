#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..', '..')
let failures = 0
const check = (name: string, cond: boolean, detail?: string): void => {
  if (cond) console.log(`  [PASS] ${name}`)
  else {
    failures++
    console.log(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''} | edit the workflow named in this check's section: .github/workflows/gate.yml or .github/workflows/private-release.yml`)
  }
}
const section = (s: string): void => console.log(`\n── ${s} ──`)
const count = (t: string, needle: string): number => t.split(needle).length - 1
const countPinned = (t: string, action: string, tag: string): number =>
  (t.match(new RegExp(`uses: ${action}@[0-9a-f]{40} # ${tag}\\b`, 'g')) ?? []).length
const floatingRefs = (t: string): string[] =>
  (t.match(/uses: [\w.-]+\/[\w.-]+@v[\d.]+\s*$/gm) ?? []).map(m => m.trim())
const jobBlock = (t: string, job: string): string => {
  const jobs = t.slice(t.indexOf('\njobs:\n'))
  const start = jobs.indexOf(`\n  ${job}:\n`)
  if (start === -1) return ''
  const next = jobs.slice(start + 1).search(/\n  [a-z][\w-]*:\n/)
  return next === -1 ? jobs.slice(start) : jobs.slice(start, start + 1 + next)
}
const selectsNoNode = (block: string): boolean => block !== '' && !block.includes('actions/setup-node') && !block.includes('node-version')

section('gate.yml — build, every shard, darwin')
const gate = readFileSync(join(REPO, '.github/workflows/gate.yml'), 'utf8').replace(/\r\n/g, '\n')
check('setup-node v7 (SHA-pinned) in build + shard + darwin + the Node-22 leg (4 uses)', countPinned(gate, 'actions/setup-node', 'v7') === 4, `${countPinned(gate, 'actions/setup-node', 'v7')}`)
check('every third-party action is pinned to an immutable SHA', floatingRefs(gate).length === 0, floatingRefs(gate).join(', '))
check('bun installs via a pinned action, not a live curl-to-shell', gate.includes('oven-sh/setup-bun@') && !gate.includes('bun.sh/install'))
check('calibration selected via node-version-file (3 job classes)', count(gate, 'node-version-file: .node-version') === 3)
check('the refusal leg pins a REAL Node 22', gate.includes("node-version: '22'"))
check('every job class prints the selected node', count(gate, 'run: node --version') >= 3)
check('qualification: supported + refusal legs both present', gate.includes('qualify-artifact.sh dist/mercury.mjs expect-supported') && gate.includes('qualify-artifact.sh dist/mercury.mjs expect-refusal'))
check('no package-manager caching on setup-node (bun owns installs)', !/setup-node@[0-9a-f]{40} # v7\n(\s+with:\n(\s+.+\n)*?)?\s+cache:/.test(gate))
check('the verdict job selects no Node (python-only aggregation)', selectsNoNode(jobBlock(gate, 'verdict')) && jobBlock(gate, 'verdict').includes('/usr/bin/python3 scripts/gate/ci-verdict.py'))
check('dispatch-only trigger untouched', gate.includes('workflow_dispatch:') && !gate.includes('push:'))

section('private-release.yml — verify + every packaging OS')
const rel = readFileSync(join(REPO, '.github/workflows/private-release.yml'), 'utf8').replace(/\r\n/g, '\n')
check('setup-node v7 (SHA-pinned) in verify + core-suites + update-journey + package + bridge-gate (5 uses)', countPinned(rel, 'actions/setup-node', 'v7') === 5, `${countPinned(rel, 'actions/setup-node', 'v7')}`)
check('every third-party action is pinned to an immutable SHA', floatingRefs(rel).length === 0, floatingRefs(rel).join(', '))
check('all five select the calibration pin via node-version-file', count(rel, 'node-version-file: .node-version') === 5)
check('verify + package print the selected node', count(rel, 'run: node --version') === 2)
check('release notes say the archive carries its own Node 26 LTS runtime, the range read from package.json engines (no literal)', rel.includes('carries its own Node 26 LTS runtime') && rel.includes('["engines"]["node"]') && !/>=26\.\d+\.\d+ <27/.test(rel))
check('the publish job selects no Node (sha256sum + gh only)', selectsNoNode(jobBlock(rel, 'release')) && jobBlock(rel, 'release').includes('sha256sum mercury-') && jobBlock(rel, 'release').includes('gh release create'))
check('no stale Node 20 claim anywhere in the workflow', !rel.includes('Node.js 20'))

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ WORKFLOW TOOLCHAIN PROOFS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
