#!/usr/bin/env bun

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn } from 'node:child_process'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checker } from '../engine-durability/harness.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { runArtifactArena } from '../streaming/artifactArena.ts'

const driver = posixCaptureDriverOrSkip('scroll-anchor')
const t = checker()
const scratch = mkdtempSync(join(tmpdir(), 'hz-anchor-'))

const BIN = 'dist/mercury.mjs'
if (!existsSync(BIN)) {
  t.check('dist exists (build first)', false, BIN)
} else {
  const deltas = Array.from({ length: 200 }, (_, i) => `chunk-${i} filling the reading window steadily `)
  const fixture = await startFixtureApi([
    { kind: 'paced', deltas, gapMs: vshotBudgetMs(250), whenModel: 'opus' },
    ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'ok' })),
  ])

  const home = join(scratch, 'live-home')
  const API_KEY = 'sk-ant-fixture-scroll-anchor-000000000000'
  {
    const seed = spawn(process.execPath, ['run', 'scripts/lib/firstRunSeed.ts', home, process.cwd()], {
      env: { ...process.env, ANTHROPIC_API_KEY: API_KEY },
    })
    await new Promise<void>(resolve => seed.on('exit', () => resolve()))
  }

  const out = join(scratch, 'anchor.json')
  const cfg = {
    cols: 120,
    rows: 40,
    total: 420,
    argv: ['node', BIN],
    out,
    cwd: process.cwd(),
    sends: [
      { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
      { atTick: 90, awaitText: '? for shortcuts', minTick: 5, awaitSettleTicks: 3, data: 'go\r' },
      { atTick: 999, awaitText: 'chunk-150 ', minTick: 2, awaitSettleTicks: 1, data: '\u001b[5~' },
      { requireAwait: true, awaitText: 'chunk-80 ', awaitStableTicks: 2, awaitStableRegion: [24, 5, 119, 32], data: '\u001b[5~' },
      { requireAwait: true, awaitText: 'chunk-30 ', awaitStableTicks: 2, awaitStableRegion: [24, 5, 119, 32], data: '', mark: 'anchorA' },
      { afterPrevTicks: 20, data: '', mark: 'anchorB' },
      { afterPrevTicks: 2, data: '\u001b[1;5F' },
      { atTick: 999, awaitText: 'chunk-190 ', minTick: 2, awaitSettleTicks: 1, data: '', mark: 'tail' },
    ],
    readyText: '? for shortcuts',
    readySettleTicks: 4,
  }
  const cfgPath = join(scratch, 'anchor-cfg.json')
  writeFileSync(cfgPath, JSON.stringify(cfg))
  const child = spawn(driver.python, ['scripts/ui/vshot.py', cfgPath], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: home,
      ANTHROPIC_BASE_URL: fixture.url,
      ANTHROPIC_API_KEY: API_KEY,
      MERCURY_BOOT_PREFLIGHT: '0',
      MERCURY_LIVE_GLYPHS: '0',
      MERCURY_CRITTER_GAZE: '0',
      MERCURY_HEALTH_STATE_DIR: join(scratch, 'health'),
      MERCURY_DAEMON_DIR: join(scratch, 'daemon'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let driverOut = ''
  child.stdout.on('data', (d: Buffer) => (driverOut += String(d)))
  child.stderr.on('data', (d: Buffer) => (driverOut += String(d)))
  const killer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(200_000))
  const status = await new Promise<number | null>(resolve => {
    child.on('error', err => { driverOut += String(err); resolve(null) })
    child.on('exit', code => resolve(code))
  })
  clearTimeout(killer)
  await fixture.close()

  type Cell = { c: string }
  let payload: { grid?: Cell[][]; marks?: Array<{ label: string; grid: Cell[][] }> } = {}
  try {
    payload = JSON.parse(readFileSync(out, 'utf8'))
  } catch {
  }
  const asLines = (g?: Cell[][]): string[] => (g ?? []).map(row => row.map(c => c.c).join(''))
  const markOf = (label: string): string[] =>
    asLines(payload.marks?.find(m => m.label === label)?.grid)

  t.check('the journey completed (vshot exit 0)', status === 0, `exit=${status} ${driverOut.slice(-200)}`)
  const a = markOf('anchorA')
  const b = markOf('anchorB')
  const chunkRows = a
    .map((line, i) => ({ line, i }))
    .filter(r => r.line.includes('chunk-'))
  t.check('the scrolled window really shows transcript rows', chunkRows.length >= 3, `${chunkRows.length} rows`)
  const drifted = chunkRows.filter(r => (b[r.i] ?? '') !== r.line)
  t.check(
    'ZERO DRIFT: every visible transcript row is byte-identical across the marks',
    drifted.length === 0,
    drifted.length > 0 ? `row ${drifted[0]!.i}: "${drifted[0]!.line.trim()}" → "${(b[drifted[0]!.i] ?? '').trim()}"` : `${chunkRows.length} rows held`,
  )
  const tail = markOf('tail')
  t.check(
    'the stream ADVANCED through the stillness (re-follow shows far-later chunks)',
    tail.some(l => l.includes('chunk-190 ')) && !a.some(l => l.includes('chunk-190 ')),
  )

  for (const header of [true, false]) {
    const prompt = header ? 'PIN_START' : '\x1b[200~PIN_START\nEND_PIN\x1b[201~'
    const run = await runArtifactArena({
      distPath: process.env.MERCURY_PROOF_DIST,
      turns: [{ kind: 'paced', deltas: Array.from({ length: 85 }, (_, i) => `\nSTREAM_${i}`), gapMs: vshotBudgetMs(100) }],
      cols: 120,
      rows: 40,
      seconds: 24,
      endOnWalk: true,
      extraEnv: { MERCURY_FULLSCREEN: '1', MERCURY_VIRTUAL_SCROLL: '1', MERCURY_HELM_HOME: header ? '0' : '1', MERCURY_DECK_PANE: '0', MERCURY_SUBSTRATE: '0' },
      sends: [
        { awaitText: header ? 'shortcuts' : 'Type a prompt', text: prompt },
        { awaitText: 'PIN_START', text: '\r' },
        { awaitText: 'STREAM_50', settleMs: 0, text: '\x1b[1;5H' },
        { awaitText: ['❯ PIN_START', 'STREAM_9'], settleMs: 0, afterPrevMs: 500, text: header ? '' : '\x1b[<65;60;12M' },
        { awaitText: ['STREAM_9', 'esc interrupt'], settleMs: 0, afterPrevMs: 400, text: '' },
        { awaitText: ['STREAM_9', 'ready ·'], awaitAbsent: 'esc interrupt', text: '' },
      ],
    })
    const at = (step: number) => run.sendLog.find(s => s.step === step)?.screen ?? []
    const complete = run.outcome.complete && run.outcome.report?.unfired.length === 0
    if (header) {
      const divider = at(4).findIndex(line => line.startsWith('─'.repeat(30)))
      t.check('Ctrl+Home shows the chat header above the first prompt as the answer streams',
        complete && divider > 0 && at(4).slice(0, divider).some(line => line.trim()) && at(4).findIndex(line => line.includes('❯ PIN_START')) > divider,
        `divider row ${divider}, ${JSON.stringify(run.outcome.report)}`)
    } else {
      const userLine = (step: number) => at(step).findIndex(line => line.includes('│ END_PIN'))
      const [before, live, settled] = [userLine(3), userLine(4), userLine(5)] as const
      t.check('the last prompt line holds its new row as the live answer settles after a wheel step',
        complete && live >= 0 && before - live === 3 && settled === live && at(5).some(line => line.includes('STREAM_0')),
        `prompt rows ${before} → ${live} → ${settled}, ${JSON.stringify(run.outcome.report)}`)
    }
  }
}

rmSync(scratch, { recursive: true, force: true })
t.finish('prove-slow-scroll-anchor')
