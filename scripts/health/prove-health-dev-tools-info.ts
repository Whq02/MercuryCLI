#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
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
  fix?: string
}

interface HealthCert {
  verdict: string
  sections: Array<{ id: string; checks: HealthCheck[] }>
}

const findCheck = (cert: HealthCert, id: string): HealthCheck | undefined =>
  cert.sections.flatMap(s => s.checks).find(c => c.id === id)

const scratch = mkdtempSync(join(tmpdir(), 'health-dev-tools-info-'))
try {
  const home = join(scratch, 'home')
  const work = join(scratch, 'work')
  const binDir = join(scratch, 'bin')
  mkdirSync(home, { recursive: true })
  mkdirSync(join(work, 'scripts', 'ui'), { recursive: true })
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
  writeFileSync(join(work, 'scripts', 'ui', 'render-tui.ts'), 'export {}\n')

  if (process.platform === 'darwin') {
    const devToolsShim = join(binDir, 'DevToolsSecurity')
    writeFileSync(devToolsShim, '#!/bin/sh\necho "Developer mode is currently disabled."\nexit 0\n')
    chmodSync(devToolsShim, 0o755)
  }

  const compileCache = join(scratch, 'compile-cache')
  mkdirSync(compileCache, { recursive: true })

  const r = spawnSync(NODE, [DIST, 'health', '--json'], {
    cwd: work,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: 60_000,
    env: {
      PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
      HOME: home,
      TMPDIR: tmpdir(),
      NODE_COMPILE_CACHE: compileCache,
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_BUN: join(scratch, 'no-such-bun'),
      ANTHROPIC_API_KEY: 'fixture-anthropic-key',
    },
  })

  let cert: HealthCert | null = null
  try { cert = JSON.parse(r.stdout) as HealthCert } catch {}

  console.log('── absent developer tools read info, not warn/caution ──')
  check('health --json parsed cleanly', r.status === 0 && cert !== null, `rc=${r.status} ${r.stderr.slice(-200)}`)
  if (cert !== null) {
    const renders = findCheck(cert, 'renders')
    if (process.platform !== 'win32') {
      check(
        'renders reads info (not warn) when bun is absent, keeping its render_tui words',
        renders?.status === 'info' && Boolean(renders.evidence.includes('render_tui')),
        JSON.stringify(renders),
      )
    }
    if (process.platform === 'darwin') {
      const ide = findCheck(cert, 'ide-plane-fast')
      check(
        'ide-plane-fast reads info (not warn) when macOS DevToolsSecurity is disabled, keeping its fix words',
        ide?.status === 'info' && Boolean(ide.evidence.includes('native debug authorisation OFF')) && Boolean(ide.fix?.includes('DevToolsSecurity')),
        JSON.stringify(ide),
      )
    }
    const warns = cert.sections.flatMap(s => s.checks).filter(c => c.status === 'warn' || c.status === 'fail' || c.status === 'unknown')
    check(
      'signed-in home with absent dev tools does not read caution',
      cert.verdict === 'certified',
      `verdict=${cert.verdict} non-ok=${JSON.stringify(warns.map(w => `${w.id}:${w.status}`))}`,
    )
  }
} finally {
  removeScratch(scratch)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ absent developer tools read info and keep certified verdict')
