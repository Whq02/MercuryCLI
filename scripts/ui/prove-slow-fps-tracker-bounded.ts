#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { paintsBootFaceReady } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

const PROOF = 'prove-slow-fps-tracker-bounded'
const PRESSES = [100, 300, 600]
const KEY_GAP_MS = 30
const FIX = 'to fix, keep FpsTracker in src/screen/frame-rate/fpsTracker.ts at a fixed size (a frame count, the first and last record time and a fixed histogram of frame durations), never a list of every frame'
const RECORD = /this\.firstRecordMs\s*\?\?=/
const CAPTURE = '(globalThis.__fpsTracker = this, false)'

type Metrics = { averageFps: number; low1PctFps: number }
type TrackerRead = { fields: number; sizes: Array<[string, number]>; logged: number; firstRecordMs: number | null; lastRecordMs: number | null; metrics: Metrics | null }
type Reply = { id?: number; method?: string; params?: { scriptId?: string; url?: string }; result?: Record<string, unknown>; error?: { message: string } }
type Inspector = { send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>; scripts: Array<{ scriptId: string; url: string }>; close: () => void }

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  const shown = ok ? detail : [detail, FIX].filter(Boolean).join(' — ')
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${shown ? ` — ${shown}` : ''}`)
}

const stripAnsi = (text: string): string => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

function readTracker(frameLog: string): string {
  return `(() => {
  const tracker = globalThis.__fpsTracker
  if (tracker === undefined) return null
  const sizes = Object.entries(tracker).flatMap(([name, value]) =>
    value instanceof Map || value instanceof Set ? [[name, value.size]] : value !== null && typeof value === 'object' && typeof value.length === 'number' ? [[name, value.length]] : [])
  const logged = process.getBuiltinModule('node:fs').readFileSync(${JSON.stringify(frameLog)}, 'utf8').split('\\n').filter(Boolean).length
  return { fields: Object.keys(tracker).length, sizes, logged, firstRecordMs: tracker.firstRecordMs, lastRecordMs: tracker.lastRecordMs, metrics: tracker.getMetrics() ?? null }
})()`
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise<void>(done => server.close(() => done()))
  return port
}

async function inspectorUrl(port: number): Promise<string | undefined> {
  let url: string | undefined
  await untilAsync(async () => {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json()) as Array<{ webSocketDebuggerUrl?: string }>
    url = list[0]?.webSocketDebuggerUrl
    return url !== undefined
  }, vshotBudgetMs(10_000), 100)
  return url
}

function connect(url: string): Inspector {
  const socket = new WebSocket(url)
  const pending = new Map<number, (reply: Reply) => void>()
  const scripts: Inspector['scripts'] = []
  let id = 0
  socket.addEventListener('message', event => {
    const reply = JSON.parse(String(event.data)) as Reply
    if (reply.id !== undefined) {
      pending.get(reply.id)?.(reply)
      pending.delete(reply.id)
    } else if (reply.method === 'Debugger.scriptParsed' && reply.params?.scriptId !== undefined) {
      scripts.push({ scriptId: reply.params.scriptId, url: reply.params.url ?? '' })
    }
  })
  const opened = new Promise<void>((done, fail) => {
    socket.addEventListener('open', () => done())
    socket.addEventListener('error', () => fail(new Error(`the inspector at ${url} did not open`)))
  })
  const send: Inspector['send'] = async (method, params = {}) => {
    await opened
    return new Promise((done, fail) => {
      const n = ++id
      pending.set(n, reply => (reply.error ? fail(new Error(`${method}: ${reply.error.message}`)) : done(reply.result ?? {})))
      socket.send(JSON.stringify({ id: n, method, params }))
    })
  }
  return { send, scripts, close: () => socket.close() }
}

async function probeRecord(inspector: Inspector): Promise<boolean> {
  for (const script of inspector.scripts.filter(entry => entry.url.endsWith('.mjs'))) {
    const source = String((await inspector.send('Debugger.getScriptSource', { scriptId: script.scriptId })).scriptSource ?? '')
    const at = RECORD.exec(source)?.index
    if (at === undefined) continue
    const lineNumber = source.slice(0, at).split('\n').length - 1
    const columnNumber = at - (source.lastIndexOf('\n', at - 1) + 1)
    await inspector.send('Debugger.setBreakpoint', { location: { scriptId: script.scriptId, lineNumber, columnNumber }, condition: CAPTURE })
    return true
  }
  return false
}

function frameDurations(frameLog: string): number[] {
  if (!existsSync(frameLog)) return []
  return readFileSync(frameLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => Number((JSON.parse(line) as { durationMs?: unknown }).durationMs))
}

function everyFrameFigures(durations: readonly number[], read: TrackerRead): Metrics | null {
  if (read.firstRecordMs === null || read.lastRecordMs === null) return null
  const seconds = (read.lastRecordMs - read.firstRecordMs) / 1000
  if (!(seconds > 0)) return null
  const duration = durations.toSorted((a, b) => b - a)[Math.ceil(durations.length / 100) - 1] ?? 0
  return {
    averageFps: Math.round((durations.length / seconds) * 100) / 100,
    low1PctFps: duration > 0 ? Math.round((1000 / duration) * 100) / 100 : 0,
  }
}

const apart = (kept: number, every: number): number => (every > 0 ? Math.abs(kept - every) / every : Number.POSITIVE_INFINITY)

if (process.platform === 'win32') skipProof(PROOF, 'the screen runs in a POSIX pty and its inspector opens on SIGUSR1')
const dist = builtDist()
const node = nodeBinPath()

console.log('── the frame tracker holds the same amount however many frames it records ──')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'fps-tracker-bounded-')))
const home = join(root, 'home')
const work = join(root, 'work')
const frameLog = join(root, 'frames.jsonl')
mkdirSync(work, { recursive: true })
seedFirstRun(home, [work])
const port = await freePort()
let screen = ''
const child = Bun.spawn([node, `--inspect-port=127.0.0.1:${port}`, dist], {
  cwd: work,
  env: {
    PATH: process.env.PATH ?? '',
    HOME: root,
    TMPDIR: tmpdir(),
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(root, 'daemon'),
    MERCURY_SPLASH: 'off',
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_FRAME_TIMING_LOG: frameLog,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  },
  terminal: {
    cols: 120,
    rows: 40,
    data(_terminal: unknown, bytes: Uint8Array) {
      screen += stripAnsi(Buffer.from(bytes).toString('utf8'))
    },
  },
})

async function press(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    child.terminal!.write(i % 2 === 0 ? '\x1b[B' : '\x1b[A')
    await wait(KEY_GAP_MS)
  }
  await wait(800)
}

async function drive(): Promise<void> {
  const booted = await untilAsync(() => paintsBootFaceReady(screen) && screen.includes('New Session'), vshotBudgetMs(30_000), 50)
  check('the screen boots to its launch menu', booted, booted ? '' : screen.slice(-400))
  if (!booted) return
  process.kill(child.pid, 'SIGUSR1')
  const url = await inspectorUrl(port)
  check('SIGUSR1 opens its inspector on the port it was given', url !== undefined, url === undefined ? `nothing answered on 127.0.0.1:${port}` : '')
  if (url === undefined) return
  const inspector = connect(url)
  try {
    await measure(inspector)
  } finally {
    inspector.close()
  }
}

async function measure(inspector: Inspector): Promise<void> {
  await inspector.send('Debugger.enable')
  await wait(500)
  const probed = await probeRecord(inspector)
  check("a probe that never pauses sits in the tracker's record", probed, probed ? '' : `no bundle file of ${inspector.scripts.length} parsed scripts holds ${RECORD}`)
  if (!probed) return
  const reads: TrackerRead[] = []
  for (const presses of PRESSES) {
    await press(presses)
    const read = ((await inspector.send('Runtime.evaluate', { expression: readTracker(frameLog), returnByValue: true })).result as { value?: TrackerRead | null }).value ?? null
    if (read === null) break
    reads.push(read)
  }
  const caught = reads.length === PRESSES.length && reads[0]!.fields > 0
  check('the probe catches the tracker recording the menu', caught, caught ? '' : JSON.stringify(reads))
  if (!caught) return
  const drawn = reads.at(-1)!.logged - reads[0]!.logged
  const pressed = PRESSES.slice(1).reduce((sum, presses) => sum + presses, 0)
  check(`the menu draws at least ${pressed / 2} frames after the first read`, drawn >= pressed / 2, `${reads.map(read => read.logged).join(' → ')} frames`)
  const names = [...new Set(reads.flatMap(read => read.sizes.map(([name]) => name)))]
  const sizesOf = (name: string): Array<number | undefined> => reads.map(read => new Map(read.sizes).get(name))
  const grew = names.filter(name => new Set(sizesOf(name)).size > 1)
  const trails = names.map(name => `${name} ${sizesOf(name).map(size => size ?? 'absent').join(' → ')}`).join(', ') || 'no array or collection'
  check('no array or collection the tracker holds grows with the frames it records', grew.length === 0, `${trails} over ${drawn} frames`)
  const durations = frameDurations(frameLog)
  const compared = reads.map(read => ({ kept: read.metrics, every: everyFrameFigures(durations.slice(0, read.logged), read), frames: read.logged }))
  const within = compared.every(({ kept, every }) => kept !== null && every !== null && apart(kept.averageFps, every.averageFps) <= 0.01 && apart(kept.low1PctFps, every.low1PctFps) <= 0.01)
  const figures = compared.map(({ kept, every, frames }) => {
    const low = kept === null || every === null ? '?' : `${(apart(kept.low1PctFps, every.low1PctFps) * 100).toFixed(2)}%`
    return `${frames} frames: average ${kept?.averageFps} against ${every?.averageFps}, 1% low ${kept?.low1PctFps} against ${every?.low1PctFps} (${low} apart)`
  })
  check('at every read its average frame rate and 1% low are within 1% of what a list of every frame gives for the same frames', within, figures.join('; '))
}

function daemonPid(): number | undefined {
  try {
    const pid = (JSON.parse(readFileSync(join(root, 'daemon', 'daemon.json'), 'utf8')) as { pid?: unknown }).pid
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 1 ? pid : undefined
  } catch {
    return undefined
  }
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, name)
    return true
  } catch {
    return false
  }
}

async function endScreen(): Promise<void> {
  const daemon = daemonPid()
  child.kill('SIGTERM')
  const ended = await untilAsync(() => child.exitCode !== null || child.signalCode !== null, vshotBudgetMs(10_000), 50)
  if (!ended) child.kill('SIGKILL')
  if (daemon === undefined) return
  const since = performance.now()
  const gone = await untilAsync(() => !signal(daemon, 0), vshotBudgetMs(10_000), 50)
  console.log(`  the screen ${ended ? 'ended on SIGTERM' : 'had to be killed'}; its daemon ${gone ? `exited ${Math.round(performance.now() - since)} ms later` : 'was still up 10 s later and is stopped'}`)
  if (gone) return
  signal(daemon, 'SIGTERM')
  if (!(await untilAsync(() => !signal(daemon, 0), vshotBudgetMs(5_000), 50))) signal(daemon, 'SIGKILL')
}

try {
  await drive()
} finally {
  await endScreen()
  reapDaemonFoldersSync([root])
  removeScratch(root)
}

console.log(`fps tracker bounded: ${failures} failed`)
process.exit(failures ? 1 : 0)
