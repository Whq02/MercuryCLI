#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checker } from '../engine-durability/harness.ts'
import { builtDist, builtRun } from '../lib/builtProduct.ts'
import { posixCaptureOrNoteSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

const t = checker()
const scratch = mkdtempSync(join(tmpdir(), 'mercury-kb-ga-'))
const captureDriver = posixCaptureOrNoteSkip('keybinding-ga (interactive PTY legs)')

if (captureDriver !== null) {
t.section('§2 + §3 — REAL BINARY: the user layer binds a key, the project layer in .mercury overrides it')
{
  const pressCtrlY = (name: string, projectLayer: boolean): string => {
    const home = join(scratch, `${name}-home`)
    const proj = join(scratch, `${name}-proj`)
    mkdirSync(join(proj, '.mercury'), { recursive: true })
    seedFirstRun(home, [proj])
    writeFileSync(join(home, 'keybindings.json'), JSON.stringify({ bindings: [{ context: 'Global', bindings: { 'ctrl+y': 'app:commandPalette' } }] }))
    if (projectLayer) writeFileSync(join(proj, '.mercury', 'keybindings.json'), JSON.stringify({ bindings: [{ context: 'Global', bindings: { 'ctrl+y': 'app:toggleTranscript' } }] }))
    const out = join(scratch, `${name}.json`)
    const cfgPath = join(scratch, `${name}-cfg.json`)
    writeFileSync(
      cfgPath,
      JSON.stringify({
        cols: 120, rows: 40, total: 200,
        argv: ['node', builtDist()], out, cwd: proj,
        sends: [
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
          { requireAwait: true, awaitText: 'ready ·', awaitSettleTicks: 5, data: '\u0019' },
        ],
        readyText: projectLayer ? 'detailed transcript' : 'command palette', readySettleTicks: 3,
      }),
    )
    spawnSync(captureDriver.python, ['scripts/ui/vshot.py', cfgPath], {
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        HOME: join(scratch, name),
        MERCURY_CONFIG_DIR: home,
        ANTHROPIC_API_KEY: 'fixture-key-000',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
        MERCURY_BOOT_PREFLIGHT: '0',
        MERCURY_LIVE_GLYPHS: '0',
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_CREDENTIAL_STORE: 'file',
      },
      encoding: 'utf8',
      timeout: vshotBudgetMs(120_000),
    })
    try {
      return (JSON.parse(readFileSync(out, 'utf8')) as { grid: Array<Array<{ c: string }>> }).grid.map(row => row.map(c => c.c).join('')).join('\n')
    } catch {
      return ''
    }
  }
  const user = pressCtrlY('user-layer', false)
  t.check('availability is unconditional: a key the user layer binds in ~/.mercury/keybindings.json runs its action (ctrl+y opens the command palette)', user.includes('command palette') && !user.includes('detailed transcript'), user.split('\n').filter(line => line.trim()).slice(-6).join(' | '))
  const project = pressCtrlY('project-layer', true)
  t.check('the project file resolves through .mercury, and the PROJECT layer overrides the user layer (last wins: ctrl+y toggles the transcript)', project.includes('detailed transcript') && !project.includes('command palette'), project.split('\n').filter(line => line.trim()).slice(-6).join(' | '))
}

t.section('§4 — REAL BINARY: null-unbound Space TYPES (the HZ-02 journey)')
{
  const BIN = 'dist/mercury.mjs'
  if (!existsSync(BIN)) {
    t.check('dist exists (build first)', false, BIN)
  } else {
    const home = join(scratch, 'pty-home')
    const FIXTURE_KEY = process.env.ANTHROPIC_API_KEY ?? 'sk-ant-fixture-kb-ga'
    spawnSync(process.execPath, ['run', 'scripts/lib/firstRunSeed.ts', home, process.cwd()], {
      env: { ...process.env, ANTHROPIC_API_KEY: FIXTURE_KEY },
    })
    writeFileSync(
      join(home, 'keybindings.json'),
      JSON.stringify({ bindings: [{ context: 'Chat', bindings: { space: null } }] }),
    )
    const out = join(scratch, 'g.json')
    const cfg = {
      cols: 100, rows: 30, total: 200,
      argv: ['node', BIN], out, cwd: process.cwd(),
      sends: [
        { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
        { atTick: 60, awaitText: '? for shortcuts', minTick: 5, awaitSettleTicks: 3, data: 'a' },
        { afterPrevTicks: 3, atTick: 80, awaitText: '❯ a', minTick: 3, awaitSettleTicks: 2, data: ' ' },
        { afterPrevTicks: 3, atTick: 100, data: 'b' },
      ],
      readyText: 'a b', readySettleTicks: 3,
    }
    const cfgPath = join(scratch, 'c.json')
    writeFileSync(cfgPath, JSON.stringify(cfg))
    const r = spawnSync(captureDriver.python, ['scripts/ui/vshot.py', cfgPath], {
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        MERCURY_CONFIG_DIR: home,
        ANTHROPIC_API_KEY: FIXTURE_KEY,
        MERCURY_BOOT_PREFLIGHT: '0',
        MERCURY_LIVE_GLYPHS: '0',
        MERCURY_HEALTH_STATE_DIR: join(scratch, 'health'),
        MERCURY_DAEMON_DIR: join(scratch, 'daemon'),
      },
      encoding: 'utf8',
      timeout: vshotBudgetMs(120_000),
    })
    let text = ''
    try {
      const payload = JSON.parse(readFileSync(out, 'utf8')) as { grid: Array<Array<{ c: string }>> }
      text = payload.grid.map(row => row.map(c => c.c).join('')).join('\n')
    } catch {
    }
    t.check(
      'the composer shows "a b" — the null-unbound Space typed a space',
      r.status === 0 && text.includes('a b'),
      `exit=${r.status} (pre-fix: NEVER-READY — Space was swallowed and the needle read "ab")`,
    )
    t.check('no dead-key artifact "ab" row without the space', !text.includes('❯ ab'), 'ok')
  }
}
}

t.section('§5 — a syntactically broken keybindings.json cannot kill the product')
{
  const home = join(scratch, 'broken-home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'keybindings.json'), '{ this is not json')
  const health = await builtRun(['health', '--json', '--only', 'keybindings'], { env: { MERCURY_CONFIG_DIR: home }, timeoutMs: 60_000 })
  const found: Array<{ id?: string; status?: string; evidence?: string }> = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk)
    else if (node !== null && typeof node === 'object') {
      if ((node as { id?: unknown }).id === 'keybindings') found.push(node as { id?: string; status?: string; evidence?: string })
      Object.values(node).forEach(walk)
    }
  }
  try {
    walk(JSON.parse(health.stdout))
  } catch {
  }
  t.check('the loader survives invalid JSON instead of throwing at boot: health answers', health.status === 0 && found.length === 1, `exit=${health.status} stderr: ${health.stderr.slice(-200)}`)
  t.check('and says WHY as a parse_error warning on /health', found[0]?.status === 'warn' && /Invalid JSON in the user keybindings file/.test(found[0]?.evidence ?? ''), JSON.stringify(found[0] ?? null))

  const BIN = 'dist/mercury.mjs'
  if (captureDriver !== null) {
  if (!existsSync(BIN)) {
    t.check('dist exists (build first)', false, BIN)
  } else {
    const bootHome = join(scratch, 'broken-boot-home')
    const FIXTURE_KEY = process.env.ANTHROPIC_API_KEY ?? 'sk-ant-fixture-kb-ga'
    spawnSync(process.execPath, ['run', 'scripts/lib/firstRunSeed.ts', bootHome, process.cwd()], {
      env: { ...process.env, ANTHROPIC_API_KEY: FIXTURE_KEY },
    })
    writeFileSync(join(bootHome, 'keybindings.json'), '{ this is not json')
    const out2 = join(scratch, 'broken-boot.json')
    const cfgPath2 = join(scratch, 'broken-boot-cfg.json')
    writeFileSync(
      cfgPath2,
      JSON.stringify({
        cols: 100, rows: 30, total: 160,
        argv: ['node', BIN], out: out2, cwd: process.cwd(),
        sends: [
          { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
          { atTick: 60, awaitText: '? for shortcuts', minTick: 5, awaitSettleTicks: 3, data: 'ok' },
          { requireAwait: true, awaitText: '❯ ok', awaitSettleTicks: 3, data: '\u000f' },
        ],
        readyText: 'detailed transcript', readySettleTicks: 3,
      }),
    )
    const r2 = spawnSync(captureDriver.python, ['scripts/ui/vshot.py', cfgPath2], {
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        MERCURY_CONFIG_DIR: bootHome,
        ANTHROPIC_API_KEY: FIXTURE_KEY,
        MERCURY_BOOT_PREFLIGHT: '0',
        MERCURY_LIVE_GLYPHS: '0',
        MERCURY_HEALTH_STATE_DIR: join(scratch, 'health-broken'),
        MERCURY_DAEMON_DIR: join(scratch, 'daemon-broken'),
      },
      encoding: 'utf8',
      timeout: vshotBudgetMs(120_000),
    })
    t.check(
      'the product boots and types with the broken file in place, and the defaults still resolve (ctrl+o opens the transcript): the broken layer is ABSENT, not poisonous',
      r2.status === 0,
      `exit=${r2.status} (pre-fix: SyntaxError at first render, NEVER-READY)`,
    )
  }
  }
}

rmSync(scratch, { recursive: true, force: true })
t.finish('prove-slow-keybinding-ga')
