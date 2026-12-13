#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { servedAppIn, underFamilyDoorLock, writeDoorRecord } from '../../src/daemon/phone-door/record.ts'
import { FAINT, SECOND, TEAL } from '../../src/screen/theme/mercuryPalette.ts'
import { freePort, writePhoneApp } from '../lib/doorPhone.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { posixCaptureDriverOrSkip, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'

const driver = posixCaptureDriverOrSkip('rail-click-after-resize')

const ROOT = join(import.meta.dir, '../..')
const SCRATCH = join(tmpdir(), `mercury-rail-click-${process.pid}`)

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) {
    failures++
    console.log(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

type Grid = Array<Array<{ c: string; fg: string }>>
type Mark = { label: string; atTick: number; grid: Grid }
const rowText = (grid: Grid, r: number): string => (grid[r] ?? []).map(c => c.c).join('')

function rowWith(grid: Grid, needle: string): string | null {
  for (let r = 0; r < grid.length; r++) {
    const text = rowText(grid, r)
    if (text.includes(needle)) return text
  }
  return null
}

function caretOn(grid: Grid, needle: string): boolean {
  const text = rowWith(grid, needle)
  return text !== null && text.startsWith('❯')
}

type Shape = {
  tag: string
  cols: number
  rows: number
  shrink: { cols: number; rows: number }
  grow: { cols: number; rows: number }
  storm: Array<{ cols: number; rows: number }>
  env: Record<string, string>
}
const SHAPES: Shape[] = [
  {
    tag: 'deployed-default',
    cols: 120, rows: 40,
    shrink: { cols: 120, rows: 32 },
    grow: { cols: 120, rows: 48 },
    storm: [
      { cols: 120, rows: 44 }, { cols: 110, rows: 36 },
      { cols: 124, rows: 42 }, { cols: 116, rows: 38 },
    ],
    env: {},
  },
  {
    tag: 'apple-terminal',
    cols: 128, rows: 36,
    shrink: { cols: 128, rows: 30 },
    grow: { cols: 128, rows: 44 },
    storm: [
      { cols: 128, rows: 40 }, { cols: 118, rows: 32 },
      { cols: 132, rows: 38 }, { cols: 122, rows: 33 },
    ],
    env: { TERM_PROGRAM: 'Apple_Terminal', TERM: 'xterm-256color', TERM_PROGRAM_VERSION: '455' },
  },
]

const CLICK = '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'
const SHRINK_AT = 70
const GROW_AT = 110
const tk = (authored: number): number => Math.round(authored * vshotBudgetScale())
const STORM_AT = 140
const RAIL_CLICK_HINT = 'fix the click-to-select path of the lanes rail rows: onSelect of InteractiveRow in WorkbenchCardRow and the lane row in src/screen/fullscreen-layout/HelmLanesRail.tsx must move the helm cursor (setHelmCursor or setHelmCursorBySig) after a terminal resize; the captured marks are in the artifacts folder named on the last line'

mkdirSync(SCRATCH, { recursive: true })

for (const shape of SHAPES) {
  console.log(`\n── shape: ${shape.tag} (${shape.cols}x${shape.rows})`)
  const home = join(SCRATCH, `home-${shape.tag}`)
  mkdirSync(home, { recursive: true })
  seedFirstRun(home, [ROOT])

  const out = join(SCRATCH, `${shape.tag}.json`)
  const cfg = {
    argv: ['node', join(ROOT, 'dist/mercury.mjs')],
    cols: shape.cols, rows: shape.rows, total: 250, readyText: '❯ ◆ relay probe',
    out,
    resizes: [
      { atTick: SHRINK_AT, ...shape.shrink },
      { atTick: GROW_AT, ...shape.grow },
      ...shape.storm.map((s, i) => ({ atTick: STORM_AT + i, ...s })),
    ],
    sends: [
      { atTick: 999, awaitText: 'New Session', minTick: 8, awaitSettleTicks: 4, awaitStableTicks: 3, data: '\r', mark: 'face' },
      { atTick: 999, requireAwait: true, awaitText: 'shortcuts', minTick: 4, awaitSettleTicks: 8, data: '\x1b[I', mark: 'chat' },
      { atTick: 999, requireAwait: true, awaitText: 'no prompts yet', minTick: 2, awaitSettleTicks: 3, data: '/goal relay probe\r', mark: 'mission' },
      { atTick: 999, requireAwait: true, awaitText: 'no prompts yet', minTick: 2, awaitSettleTicks: 3, data: '\t', mark: 'focus' },
      { atTick: 999, requireAwait: true, awaitText: '❯ no prompts yet', minTick: 2, awaitSettleTicks: 3, targetText: '◆ relay probe', targetDx: 2, data: CLICK, mark: 'warmup' },
      { atTick: 999, requireAwait: true, awaitText: '❯ ◆ relay probe', minTick: 2, awaitSettleTicks: 3, targetText: 'no prompts yet', data: CLICK, mark: 'click1' },
      { atTick: 999, requireAwait: true, awaitText: '❯ no prompts yet', minTick: 1, awaitSettleTicks: 2, data: '', mark: 'after1' },
      { atTick: 999, requireAwait: true, awaitText: '◆ relay probe', minTick: SHRINK_AT + 3, awaitSettleTicks: 3, targetText: '◆ relay probe', targetDx: 2, data: CLICK, mark: 'click2' },
      { atTick: 999, requireAwait: true, awaitText: '❯ ◆ relay probe', minTick: 1, awaitSettleTicks: 2, data: '', mark: 'after2' },
      { atTick: 999, requireAwait: true, awaitText: 'no prompts yet', minTick: GROW_AT + 3, awaitSettleTicks: 3, targetText: 'no prompts yet', data: CLICK, mark: 'click3' },
      { atTick: 999, requireAwait: true, awaitText: '❯ no prompts yet', minTick: 1, awaitSettleTicks: 2, data: '', mark: 'after3' },
      { atTick: 999, requireAwait: true, awaitText: '◆ relay probe', minTick: STORM_AT + 6, awaitSettleTicks: 3, targetText: '◆ relay probe', targetDx: 2, data: CLICK, mark: 'click4' },
      { atTick: 999, requireAwait: true, awaitText: '❯ ◆ relay probe', minTick: 1, awaitSettleTicks: 2, data: '', mark: 'after4' },
    ],
  }
  const cfgPath = join(SCRATCH, `${shape.tag}.cfg.json`)
  writeFileSync(cfgPath, JSON.stringify(cfg))
  const res = spawnSync(driver.python, [join(ROOT, 'scripts/ui/vshot.py'), cfgPath], {
    encoding: 'utf-8', timeout: vshotBudgetMs(420000), cwd: ROOT,
    env: { ...process.env, MERCURY_FULLSCREEN: '1', MERCURY_CONFIG_DIR: home, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ...shape.env },
  })
  check(`${shape.tag}: drive exits 0`, res.status === 0, `status ${res.status}: ${(res.stdout ?? '').slice(-500)} — the vshot drive failed: read its output above and rerun scripts/ui/vshot.py with the config in the artifacts folder named on the last line`)
  const undelivered = /UNDELIVERED-SENDS/.test(res.stdout ?? '')
  check(`${shape.tag}: every send became due (clicks resolved on the live grid)`, !undelivered,
    `${(res.stdout ?? '').split('\n').filter(l => l.includes('UNDELIVERED')).join(' ')} — a scripted send never found its awaitText or click target on the live grid; the screen text in the sends list of this file no longer matches what src/screen/fullscreen-layout/HelmLanesRail.tsx draws`)
  if (res.status !== 0 || undelivered) continue

  const payload = JSON.parse(readFileSync(out, 'utf-8')) as { marks: Mark[] }
  const mark = (label: string): Mark | undefined => payload.marks.find(m => m.label === label)
  const after1 = mark('after1')
  const after2 = mark('after2')
  const after3 = mark('after3')
  const after4 = mark('after4')
  const click2 = mark('click2')
  const warmup = mark('warmup')
  const click1 = mark('click1')

  check(`${shape.tag}: the warm-up press moves the caret from the workbench card, where the rail rested, to the mission row`,
    warmup !== undefined && caretOn(warmup.grid, 'no prompts yet') && click1 !== undefined && caretOn(click1.grid, '◆ relay probe') && !caretOn(click1.grid, 'no prompts yet'),
    `before ${warmup ? JSON.stringify(rowWith(warmup.grid, 'no prompts yet')) : 'no warmup mark'} after ${click1 ? JSON.stringify(rowWith(click1.grid, '◆ relay probe')) : 'no click1 mark'} — ${RAIL_CLICK_HINT}`)
  check(`${shape.tag}: phase 1 closed before the shrink`, (after1?.atTick ?? 999) < tk(SHRINK_AT), `after1 @${after1?.atTick} — phase 1 ran too late: the drive is starved or an earlier send stalled, check the awaitText of the sends list in this file`)
  check(`${shape.tag}: phase 2 fired after the shrink and closed before the grow`,
    (click2?.atTick ?? 0) > tk(SHRINK_AT) && (after2?.atTick ?? 999) < tk(GROW_AT),
    `click2 @${click2?.atTick} after2 @${after2?.atTick} — the click did not land between the shrink and the grow: the drive is starved or a send stalled, check the awaitText and minTick of click2 and after2 in the sends list of this file`)

  check(`${shape.tag}: pre-resize click claims the workbench card`,
    after1 !== undefined && caretOn(after1.grid, 'no prompts yet'),
    `${after1 ? JSON.stringify(rowWith(after1.grid, 'no prompts yet')) : 'no after1 mark'} — ${RAIL_CLICK_HINT}`)

  check(`${shape.tag}: post-shrink click claims the mission row`,
    after2 !== undefined && caretOn(after2.grid, '◆ relay probe'),
    `${after2 ? JSON.stringify(rowWith(after2.grid, '◆ relay probe')) : 'no after2 mark'} — ${RAIL_CLICK_HINT}`)
  check(`${shape.tag}: post-shrink the workbench card released the caret`,
    after2 !== undefined && !caretOn(after2.grid, 'no prompts yet'),
    `${after2 ? JSON.stringify(rowWith(after2.grid, 'no prompts yet')) : 'no after2 mark'} — ${RAIL_CLICK_HINT}`)

  check(`${shape.tag}: post-grow click claims the workbench card again`,
    after3 !== undefined && caretOn(after3.grid, 'no prompts yet'),
    `${after3 ? JSON.stringify(rowWith(after3.grid, 'no prompts yet')) : 'no after3 mark'} — ${RAIL_CLICK_HINT}`)
  check(`${shape.tag}: post-grow the mission row released the caret`,
    after3 !== undefined && !caretOn(after3.grid, '◆ relay probe'),
    `${after3 ? JSON.stringify(rowWith(after3.grid, '◆ relay probe')) : 'no after3 mark'} — ${RAIL_CLICK_HINT}`)

  check(`${shape.tag}: post-storm click claims the mission row`,
    after4 !== undefined && caretOn(after4.grid, '◆ relay probe'),
    `${after4 ? JSON.stringify(rowWith(after4.grid, '◆ relay probe')) : 'no after4 mark'} — ${RAIL_CLICK_HINT}`)
  check(`${shape.tag}: post-storm the workbench card released the caret`,
    after4 !== undefined && !caretOn(after4.grid, 'no prompts yet'),
    `${after4 ? JSON.stringify(rowWith(after4.grid, 'no prompts yet')) : 'no after4 mark'} — ${RAIL_CLICK_HINT}`)

}

for (const ready of [true, false]) {
  const tag = ready ? 'phone-ready' : 'phone-stopped'
  const home = join(SCRATCH, tag)
  seedFirstRun(home, [ROOT])
  const folder = join(home, 'phone-door')
  const app = servedAppIn(folder)
  const port = await freePort()
  const target = `http://127.0.0.1:${port}`
  const tailscale = standInTailscale(home)
  const address = tailscale.address
  mkdirSync(app, { recursive: true })
  mkdirSync(join(folder, 'away'), { recursive: true })
  writePhoneApp(app, 'Phone')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port } }))
  await underFamilyDoorLock(folder, held => writeDoorRecord(held, { on: true, agreedAt: new Date().toISOString(), port }))
  writeFileSync(join(folder, 'away', 'serve.json'), JSON.stringify({ address, target }))
  writeFileSync(tailscale.proxy, JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${new URL(address).host}:443`]: { Handlers: { '/': { Proxy: target } } } } }))
  if (!ready) tailscale.become('stopped')
  const out = join(SCRATCH, `${tag}.json`)
  const cfg = join(SCRATCH, `${tag}.cfg.json`)
  const line = ready ? '  tailscale' : '  tailscale · /phone'
  writeFileSync(cfg, JSON.stringify({
    argv: ['node', join(ROOT, 'dist/mercury.mjs')], cols: 100, rows: 48, total: 150, out,
    sends: [
      { requireAwait: true, awaitText: 'New Session', data: '\r' },
      { requireAwait: true, awaitText: 'no prompts yet', data: '', mark: 'chat' },
      { requireAwait: true, awaitText: ready ? `${line}  ` : line, targetText: '  remote', targetDx: 4, data: CLICK, mark: 'on' },
      { requireAwait: true, awaitText: '  remote', data: '/phone off\r', mark: 'inert' },
      { requireAwait: true, awaitText: 'door is closed.', data: '/exit\r', mark: 'off' },
    ],
  }))
  const result = spawnSync(driver.python, [join(ROOT, 'scripts/ui/vshot.py'), cfg], {
    encoding: 'utf8', timeout: vshotBudgetMs(90_000), cwd: ROOT,
    env: { ...process.env, ...tailscale.env, HOME: home, MERCURY_CONFIG_DIR: home, MERCURY_FULLSCREEN: '1', MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/false', ANTHROPIC_API_KEY: FIXTURE_API_KEY, TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '3', NO_COLOR: undefined },
  })
  const marks = result.status === 0 ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Mark[] }).marks ?? [] : []
  const shown = (label: string) => marks.find(m => m.label === label)
  const rail = (mark?: Mark) => (mark?.grid ?? []).map(row => row.slice(0, 20).map(cell => cell.c).join('').trimEnd())
  const on = shown('on')
  const rows = rail(on)
  const i = rows.indexOf('phone')
  const ink = (y: number) => `#${on?.grid[y]?.[2]?.fg}`.toUpperCase()
  check(`${tag}: at 20 cells the whole section fits just before usage in its three inks`, i > 0 && rows[i + 1] === line && ink(i + 1) === (ready ? TEAL : SECOND) && rows[i + 2] === '  remote' && ink(i + 2) === FAINT && rows[i + 4] === 'usage', `${out} · ${rows.slice(0, 18).join(' | ')}`)
  if (ready) check('a remembered door is green on the first look, not after the ten-second refresh', on !== undefined && on.atTick - (shown('chat')?.atTick ?? 0) < 40, `${out} · ${on?.atTick}`)
  check(`${tag}: clicking remote takes no key`, rail(shown('inert'))[i + 2] === '  remote' && !caretOn(shown('inert')?.grid ?? [], 'remote'), out)
  const off = rail(shown('off'))
  check(`${tag}: off removes the heading, lines and space`, i > 0 && off[i] === 'usage' && off.slice(i, i + 4).every(row => !/phone|remote|tailscale/.test(row)), out)
}

if (failures > 0) {
  console.log(`\nrail click after resize: RED (${failures}/${checks}) — artifacts at ${SCRATCH}`)
  process.exit(1)
}
rmSync(SCRATCH, { recursive: true, force: true })
console.log(`\nrail click after resize: green (${checks} checks)`)
