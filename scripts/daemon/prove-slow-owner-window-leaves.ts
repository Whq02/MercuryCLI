#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { captureDriverOrExit, resolveCaptureArgv0, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, TITLE_ASK_MARK, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { windowHolder } from '../lib/heldWindow.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { personEnv, place, type Place } from '../lib/windowDrive.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }

const DIST = builtDist()
const driver = captureDriverOrExit()
const NODE = resolveCaptureArgv0(nodeBinPath(), driver)
const WINDOWS = process.platform === 'win32'
const SYSTEM32 = join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32')
const HINT = 'a leaving window only tells its daemon (tellDaemonTheWindowLeaves in src/daemon/switchboard/windowLeaves.ts) and the daemon alone decides what stops and whether it leaves (aWindowWent in src/daemon/run/owner.ts); no window stops a daemon; rebuild with bun run build.ts'
const WORK_SLEEP = '300.0707'
const DONE = 'OWNER-LEAVES-ANSWERED'

const turns: ScriptedTurn[] = [
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${WORK_SLEEP}`, description: 'the long command' }, whenSaid: 'work on' },
  { kind: 'text', text: `${DONE}: nothing more to do.`, whenSaid: 'say done' },
  ...Array.from({ length: 4 }, (_, i): ScriptedTurn => ({ kind: 'text', text: `owner leaves ${i}`, whenBody: TITLE_ASK_MARK })),
]

let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)} — ${HINT}`}`)
}

const LOSES_ITS_WORD = [
  "const fs = require('node:fs')",
  'const words = process.argv.slice(2)',
  "if (process.env.PROOF_LOSES_ITS_WORD && words[0] !== 'daemon' && words[0] !== 'runner' && words[0] !== 'run' && !String(words[0]).startsWith('--')) {",
  "  const net = require('node:net')",
  '  const write = net.Socket.prototype.write',
  '  net.Socket.prototype.write = function (chunk, ...rest) {',
  "    if (!String(chunk).includes('\"window-leaves\"')) return write.call(this, chunk, ...rest)",
  "    fs.appendFileSync(process.env.PROOF_LOSES_ITS_WORD, process.pid + '\\n')",
  "    this.destroy(new Error('the word that this window leaves is lost on the way'))",
  '    return false',
  '  }',
  '}',
  '',
].join('\n')

const alive = (pid: number | null | undefined): boolean => {
  if (pid === null || pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function commandLines(): string[] {
  const read = WINDOWS
    ? spawnSync(join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'], { encoding: 'utf8', windowsHide: true })
    : spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8' })
  return (read.stdout ?? '').split(/\r?\n/)
}
const running = (mark: string): number => commandLines().filter(line => line.includes(mark)).length
const until = (what: () => boolean | Promise<boolean>, ms: number): Promise<boolean> => untilAsync(what, vshotBudgetMs(ms), 300)

function readJson<T>(path: string, absent: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return absent
  }
}

let classicConsoleKind = (_env: NodeJS.ProcessEnv): string => ''
if (WINDOWS) {
  const { resolveTerminalProfile } = await import('../../src/screen/renderer/terminal-session/terminalProfile.ts')
  classicConsoleKind = env => resolveTerminalProfile({ env, platform: 'win32', isTTY: true, syncOutput: false, modernWindowsHost: false }).kind
}

type Worker = { sessionId: string; pid?: number; parkedAt?: number; parkReason?: string; endedAt?: number }
type Scene = Place & { lost: string; windows: ReturnType<typeof windowHolder>; daemon: () => { pid?: number; ownerPid?: number | null }; workers: () => Worker[]; log: () => string }

function scene(scratch: string, name: string, api: string): Scene {
  const at = place(scratch, name)
  const lost = join(at.dir, 'lost')
  const preload = join(at.dir, 'loses-its-word.cjs')
  writeFileSync(preload, LOSES_ITS_WORD)
  writeFileSync(join(at.home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(sleep *)'] } }))
  const env = (losesItsWord: boolean) => (): NodeJS.ProcessEnv =>
    personEnv(at.home, {
      HOME: at.home,
      USERPROFILE: at.home,
      ANTHROPIC_BASE_URL: api,
      ...(losesItsWord ? { NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"`, PROOF_LOSES_ITS_WORD: lost } : {}),
    })
  if (WINDOWS) {
    const config = join(at.home, '.mercury.json')
    writeFileSync(config, JSON.stringify({ ...readJson<Record<string, unknown>>(config, {}), terminalChecksContinued: { [classicConsoleKind(env(false)())]: true } }))
  }
  const owner = windowHolder({ home: at.home, command: [NODE, DIST], python: driver.python, env: env(true) })
  const other = windowHolder({ home: at.home, command: [NODE, DIST], python: driver.python, env: env(false) })
  return {
    ...at,
    lost,
    windows: { open: (cwd, prompt) => (prompt === undefined ? other.open(cwd) : owner.open(cwd, prompt)), end: () => (owner.end(), other.end()) },
    daemon: () => readJson<{ pid?: number; ownerPid?: number | null }>(join(at.home, 'daemon', 'daemon.json'), {}),
    workers: () => Object.values(readJson<{ workers?: Record<string, Worker> }>(join(at.home, 'daemon', 'concourse-workers.json'), {}).workers ?? {}),
    log: () => (existsSync(join(at.home, 'daemon', 'daemon.log')) ? readFileSync(join(at.home, 'daemon', 'daemon.log'), 'utf8') : ''),
  }
}

const lastLines = (text: string): string => text.split('\n').filter(Boolean).slice(-8).join(' / ')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'owner-leaves-')))
const api = await startFixtureApi(turns)
const scenes: Scene[] = []
try {
  console.log('§1 the window that started the daemon leaves and its word never reaches the daemon; another window is open on the project and a command runs')
  const one = scene(scratch, 'kept', api.url)
  scenes.push(one)
  const owner = await one.windows.open(one.work, 'work on')
  check('the first window starts the daemon and its command runs', owner !== null && (await until(() => running(WORK_SLEEP) > 0, 60_000)), { window: owner?.pid })
  const stays = await one.windows.open(one.work)
  const daemonPid = one.daemon().pid
  check('a second window opens on the same project, and the daemon is the first window’s', stays !== null && alive(daemonPid) && one.daemon().ownerPid === owner?.pid, { second: stays?.pid, daemon: one.daemon() })
  owner?.close()
  check('the first window goes, and the word that it leaves is lost on the way', (await until(() => !alive(owner?.pid), 20_000)) && existsSync(one.lost), { window: alive(owner?.pid), lost: existsSync(one.lost) })
  const settled = await until(() => one.daemon().ownerPid === stays?.pid || !alive(daemonPid), 30_000)
  check('the daemon is the same process thirty seconds on, and it is the second window’s now', settled && alive(daemonPid) && one.daemon().pid === daemonPid && one.daemon().ownerPid === stays?.pid, { alive: alive(daemonPid), record: one.daemon(), log: lastLines(one.log()) })
  const working = one.workers().filter(rec => rec.endedAt === undefined)
  check('the command still runs and its session is neither parked nor stopped', running(WORK_SLEEP) > 0 && working.length === 1 && working[0]!.parkedAt === undefined && alive(working[0]!.pid), { commands: running(WORK_SLEEP), working })
  stays?.close()
  check('when the second window closes too, the command and the daemon are gone within fifteen seconds', await until(() => running(WORK_SLEEP) === 0 && !alive(daemonPid), 15_000), { commands: running(WORK_SLEEP), daemon: alive(daemonPid) })

  console.log('§2 the only window leaves and its word never reaches the daemon')
  const two = scene(scratch, 'alone', api.url)
  scenes.push(two)
  const alone = await two.windows.open(two.work, 'say done')
  const said = (): boolean => readdirSync(join(two.home, 'projects'), { recursive: true, encoding: 'utf8' }).some(name => name.endsWith('.jsonl') && readFileSync(join(two.home, 'projects', name), 'utf8').includes(DONE))
  check('the window starts the daemon and its session answers', alone !== null && (await until(() => existsSync(join(two.home, 'projects')) && said(), 60_000)), { window: alone?.pid })
  const lonePid = two.daemon().pid
  alone?.close()
  check('the window goes, and the word that it leaves is lost on the way', (await until(() => !alive(alone?.pid), 20_000)) && existsSync(two.lost), { window: alive(alone?.pid), lost: existsSync(two.lost) })
  check('the daemon leaves within thirty seconds', await until(() => !alive(lonePid), 30_000), { daemon: alive(lonePid), log: lastLines(two.log()) })
  check('it leaves by its own word, that its last window is gone', /the last window \(pid \d+\) is gone .* every session is parked and the daemon leaves/.test(two.log()), lastLines(two.log()))
  const inOrder = await until(() => !existsSync(join(two.home, 'daemon', 'daemon.json')) && !existsSync(join(two.home, 'daemon', 'daemon.lock')), 5_000)
  const left = readdirSync(join(two.home, 'daemon'))
  const parked = two.workers().filter(rec => rec.endedAt === undefined)
  check('and it leaves its home in order: no record of a running daemon, no lock, no half-written file, the session parked', inOrder && !left.some(name => name.endsWith('.tmp')) && parked.length === 1 && parked[0]!.parkedAt !== undefined, { left, parked })
} finally {
  await api.close()
  for (const each of scenes) each.windows.end()
  reapDaemonFoldersSync(scenes.map(each => each.home))
  for (const pid of scenes.flatMap(each => [each.daemon().pid, ...each.workers().map(rec => rec.pid)])) {
    if (!alive(pid)) continue
    try {
      process.kill(pid!, 'SIGKILL')
    } catch {
      continue
    }
  }
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nALL HOLD' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
