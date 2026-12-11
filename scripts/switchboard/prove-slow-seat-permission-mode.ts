#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('seat-permission-mode')

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

let failures = 0
const seatModeFailHint = 'change seatInitialPermissionMode in src/daemon/concourse-workers/spec.ts (the mode a seat boots in: the override, else the saved guardrails.mode in settings.json, else default; a saved sovereign or unknown word gives default)'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const shown = cond ? '' : detail ? `${detail}; ${seatModeFailHint}` : seatModeFailHint
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ` — ${shown}` : ''}`)
}

type World = { name: string; settings: unknown; argv?: string[]; locked?: boolean; card?: { awaitText: string; data: string }; expected: string; badge: RegExp | null }
const BADGE = /mode on \(shift\+tab to cycle\)|flow on \(shift\+tab to cycle\)/
const scratch = mkdtempSync(join(tmpdir(), 'seat-permission-mode-'))

function seatModes(factsDir: string): string[] {
  try {
    return readdirSync(factsDir)
      .filter(name => name.endsWith('.json'))
      .map(name => String((JSON.parse(readFileSync(join(factsDir, name), 'utf8')) as { permissionMode?: unknown }).permissionMode))
  } catch {
    return []
  }
}

async function bornIn(world: World): Promise<{ modes: string[]; screen: string; detail: string }> {
  const root = join(scratch, world.name)
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  if (world.settings !== undefined) writeFileSync(join(home, 'settings.json'), JSON.stringify(world.settings))
  if (world.locked) chmodSync(join(home, 'settings.json'), 0)
  const out = join(root, 'grid.json')
  writeFileSync(
    join(root, 'capture.json'),
    JSON.stringify({
      cols: 120,
      rows: 40,
      total: 400,
      argv: ['node', builtDist(), ...(world.argv ?? [])],
      out,
      cwd,
      sends: [
        ...(world.card ? [{ requireAwait: true, awaitText: world.card.awaitText, awaitSettleTicks: 2, data: world.card.data }] : []),
        { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
      ],
      readyText: 'ready ·',
      readySettleTicks: 10,
    }),
  )
  const factsDir = join(home, 'daemon', 'session-facts')
  let modes: string[] = []
  const log = await new Promise<string>(done => {
    const engine = spawn(driver.python, ['scripts/ui/vshot.py', join(root, 'capture.json')], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        TERM: 'xterm-256color',
        MERCURY_CONFIG_DIR: home,
        MERCURY_CREDENTIAL_STORE: 'file',
        MERCURY_LOCAL_PROBE_TARGETS: 'none',
        MERCURY_BOOT_PREFLIGHT: '0',
        MERCURY_LIVE_GLYPHS: '0',
        ANTHROPIC_API_KEY: FIXTURE_API_KEY,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
        ...(process.env.MERCURY_VSHOT_BUDGET_SCALE ? { MERCURY_VSHOT_BUDGET_SCALE: process.env.MERCURY_VSHOT_BUDGET_SCALE } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let text = ''
    engine.stdout.on('data', chunk => (text += String(chunk)))
    engine.stderr.on('data', chunk => (text += String(chunk)))
    const ceiling = setTimeout(() => engine.kill('SIGKILL'), vshotBudgetMs(120_000))
    const whileTheWindowIsOpen = setInterval(() => {
      const seen = seatModes(factsDir)
      if (seen.length > 0) modes = seen
    }, 100)
    const ended = (said: string): void => {
      clearTimeout(ceiling)
      clearInterval(whileTheWindowIsOpen)
      done(said)
    }
    engine.on('error', err => ended(`error: ${String(err)}`))
    engine.on('close', code => ended(`exit ${code}: ${text.trim().split('\n').slice(-3).join(' | ')}`))
  })
  const screen = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { grid: Array<Array<{ c: string }>> }).grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n') : ''
  reapDaemonFoldersSync([root])
  return { modes, screen, detail: log }
}

const worlds: World[] = [
  { name: 'override-flow', settings: { guardrails: { mode: 'default' } }, argv: ['--mode', 'flow'], expected: 'flow', badge: /✦ flow on/ },
  { name: 'saved-implement', settings: { guardrails: { mode: 'implement' } }, expected: 'implement', badge: /implement mode on/ },
  { name: 'saved-sovereign', settings: { guardrails: { mode: 'sovereign' } }, expected: 'default', badge: null },
  { name: 'nothing-saved', settings: undefined, expected: 'default', badge: null },
  { name: 'saved-frobnicate', settings: { guardrails: { mode: 'frobnicate' } }, card: { awaitText: 'Continue without these settings', data: '\r' }, expected: 'default', badge: null },
  { name: 'unreadable-settings', settings: { guardrails: { mode: 'implement' } }, locked: true, card: { awaitText: 'Continue without these settings', data: '2' }, expected: 'default', badge: null },
]
const labels: Record<string, string> = {
  'override-flow': "M1 a launch with --mode flow over a saved 'default' ⇒ the seat boots 'flow'",
  'saved-implement': "M2 saved 'implement' ⇒ the seat boots 'implement'",
  'saved-sovereign': "M2 saved 'sovereign' ⇒ the seat boots 'default' (a saved sovereign never arms the bypass; the launch flag is the consent)",
  'nothing-saved': "M3 no saved default, no override ⇒ 'default' (a seat with nothing saved boots the way a fresh session does)",
  'saved-frobnicate': "M4 saved 'frobnicate' (no such mode) ⇒ the settings card skips it and the seat boots 'default'",
  'unreadable-settings': 'M5 an unreadable settings store fails soft: past its card the seat boots default',
}

function effectiveMemBytes(): number {
  let bytes = totalmem()
  for (const path of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const raw = readFileSync(path, 'utf8').trim()
      const n = Number(raw)
      if (Number.isFinite(n) && n > 0 && n < bytes) bytes = n
    } catch {
    }
  }
  return bytes
}

try {
  const batch = Math.max(1, Math.min(3, Math.floor(effectiveMemBytes() / (4 * 1024 ** 3))))
  const born: Array<Awaited<ReturnType<typeof bornIn>>> = []
  for (let at = 0; at < worlds.length; at += batch) born.push(...(await Promise.all(worlds.slice(at, at + batch).map(bornIn))))
  for (const [index, world] of worlds.entries()) {
    const seat = born[index]!
    const badge = seat.screen.split('\n').find(line => BADGE.test(line))?.trim() ?? ''
    const shown = world.badge === null ? badge === '' : world.badge.test(badge)
    check(labels[world.name]!, seat.modes.length === 1 && seat.modes[0] === world.expected && seat.screen.includes('ready ·') && shown, `session facts ${JSON.stringify(seat.modes)}, mode line ${JSON.stringify(badge)} · ${seat.detail}`)
  }
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-seat-permission-mode: ALL LAWS HOLD' : `\nprove-slow-seat-permission-mode: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
