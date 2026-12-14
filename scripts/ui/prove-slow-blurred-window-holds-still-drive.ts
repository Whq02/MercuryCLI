#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { pinRecorderTerminal } from '../lib/proofHome.ts'

const driver = posixCaptureDriverOrSkip('blurred-window-holds-still-drive')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const distArg = process.argv.indexOf('--dist')
const DIST = distArg < 0 ? join(ROOT, 'dist', 'mercury.mjs') : resolve(process.argv[distArg + 1]!)
const VENDORED_NODE = join(dirname(DIST), 'vendor', 'node', 'bin', 'node')
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : (Bun.which('node') ?? 'node')
const HINT = 'what to change: idleMotionLevel in src/screen/cockpit/motionGovernor.ts must answer off while the terminal reports blurred, so no idle motion paints in a window nobody is looking at; a state change must still paint, and the reduced readout reads governedMotionLevel'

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
const FRAME_COST_PAD_MS = '60'
const REDUCED = /\breduced\b/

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
type Chunk = { tick: number; bytes: number; text: string }
type Capture = { ran: boolean; detail: string; marks: Map<string, Mark>; chunks: Chunk[] }
const gridText = (grid: Cell[][]): string => grid.map(row => row.map(cell => cell.c || ' ').join('').trimEnd()).join('\n')

function teeChunks(path: string): Chunk[] {
  if (!existsSync(path)) return []
  const buf = readFileSync(path)
  const chunks: Chunk[] = []
  for (let at = 0; at + 8 <= buf.length; ) {
    const tick = buf.readUInt32BE(at)
    const length = buf.readUInt32BE(at + 4)
    chunks.push({ tick, bytes: length, text: buf.subarray(at + 8, at + 8 + length).toString('utf8') })
    at += 8 + length
  }
  return chunks
}

async function capture(tag: string, turns: ScriptedTurn[], sends: unknown[], total: number, extraEnv: Record<string, string> = {}): Promise<Capture> {
  const scratch = mkdtempSync(join(tmpdir(), `blurred-window-${tag}-`))
  const home = join(scratch, 'home')
  const cwd = join(scratch, 'project')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(home, 'daemon'), { recursive: true })
  seedFirstRun(home, [cwd])
  const api = await startFixtureApi(turns)
  const out = join(scratch, 'grid.json')
  const cfgPath = join(scratch, 'vshot.json')
  const tee = join(scratch, 'tee.bin')
  writeFileSync(cfgPath, JSON.stringify({ argv: [NODE, DIST, '--chat'], cols: 120, rows: 40, total, out, sends }))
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
    ...extraEnv,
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
  const payload = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Mark[] }) : {}
  const result: Capture = {
    ran: status === 0 && existsSync(out),
    detail: `status ${status} · ${stderr.slice(-400)}`,
    marks: new Map((payload.marks ?? []).map(mark => [mark.label, mark])),
    chunks: teeChunks(tee),
  }
  rmSync(scratch, { recursive: true, force: true })
  return result
}

function painted(chunks: Chunk[], from: number, to: number): { bytes: number; writes: number; bells: number; seen: string[] } {
  const inside = chunks.filter(chunk => chunk.tick > from && chunk.tick < to)
  const paints = inside.filter(chunk => chunk.text !== BELL)
  return {
    bytes: paints.reduce((sum, chunk) => sum + chunk.bytes, 0),
    writes: paints.length,
    bells: inside.length - paints.length,
    seen: paints.slice(0, 3).map(chunk => JSON.stringify(chunk.text).slice(0, 160)),
  }
}

console.log('§1 an idle chat, blurred and focused by the terminal, with a reply that streams while blurred')
const chat = await capture(
  'chat',
  [
    { kind: 'text', text: REPLY_ONE, whenSaid: SAY_ONE },
    { kind: 'paced', deltas: ['a reply ', 'that streams ', 'while the window ', 'is in the background ', 'and ends ', REPLY_TWO_TAIL], gapMs: 400, whenSaid: SAY_TWO },
  ],
  [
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
  400,
)
check('the capture driver ran the whole drive and wrote its grid', chat.ran, chat.detail)
const at = (label: string): number | null => chat.marks.get(label)?.atTick ?? null
const replied = at('replied')
const blurredEnd = at('blurred-end')
const focusedEnd = at('focused-end')
const blurredAgainEnd = at('blurred-again-end')
const keyEnd = at('key-end')
const freshMark = chat.marks.get('reply-while-blurred')
const afterReply = at('after-reply')
check('the drive reached every mark', [replied, blurredEnd, focusedEnd, blurredAgainEnd, keyEnd, afterReply].every(tick => tick !== null) && freshMark !== undefined, [...chat.marks.keys()].join(', '))

if (replied !== null && blurredEnd !== null && focusedEnd !== null && blurredAgainEnd !== null && keyEnd !== null) {
  const unknown = painted(chat.chunks, replied - 25, replied)
  check('before any focus report, the idle window keeps its motion (the ready mark breathes)', unknown.writes > 0, JSON.stringify(unknown))
  const still = painted(chat.chunks, replied + SETTLE_TICKS, blurredEnd)
  check(`blurred and idle for ${((blurredEnd - replied - SETTLE_TICKS) * TICK_S).toFixed(0)} s, the window paints nothing`, still.writes === 0, JSON.stringify(still))
  const back = painted(chat.chunks, blurredEnd, focusedEnd)
  check('a focus report brings the motion back at once', back.writes > 0, JSON.stringify(back))
  const stillAgain = painted(chat.chunks, focusedEnd + SETTLE_TICKS, blurredAgainEnd)
  check('blurred again, the window is still again', stillAgain.writes === 0, JSON.stringify(stillAgain))
  const keyed = painted(chat.chunks, blurredAgainEnd + SETTLE_TICKS, keyEnd)
  check('a real key in the blurred window brings the motion back', keyed.writes > 0, JSON.stringify(keyed))
}
if (freshMark !== undefined) {
  check('a reply that streams while the window is blurred is painted whole', gridText(freshMark.grid).includes(REPLY_TWO_TAIL), gridText(freshMark.grid).slice(-600))
}
if (freshMark !== undefined && afterReply !== null) {
  const settled = painted(chat.chunks, freshMark.atTick + SETTLE_TICKS, afterReply)
  check('once that reply has ended, the blurred window is still again', settled.writes === 0, JSON.stringify(settled))
}

console.log(`§2 a forced slow render (MERCURY_FRAME_COST_PAD_MS=${FRAME_COST_PAD_MS}) drops motion to reduced, blurred and refocused`)
const slow = await capture(
  'slow',
  [],
  [
    { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 5, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
    { requireAwait: true, awaitPattern: REDUCED.source, awaitText: 'reduced', awaitSettleTicks: 3, mark: 'reduced-focused', data: FOCUS_OUT },
    { afterPrevTicks: 25, mark: 'reduced-blurred', data: FOCUS_IN },
    { afterPrevTicks: 25, mark: 'reduced-refocused', data: '' },
  ],
  500,
  { MERCURY_FRAME_COST_PAD_MS: FRAME_COST_PAD_MS },
)
check('the slow-render drive ran whole and wrote its grid', slow.ran, slow.detail)
const reducedFocused = slow.marks.get('reduced-focused')
const reducedBlurred = slow.marks.get('reduced-blurred')
const reducedRefocused = slow.marks.get('reduced-refocused')
check('the slow render drops motion to reduced and the window says so', reducedFocused !== undefined && REDUCED.test(gridText(reducedFocused.grid)), reducedFocused ? gridText(reducedFocused.grid).slice(-400) : [...slow.marks.keys()].join(', '))
check('blurred, the reduced window still says reduced', reducedBlurred !== undefined && REDUCED.test(gridText(reducedBlurred.grid)), reducedBlurred ? gridText(reducedBlurred.grid).slice(-400) : 'no reduced-blurred mark')
check('refocused, the window still says reduced', reducedRefocused !== undefined && REDUCED.test(gridText(reducedRefocused.grid)), reducedRefocused ? gridText(reducedRefocused.grid).slice(-400) : 'no reduced-refocused mark')
if (reducedFocused !== undefined && reducedBlurred !== undefined) {
  const stillReduced = painted(slow.chunks, reducedFocused.atTick + SETTLE_TICKS, reducedBlurred.atTick)
  check('blurred, the reduced window paints no idle motion', stillReduced.writes === 0, JSON.stringify(stillReduced))
}

console.log(failures === 0 ? `PASS prove-slow-blurred-window-holds-still-drive: ${checks} checks` : `prove-slow-blurred-window-holds-still-drive: ${failures} FAILURE(S) of ${checks}`)
process.exit(failures === 0 ? 0 : 1)
