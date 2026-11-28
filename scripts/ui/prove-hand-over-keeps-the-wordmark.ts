#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import stripAnsi from 'strip-ansi'
import {
  ADMITTED, check, childEnv, DIST, endLeg, FACE_READY, finish, netlines, nonLoopback,
  printFrame, productNode, requireCaptureDriver, ROOT, scratch, startLeg, type Leg,
} from '../computer/computerDriveKit.ts'
import { outputBursts, recordPty, type PtyRecord } from '../lib/ptyRecorder.ts'

const SCREENGRAB = join(ROOT, 'scripts', 'streaming', 'screengrab.py')
const HELD = 'starting…'
const WORDMARK_TOP = '██▄██'
const WORDMARK_ROWS = 3
const SIZES: ReadonlyArray<[number, number]> = [[80, 24], [80, 25], [100, 30]]
const SETTLE_MS = 400
const WAIT_MS = 30_000
const FIX = 'the launcher splash and the home screen must compose the same card rows: the splash lists what it can continue in scanRecentProjects (assets/splash/mercury-splash.mjs), the home screen in scanBootCardFacts (src/screen/boot-face/bootCardFacts.ts), and both place the wordmark by placeBlock in assets/splash/splash-core.mjs'

const driver = requireCaptureDriver('hand-over-keeps-the-wordmark')
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const outputText = (records: readonly PtyRecord[]): string =>
  stripAnsi(Buffer.concat(records.filter(row => row.direction === 'output').map(row => row.bytes)).toString('utf8'))

const launchEnv = (leg: Leg): NodeJS.ProcessEnv => childEnv(leg, { HOME: join(scratch, 'user'), MERCURY_DESKTOP_DRIVER: 'none' })

async function launch(leg: Leg, tag: string, cols: number, rows: number, keys: string, until: string): Promise<{ records: PtyRecord[]; seen: boolean }> {
  const pty = recordPty({
    argv: [productNode(), DIST],
    cwd: leg.cwd,
    env: launchEnv(leg),
    cols,
    rows,
    path: join(scratch, `${tag}.pty`),
  })
  const sees = async (text: string): Promise<boolean> => {
    const deadline = Date.now() + WAIT_MS
    while (Date.now() < deadline) {
      if (outputText(pty.records).includes(text)) return true
      await sleep(50)
    }
    return false
  }
  let seen = await sees(FACE_READY)
  await sleep(SETTLE_MS)
  if (seen && keys !== '') {
    pty.send(keys)
    seen = await sees(until)
    await sleep(SETTLE_MS)
  }
  await pty.close()
  return { records: pty.records, seen }
}

type Wordmark = { top: number; lines: string[] }
type HandOver = { held: Wordmark | null; home: Wordmark | null; heldRows: string[]; homeRows: string[] }

function handOverOf(tag: string, records: readonly PtyRecord[], cols: number, rows: number): HandOver {
  const bursts = outputBursts(records)
  const first = bursts[0]?.[0]?.atMs ?? 0
  const stops = bursts.map(burst => burst.at(-1)!.atMs - first)
  const file = join(scratch, `${tag}.drive.jsonl`)
  writeFileSync(file, records.filter(row => row.direction === 'output').map(row => JSON.stringify({ ts: row.atMs, b64: row.bytes.toString('base64') })).join('\n') + '\n')
  const grabbed = spawnSync(driver.python, [SCREENGRAB, file, String(cols), String(rows), ...stops.map(String)], { encoding: 'utf8', timeout: 120_000, maxBuffer: 256 * 1024 * 1024 })
  if (grabbed.status !== 0) throw new Error(`screengrab failed for ${tag}: ${grabbed.stderr}`)
  const screens = (JSON.parse(grabbed.stdout) as { screens: Array<{ rows: string[] }> }).screens.map(screen => screen.rows)
  const wordmarkOf = (screen: readonly string[]): Wordmark | null => {
    const top = screen.findIndex(line => line.includes(WORDMARK_TOP))
    return top < 0 ? null : { top, lines: screen.slice(top, top + WORDMARK_ROWS) }
  }
  const heldAt = screens.findLastIndex(screen => screen.some(line => line.includes(HELD)) && wordmarkOf(screen) !== null)
  const homeAt = screens.findIndex((screen, at) => at > heldAt && screen.some(line => line.includes(FACE_READY)) && wordmarkOf(screen) !== null)
  const heldRows = heldAt < 0 ? [] : screens[heldAt]!
  const homeRows = homeAt < 0 ? [] : screens[homeAt]!
  return { held: wordmarkOf(heldRows), home: wordmarkOf(homeRows), heldRows, homeRows }
}

const rowsOf = (mark: Wordmark | null): string => (mark === null ? 'no wordmark' : `rows ${mark.top + 1} to ${mark.top + WORDMARK_ROWS}`)

async function sizesHold(leg: Leg, scene: string, tag: string): Promise<void> {
  for (const [cols, rows] of SIZES) {
    const run = await launch(leg, `${tag}-${cols}x${rows}`, cols, rows, '', '')
    const { held, home, heldRows, homeRows } = handOverOf(`${tag}-${cols}x${rows}`, run.records, cols, rows)
    const still = held !== null && home !== null && held.top === home.top && held.lines.join('\n') === home.lines.join('\n')
    if (!still) {
      printFrame(`${scene}, ${cols}x${rows}: the splash's last frame`, heldRows)
      printFrame(`${scene}, ${cols}x${rows}: the home screen's first frame`, homeRows)
    }
    check(`${scene}, ${cols}x${rows}: the home screen's first frame holds the wordmark on the rows of the splash's last frame`, run.seen && still, `the splash held it on ${rowsOf(held)}, the home screen paints it on ${rowsOf(home)}; ${FIX}`)
  }
}

const cwd = join(scratch, 'proj')
mkdirSync(cwd, { recursive: true })
mkdirSync(join(scratch, 'user'), { recursive: true })
const leg = await startLeg('hand-over', [{ kind: 'text', text: 'Finished.' }], null, cwd)
try {
  await sizesHold(leg, 'a fresh home', 'fresh')
  const session = await launch(leg, 'new-session', 100, 30, '\r', ADMITTED)
  check('↵ on New Session opens a session, which is left without a prompt', session.seen, `the home screen or the session's prompt line never painted; the last of the screen: ${outputText(session.records).slice(-300)}`)
  await sizesHold(leg, 'after a session left without a prompt', 'left')
  check('every launch stayed on loopback', nonLoopback(netlines(leg.netlog)).length === 0, 'a launch reached a host that is not loopback: ' + nonLoopback(netlines(leg.netlog)).join(' | '))
} finally {
  spawnSync(productNode(), [DIST, 'daemon', 'stop'], { env: launchEnv(leg), cwd, timeout: 30_000, stdio: 'pipe' })
  await endLeg(leg)
}
finish('hand-over-keeps-the-wordmark')
