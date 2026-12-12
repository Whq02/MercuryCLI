#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { captureEngineEntry, noteProofSkip, resolveCaptureArgv0, resolveCaptureDriver, skipProof, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { hostLauncher } from '../lib/hostLauncher.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'
import { shellTreeChain, shellTreeWords, windowsProcessesNamingUntil } from '../lib/toolShellTree.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const PROOF = 'prove-slow-ctrl-break-cuts-turn-drive'
if (process.platform !== 'win32') skipProof(PROOF, 'Ctrl+Break is a Windows console event; Esc on a running turn is driven by prove-slow-esc-latch-turn-drive.ts')
const driver = resolveCaptureDriver()
if (driver.kind !== 'windows-conpty') skipProof(PROOF, driver.kind === 'unavailable' ? `${driver.reason} (${driver.remedy})` : `the host gave the ${driver.kind} capture driver, and the break is raised on a ConPTY console`)

const REPO = path.resolve(import.meta.dir, '../..')
const DIST = path.join(REPO, 'dist/mercury.mjs')
const VENDORED_NODE = vendoredNodeIn(path.dirname(DIST))
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : resolveCaptureArgv0('node', driver)
const FIXTURE = path.join(REPO, 'scripts/streaming/turn-end-fixture-server.ts')
const BUN = process.env.BUN || Bun.which('bun') || process.execPath

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

if (!existsSync(DIST)) {
  console.log('FAIL dist/mercury.mjs missing — run `bun run build.ts` first (the drive proves the BUILT binary)')
  process.exit(1)
}

const HOLD_ASK = 'crew-seat: hold the headers'
const TYPED = 'the screen still reads keys'
const READY_STRIP = 'ready · [^\\n]*← back'
const REQUEST_OUT = 'ingesting a [^\\n]* prompt on |waiting for the first byte from '
const INTERRUPTING = 'interrupting — the request is torn down'
const HARD_STOPPING = 'interrupting again — the request is torn down once more'
const EXIT_CHORD = 'again to close Mercury'
const SHUTDOWN_LINES = /park-all by|stop parks every active session|— shutting down/
const STABLE_CHAIN = ['mercury.exe', 'mercury.exe', 'node.exe']
const STABLE_HINT = 'the launcher that stands in %LOCALAPPDATA%\\Mercury\\bin follows current.txt to the version’s own launcher and waits for it (follow_current_version in native/windows-launcher/src/windows.rs), and neither leaves on Ctrl+C or Ctrl+Break before its child has (control, there)'

type Grid = Array<Array<{ c: string }>>
type Mark = { label: string; atTick: number; grid: Grid }
type Payload = { grid: Grid; marks?: Mark[]; sendReceipts?: Array<{ ts: number }>; endReason?: string; endedAtTick?: number }
type Wire = { kind: string; n?: number; arm?: string; tools?: number; at: number }
type LedgerRow = { action: string; detail?: string; outcome: string; atMs: number }
const gridText = (grid: Grid): string => grid.map(r => r.map(c => c.c || ' ').join('').replace(/\s+$/, '')).join('\n')
const tail = (s: string, n = 12): string => s.split('\n').slice(-n).join('\n')

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function endOwnedDaemon(daemonDir: string): Promise<string> {
  const recordFile = path.join(daemonDir, 'daemon.json')
  if (!existsSync(recordFile)) return 'no daemon record'
  let pid = 0
  try {
    pid = Number((JSON.parse(readFileSync(recordFile, 'utf8')) as { pid?: number }).pid ?? 0)
  } catch {
    return 'daemon record unreadable'
  }
  if (!Number.isInteger(pid) || pid <= 1) return 'daemon record carries no pid'
  for (let waited = 0; waited < 10_000 && pidAlive(pid); waited += 250) await sleep(250)
  if (!pidAlive(pid)) return `the owned daemon (pid ${pid}) stopped after the screen closed`
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
  }
  return `the owned daemon (pid ${pid}) had to be killed`
}

const RUN_HOME = path.join(realpathSync(tmpdir()), `mercury-ctrl-break-${process.pid}`)
const FIXTURE_CWD = path.join(RUN_HOME, 'fixture-repo')
removeScratch(RUN_HOME)
mkdirSync(FIXTURE_CWD, { recursive: true })
writeFileSync(path.join(FIXTURE_CWD, 'README.md'), '# fixture\n')

const captureFile = path.join(RUN_HOME, 'wire.jsonl')
writeFileSync(captureFile, '')
const fixture = spawn(BUN, ['run', FIXTURE, captureFile, FIXTURE_CWD], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
const port = await new Promise<number>((resolve, reject) => {
  const killer = setTimeout(() => reject(new Error('fixture never printed PORT')), 15_000)
  let buffer = ''
  fixture.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const m = /PORT (\d+)/.exec(buffer)
    if (m) {
      clearTimeout(killer)
      resolve(Number(m[1]))
    }
  })
  fixture.on('exit', code => reject(new Error(`fixture exited early (${code})`)))
}).catch(err => {
  console.log(`FAIL ${String(err)}`)
  process.exit(1)
})

const sends = [
  { atTick: 60, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
  { requireAwait: true, minTick: 10, awaitText: '? for shortcuts', awaitSettleTicks: 2, data: `${HOLD_ASK}\r` },
  { requireAwait: true, minTick: 5, awaitText: 'esc interrupts', awaitPattern: REQUEST_OUT, awaitSettleTicks: 6, signal: 'SIGBREAK', data: '', mark: 'held' },
  { requireAwait: true, minTick: 3, awaitText: 'ready · ', awaitPattern: READY_STRIP, awaitSettleTicks: 3, data: '', mark: 'cut' },
  { afterPrevTicks: 2, signal: 'SIGBREAK', data: '', mark: 'idle' },
  { afterPrevTicks: 10, data: TYPED, mark: 'after-idle' },
]
let wireRead = 0

const journey = async (home: string, argv: string[], through: { env: Record<string, string>; names: string } | null) => {
  const daemonDir = path.join(home, 'daemon')
  const out = path.join(home, 'grid.json')
  const cfgPath = path.join(home, 'cfg.json')
  seedFirstRun(home, [FIXTURE_CWD])
  writeFileSync(cfgPath, JSON.stringify({ argv, cwd: FIXTURE_CWD, sends, total: 450, readyText: TYPED, readySettleTicks: 3, cols: 120, rows: 40, out }))
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    MERCURY_STREAM_IDLE_TIMEOUT_MS: '30000',
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_OPERATOR: 'sam',
    MERCURY_HEALTH_STATE_DIR: path.join(home, 'health-state'),
    MERCURY_DAEMON_DIR: daemonDir,
    MERCURY_HOME: path.join(home, 'proof-home'),
    ...through?.env,
  }
  for (const key of ['NODE_ENV', 'ANTHROPIC_AUTH_TOKEN', 'VSHOT_ACTIVE']) delete childEnv[key]

  let ended = false
  const captured = new Promise<{ status: number | null; stderr: string }>(done => {
    const engine = spawn(driver.python, [captureEngineEntry(driver, REPO), cfgPath], { cwd: FIXTURE_CWD, env: childEnv, windowsHide: true })
    let stderr = ''
    engine.stdout.resume()
    engine.stderr.on('data', chunk => (stderr += String(chunk)))
    const timer = setTimeout(() => engine.kill(), vshotBudgetMs(160_000))
    engine.on('close', status => {
      clearTimeout(timer)
      ended = true
      done({ status, stderr })
    })
  })
  const up = through === null ? [] : await windowsProcessesNamingUntil(through.names, rows => ended || shellTreeChain(rows, STABLE_CHAIN).length > 0, 60_000)
  const res = await captured
  const daemonEnd = await endOwnedDaemon(daemonDir)
  const left = through === null ? [] : await windowsProcessesNamingUntil(through.names, rows => rows.length === 0, 15_000)

  let payload: Payload | null = null
  if (existsSync(out)) payload = JSON.parse(readFileSync(out, 'utf8')) as Payload
  const marks = new Map<string, string>()
  for (const m of payload?.marks ?? []) marks.set(m.label, gridText(m.grid))
  const at = (label: string): string => marks.get(label) ?? ''
  const fin = payload === null ? '' : gridText(payload.grid)
  const receiptOf = (label: string): number => payload?.sendReceipts?.[sends.findIndex(s => s.mark === label)]?.ts ?? Infinity
  const cutSeenAt = receiptOf('cut')
  const lastAt = receiptOf('after-idle')
  const wire: Wire[] = readFileSync(captureFile, 'utf8')
    .split('\n')
    .filter(l => l.trim() !== '')
    .map(l => JSON.parse(l) as Wire)
    .slice(wireRead)
  wireRead += wire.length
  const turnCalls = wire.filter(w => w.kind === 'anthropic' && w.arm === 'seat-hold' && (w.tools ?? 0) > 0).map(w => w.n)
  const held = wire.filter(w => w.kind === 'held-headers' && turnCalls.includes(w.n))
  const closed = wire.filter(w => w.kind === 'seat-closed' && turnCalls.includes(w.n) && w.at < cutSeenAt)
  let ledger: LedgerRow[] = []
  try {
    const raw = JSON.parse(readFileSync(path.join(daemonDir, 'concourse-control-ops.json'), 'utf8')) as { ops?: Record<string, LedgerRow> }
    ledger = Object.values(raw.ops ?? {}).sort((a, b) => a.atMs - b.atMs)
  } catch {
  }
  const interrupts = ledger.filter(r => r.action === 'interrupt')
  let daemonLog = ''
  try {
    daemonLog = readFileSync(path.join(daemonDir, 'daemon.log'), 'utf8')
  } catch {
  }
  const whileUp = daemonLog
    .split('\n')
    .filter(line => {
      const stamp = /^(\d{4}-\d{2}-\d{2}T\S+)\s/.exec(line)?.[1]
      return stamp !== undefined && Date.parse(stamp) < lastAt
    })
  const shutdownWhileUp = whileUp.filter(line => SHUTDOWN_LINES.test(line))
  console.log(`  [record] the capture ended on '${payload?.endReason ?? 'no payload'}' at tick ${payload?.endedAtTick ?? -1}; ${daemonEnd}`)
  return { res, payload, marks, at, fin, wire, held, closed, ledger, interrupts, whileUp, shutdownWhileUp, up, left, daemonEnd }
}

console.log('============================================================')
console.log(' Ctrl+Break cuts the running turn and the screen stays — the built bundle')
console.log('============================================================')
const { res, payload, marks, at, fin, wire, held, closed, ledger, interrupts, whileUp, shutdownWhileUp } = await journey(RUN_HOME, [NODE, DIST, '--model', 'claude-opus-4-8'], null)

section('B1: a break on a running turn cuts it, as Ctrl+C does')
check('the capture ran the journey as written', res.status === 0 && payload?.sendReceipts?.length === sends.length, `status=${res.status} receipts=${payload?.sendReceipts?.length ?? 0}/${sends.length} | ${res.stderr.split('\n').filter(Boolean).slice(-3).join(' | ')} | a capture that stops right after the first break is the screen exiting 149 on SIGBREAK: installSignalHandlers in src/platform/processes/gracefulShutdown.ts must hand the break to the holder the chat keys claim (holdConsoleBreak, claimed in src/screen/chat/interruptKeys.ts)`)
check('the turn was running when the break was raised', at('held').includes('esc interrupts'), `${tail(at('held'))} | the held request must show the running rung before the break; if the fixture answered at once, read wire.jsonl in the kept world`)
check('the held request was torn down before the strip came back to ready', held.length === 1 && closed.length === 1, `${JSON.stringify(wire.filter(w => w.kind !== 'hit'))} | the break must reach interruptFocusedTurn in src/screen/chat/interruptKeys.ts, which tears the model request down through the daemon`)
check('the strip came back to ready after the cut, never the second-press words', /ready · [^\n]*← back/.test(at('cut')) && !at('cut').includes(HARD_STOPPING), `${tail(at('cut'))} | one break must be one plain interrupt`)
check('the ledger holds exactly one plain interrupt — the idle break added none', interrupts.length === 1 && interrupts.every(r => r.outcome === 'applied' && (r.detail ?? '').startsWith('interrupt ')), `${JSON.stringify(ledger)} | the first break must put one interrupt on the concourse control ledger and the idle break none; settleAndInterruptFocused in src/screen/chat/interruptKeys.ts`)

section('B2: a break with no turn running leaves the screen as it was')
check('the screen outlived both breaks: the words typed after the idle break painted', payload?.endReason === 'ready' && fin.includes(TYPED), `${tail(fin)} | the composer must still read keys after a break on an idle screen`)
check('the idle break neither interrupted nor armed the exit chord', marks.has('after-idle') && !at('after-idle').includes(INTERRUPTING) && !at('after-idle').includes(EXIT_CHORD), `${tail(at('after-idle'))} | a break with no turn running and no ask open does nothing`)
check('the daemon parked nothing and stayed up while the screen was up', whileUp.length > 0 && shutdownWhileUp.length === 0, `${shutdownWhileUp.slice(-3).join(' | ') || 'no daemon log lines before the last send'} | a park-all or stop before the screen closed is the screen's quit cleanup running on the break`)

const launcher = hostLauncher()
if (launcher.state !== 'built') {
  noteProofSkip(`${PROOF} (B3 and B4, through the stable command)`, launcher.skip)
} else {
  console.log('============================================================')
  console.log(' The same journey, started through the stable command of a staged install')
  console.log('============================================================')
  const staged = stageInstall('release', path.join(RUN_HOME, 'stable', 'profile'), path.dirname(DIST))
  const stable = await journey(staged.home, [staged.command, '--model', 'claude-opus-4-8'], { env: { USERPROFILE: staged.env.USERPROFILE!, LOCALAPPDATA: staged.env.LOCALAPPDATA! }, names: staged.userHome })

  section('B3: the two breaks through the stable command: both launchers stay under them')
  check('the stable mercury.exe starts the version’s launcher, and that starts node: two launchers stand between the shell and Mercury', shellTreeChain(stable.up, STABLE_CHAIN).length > 0, `the processes that named the staged install while Mercury started: ${shellTreeWords(stable.up) || 'none'} | ${STABLE_HINT}`)
  check('the capture ran the journey as written', stable.res.status === 0 && stable.payload?.sendReceipts?.length === sends.length, `status=${stable.res.status} receipts=${stable.payload?.sendReceipts?.length ?? 0}/${sends.length} | ${stable.res.stderr.split('\n').filter(Boolean).slice(-3).join(' | ')} | the capture’s own child is the stable command, the process a shell waits on; a capture that ends on eof at a break is that process leaving on it | ${STABLE_HINT}`)
  check('the break cut the running turn: the strip came back to ready and the ledger holds one interrupt', stable.at('held').includes('esc interrupts') && /ready · [^\n]*← back/.test(stable.at('cut')) && stable.interrupts.length === 1, `${tail(stable.at('cut'))} | ${JSON.stringify(stable.ledger)} | the break is raised on every process of the console; node must still be the one that takes it`)
  check('the stable command outlived both breaks: the capture ended on the words typed after the idle break, with the process a shell waits on still running', stable.payload?.endReason === 'ready' && stable.fin.includes(TYPED), `ended on ${stable.payload?.endReason ?? 'no payload'} | ${tail(stable.fin)} | ${STABLE_HINT}`)

  section('B4: the window closes with the session idle, and nothing of the install is left')
  check('the capture’s pseudoconsole closes with no turn running, which raises on every process attached the close event that a window’s close button raises: no process that names the staged install is left', stable.left.length === 0, `still there 15 s after the daemon’s own end was read: ${shellTreeWords(stable.left)} | the two launchers hand the close event to Windows and node leaves on it; the session’s job, the daemon and its runners must follow`)
  check('the daemon that served the session stopped by itself after the close', stable.whileUp.length > 0 && !stable.daemonEnd.includes('had to be killed'), `${stable.daemonEnd}; ${stable.whileUp.length} lines in its log while the screen was up | a daemon this proof had to kill is a daemon that outlived its window`)
}
fixture.kill()

if (failures === 0) removeScratch(RUN_HOME)
else console.log(`[forensics] world kept: ${RUN_HOME}`)
console.log(`\n ${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
