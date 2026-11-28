#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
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
const REFUSED = 'choose a model · /model'
const SESSION_FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/i
const FIX = 'the launcher splash and the home screen must compose the same card rows: the splash lists what it can continue in scanRecentProjects (assets/splash/mercury-splash.mjs), the home screen in scanBootCardFacts (src/screen/boot-face/bootCardFacts.ts); both count a session file by isSessionFileName and pass over a husk by one law (isHuskTranscript in assets/splash/splash-core.mjs for the splash, isAuthFailureHusk in bootCardFacts.ts for the home screen), and both place the wordmark by placeBlock in assets/splash/splash-core.mjs'

const driver = requireCaptureDriver('hand-over-keeps-the-wordmark')
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const outputText = (records: readonly PtyRecord[]): string =>
  stripAnsi(Buffer.concat(records.filter(row => row.direction === 'output').map(row => row.bytes)).toString('utf8'))

type Scene = { leg: Leg; env: NodeJS.ProcessEnv }

async function sceneOf(tag: string, extra: Record<string, string | undefined> = {}): Promise<Scene> {
  const leg = await startLeg(tag, [{ kind: 'text', text: 'Finished.' }], null, cwd)
  return { leg, env: childEnv(leg, { HOME: join(scratch, 'user'), MERCURY_DESKTOP_DRIVER: 'none', ...extra }) }
}

function storeOf(scene: Scene): { dir: string; card: boolean; sessions: string[] } {
  const projects = join(scene.leg.home, 'projects')
  const name = existsSync(projects) ? readdirSync(projects)[0] : undefined
  if (name === undefined) return { dir: projects, card: false, sessions: [] }
  const held = readdirSync(join(projects, name))
  return { dir: join(projects, name), card: held.includes('project.json'), sessions: held.filter(file => SESSION_FILE.test(file)) }
}

async function launch(scene: Scene, tag: string, cols: number, rows: number, steps: ReadonlyArray<[keys: string, until: string]>, written: () => boolean = () => true): Promise<{ records: PtyRecord[]; seen: boolean }> {
  const pty = recordPty({
    argv: [productNode(), DIST],
    cwd: scene.leg.cwd,
    env: scene.env,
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
  for (const [keys, until] of steps) {
    if (!seen) break
    pty.send(keys)
    seen = await sees(until)
    await sleep(SETTLE_MS)
  }
  const deadline = Date.now() + WAIT_MS
  while (seen && !written() && Date.now() < deadline) await sleep(100)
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

async function sizesHold(at: Scene, scene: string, tag: string): Promise<void> {
  for (const [cols, rows] of SIZES) {
    const run = await launch(at, `${tag}-${cols}x${rows}`, cols, rows, [])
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
const core: { isSessionFileName?: (name: string) => boolean; isHuskTranscript?: (text: string) => boolean } = await import('../../assets/splash/splash-core.mjs')
const { isAuthFailureHusk } = await import('../../src/screen/boot-face/bootCardFacts.ts')
const signedIn = await sceneOf('hand-over')
const signedOut = await sceneOf('hand-over-refused', { ANTHROPIC_API_KEY: undefined })
try {
  await sizesHold(signedIn, 'a fresh home', 'fresh')
  const session = await launch(signedIn, 'new-session', 100, 30, [['\r', ADMITTED]], () => storeOf(signedIn).card)
  check('↵ on New Session opens a session, which is left without a prompt', session.seen, `the home screen or the session's prompt line never painted; the last of the screen: ${outputText(session.records).slice(-300)}`)
  const left = storeOf(signedIn)
  check('that home holds the project\'s card and no session file', left.card && left.sessions.length === 0, `the scene is not the one this check is for (the card is written by catalogFirstChat in src/screen/boot-face/bootCardFacts.ts when a session is born): ${left.dir} holds card ${left.card}, session files ${left.sessions.join(' ')}`)
  await sizesHold(signedIn, 'after a session left without a prompt', 'left')
  writeFileSync(join(left.dir, `${randomUUID()}.receipts.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), by: 'daemon', kind: 'machine-floor', summary: 'parked after 0s · 0 prompts · 0 replies' })}\n`)
  await sizesHold(signedIn, 'a card and a session\'s receipts, no session file', 'receipts')

  const refused = await launch(signedOut, 'refused', 100, 30, [['\r', ADMITTED], ['hello\r', REFUSED]], () => storeOf(signedOut).sessions.length > 0)
  const husk = storeOf(signedOut)
  const huskFile = join(husk.dir, husk.sessions[0] ?? 'none')
  check('signed out, a prompt is refused for want of a model, and the home holds that one session file, which the home screen passes over as a husk', refused.seen && husk.sessions.length === 1 && isAuthFailureHusk(huskFile, statSync(huskFile).size), `the scene is not the one this check is for: ${husk.dir} holds ${husk.sessions.join(' ')}; the last of the screen: ${outputText(refused.records).slice(-300)}`)
  await sizesHold(signedOut, 'after a prompt refused for want of a model', 'refused')

  const huskText = existsSync(huskFile) ? readFileSync(huskFile, 'utf8') : ''
  const answered = `${JSON.stringify({ payload: { kind: 'output', content: [{ kind: 'text', text: 'done' }] } })}\n`
  const sealed = `${JSON.stringify({ annotations: { historyPart: 1, before: 1, carry: 0, boundary: 'b' }, payload: { kind: 'session-meta', metaKind: 'mercury-transcript-header' } })}\n`
  const table: ReadonlyArray<[name: string, text: string]> = [['the refused transcript', huskText], ['one answered output after it', huskText + answered], ['no output at all', '{}\n'], ['the refused transcript behind sealed history', sealed + huskText]]
  for (const [name, text] of table) {
    const file = join(scratch, `${randomUUID()}.jsonl`)
    writeFileSync(file, text)
    const product = isAuthFailureHusk(file, statSync(file).size)
    check(`a husk is one thing to the splash and to the home screen: ${name}`, core.isHuskTranscript?.(text) === product, `the home screen says ${product}, the splash says ${core.isHuskTranscript?.(text)}; ${FIX}`)
  }
  const names = [`${randomUUID()}.jsonl`, `${randomUUID()}.receipts.jsonl`, 'notes.jsonl', `${randomUUID()}.json`, `${randomUUID()}.JSONL`]
  check('a session file is one thing to the splash and to the home screen: only a session id with .jsonl, the ending in lower case', JSON.stringify(names.map(name => core.isSessionFileName?.(name))) === JSON.stringify([true, false, false, false, false]), `isSessionFileName in assets/splash/splash-core.mjs answered ${JSON.stringify(names.map(name => core.isSessionFileName?.(name)))} for ${names.join(' ')}`)
  for (const scene of [signedIn, signedOut]) check(`every launch of ${scene.leg.tag} stayed on loopback`, nonLoopback(netlines(scene.leg.netlog)).length === 0, 'a launch reached a host that is not loopback: ' + nonLoopback(netlines(scene.leg.netlog)).join(' | '))
} finally {
  for (const scene of [signedIn, signedOut]) {
    spawnSync(productNode(), [DIST, 'daemon', 'stop'], { env: scene.env, cwd, timeout: 30_000, stdio: 'pipe' })
    await endLeg(scene.leg)
  }
}
finish('hand-over-keeps-the-wordmark')
