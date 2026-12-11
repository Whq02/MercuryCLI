#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { recordPty } from '../lib/ptyRecorder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { skipProof } from '../lib/captureDriver.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

const COLS = 100
const ROWS = 30
const PRE_ROWS = 6

type Pos = { row: number; col: number }
type Scenario = 'direct' | 'held' | 'held-card'

const START: Pos = { row: PRE_ROWS + 1, col: 1 }

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  [PASS] ${label}`)
  else {
    failures++
    console.log(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''} — change how the alternate screen is entered and left in src/screen/renderer/elements/AlternateScreen.tsx, src/screen/renderer/launcherAltHold.ts and src/screen/renderer/screenInstance.tsx so the label holds`)
  }
}
function show(bytes: string): string {
  return bytes.replace(/\x1b/g, 'ESC').replace(/\r/g, '\\r').replace(/\n/g, '\\n')
}

const TOKEN = /\x1b\[([?<>=]?)([0-9;:]*)([ -\/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_^][^\x1b]*\x1b\\|\x1b[ -\/]*[0-~]|[\s\S]/g

function replay(bytes: string): Pos {
  let main: Pos = { row: 1, col: 1 }
  let alt: Pos = { row: 1, col: 1 }
  let saved: Pos = { ...main }
  let decSaved: Pos = { ...main }
  let inAlt = false
  const go = (row: number, col: number): void => {
    const p = { row: Math.min(ROWS, Math.max(1, row)), col: Math.min(COLS, Math.max(1, col)) }
    if (inAlt) alt = p
    else main = p
  }
  for (const m of bytes.matchAll(TOKEN)) {
    const t = m[0]
    const p = inAlt ? alt : main
    if (m[4] !== undefined) {
      const nums = m[2]!.split(';').map(s => (s === '' ? 0 : Number(s)))
      const n = nums[0] || 1
      if (m[1] === '?' && (m[4] === 'h' || m[4] === 'l') && nums.includes(1049)) {
        if (m[4] === 'h') {
          if (!inAlt) saved = { ...main }
          inAlt = true
          alt = { row: 1, col: 1 }
        } else if (inAlt) {
          inAlt = false
          main = { ...saved }
        }
      } else if (m[1] === '') {
        if (m[4] === 'H' || m[4] === 'f') go(nums[0] || 1, nums[1] || 1)
        else if (m[4] === 'r') go(1, 1)
        else if (m[4] === 'A') go(p.row - n, p.col)
        else if (m[4] === 'B') go(p.row + n, p.col)
        else if (m[4] === 'C') go(p.row, p.col + n)
        else if (m[4] === 'D') go(p.row, p.col - n)
        else if (m[4] === 'E') go(p.row + n, 1)
        else if (m[4] === 'F') go(p.row - n, 1)
        else if (m[4] === 'G') go(p.row, n)
        else if (m[4] === 'd') go(n, p.col)
      }
    } else if (t === '\x1b7') decSaved = { ...p }
    else if (t === '\x1b8') go(decSaved.row, decSaved.col)
    else if (t === '\r') go(p.row, 1)
    else if (t === '\n') go(p.row + 1, p.col)
    else if (t.length === 1 && t.charCodeAt(0) >= 0x20 && t.charCodeAt(0) !== 0x7f) go(p.row, p.col + 1)
  }
  return main
}

type Journey = { bytes: string; launcher: number; entered: number; paneOpen: number; code: number | string }

async function journey(scenario: Scenario): Promise<Journey> {
  const root = mkdtempSync(join(tmpdir(), `alt-entry-${scenario}-`))
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(cwd, { recursive: true })
  seedFirstRun(home, [cwd])
  if (scenario === 'held-card') writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { mode: 'frobnicate' } }))
  const hold = scenario !== 'direct'
  const launcher = `printf '\\r\\n%.0s' ${Array.from({ length: PRE_ROWS }, (_, i) => i + 1).join(' ')}; ${hold ? "printf '\\033[?1049h\\033[2J\\033[H'; " : ''}exec "$@"`
  const pty = recordPty({
    argv: ['/bin/sh', '-c', launcher, 'launcher', nodeBinPath(), builtDist()],
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TERM: 'xterm-256color',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(root, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_BOOT_PREFLIGHT: '0',
      MERCURY_SPLASH: 'off',
      NODE_DISABLE_COMPILE_CACHE: '1',
      ANTHROPIC_API_KEY: 'fixture-key-000',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
      ...(hold ? { MERCURY_ALT_HELD: '1' } : {}),
    },
    cols: COLS,
    rows: ROWS,
    path: join(root, 'pty.bin'),
  })
  const bytes = (): string => Buffer.concat(pty.records.filter(record => record.direction === 'output').map(record => record.bytes)).toString('utf8')
  const shownSince = (at: number): string => bytes().slice(at).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
  const until = async (ready: () => boolean, ms = 30_000): Promise<boolean> => {
    for (const deadline = Date.now() + ms; !ready() && Date.now() < deadline; ) await new Promise(resume => setTimeout(resume, 50))
    return ready()
  }
  const settle = (ms: number): Promise<void> => new Promise(resume => setTimeout(resume, ms))
  try {
    if (scenario === 'held-card') {
      await until(() => shownSince(0).includes('Continue without these settings'))
      await settle(300)
      pty.send('\r')
    }
    await until(() => /↑↓/.test(shownSince(0)))
    await settle(300)
    pty.send('\r')
    await until(() => shownSince(0).includes('ready ·'))
    await settle(500)
    pty.send('/extensions')
    await settle(800)
    const entered = bytes().length
    pty.send('\r')
    await until(() => /\x1b\[r/.test(bytes().slice(entered)), 10_000)
    await settle(1500)
    const paneOpen = bytes().length
    pty.send('\x1b')
    await settle(800)
    pty.send('/exit')
    await settle(300)
    pty.send('\r')
    const code = await Promise.race([pty.exited, settle(20_000).then(() => 'still running')])
    const written = bytes()
    return { bytes: written, launcher: hold ? written.indexOf('\x1b[2J\x1b[H') + '\x1b[2J\x1b[H'.length : written.indexOf('\x1b'), entered, paneOpen, code }
  } finally {
    await pty.close()
    reapDaemonFoldersSync([root])
    removeScratch(root)
  }
}

const at = (p: Pos): string => `row ${p.row}, col ${p.col}`
const titles: Record<Scenario, string> = {
  direct: 'the cockpit opens the alternate screen without a launcher hold, and the extensions pane opens inside it',
  held: 'the cockpit takes over the launcher-held alternate screen, and the extensions pane opens inside it',
  'held-card': 'a card closes the launcher-held alternate screen and the cockpit opens its own',
}
const orders: Record<Scenario, [string, string]> = {
  direct: ['hl', 'entered once and left at exit'],
  held: ['l', 'left once, at exit'],
  'held-card': ['lhl', 'left by the card, entered by the cockpit, left at exit'],
}

console.log('prove-slow-alt-entry-restore-point')
if (process.platform === 'win32') {
  skipProof('alt-entry-restore-point', 'this proof drives the built product in a POSIX pseudo-terminal; the Windows console host is not reached from here')
}
const scenarios: Scenario[] = ['direct', 'held', 'held-card']
const runs = await Promise.all(scenarios.map(journey))
for (const [index, scenario] of scenarios.entries()) {
  const j = runs[index]!
  console.log(`\n${titles[scenario]}`)
  check(`${scenario}: the journey ran to its exit`, j.code === 0, `exit ${j.code}`)
  const product = j.bytes.slice(j.launcher)
  const order = [...product.matchAll(/\x1b\[\?1049([hl])/g)].map(m => m[1]).join('').replace(/(.)\1+/g, '$1')
  check(`${scenario}: the alternate screen is ${orders[scenario][1]}`, order === orders[scenario][0], `leave/enter order was ${order}`)
  if (scenario !== 'held-card') {
    const resets = [...j.bytes.slice(j.entered, j.paneOpen).matchAll(/\x1b\[r/g)].length
    check(`${scenario}: the pane /extensions opens inside the alternate screen still resets the scroll margins there`, resets >= 1, `${resets} margin resets between the command and the open pane`)
  }
  if (scenario === 'direct') {
    const firstEntry = j.bytes.indexOf('\x1b[?1049h')
    const before = replay(j.bytes.slice(0, firstEntry))
    check(`${scenario}: nothing written to the main screen before the cockpit enters the alternate screen moves the cursor`, firstEntry > 0 && before.row === START.row && before.col === START.col, `the cursor stood at ${at(before)} when the alternate screen was entered, after ${show(j.bytes.slice(0, firstEntry)).slice(-300)}`)
  }
  const lastExit = j.bytes.lastIndexOf('\x1b[?1049l')
  const end = replay(j.bytes.slice(0, lastExit + '\x1b[?1049l'.length))
  check(`${scenario}: a VT host restores the cursor to the launcher's save point when the alternate screen is left`, lastExit > 0 && end.row === START.row && end.col === START.col, `the cursor came back to ${at(end)}; the launcher saved ${at(START)}`)
}

if (failures > 0) {
  console.log(`\n❌ ${failures} ALT-ENTRY RESTORE-POINT PROOF(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ ALL ALT-ENTRY RESTORE-POINT PROOFS PASS')
