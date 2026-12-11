#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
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
  mkdirSync(join(work, 'addons', 'mercury_vulcan'), { recursive: true })
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, numStartups: 1 }))
  writeFileSync(join(work, 'scripts', 'ui', 'render-tui.ts'), 'export {}\n')
  writeFileSync(
    join(work, 'project.godot'),
    '[editor_plugins]\n\nenabled=PackedStringArray("res://addons/mercury_vulcan/plugin.cfg")\n',
  )
  writeFileSync(join(work, 'addons', 'mercury_vulcan', 'plugin.cfg'), '[plugin]\nname="Mercury Vulcan"\n')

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
      PATH: [binDir, dirname(NODE), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
      HOME: home,
      TMPDIR: tmpdir(),
      NODE_COMPILE_CACHE: compileCache,
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_BUN: join(scratch, 'no-such-bun'),
      MERCURY_SKIP_PERMISSIONS: '1',
      MERCURY_GODOT_TOOLS: '1',
      MERCURY_VULCAN_PORT: '1',
      MERCURY_CRAFT_PLATFORM: 'linux-arm64',
      ANTHROPIC_API_KEY: 'fixture-anthropic-key',
    },
  })

  let cert: HealthCert | null = null
  try { cert = JSON.parse(r.stdout) as HealthCert } catch {}

  console.log('── absent developer tools and standing posture read info, not warn/caution ──')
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
    const posture = findCheck(cert, 'permission-posture')
    check(
      'permission-posture reads info (not warn) when standing sovereign consent is armed in an unbooted folder',
      posture?.status === 'info' && Boolean(posture.evidence.includes('standing consent')),
      JSON.stringify(posture),
    )
    const vulcan = findCheck(cert, 'vulcan')
    check(
      'vulcan reads info (not warn) when tools are armed with addon installed/enabled and editor is simply not open',
      vulcan?.status === 'info' && Boolean(vulcan.evidence.includes('addon installed')) && Boolean(vulcan.evidence.includes('addon enabled')),
      JSON.stringify(vulcan),
    )
    const extensions = findCheck(cert, 'extensions')
    check(
      'extensions reads info (not warn) when bundled extensions only lack a release for this platform',
      extensions?.status === 'info' && Boolean(extensions.evidence.includes('no release for this platform')),
      JSON.stringify(extensions),
    )
    const warns = cert.sections.flatMap(s => s.checks).filter(c => c.status === 'warn' || c.status === 'fail' || c.status === 'unknown')
    check(
      'signed-in home with absent dev tools, standing posture, and closed Godot editor does not read caution',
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
