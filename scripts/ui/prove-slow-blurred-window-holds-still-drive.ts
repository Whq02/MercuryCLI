#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'

const driver = posixCaptureDriverOrSkip('blurred-window-holds-still-drive')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distArg = process.argv.indexOf('--dist')
const DIST = distArg < 0 ? join(ROOT, 'dist', 'mercury.mjs') : resolve(process.argv[distArg + 1]!)
const VENDORED_NODE = join(dirname(DIST), 'vendor', 'node', 'bin', 'node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : (Bun.which('node') ?? 'node')
const HINT = 'what to change: idleMotionLevel in src/screen/cockpit/motionGovernor.ts must answer off while the terminal reports blurred, so no idle motion paints in a window nobody is looking at; a state change must still paint'

const ENTER = '\r'
const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'
const RIGHT = '\x1b[C'
const BELL = '\x07'
const TICK_S = 0.2
const SETTLE_TICKS = 10
const SAY_ONE = 'the first line of the drive'
const REPLY_ONE = 'FIRST REPLY OF THE DRIVE'
const SAY_TWO = 'the second line of the drive'
const REPLY_TWO_TAIL = 'PAINTED WHILE BLURRED'

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

let checks = 0
let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail.slice(0, 600)} · ${HINT}`}`)
}

type Cell = { c?: string }
type Mark = { label: string; atTick: number; grid: Cell[][] }
const gridText = (grid: Cell[][]): string => grid.map(row => row.map(cell => cell.c || ' ').join('').trimEnd()).join('\n')

function teeChunks(path: string): Array<{ tick: number; bytes: number; text: string }> {
  if (!existsSync(path)) return []
  const buf = readFileSync(path)
  const chunks: Array<{ tick: number; bytes: number; text: string }> = []
  for (let at = 0; at + 8 <= buf.length; ) {
    const tick = buf.readUInt32BE(at)
    const length = buf.readUInt32BE(at + 4)
    chunks.push({ tick, bytes: length, text: buf.subarray(at + 8, at + 8 + length).toString('utf8') })
    at += 8 + length
  }
  return chunks
}

const scratch = mkdtempSync(join(tmpdir(), 'blurred-window-holds-still-'))
const home = join(scratch, 'home')
const cwd = join(scratch, 'project')
mkdirSync(cwd, { recursive: true })
mkdirSync(join(home, 'daemon'), { recursive: true })
seedFirstRun(home, [cwd])

const api = await startFixtureApi([
  { kind: 'text', text: REPLY_ONE, whenSaid: SAY_ONE },
  { kind: 'paced', deltas: ['a reply ', 'that streams ', 'while the window ', 'is in the background ', 'and ends ', REPLY_TWO_TAIL], gapMs: 400, whenSaid: SAY_TWO },
])

const out = join(scratch, 'grid.json')
const cfgPath = join(scratch, 'vshot.json')
const tee = join(scratch, 'tee.bin')
const total = 400
writeFileSync(
  cfgPath,
  JSON.stringify({
    argv: [NODE, DIST, '--chat'],
    cols: 120,
    rows: 40,
    total,
    out,
    sends: [
      { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 5, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
      { requireAwait: true, awaitText: 'Type a prompt', awaitSettleTicks: 3, data: SAY_ONE + ENTER },
      { requireAwait: true, awaitText: REPLY_ONE, awaitSettleTicks: 10, mark: 'replied', data: FOCUS_OUT },
      { afterPrevTicks: 50, mark: 'blurred-end', data: FOCUS_IN },
      { afterPrevTicks: 25, mark: 'focused-end', data: FOCUS_OUT },
      { afterPrevTicks: 25, mark: 'blurred-again-end', data: RIGHT },
      { afterPrevTicks: 30, mark: 'key-end', data: SAY_TWO + ENTER + FOCUS_OUT },
      { requireAwait: true, awaitText: REPLY_TWO_TAIL, awaitSettleTicks: 2, mark: 'reply-while-blurred', data: '' },
      { afterPrevTicks: 50, mark: 'after-reply', data: FOCUS_IN },
    ],
  }),
)

const env: NodeJS.ProcessEnv = {
  ...process.env,
  MERCURY_CONFIG_DIR: home,
  MERCURY_DAEMON_DIR: join(home, 'daemon'),
  MERCURY_HEALTH_STATE_DIR: join(home, 'health-state'),
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  MERCURY_UPDATE_NOTICE: '0',
  MERCURY_SPLASH: 'off',
  MERCURY_LIVE_GLYPHS: '1',
  ANTHROPIC_BASE_URL: api.url,
  ANTHROPIC_API_KEY: FIXTURE_API_KEY,
  BROWSER: '/usr/bin/true',
  VSHOT_TEE: tee,
}
for (const key of ['MERCURY_REDUCED_MOTION', 'MERCURY_HOME', 'MERCURY_DIST', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'NODE_ENV', 'CI']) delete env[key]
pinRecorderTerminal(env)

let stderr = ''
const status = await new Promise<number | null>(done => {
  const child = spawn(driver.python, [captureEngineEntry(driver, ROOT), cfgPath], { env, cwd, stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr.on('data', chunk => (stderr += String(chunk)))
  const wall = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(total * TICK_S * 1000 + 60_000))
  child.on('exit', code => {
    clearTimeout(wall)
    done(code)
  })
})
await api.close()

check('the capture driver ran the whole drive and wrote its grid', status === 0 && existsSync(out), `status ${status} · ${stderr.slice(-400)}`)
const payload = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Mark[] }) : {}
const marks = new Map((payload.marks ?? []).map(mark => [mark.label, mark]))
const chunks = teeChunks(tee)
const painted = (from: number, to: number): { bytes: number; writes: number; bells: number; seen: string[] } => {
  const inside = chunks.filter(chunk => chunk.tick > from && chunk.tick < to)
  const paints = inside.filter(chunk => chunk.text !== BELL)
  return {
    bytes: paints.reduce((sum, chunk) => sum + chunk.bytes, 0),
    writes: paints.length,
    bells: inside.length - paints.length,
    seen: paints.slice(0, 3).map(chunk => JSON.stringify(chunk.text).slice(0, 160)),
  }
}
const at = (label: string): number | null => marks.get(label)?.atTick ?? null

const replied = at('replied')
const blurredEnd = at('blurred-end')
const focusedEnd = at('focused-end')
const blurredAgainEnd = at('blurred-again-end')
const keyEnd = at('key-end')
const freshMark = marks.get('reply-while-blurred')
const afterReply = at('after-reply')
check('the drive reached every mark', [replied, blurredEnd, focusedEnd, blurredAgainEnd, keyEnd, afterReply].every(tick => tick !== null) && freshMark !== undefined, [...marks.keys()].join(', '))

if (replied !== null && blurredEnd !== null && focusedEnd !== null && blurredAgainEnd !== null && keyEnd !== null) {
  const unknown = painted(replied - 25, replied)
  check('before any focus report, the idle window keeps its motion (the ready mark breathes)', unknown.writes > 0, JSON.stringify(unknown))
  const still = painted(replied + SETTLE_TICKS, blurredEnd)
  check(`blurred and idle for ${((blurredEnd - replied - SETTLE_TICKS) * TICK_S).toFixed(0)} s, the window paints nothing`, still.writes === 0, JSON.stringify(still))
  const back = painted(blurredEnd, focusedEnd)
  check('a focus report brings the motion back at once', back.writes > 0, JSON.stringify(back))
  const stillAgain = painted(focusedEnd + SETTLE_TICKS, blurredAgainEnd)
  check('blurred again, the window is still again', stillAgain.writes === 0, JSON.stringify(stillAgain))
  const keyed = painted(blurredAgainEnd + SETTLE_TICKS, keyEnd)
  check('a real key in the blurred window brings the motion back', keyed.writes > 0, JSON.stringify(keyed))
}
if (freshMark !== undefined) {
  check('a reply that streams while the window is blurred is painted whole', gridText(freshMark.grid).includes(REPLY_TWO_TAIL), gridText(freshMark.grid).slice(-600))
}
if (freshMark !== undefined && afterReply !== null) {
  const settled = painted(freshMark.atTick + SETTLE_TICKS, afterReply)
  check('once that reply has ended, the blurred window is still again', settled.writes === 0, JSON.stringify(settled))
}

rmSync(scratch, { recursive: true, force: true })
console.log(failures === 0 ? `PASS prove-slow-blurred-window-holds-still-drive: ${checks} checks` : `prove-slow-blurred-window-holds-still-drive: ${failures} FAILURE(S) of ${checks}`)
process.exit(failures === 0 ? 0 : 1)
