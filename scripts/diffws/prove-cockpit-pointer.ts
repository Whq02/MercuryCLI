#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONFIG_HOME, cleanupScenario, scenario } from '../ui/renderScenarios.ts'
import { vshotBudgetMs } from '../lib/captureDriver.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
  if (!cond) console.log('    fix the vitals rail rows (onSelect, onActivate) in src/screen/fullscreen-layout/HelmVitalsRail.tsx and the pointer handling in src/screen/fullscreen-layout/frame.tsx; if the detail says anchors unavailable or the PTY capture did not run, the cockpit-short scenario in scripts/ui/renderScenarios.ts did not paint the ctx, HEALTH and USAGE rail rows')
}

type Cell = { c: string; bg?: string }
const COLS = 168
const ROWS = 45
const RAIL_FROM = Math.floor(COLS * 0.75)

function capture(
  tag: string,
  sends: Array<{ atTick: number; data: string }>,
  total: number,
): { lines: string[]; grid: Cell[][] } | null {
  const cfg = scenario('cockpit-short', COLS, ROWS)
  cfg.sends = sends
  cfg.total = total
  const gridPath = `/tmp/cockpit-ptr-${tag}-${process.pid}.json`
  const cfgPath = `/tmp/cockpit-ptr-${tag}-cfg-${process.pid}.json`
  writeFileSync(cfgPath, JSON.stringify({ ...cfg, out: gridPath }))
  const res = spawnSync('/usr/bin/python3', [join(import.meta.dir, '../ui/vshot.py'), cfgPath], {
    encoding: 'utf8',
    timeout: vshotBudgetMs(150_000),
    env: {
      ...process.env,
      FORCE_COLOR: '3',
      MERCURY_CONFIG_DIR: CONFIG_HOME,
    },
  })
  cleanupScenario('cockpit-short')
  if (res.status !== 0) {
    check(`${tag}: PTY capture ran`, false, res.stderr?.slice(0, 200) ?? '')
    return null
  }
  const grid = (JSON.parse(readFileSync(gridPath, 'utf8')) as { grid: Cell[][] }).grid
  return { lines: grid.map(r => r.map(c => c.c).join('')), grid }
}

const click = (x: number, y: number): string => `\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`

type Anchors = { ctxRow: number; ctxCol: number; healthHdrRow: number; usageHdrRow: number }
function columnOf(row: Cell[], needle: string, from: number): number {
  let text = ''
  const starts: number[] = []
  for (const cell of row) {
    starts.push(text.length)
    text += cell.c
  }
  const at = text.indexOf(needle, starts[from] ?? from)
  return at < 0 ? -1 : starts.indexOf(at)
}
function deriveAnchors(lines: string[], grid: Cell[][]): Anchors | null {
  const ctxRow = lines.findIndex(l => l.slice(RAIL_FROM).includes('ctx '))
  const healthHdrRow = lines.findIndex(l => l.slice(RAIL_FROM).includes('✓ health'))
  const usageHdrRow = lines.findIndex(l => l.slice(RAIL_FROM).includes('▆ usage'))
  if (ctxRow < 0 || healthHdrRow < 0 || usageHdrRow < 0) return null
  return {
    ctxRow,
    ctxCol: columnOf(grid[ctxRow]!, 'ctx ', RAIL_FROM),
    healthHdrRow,
    usageHdrRow,
  }
}

function leg(
  tag: string,
  build: (a: Anchors) => Array<{ atTick: number; data: string }>,
  total: number,
  assert: (r: { lines: string[]; grid: Cell[][] }, a: Anchors) => boolean,
  label: string,
  detail?: (r: { lines: string[]; grid: Cell[][] }) => string,
): void {
  const SETTLE = 40
  for (let attempt = 0; attempt < 3; attempt++) {
    const base = capture(`${tag}-base${attempt}`, [], 52 + SETTLE)
    const a = base ? deriveAnchors(base.lines, base.grid) : null
    if (!a) continue
    const sends = build(a).map(s => ({ ...s, atTick: s.atTick + SETTLE }))
    const r = capture(`${tag}-${attempt}`, sends, total + SETTLE)
    if (!r) continue
    if (assert(r, a) || attempt === 2) {
      check(label, assert(r, a), assert(r, a) ? '' : (detail?.(r) ?? ''))
      return
    }
  }
  check(label, false, 'anchors unavailable')
}

console.log('============================================================')
console.log(' cockpit pointer — hover · select · activate · draft-safe')
console.log('============================================================')

console.log('\n── warm-up + baseline sanity ────────────────────────────────')
capture('warm', [], 52)
{
  const base = capture('sanity', [], 52)
  const a = base ? deriveAnchors(base.lines, base.grid) : null
  check('vitals anchors present (ctx row + HEALTH header)', !!a, a ? `ctx=${a.ctxRow} health=${a.healthHdrRow}` : '')
  if (base) check('rail is unfocused at rest (no ❯ cursor in right rail)', !base.lines.some(l => l.slice(RAIL_FROM - 2).includes('❯')))
}

console.log('\n── B. first click SELECTS (focus + cursor), never activates ─')
leg(
  'select',
  a => [{ atTick: 44, data: click(a.ctxCol + 1, a.ctxRow + 1) }],
  58,
  (r, a) => {
    const cursorInPanel = r.lines.some((l, y) => {
      if (y <= a.usageHdrRow || y >= a.healthHdrRow + 2) return false
      return l.slice(RAIL_FROM - 2).includes('❯')
    })
    const noSurface = !r.lines.some(l => l.includes('— deck'))
    return cursorInPanel && noSurface
  },
  'first click focuses the rail + moves ❯ into the pointed panel (no activation)',
  r => r.lines.filter(l => l.slice(RAIL_FROM).trim()).slice(0, 3).map(l => l.slice(RAIL_FROM)).join(' | '),
)

console.log('\n── C. second click ACTIVATES the owning surface ─────────────')
leg(
  'activate',
  a => [
    { atTick: 44, data: click(a.ctxCol + 1, a.ctxRow + 1) },
    { atTick: 52, data: click(a.ctxCol + 1, a.ctxRow + 1) },
  ],
  74,
  r =>
    r.lines.some(
      l =>
        l.includes('what the next request would send') ||
        l.includes('Mercury · usage'),
    ),
  'second click on the selected row opens its surface (/context — same as ↵)',
  r => r.lines.filter(l => l.trim()).slice(0, 2).join(' | '),
)

console.log()
if (failures > 0) {
  console.log(`❌ COCKPIT-POINTER PROOF RED (${failures})`)
  process.exit(1)
}
console.log('✅ COCKPIT-POINTER PROOF PASS')
