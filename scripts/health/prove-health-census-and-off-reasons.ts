#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = builtDist()
const NODE = nodeBinPath()

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

interface HealthCheck {
  id: string
  status: string
  evidence: string
  detail?: string
}

interface HealthCert {
  verdict: string
  sections: Array<{ id: string; checks: HealthCheck[] }>
}

const findCheck = (cert: HealthCert, id: string): HealthCheck | undefined =>
  cert.sections.flatMap(s => s.checks).find(c => c.id === id)

const scratch = mkdtempSync(join(tmpdir(), 'health-census-off-'))
try {
  const home = join(scratch, 'home')
  const work = join(scratch, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(work, { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ memory: { enabled: false } }))

  const compileCache = join(scratch, 'compile-cache')
  mkdirSync(compileCache, { recursive: true })

  const r = spawnSync(NODE, [DIST, 'health', '--json'], {
    cwd: work,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: 60_000,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: tmpdir(),
      NODE_COMPILE_CACHE: compileCache,
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_CONCOURSE_WORKER: '1',
      MERCURY_SATURN_DISABLE: '1',
      MERCURY_TOOL_SEARCH: '0',
      MERCURY_CHECKPOINT_REWIND: '0',
      MERCURY_REFS: '0',
      MERCURY_SERVICES: '0',
      MERCURY_CHANGESET: '0',
      MERCURY_IDE_LOOP: '0',
    },
  })

  let cert: HealthCert | null = null
  try {
    cert = JSON.parse(r.stdout) as HealthCert
  } catch {}

  console.log('── capability-census with off-inducing session & flag env ──')
  check('health --json exited cleanly and parsed', (r.status === 0 || r.status === 3) && cert !== null, `rc=${r.status} ${r.stderr.slice(-200)}`)
  const census = cert ? findCheck(cert, 'capability-census') : undefined
  check('capability-census reads ok even with Crewmate, scheduling, memory, ToolSearch and gated tools off', census?.status === 'ok', `status=${census?.status} evidence=${census?.evidence}`)
  check('capability-census has no NO REASON DECLARED or UNDECLARED', census !== undefined && !census.evidence.includes('NO REASON DECLARED') && !census.evidence.includes('UNDECLARED'), `evidence=${census?.evidence}`)

  const lines = (census?.detail ?? '').split('\n')
  const crewmateLine = lines.find(l => l.includes('Crewmate (off right now)'))
  check('Crewmate (off right now) declares its launch-authority condition', crewmateLine !== undefined && /crewmates|MERCURY_CONCOURSE_WORKER/i.test(crewmateLine), `line=${crewmateLine}`)

  const memoryLine = lines.find(l => l.includes('Retain') && l.includes('Recall') && l.includes('Reflect') && l.includes('Correct'))
  check('memory tools (Retain, Recall, Reflect, Correct) declare their memory.enabled condition when off', memoryLine !== undefined && memoryLine.includes('memory.enabled'), `line=${memoryLine}`)

  const toolSearchLine = lines.find(l => l.includes('ToolSearch'))
  check('ToolSearch declares its tool-deferral condition when off', toolSearchLine !== undefined && toolSearchLine.includes('MERCURY_TOOL_SEARCH'), `line=${toolSearchLine}`)
} finally {
  removeScratch(scratch)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ capability-census every-tool off-reason contract passes')
