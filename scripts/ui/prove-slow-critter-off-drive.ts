#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs, type AvailableCaptureDriver } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'

const driver = posixCaptureDriverOrSkip('critter-off-drive')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distArg = process.argv.indexOf('--dist')
const DIST = distArg < 0 ? join(ROOT, 'dist', 'mercury.mjs') : resolve(process.argv[distArg + 1]!)
const framesArg = process.argv.indexOf('--frames')
const FRAMES_DIR = framesArg < 0 ? null : resolve(process.argv[framesArg + 1]!)
if (FRAMES_DIR) mkdirSync(FRAMES_DIR, { recursive: true })

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — build first')
  process.exit(1)
}

const VENDORED_NODE = join(ROOT, 'dist', 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : (Bun.which('node') ?? 'node')

type Cell = { c: string; fg: string; bg: string; bold: boolean; rev: boolean }
type Grid = Cell[][]
type Mark = { label: string; atTick: number; cols: number; rows: number; grid: Grid }

const SIZE = { cols: 120, rows: 40 }
const CLICK = '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'
const GATE = { atTick: 999, requireAwait: true, minTick: 2, awaitSettleTicks: 4 }
const CRITTER_BLOCK = /[▀▄█]/

let checks = 0
let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

function rowText(grid: Grid, r: number): string {
  return (grid[r] ?? []).map(cell => cell.c || ' ').join('')
}

function gridLines(grid: Grid): string[] {
  return grid.map((_, r) => rowText(grid, r).replace(/\s+$/, ''))
}

function printFrame(label: string, grid: Grid): void {
  console.log(`\n┌── ${label} ──`)
  for (const line of gridLines(grid)) console.log(`│${line}`)
  console.log('└──')
}

function saveFrame(name: string, grid: Grid): void {
  if (!FRAMES_DIR) return
  writeFileSync(join(FRAMES_DIR, `${name}.txt`), gridLines(grid).join('\n') + '\n')
}

type BandInfo = {
  frameTop: number
  frameLeft: number
  frameRight: number
  ruleRow: number
  ruleLeft: number
  bandRows: number
  hasCritterCells: boolean
  workRow: number
  workFirstCol: number
  verbCol: number
  verbFg: string
  workText: string
}

function inspectWorkingBand(grid: Grid): BandInfo | null {
  let frameTop = -1
  let frameLeft = -1
  let frameRight = -1
  for (let r = 0; r < grid.length; r++) {
    const line = rowText(grid, r)
    let search = 0
    while (search < line.length) {
      const l = line.indexOf('╭', search)
      if (l < 0) break
      const rt = line.indexOf('╮', l + 1)
      if (rt > l + 50) {
        frameTop = r
        frameLeft = l
        frameRight = rt
        break
      }
      search = l + 1
    }
    if (frameTop >= 0) break
  }
  if (frameTop < 0) return null

  let ruleRow = -1
  let ruleLeft = -1
  for (let r = frameTop + 1; r < Math.min(grid.length, frameTop + 12); r++) {
    const inside = rowText(grid, r).slice(frameLeft + 1, frameRight)
    const m = /─{20,}/.exec(inside)
    if (m) {
      ruleRow = r
      ruleLeft = frameLeft + 1 + m.index
      break
    }
  }
  if (ruleRow < 0) return null

  let hasCritterCells = false
  let workRow = -1
  let workFirstCol = -1
  let verbCol = -1
  let verbFg = ''
  let workText = ''
  for (let r = frameTop + 1; r < ruleRow; r++) {
    const inside = rowText(grid, r).slice(frameLeft + 1, frameRight)
    if (CRITTER_BLOCK.test(inside)) hasCritterCells = true
    const ellipsis = inside.indexOf('… (')
    if (ellipsis >= 0) {
      workRow = r
      workText = inside.trim()
      const afterCritter = hasCritterCells ? inside.search(/[^ ▀▄█]/) : inside.search(/\S/)
      workFirstCol = afterCritter >= 0 ? frameLeft + 1 + afterCritter : -1
      verbCol = frameLeft + 1 + Math.max(0, ellipsis - 2)
      verbFg = grid[r]?.[verbCol]?.fg ?? ''
    }
  }

  return {
    frameTop,
    frameLeft,
    frameRight,
    ruleRow,
    ruleLeft,
    bandRows: ruleRow - frameTop,
    hasCritterCells,
    workRow,
    workFirstCol,
    verbCol,
    verbFg,
    workText,
  }
}

function transcriptRowContaining(grid: Grid, afterRow: number, frameLeft: number, frameRight: number, needle: string): number {
  for (let r = afterRow + 1; r < grid.length; r++) {
    const inside = rowText(grid, r).slice(frameLeft + 1, frameRight)
    if (inside.includes(needle)) return r
  }
  return -1
}

function holdingTurn(): ScriptedTurn {
  return {
    kind: 'stream',
    whenModel: 'opus',
    blocks: [
      {
        type: 'thinking',
        deltas: Array.from({ length: 400 }, (_, i) => `step ${i} `),
      },
    ],
    gapMs: 150,
  }
}

async function runDrive(
  drv: AvailableCaptureDriver,
  tag: string,
  scratch: string,
  home: string,
  cwd: string,
  shimDir: string,
  fixtureUrl: string,
  sends: unknown[],
  total: number,
  size: { cols: number; rows: number } = SIZE,
  readyText?: string,
): Promise<{ status: number | null; marks: Record<string, Grid>; final: Grid; stdout: string; stderr: string }> {
  const out = join(scratch, `${tag}.json`)
  const cfgPath = join(scratch, `${tag}.cfg.json`)
  writeFileSync(
    cfgPath,
    JSON.stringify({
      argv: [NODE, DIST, '--chat'],
      cols: size.cols,
      rows: size.rows,
      total,
      out,
      title: tag,
      sends,
      ...(readyText === undefined ? {} : { readyText, readySettleTicks: 1 }),
    }),
  )
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
    MERCURY_CONFIG_DIR: home,
    MERCURY_FULLSCREEN: '1',
    MERCURY_SPLASH: 'off',
    MERCURY_REDUCED_MOTION: '1',
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_OPERATOR: 'sam',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'),
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_UPDATE_NOTICE: '0',
    ANTHROPIC_BASE_URL: fixtureUrl,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    BROWSER: '/usr/bin/true',
  }
  for (const key of ['MERCURY_CRITTER', 'MERCURY_HOME', 'MERCURY_DIST', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NODE_ENV', 'CI']) {
    delete env[key]
  }
  pinRecorderTerminal(env)

  const child = spawn(drv.python, [captureEngineEntry(drv, ROOT), cfgPath], {
    env,
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  const status = await new Promise<number | null>(res => {
    const wall = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(total * 200 + 60_000))
    child.on('exit', code => {
      clearTimeout(wall)
      res(code)
    })
  })
  const marks: Record<string, Grid> = {}
  let final: Grid = []
  if (existsSync(out)) {
    const payload = JSON.parse(readFileSync(out, 'utf8')) as { grid?: Grid; marks?: Mark[] }
    for (const m of payload.marks ?? []) marks[m.label] = m.grid
    final = payload.grid ?? []
  }
  return { status, marks, final, stdout, stderr }
}

const scratch = mkdtempSync(join(tmpdir(), 'critter-off-drive-'))
const cwd = join(scratch, 'project')
const home = join(scratch, 'home')
const shimDir = join(scratch, 'bin')
mkdirSync(cwd, { recursive: true })
mkdirSync(shimDir, { recursive: true })
for (const exe of ['git', 'ssh']) {
  const path = join(shimDir, exe)
  writeFileSync(path, '#!/bin/sh\nexit 128\n')
  chmodSync(path, 0o755)
}
seedFirstRun(home, [cwd])

const fixture = await startFixtureApi([holdingTurn(), holdingTurn()])

try {
  console.log('\n── leg 1: critter on -> /critter off -> click verb')
  const leg1 = await runDrive(
    driver,
    'leg1',
    scratch,
    home,
    cwd,
    shimDir,
    fixture.url,
    [
      { ...GATE, awaitText: 'New Session', data: '\r' },
      { ...GATE, awaitText: 'Type a prompt', data: 'hold this turn for band check' },
      { ...GATE, awaitText: '❯ hold this turn for band check', data: '\r' },
      { ...GATE, awaitText: '… (', awaitSettleTicks: 6, data: '', mark: 'default_midturn' },
      { ...GATE, awaitText: '… (', data: '/critter off' },
      { ...GATE, awaitText: '/critter off', data: '\r' },
      { ...GATE, awaitText: 'kept across relaunches', awaitSettleTicks: 6, data: '', mark: 'off_midturn' },
      { ...GATE, awaitText: '… (', targetText: '… (', targetDx: -2, data: CLICK },
      { atTick: 999, afterPrevTicks: 8, data: '', mark: 'off_after_click' },
    ],
    220,
    SIZE,
    '… (',
  )

  check('leg 1: drive exited 0 and captured all marks', leg1.status === 0 && Boolean(leg1.marks.default_midturn && leg1.marks.off_midturn && leg1.marks.off_after_click), `status=${leg1.status} marks=${Object.keys(leg1.marks).join(',')} ${leg1.stderr.slice(-300)}`)
  if (leg1.marks.default_midturn) saveFrame('critter-on-120x40', leg1.marks.default_midturn)
  if (leg1.marks.off_midturn) saveFrame('critter-off-120x40', leg1.marks.off_midturn)

  const defaultBand = leg1.marks.default_midturn ? inspectWorkingBand(leg1.marks.default_midturn) : null
  const offBand = leg1.marks.off_midturn ? inspectWorkingBand(leg1.marks.off_midturn) : null
  const offClickedBand = leg1.marks.off_after_click ? inspectWorkingBand(leg1.marks.off_after_click) : null

  check('critter on: critter is rendered in the working band during a turn', defaultBand !== null && defaultBand.hasCritterCells && defaultBand.workRow > 0, `band=${JSON.stringify(defaultBand)}`)
  check('critter on: working line starts to the right of the critter', defaultBand !== null && defaultBand.workFirstCol >= defaultBand.ruleLeft + 13, `workFirstCol=${defaultBand?.workFirstCol} ruleLeft=${defaultBand?.ruleLeft}`)

  check('/critter off: critter cells are gone from the working band', offBand !== null && !offBand.hasCritterCells && offBand.workRow > 0, `band=${JSON.stringify(offBand)}`)
  check('/critter off: working line first cell is at the band left edge', offBand !== null && offBand.workFirstCol === offBand.ruleLeft, `workFirstCol=${offBand?.workFirstCol} ruleLeft=${offBand?.ruleLeft}`)
  check('/critter off: working band is shorter (critter rows returned)', defaultBand !== null && offBand !== null && offBand.bandRows < defaultBand.bandRows && offBand.ruleRow < defaultBand.ruleRow, `default=${defaultBand?.bandRows}@y${defaultBand?.ruleRow} off=${offBand?.bandRows}@y${offBand?.ruleRow}`)

  const transcriptOnRow = defaultBand && leg1.marks.default_midturn
    ? transcriptRowContaining(leg1.marks.default_midturn, defaultBand.ruleRow, defaultBand.frameLeft, defaultBand.frameRight, 'hold this turn')
    : -1
  const transcriptOffRow = offBand && leg1.marks.off_midturn
    ? transcriptRowContaining(leg1.marks.off_midturn, offBand.ruleRow, offBand.frameLeft, offBand.frameRight, 'hold this turn')
    : -1
  check('/critter off: transcript moved up into the freed rows', transcriptOnRow > 0 && transcriptOffRow > 0 && transcriptOffRow < transcriptOnRow, `onRow=${transcriptOnRow} offRow=${transcriptOffRow}`)

  check('/critter off: clicking the verb changes the accent colour of the working line', offBand !== null && offClickedBand !== null && offBand.verbFg !== '' && offClickedBand.verbFg !== '' && offClickedBand.verbFg !== offBand.verbFg, `before=${offBand?.verbFg} after=${offClickedBand?.verbFg}`)

  const cfgAfterOff = JSON.parse(readFileSync(join(home, '.mercury.json'), 'utf8')) as Record<string, unknown>
  check('/critter off: choice is saved in scratch home config', cfgAfterOff.showCritter === false, `showCritter=${JSON.stringify(cfgAfterOff.showCritter)}`)
  check('/critter off: clicking verb persisted the next critter in config', typeof cfgAfterOff.defaultCritter === 'string' && cfgAfterOff.defaultCritter !== 'crab', `defaultCritter=${JSON.stringify(cfgAfterOff.defaultCritter)}`)

  if (failures > 0) {
    if (leg1.marks.default_midturn) printFrame('default_midturn', leg1.marks.default_midturn)
    if (leg1.marks.off_midturn) printFrame('off_midturn', leg1.marks.off_midturn)
    if (leg1.final.length > 0 && !leg1.marks.off_midturn) printFrame('leg1_final', leg1.final)
  }

  console.log('\n── leg 2: relaunch with same home -> still off -> /critter on -> click verb ignored -> /critter picker toggles')
  const leg2 = await runDrive(
    driver,
    'leg2',
    scratch,
    home,
    cwd,
    shimDir,
    fixture.url,
    [
      { ...GATE, awaitText: 'New Session', data: '\r' },
      { ...GATE, awaitText: 'Type a prompt', data: 'relaunch check for band' },
      { ...GATE, awaitText: '❯ relaunch check for band', data: '\r' },
      { ...GATE, awaitText: '… (', awaitSettleTicks: 6, data: '', mark: 'relaunch_midturn' },
      { ...GATE, awaitText: '… (', data: '/critter on' },
      { ...GATE, awaitText: '/critter on', data: '\r' },
      { ...GATE, awaitText: 'kept across relaunches', awaitSettleTicks: 6, data: '', mark: 'on_midturn' },
      { ...GATE, awaitText: '… (', targetText: '… (', targetDx: -2, data: CLICK },
      { atTick: 999, afterPrevTicks: 8, data: '', mark: 'on_after_click' },
      { ...GATE, awaitText: '… (', data: '/critter' },
      { ...GATE, awaitText: '/critter', data: '\r' },
      { ...GATE, awaitText: 'show critter', awaitSettleTicks: 4, data: '', mark: 'picker_open' },
      { ...GATE, awaitText: 'show critter', targetText: 'show critter', targetDx: 2, data: CLICK },
      { atTick: 999, afterPrevTicks: 4, data: '\r' },
      { ...GATE, awaitText: 'critter off', awaitSettleTicks: 4, data: '', mark: 'picker_toggled' },
      { atTick: 999, afterPrevTicks: 3, data: '\x1b' },
      { atTick: 999, afterPrevTicks: 6, data: '', mark: 'after_picker_close' },
    ],
    260,
    SIZE,
    '… (',
  )

  check('leg 2: drive exited 0 and captured all marks', leg2.status === 0 && Boolean(leg2.marks.relaunch_midturn && leg2.marks.on_midturn && leg2.marks.on_after_click && leg2.marks.picker_open && leg2.marks.picker_toggled && leg2.marks.after_picker_close), `status=${leg2.status} marks=${Object.keys(leg2.marks).join(',')} ${leg2.stderr.slice(-300)}`)

  const relaunchBand = leg2.marks.relaunch_midturn ? inspectWorkingBand(leg2.marks.relaunch_midturn) : null
  const onBand = leg2.marks.on_midturn ? inspectWorkingBand(leg2.marks.on_midturn) : null
  const onClickedBand = leg2.marks.on_after_click ? inspectWorkingBand(leg2.marks.on_after_click) : null
  const afterPickerBand = leg2.marks.after_picker_close ? inspectWorkingBand(leg2.marks.after_picker_close) : null

  check('relaunch: critter is still off and working line is at band left edge', relaunchBand !== null && !relaunchBand.hasCritterCells && relaunchBand.workFirstCol === relaunchBand.ruleLeft && (offBand === null || relaunchBand.bandRows === offBand.bandRows), `band=${JSON.stringify(relaunchBand)}`)
  check('/critter on: critter is back in the working band', onBand !== null && onBand.hasCritterCells && (defaultBand === null || onBand.bandRows === defaultBand.bandRows) && onBand.workFirstCol >= onBand.ruleLeft + 13, `band=${JSON.stringify(onBand)}`)
  check('/critter on: clicking the verb does not change the accent colour', onBand !== null && onClickedBand !== null && onBand.verbFg !== '' && onClickedBand.verbFg === onBand.verbFg, `before=${onBand?.verbFg} after=${onClickedBand?.verbFg}`)

  const pickerOpenText = leg2.marks.picker_open ? gridLines(leg2.marks.picker_open).join('\n') : ''
  const pickerToggledText = leg2.marks.picker_toggled ? gridLines(leg2.marks.picker_toggled).join('\n') : ''
  check('/critter picker: shows current on state and keeps preview art', /show critter\s+on/.test(pickerOpenText) && CRITTER_BLOCK.test(pickerOpenText), 'picker open frame missing show critter on or preview')
  check('/critter picker: toggling row switches to off, keeps preview art, and collapses working band', /show critter\s+off/.test(pickerToggledText) && CRITTER_BLOCK.test(pickerToggledText) && afterPickerBand !== null && !afterPickerBand.hasCritterCells, `afterPickerBand=${JSON.stringify(afterPickerBand)}`)

  const cfgAfterPicker = JSON.parse(readFileSync(join(home, '.mercury.json'), 'utf8')) as Record<string, unknown>
  check('/critter picker: config records showCritter false after toggle', cfgAfterPicker.showCritter === false, `showCritter=${JSON.stringify(cfgAfterPicker.showCritter)}`)

  console.log('\n── leg 3: compact band (80x24) uses line form when off and dock form when on')
  const leg3 = await runDrive(
    driver,
    'leg3',
    scratch,
    home,
    cwd,
    shimDir,
    fixture.url,
    [
      { ...GATE, awaitText: 'New Session', data: '\r' },
      { ...GATE, awaitText: 'Mercury · ready', awaitSettleTicks: 4, data: '', mark: 'compact_off' },
      { ...GATE, awaitText: 'Type a prompt', data: '/critter on' },
      { ...GATE, awaitText: '/critter on', data: '\r' },
      { ...GATE, awaitText: 'critter on — shown in the working band', awaitSettleTicks: 6, data: '', mark: 'compact_on' },
    ],
    180,
    { cols: 80, rows: 24 },
    'critter on — shown in the working band',
  )

  check('leg 3: compact drive exited 0 and captured marks', leg3.status === 0 && Boolean(leg3.marks.compact_off && leg3.marks.compact_on), `status=${leg3.status} marks=${Object.keys(leg3.marks).join(',')} ${leg3.stderr.slice(-300)}`)
  const compactOffTop = leg3.marks.compact_off ? gridLines(leg3.marks.compact_off).slice(0, 5) : []
  const compactOnTop = leg3.marks.compact_on ? gridLines(leg3.marks.compact_on).slice(0, 5) : []
  const compactOffRule = compactOffTop.findIndex(line => /^─{40,}/.test(line))
  const compactOnRule = compactOnTop.findIndex(line => /^─{40,}/.test(line))
  check('compact band: off uses 2-row line form with no critter art', compactOffRule === 1 && !CRITTER_BLOCK.test(compactOffTop.slice(0, 2).join('')), `ruleRow=${compactOffRule} top=${JSON.stringify(compactOffTop.slice(0, 3))}`)
  check('compact band: /critter on restores dock form with critter art', compactOnRule > compactOffRule && CRITTER_BLOCK.test(compactOnTop.slice(0, compactOnRule).join('')), `ruleRow=${compactOnRule} top=${JSON.stringify(compactOnTop)}`)

  const cfgAfterOn = JSON.parse(readFileSync(join(home, '.mercury.json'), 'utf8')) as Record<string, unknown>
  check('/critter on: config records showCritter true', cfgAfterOn.showCritter === true, `showCritter=${JSON.stringify(cfgAfterOn.showCritter)}`)

  if (failures > 0) {
    if (leg2.marks.relaunch_midturn) printFrame('relaunch_midturn', leg2.marks.relaunch_midturn)
    if (leg2.marks.on_midturn) printFrame('on_midturn', leg2.marks.on_midturn)
    if (leg2.marks.picker_open) printFrame('picker_open', leg2.marks.picker_open)
    if (leg2.marks.picker_toggled) printFrame('picker_toggled', leg2.marks.picker_toggled)
    if (leg3.marks.compact_off) printFrame('compact_off', leg3.marks.compact_off)
    if (leg3.marks.compact_on) printFrame('compact_on', leg3.marks.compact_on)
  }
} finally {
  await fixture.close()
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`\ncritter-off-drive: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
