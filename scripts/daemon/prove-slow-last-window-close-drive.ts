#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import '../lib/hermetic.ts'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { writePhoneApp } from '../lib/doorPhone.ts'
import { captureDriverOrExit, captureEngineEntry, resolveCaptureArgv0, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'
import { HANDOFF_ASK_MARK, handoffTurn, isHandoffRequest, startFixtureApi, TITLE_ASK_MARK, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { ask } from '../lib/controlGateDaemon.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { runGit } from '../lib/git.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { hermeticGitEnv } from '../lib/treeIgnore.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const REPO = resolve(import.meta.dir, '..', '..')
const DIST = builtDist()
const driver = captureDriverOrExit()
const ENGINE = captureEngineEntry(driver, REPO)
const NODE = resolveCaptureArgv0(nodeBinPath(), driver)
const WINDOWS = process.platform === 'win32'
const SYSTEM32 = join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32')

const STOPPED = 'stopped: window closed'
const CUT_RESULT = 'Cut off: the window closed before this command finished. Check before running it again.'
const CUT_LINE = '[Request cut off during tool use: the window closed]'
const NOT_ANSWERED = 'Cut off: the window closed before this was answered. It did not run; ask again if you still want it.'
const PLAIN_FAREWELL = 'Session saved. Reopen it any time with /sessions.'
const NOTE = 'The note of the close drive: the cell ran and printed 42.'
const STARTED_FROM = 'Started from the note the last session left, written '
const SHIFT_TAB = '\x1b[Z'
const FLOW_ON = 'flow on'
const WRITING_THE_NOTE = 'Writing a note for the next session'
const NOTHING_ASKED = 'No note was kept: nothing has been asked in this session yet.'
const STOPPED_BEFORE = 'No note was kept: stopped before it was written.'
const AFTER_NOTE = 'AFTER-THE-NOTE-ANSWERED'
const LATER = 'LATER-SESSION-ANSWERED'
const FIRST_PRESS = 'press ctrl+c again to close Mercury'
const SECOND_PRESS = `${FIRST_PRESS} and stop 1 working session`
const HINT = 'a leaving window tells the daemon once (tellDaemonTheWindowLeaves in src/daemon/switchboard/windowLeaves.ts) and the daemon stops what no open window on the project holds (stopWhatNoWindowHolds in src/daemon/run/owner.ts)'

const SLEEP = { one: '300.0101', two: '300.0202', three: '6.0303', chat: '300.0404', timed: '300.0505', left: '300.0606' }
const INTERRUPTED_LINE = '[Request interrupted by user for tool use]'
const TIMED = 'timed work zeta'
const SCHEDULED = 'SCHEDULED-IT-IS-SET'
const ASKED_FILE = 'asked-four.txt'
const READ_THE_CUT = 'THE-MODEL-READ-THE-CUT'
const KEPT = 'KEPT-THREE-FINISHED'
const LEFT_RUNNING = 'LEFT-SIX-RUNNING'
const CELL_DONE = 'CELL-FIVE-FINISHED'

const turns: ScriptedTurn[] = [
  { kind: 'text', text: `${READ_THE_CUT}: I read what the close left.`, whenSaid: 'what happened' },
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${SLEEP.two}`, description: 'the second long command' }, whenSaid: 'cut two' },
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${SLEEP.chat}`, description: 'the command stopped in its own chat' }, whenSaid: 'stop chat' },
  { kind: 'tool_use', name: 'CronCreate', input: { delayMinutes: 1, prompt: TIMED, title: 'the timed work' }, whenSaid: 'schedule it' },
  { kind: 'text', text: `${SCHEDULED}: the work is set for a minute from now.`, whenSaid: 'schedule it' },
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${SLEEP.timed}`, description: 'the timed long command' }, whenBody: TIMED },
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${SLEEP.one}`, description: 'the first long command' }, whenSaid: 'cut one' },
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${SLEEP.three}`, description: 'the short command' }, whenSaid: 'keep three' },
  { kind: 'text', text: `${KEPT}: the command ended and I read its result.`, whenSaid: 'keep three' },
  { kind: 'tool_use', name: 'Bash', input: { command: `touch ${ASKED_FILE}`, description: 'the command that asks first' }, whenSaid: 'ask four' },
  { kind: 'tool_use', name: 'Bash', input: { command: `sleep ${SLEEP.left}`, description: 'the command that outlasts its turn', run_in_background: true }, whenSaid: 'leave six' },
  { kind: 'text', text: `${LEFT_RUNNING}: the command runs on.`, whenSaid: 'leave six' },
  { kind: 'tool_use', name: 'Eval', input: { language: 'py', code: 'print(6 * 7)' }, whenSaid: 'cell five' },
  { kind: 'text', text: `${CELL_DONE}: the cell ran.`, whenSaid: 'cell five' },
  handoffTurn(NOTE),
  { kind: 'hang', deltas: ['A note that is never '], whenBody: HANDOFF_ASK_MARK },
  { kind: 'text', text: `${AFTER_NOTE}: I read the note.`, whenSaid: 'after note' },
  { kind: 'text', text: `${LATER}: I read where things stand.`, whenSaid: 'later words' },
  ...Array.from({ length: 8 }, (_, i): ScriptedTurn => ({ kind: 'text', text: `close drive ${i}`, whenBody: TITLE_ASK_MARK })),
  ...Array.from({ length: 6 }, (_, i): ScriptedTurn => ({ kind: 'text', text: `UNSCRIPTED-REPLY-${i}` })),
]

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'last-window-close-')))
const HOME = join(SCRATCH, 'home')
const FOLDER_ABOVE = join(SCRATCH, 'above')
const WORK = join(FOLDER_ABOVE, 'work')
const WORKTREE = join(WORK, '.mercury', 'worktrees', 'beside')
const OTHER = join(SCRATCH, 'other')
for (const dir of [HOME, WORK, OTHER]) mkdirSync(dir, { recursive: true })
for (const args of [['init', '-q', '-b', 'main'], ['commit', '-q', '--allow-empty', '-m', 'one'], ['worktree', 'add', '-q', '-b', 'beside', WORKTREE]]) {
  const ran = runGit(['-c', 'user.email=proof@example.test', '-c', 'user.name=proof', '-c', 'commit.gpgsign=false', ...args], { cwd: WORK, env: hermeticGitEnv(SCRATCH) })
  if (ran.state !== 'ok') throw new Error(`git ${args.join(' ')} in the scratch project: ${JSON.stringify(ran)}`)
}
const otherMade = runGit(['init', '-q', '-b', 'main'], { cwd: OTHER, env: hermeticGitEnv(SCRATCH) })
if (otherMade.state !== 'ok') throw new Error(`git init in the other scratch project: ${JSON.stringify(otherMade)}`)
seedFirstRun(HOME, [WORK, WORKTREE, FOLDER_ABOVE, OTHER])
writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(sleep *)', 'Eval', 'CronCreate'] } }))
const HANGING_GH = join(SCRATCH, 'hanging-gh.mjs')
const TAILSCALE = standInTailscale(SCRATCH)
writeFileSync(HANGING_GH, "if (process.argv[2] === 'auth') process.exit(0)\nsetInterval(() => {}, 1 << 30)\n")
const api = await startFixtureApi(turns)

function windowEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^MERCURY(?:_|$)|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$|^NODE_OPTIONS$|^WT_SESSION$|^WT_PROFILE_ID$|^TERM_PROGRAM|^MSYSTEM$|^ConEmuANSI$|^AGENT$|^AI_AGENT$/.test(key)) delete env[key]
  }
  return {
    ...env,
    MERCURY_CONFIG_DIR: HOME,
    MERCURY_DAEMON_DIR: join(HOME, 'daemon'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_AGY_PATH: 'none',
    MERCURY_UPDATE_NOTICE: '1',
    MERCURY_UPDATE_CHANNEL_REPO: 'Whq02/MercuryCLI',
    MERCURY_GH_CMD: JSON.stringify([NODE, HANGING_GH]),
    ...TAILSCALE.env,
    MERCURY_NPM_REGISTRY_BASE: 'http://127.0.0.1:9',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_VSHOT_BUDGET_SCALE: String(vshotBudgetScale()),
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: api.url,
    TERM: 'xterm-256color',
  }
}

if (WINDOWS) {
  const { resolveTerminalProfile } = await import('../../src/screen/renderer/terminal-session/terminalProfile.ts')
  const classicConsole = resolveTerminalProfile({ env: windowEnv(), platform: 'win32', isTTY: true, syncOutput: false, modernWindowsHost: false })
  const config = join(HOME, '.mercury.json')
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>), terminalChecksContinued: { [classicConsole.kind]: true } }))
}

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

type WorkerRecord = { sessionId: string; pid?: number; parkedAt?: number; parkedBy?: string; parkReason?: string; endedAt?: number; permissionMode?: string; lastTurnSettledAt?: number }
function readJson<T>(path: string, absent: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return absent
  }
}
const workers = (): WorkerRecord[] => Object.values(readJson<{ workers?: Record<string, WorkerRecord> }>(join(HOME, 'daemon', 'concourse-workers.json'), {}).workers ?? {})
const daemonPid = (): number | null => readJson<{ pid?: number }>(join(HOME, 'daemon', 'daemon.json'), {}).pid ?? null
const asksOf = (sessionId: string): unknown[] => readJson<{ asks?: unknown[] }>(join(HOME, 'daemon', 'session-asks', `${sessionId}.json`), {}).asks ?? []

function transcripts(): Map<string, string> {
  const found = new Map<string, string>()
  const projects = join(HOME, 'projects')
  for (const project of existsSync(projects) ? readdirSync(projects) : []) {
    for (const name of readdirSync(join(projects, project))) {
      if (/^[0-9a-f-]{36}\.jsonl$/.test(name)) found.set(name.slice(0, -6), readFileSync(join(projects, project, name), 'utf8'))
    }
  }
  return found
}
const sessionSaid = (words: string): string | null => [...transcripts()].find(([, text]) => text.includes(`"${words}"`))?.[0] ?? null
const transcriptOf = (sessionId: string | null): string => (sessionId === null ? '' : (transcripts().get(sessionId) ?? ''))
const recordOf = (sessionId: string | null): WorkerRecord | undefined => workers().find(rec => rec.sessionId === sessionId && rec.endedAt === undefined)

function leftBehindBy(sessionId: string | null): { drafts: string[]; cutWrites: string[]; writerLocks: string[] } {
  const draftsAt = join(HOME, 'drafts')
  const pages = existsSync(draftsAt) ? readdirSync(draftsAt) : []
  const drafts = pages.flatMap(name => {
    if (!name.endsWith('.json') || name.startsWith('.')) return []
    const page = readJson<Record<string, { text?: string }>>(join(draftsAt, name), {})
    return sessionId !== null && sessionId in page ? [JSON.stringify(page[sessionId]?.text ?? null)] : []
  })
  const projects = join(HOME, 'projects')
  const writerLocks = (existsSync(projects) ? readdirSync(projects) : []).flatMap(project => readdirSync(join(projects, project)).filter(name => name === `${sessionId}.jsonl.writer.lock`))
  const cutWrites = [...pages.filter(name => name.endsWith('.tmp')), ...readdirSync(HOME).filter(name => name.startsWith('.concourse-draft.json.') && name.endsWith('.tmp'))]
  return { drafts, cutWrites, writerLocks }
}

type LedgerRow = { sessionId: string; ordinal: number; askedAt?: string | null; handoff: { text: string; workedAfter?: true } | null }
function ledgerRow(sessionId: string | null): LedgerRow | undefined {
  const projects = join(HOME, 'projects')
  return (existsSync(projects) ? readdirSync(projects) : [])
    .flatMap(project => {
      const file = join(projects, project, 'lineage', 'ledger.jsonl')
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as LedgerRow) : []
    })
    .findLast(row => row.sessionId === sessionId)
}
const requestSaying = (words: string): string => messageRequests().find(raw => raw.includes(`"${words}"`) && !raw.includes('"tool_result"')) ?? ''
const lineageOf = (request: string): string => request.slice(request.indexOf('# Lineage'), request.indexOf('# Lineage') + 900)
const parkOf = (sessionId: string | null): string => {
  const rec = recordOf(sessionId)
  return rec === undefined ? 'no record' : `parked at ${rec.parkedAt ?? 'never'} by ${rec.parkedBy ?? 'nobody'}, reason ${rec.parkReason ?? 'none'}`
}

function windowPids(): number[] {
  const dir = join(HOME, 'sessions')
  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter(name => /^\d+\.json$/.test(name))
    .filter(name => readJson<{ kind?: string }>(join(dir, name), {}).kind === 'interactive')
    .map(name => Number(name.slice(0, -5)))
}

const PTY_HOLDER = [
  'import fcntl, os, pty, select, struct, sys, termios',
  'pid, master = pty.fork()',
  'if pid == 0:',
  '    os.execv(sys.argv[1], sys.argv[1:])',
  "fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))",
  'while True:',
  '    ready, _, _ = select.select([master, sys.stdin], [], [], 0.2)',
  '    if master in ready:',
  '        try:',
  '            if not os.read(master, 65536):',
  '                break',
  '        except OSError:',
  '            break',
  '    if sys.stdin in ready:',
  '        os.close(master)',
  '        break',
  'os.waitpid(pid, 0)',
  '',
].join('\n')

const CLOSE_BUTTON = (pid: number): string =>
  [
    "$api = Add-Type -Name Console -Namespace CloseButton -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool FreeConsole(); [DllImport(\"kernel32.dll\")] public static extern bool AttachConsole(uint pid); [DllImport(\"kernel32.dll\")] public static extern System.IntPtr GetConsoleWindow(); [DllImport(\"user32.dll\")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr w, System.IntPtr l);'",
    '[void]$api::FreeConsole()',
    `if (-not $api::AttachConsole(${pid})) { exit 2 }`,
    '$window = $api::GetConsoleWindow()',
    '[void]$api::FreeConsole()',
    'if ($window -eq [IntPtr]::Zero) { exit 3 }',
    'if ($api::PostMessage($window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { exit 0 } else { exit 4 }',
  ].join('; ')

type Window = { pid: number; close(): void }
const holders: ChildProcess[] = []

async function openWindow(prompt?: string, cwd = WORK): Promise<Window | null> {
  const known = new Set(windowPids())
  const argv = [NODE, DIST, ...(prompt === undefined ? [] : [prompt])]
  const holder = WINDOWS
    ? spawn(join(SYSTEM32, 'conhost.exe'), argv, { cwd, env: windowEnv(), windowsHide: true, stdio: 'ignore' })
    : spawn(driver.python, ['-c', PTY_HOLDER, ...argv], { cwd, env: windowEnv(), stdio: ['pipe', 'ignore', 'inherit'] })
  holders.push(holder)
  let pid: number | undefined
  await until(() => (pid = windowPids().find(candidate => !known.has(candidate) && alive(candidate))) !== undefined, 60_000)
  if (pid === undefined) return null
  const opened = pid
  return {
    pid: opened,
    close: () => {
      if (!WINDOWS) {
        holder.stdin?.end('close\n')
        return
      }
      const pressed = spawnSync(join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', CLOSE_BUTTON(opened)], { windowsHide: true, encoding: 'utf8' })
      if (pressed.status !== 0) console.log(`  the close button was not pressed: status ${pressed.status} ${pressed.stderr ?? ''}`)
    },
  }
}

type Grid = Array<Array<{ c?: string }>>
type Send = { awaitText?: string; requireAwait?: boolean; awaitSettleTicks?: number; afterPrevTicks?: number; data: string; mark?: string }
type Drive = { frame: (label?: string) => string; endReason: string; engine: string }
const textOf = (grid: Grid | undefined): string => (grid ?? []).map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd()).join('\n')
const tail = (text: string): string => text.split('\n').filter(Boolean).slice(-6).join(' / ')
const typed = (words: string): Send[] => [{ afterPrevTicks: 2, data: words }, { afterPrevTicks: 2, data: '\r' }]
const awaited = (text: string, data: string, mark?: string): Send => ({ awaitText: text, requireAwait: true, awaitSettleTicks: 3, data, ...(mark === undefined ? {} : { mark }) })

async function driveWindow(name: string, sends: Send[]): Promise<Drive> {
  const out = join(SCRATCH, `${name}-capture.json`)
  const config = join(SCRATCH, `${name}-config.json`)
  writeFileSync(config, JSON.stringify({ argv: [NODE, DIST], cwd: WORK, cols: 120, rows: 40, out, total: 600, sends }))
  const engine = await new Promise<string>(done => {
    const child = spawn(driver.python, [ENGINE, config], { cwd: REPO, env: windowEnv(), windowsHide: true })
    let text = ''
    child.stdout.on('data', chunk => (text += String(chunk)))
    child.stderr.on('data', chunk => (text += String(chunk)))
    const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(180_000))
    child.on('close', code => {
      clearTimeout(timer)
      done(`engine ${code}: ${text.slice(-300)}`)
    })
  })
  const capture = readJson<{ grid?: Grid; marks?: Array<{ label: string; grid: Grid }>; endReason?: string }>(out, {})
  const marks = new Map((capture.marks ?? []).map(mark => [mark.label, textOf(mark.grid)] as const))
  return { frame: label => (label === undefined ? textOf(capture.grid) : (marks.get(label) ?? '')), endReason: capture.endReason ?? 'none', engine }
}

const nothingOfItLives = (pids: ReadonlyArray<number | null | undefined>): Promise<boolean> => until(() => pids.every(pid => !alive(pid)) && running(SCRATCH) === 0, 15_000)
const messageRequests = (): string[] => api.requests.filter(request => request.method === 'POST' && !request.raw.includes(TITLE_ASK_MARK)).map(request => request.raw)

try {
  console.log('§1 one window, a command running, the close button')
  const first = await openWindow('cut one')
  check('the window starts and its command is running', first !== null && (await until(() => running(SLEEP.one) > 0, 60_000)), `window ${first?.pid}`)
  const firstSession = sessionSaid('cut one')
  const firstDaemon = daemonPid()
  const firstRunner = recordOf(firstSession)?.pid
  console.log(`  update-check children in flight at the close: ${running(HANGING_GH)}`)
  first?.close()
  check('the command is gone within ten seconds of the close', await until(() => running(SLEEP.one) === 0, 10_000), `${running(SLEEP.one)} process(es) still carry sleep ${SLEEP.one}`)
  check('the window, the runner and the daemon are gone', await nothingOfItLives([first?.pid, firstRunner, firstDaemon]), `window ${alive(first?.pid)} runner ${alive(firstRunner)} daemon ${alive(firstDaemon)}`)
  check(`the session's record reads "${STOPPED}"`, recordOf(firstSession)?.parkReason === STOPPED, parkOf(firstSession))
  check('the transcript holds the command\'s result as the model will read it', transcriptOf(firstSession).includes(CUT_RESULT), 'no such result in the transcript')
  check('the transcript holds the turn\'s line', transcriptOf(firstSession).includes(CUT_LINE), 'no such line in the transcript')
  const requestsAtClose = messageRequests().length

  console.log('§2 the person comes back: the row, one key, and what the model reads')
  console.log('§3 a working session: ctrl+c in its own chat, then the board and ctrl+c twice')
  const back = await driveWindow('back', [
    awaited('Session Manager', '\x1b[B\x1b[B\x1b[B'),
    { afterPrevTicks: 2, data: '\r' },
    awaited(`${STOPPED} · ↵ brings it back`, '\r', 'manager'),
    awaited('Type a prompt', '', 'resumed'),
    ...typed('what happened'),
    awaited(READ_THE_CUT, '', 'answered'),
    ...typed('stop chat'),
    awaited('Running 1 bash command', '\x03', 'chat-working'),
    { afterPrevTicks: 3, data: '', mark: 'chat-first' },
    { afterPrevTicks: 35, data: '', mark: 'chat-lapsed' },
    ...typed('cut two'),
    awaited('Running 1 bash command', '\x1b[1;2D', 'working'),
    awaited('needs you', '\x03', 'board'),
    { afterPrevTicks: 3, data: '', mark: 'after-first' },
    { afterPrevTicks: 1, data: '\x03', mark: 'second' },
  ])
  check(`the Session Manager says "${STOPPED}" of the session`, back.frame('manager').includes(STOPPED), `${back.engine} · ${tail(back.frame('manager') || back.frame())}`)
  check('one key brings it back, and its chat says the window closed', back.frame('resumed').includes('the window closed'), tail(back.frame('resumed')))
  const sinceClose = messageRequests().slice(requestsAtClose)
  check('nothing ran again by itself: the first request after the close carries the person\'s next words', sinceClose[0]?.includes('what happened') === true && running(SLEEP.one) === 0, `${sinceClose.length} request(s) since the close`)
  check('the model is sent the cut command\'s result', sinceClose[0]?.includes(CUT_RESULT) === true, 'the request does not carry it')
  check('ctrl+c in the working session\'s own chat stops its turn, as it always has: the command is gone and the record says the person interrupted it', running(SLEEP.chat) === 0 && transcriptOf(firstSession).includes(INTERRUPTED_LINE), `${running(SLEEP.chat)} process(es) still carry sleep ${SLEEP.chat}; the transcript holds the line: ${transcriptOf(firstSession).includes(INTERRUPTED_LINE)}`)
  check(`the line that press draws reads "${FIRST_PRESS}" and counts no session: the one it has just stopped is not one a second press would stop`, back.frame('chat-first').includes(FIRST_PRESS) && !back.frame('chat-first').includes('and stop'), tail(back.frame('chat-first')))
  check('that press alone closes nothing: once the line has gone the chat takes the next words', !back.frame('chat-lapsed').includes(FIRST_PRESS) && back.frame('working').includes('Running 1 bash command'), tail(back.frame('chat-lapsed')))
  check(`from the board, with a session at work, the second-press line reads "${SECOND_PRESS}"`, back.frame('after-first').includes(SECOND_PRESS), tail(back.frame('after-first')))
  check('the second press closes Mercury', back.endReason === 'eof', `endReason ${back.endReason}`)
  check('its command is gone within ten seconds', await until(() => running(SLEEP.two) === 0, 10_000), `${running(SLEEP.two)} process(es) still carry sleep ${SLEEP.two}`)
  check('nothing of it lives', await nothingOfItLives([recordOf(firstSession)?.pid, daemonPid()]))
  check(`the record reads "${STOPPED}" again`, recordOf(firstSession)?.parkReason === STOPPED, parkOf(firstSession))

  console.log('§4 the close button on a window whose session is idle, another window open elsewhere')
  const idle = await openWindow(undefined, WORKTREE)
  const timer = await openWindow('schedule it', OTHER)
  check('both windows start, and the session schedules its work and falls idle', idle !== null && timer !== null && (await until(() => transcriptOf(sessionSaid('schedule it')).includes(SCHEDULED), 90_000)), `window ${timer?.pid}`)
  const timedSession = sessionSaid('schedule it')
  const idleRunner = recordOf(timedSession)?.pid
  timer?.close()
  check('the window and its runner are gone within fifteen seconds, and the daemon stays for the window that is open', (await until(() => !alive(timer?.pid) && !alive(idleRunner), 15_000)) && alive(daemonPid()) && alive(idle?.pid), `window ${alive(timer?.pid)} runner ${alive(idleRunner)} daemon ${alive(daemonPid())}`)
  check('its record reads parked, with no reason, and nothing in its transcript speaks of a cut', (await until(() => recordOf(timedSession)?.parkedAt !== undefined, 15_000)) && recordOf(timedSession)?.parkReason === undefined && !transcriptOf(timedSession).includes(CUT_LINE), parkOf(timedSession))

  console.log('§5 two windows on one project, one of them in a worktree of it: the close button on the one whose session works')
  const worker = await openWindow('keep three')
  check('both windows start and the command is running', idle !== null && worker !== null && (await until(() => running(SLEEP.three) > 0, 60_000)))
  const sharedDaemon = daemonPid()
  const afterTheClose = requestSaying('keep three')
  check('the session that starts next on the project is told how the last one ended and what it was last asked, and is given no note: none was asked for', /The last session \(1\) ended [^,]+, stopped: window closed\./.test(afterTheClose) && afterTheClose.includes('Its last request was \\"cut two\\".') && !afterTheClose.includes('The note the last session left'), lineageOf(afterTheClose))
  worker?.close()
  check('the command ends on its own and the model reads its result', await until(() => transcriptOf(sessionSaid('keep three')).includes(KEPT), 30_000), 'the closing sentence never reached the transcript')
  check('the daemon is the same one, and the other window is open', alive(sharedDaemon) && daemonPid() === sharedDaemon && alive(idle?.pid), `daemon ${sharedDaemon} alive ${alive(sharedDaemon)}, now ${daemonPid()}`)
  check('the session is not marked stopped', recordOf(sessionSaid('keep three'))?.parkReason !== STOPPED, parkOf(sessionSaid('keep three')))

  console.log('§6 a card is waiting when the last window on its project closes, a window on the folder above still open')
  const elsewhere = await openWindow(undefined, FOLDER_ABOVE)
  idle?.close()
  const asker = await openWindow('ask four')
  let askSession: string | null = null
  check('the windows start and the card waits', elsewhere !== null && asker !== null && (await until(() => (askSession = sessionSaid('ask four')) !== null && asksOf(askSession).length === 1, 60_000)))
  const askRunner = recordOf(askSession)?.pid
  asker?.close()
  check('the ask is withdrawn', await until(() => askSession !== null && asksOf(askSession).length === 0, 15_000), JSON.stringify(askSession === null ? null : asksOf(askSession)))
  check('its runner is gone, though a window is open on the folder above', await until(() => !alive(asker?.pid) && !alive(askRunner), 15_000) && alive(elsewhere?.pid), `window ${alive(asker?.pid)} runner ${alive(askRunner)} window above ${alive(elsewhere?.pid)}`)
  check(`its record reads "${STOPPED}"`, await until(() => recordOf(askSession)?.parkReason === STOPPED, 15_000), parkOf(askSession))
  check('the call is recorded as not run, in words the model reads', transcriptOf(askSession).includes(NOT_ANSWERED), 'no such result in the transcript')
  check('the command never ran', !existsSync(join(WORK, ASKED_FILE)))
  check('the daemon is still the same one, for the window that is open', alive(sharedDaemon) && daemonPid() === sharedDaemon, `daemon ${sharedDaemon} alive ${alive(sharedDaemon)}, now ${daemonPid()}`)

  console.log('§7 a command that outlasts its turn, then the last window on its project closes')
  const leaver = await openWindow('leave six')
  check('the window starts, its turn settles and the command it started runs on', leaver !== null && (await until(() => transcriptOf(sessionSaid('leave six')).includes(LEFT_RUNNING) && recordOf(sessionSaid('leave six'))?.lastTurnSettledAt !== undefined && running(SLEEP.left) > 0, 90_000)), `${running(SLEEP.left)} process(es) carry sleep ${SLEEP.left}; settled at ${recordOf(sessionSaid('leave six'))?.lastTurnSettledAt ?? 'never'}`)
  const leftSession = sessionSaid('leave six')
  leaver?.close()
  check('the command is gone within fifteen seconds of that close, and the daemon stays for the window that is open', (await until(() => running(SLEEP.left) === 0 && recordOf(leftSession)?.parkedAt !== undefined, 15_000)) && alive(sharedDaemon) && daemonPid() === sharedDaemon, `${running(SLEEP.left)} process(es) still carry sleep ${SLEEP.left}; ${parkOf(leftSession)}`)
  check(`its record reads "${STOPPED}": work was stopped, though no turn was there to cut`, recordOf(leftSession)?.parkReason === STOPPED && !transcriptOf(leftSession).includes(CUT_LINE), parkOf(leftSession))

  console.log('§8 a scheduled turn that no window holds, then the last window of all closes')
  check('the scheduled turn starts with no window on its project, and its command runs', (await until(() => running(SLEEP.timed) > 0, 200_000)) && recordOf(timedSession)?.parkedAt === undefined, parkOf(timedSession))
  const timedRunner = recordOf(timedSession)?.pid
  elsewhere?.close()
  check('its command is gone within ten seconds of that close', await until(() => running(SLEEP.timed) === 0, 10_000), `${running(SLEEP.timed)} process(es) still carry sleep ${SLEEP.timed}`)
  check('with the last window closed nothing of it lives', await nothingOfItLives([elsewhere?.pid, timedRunner, sharedDaemon]), `window ${alive(elsewhere?.pid)} runner ${alive(timedRunner)} daemon ${alive(sharedDaemon)}`)
  check('its last request is kept as the words that were scheduled, without the sentence Mercury puts before them', transcriptOf(timedSession).includes(`"lastPrompt":"${TIMED}"`), (/"lastPrompt":"[^"]{0,120}/.exec(transcriptOf(timedSession).slice(-6000)) ?? ['no last request in the transcript'])[0])
  check(`its record reads "${STOPPED}", and its transcript holds the cut as the model will read it`, recordOf(timedSession)?.parkReason === STOPPED && transcriptOf(timedSession).includes(CUT_RESULT) && transcriptOf(timedSession).includes(CUT_LINE), parkOf(timedSession))

  console.log('§9 an idle session that ran an Eval cell: /handoff, the session it gives birth to, then /exit')
  const cell = await driveWindow('cell', [
    awaited('Session Manager', '\x1b[B\x1b[B\x1b[B'),
    { afterPrevTicks: 2, data: '\r' },
    awaited('needs you', 'n', 'manager'),
    awaited('Type a prompt', '', 'new'),
    ...typed('cell five'),
    awaited(CELL_DONE, '', 'idle'),
    { afterPrevTicks: 3, data: SHIFT_TAB },
    { afterPrevTicks: 3, data: SHIFT_TAB },
    { afterPrevTicks: 3, data: SHIFT_TAB },
    { afterPrevTicks: 8, data: '', mark: 'flowed' },
    ...typed('/handoff'),
    awaited(STARTED_FROM, '', 'born'),
    ...typed('/handoff'),
    awaited(NOTHING_ASKED, '', 'unasked'),
    ...typed('after note'),
    awaited(AFTER_NOTE, '', 'after'),
    ...typed('/handoff'),
    { afterPrevTicks: 15, data: '', mark: 'asking' },
    { afterPrevTicks: 1, data: '\x1b' },
    awaited(STOPPED_BEFORE, '', 'stopped'),
    ...typed('/exit'),
  ])
  const cellSession = sessionSaid('cell five')
  const bornSession = sessionSaid('after note')
  check('no card is shown for the session whose runner is gone', cell.frame('manager').includes('needs you · 0'), `${cell.engine} · ${tail(cell.frame('manager') || cell.frame())}`)
  check('the cell ran and the turn ended', cell.frame('idle').includes(CELL_DONE), tail(cell.frame('idle') || cell.frame()))
  check('/handoff keeps the note exactly as the model wrote it, with the session that wrote it', ledgerRow(cellSession)?.handoff?.text === NOTE && ledgerRow(cellSession)?.handoff?.workedAfter === undefined, JSON.stringify(ledgerRow(cellSession)?.handoff ?? null))
  check(`and ends that session for a fresh one, whose first line reads "${STARTED_FROM}<the time> (${NOTE.length} characters)."`, new RegExp(`${STARTED_FROM}\\d\\d:\\d\\d \\(${NOTE.length} characters\\)\\.`).test(cell.frame('born')) && bornSession !== null && bornSession !== cellSession && recordOf(cellSession)?.parkedAt !== undefined, `${tail(cell.frame('born') || cell.frame())} · the first session: ${parkOf(cellSession)}`)
  check(`the fresh session keeps the mode the first was put in by shift+tab three times: both footers read "${FLOW_ON}", and its record's permissionMode is flow`, cell.frame('flowed').includes(FLOW_ON) && cell.frame('born').includes(FLOW_ON) && recordOf(bornSession)?.permissionMode === 'flow', `before /handoff: ${tail(cell.frame('flowed'))} · after: ${tail(cell.frame('born'))} · record: ${String(recordOf(bornSession)?.permissionMode)}`)
  check(`in a session that has asked the model nothing, /handoff keeps nothing and says "${NOTHING_ASKED}"`, cell.frame('unasked').includes(NOTHING_ASKED), tail(cell.frame('unasked')))
  const afterTheNote = requestSaying('after note')
  check('the fresh session\'s first request carries the note with the time it was written, and the two lines of the session that left it, which ended as this one started and is not told of as a session still open', afterTheNote.includes(NOTE) && /## The note the last session left \(session \d+, written \d{4}-\d\d-\d\d \d\d:\d\d /.test(afterTheNote) && /The last session \(\d+\) ended as this one started, done\./.test(afterTheNote) && !afterTheNote.includes('Another session of this work has been live') && !afterTheNote.includes('without closing') && afterTheNote.includes('Its last request was \\"cell five\\".'), lineageOf(afterTheNote))
  check(`while the note is asked for the working line reads "${WRITING_THE_NOTE}", and the fresh session's screen does not`, cell.frame('asking').includes(WRITING_THE_NOTE) && !cell.frame('born').includes(WRITING_THE_NOTE), `asking: ${tail(cell.frame('asking'))} · the fresh session: ${tail(cell.frame('born'))}`)
  check(`Esc while the note is asked for keeps nothing, says "${STOPPED_BEFORE}", and the session stays`, cell.frame('stopped').includes(STOPPED_BEFORE) && ledgerRow(bornSession)?.handoff === null, `${tail(cell.frame('stopped') || cell.frame())} · asking: ${tail(cell.frame('asking'))}`)
  check('/exit leaves at once with its plain farewell: nothing of a working session, nothing of a note', cell.endReason === 'eof' && cell.frame().includes(PLAIN_FAREWELL) && !cell.frame().includes('working session') && !/note kept|for the next session/i.test(cell.frame().split('\n').slice(-4).join('\n')), `endReason ${cell.endReason} · ${tail(cell.frame())}`)
  check('no close, no ctrl+c and no /exit of this proof asked the model for a note: the two asks it saw are the two /handoff made', api.requests.filter(request => isHandoffRequest(request)).length === 2, `${api.requests.filter(request => isHandoffRequest(request)).length} note request(s)`)
  check('within fifteen seconds nothing of it lives, whatever the session still held', await nothingOfItLives([recordOf(bornSession)?.pid, daemonPid()]), commandLines().filter(line => line.includes(SCRATCH)).join(' | ').slice(0, 400))
  check('its record reads parked, with no reason', recordOf(bornSession)?.parkedAt !== undefined && recordOf(bornSession)?.parkReason === undefined, parkOf(bornSession))

  console.log('§10 a session that starts after work was done')
  const later = await driveWindow('later', [
    awaited('Session Manager', '\x1b[B\x1b[B\x1b[B'),
    { afterPrevTicks: 2, data: '\r' },
    awaited('needs you', 'n', 'manager'),
    awaited('Type a prompt', '', 'new'),
    ...typed('later words'),
    awaited(LATER, '', 'answered'),
    ...typed('/exit'),
  ])
  const afterWork = requestSaying('later words')
  check('it is given no note as the last session\'s: the last session that asked the model anything left none, and the note that work followed is at most offered as an earlier note, with its session and the time it was written', later.frame('answered').includes(LATER) && afterWork.includes('# Lineage') && !afterWork.includes('The note the last session left') && (!afterWork.includes(NOTE) || /## An earlier note left \(session \d+, \d{4}-\d\d-\d\d \d\d:\d\d /.test(afterWork)), `${lineageOf(afterWork)} · ${(/## An earlier note left[^#]{0,200}/.exec(afterWork) ?? ['no earlier note offered'])[0]}`)
  check('and it is told of that session: how it ended and what it was last asked', /The last session \(\d+\) ended [^,]+, (done|stopped by the person)\./.test(afterWork) && afterWork.includes('Its last request was \\"after note\\".'), lineageOf(afterWork))
  check('the session that left the note and the one born of it are both in the ledger as sessions that asked the model', typeof ledgerRow(cellSession)?.askedAt === 'string' && typeof ledgerRow(bornSession)?.askedAt === 'string', JSON.stringify([ledgerRow(cellSession)?.askedAt ?? null, ledgerRow(bornSession)?.askedAt ?? null]))
  check('it leaves by /exit, and within fifteen seconds nothing of it lives', later.endReason === 'eof' && (await nothingOfItLives([recordOf(sessionSaid('later words'))?.pid, daemonPid()])), `endReason ${later.endReason}`)
  const leftByLater = leftBehindBy(sessionSaid('later words'))
  check('and it finished leaving: no draft is kept for its session (the /exit it typed is not one), no writer lock of its session is left, and no window of this drive left a write of the drafts or of the cockpit’s draft cut half way', JSON.stringify(leftByLater) === JSON.stringify({ drafts: [], cutWrites: [], writerLocks: [] }), JSON.stringify(leftByLater))

  console.log('§11 the phone’s door open with a phone paired: the last window closes and the daemon stays; the phone unpaired, it leaves')
  const doorPort = await new Promise<number>(found => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => found(port))
    })
  })
  const doorAt = `http://127.0.0.1:${doorPort}`
  const phoneApp = join(SCRATCH, 'phone-app')
  mkdirSync(phoneApp)
  writePhoneApp(phoneApp, '<!doctype html><title>the close drive</title>')
  writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(sleep *)', 'Eval', 'CronCreate'] }, phone: { port: doorPort, app: phoneApp } }))
  const kept = await openWindow()
  const keptDaemon = (await until(() => alive(daemonPid()), 60_000)) ? daemonPid() : null
  const verb = (frame: Record<string, unknown>): Promise<{ ok?: boolean; error?: string; door?: { state?: string; setUp?: string }; result?: { removed?: boolean } }> =>
    ask(readJson<{ controlSock?: string }>(join(HOME, 'daemon', 'daemon.json'), {}).controlSock ?? '', { proto: MERCURY_DAEMON_PROTO, auth: readFileSync(join(HOME, 'daemon', 'control.key'), 'utf8').trim(), ...frame })
  const doorOpened = await verb({ op: 'phone-door', do: 'open', agreed: true })
  const pairedPhone = await fetch(doorAt + PAIRING_PATH, { method: 'POST', headers: { Origin: doorAt, 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'close-drive-phone', code: new URLSearchParams(new URL(doorOpened.door?.setUp ?? doorAt).hash.slice(1)).get('pair') }) })
  check('a window opens, the door is opened and a phone pairs', kept !== null && keptDaemon !== null && doorOpened.door?.state === 'open' && pairedPhone.status === 204, JSON.stringify({ window: kept?.pid, daemon: keptDaemon, door: doorOpened.door?.state ?? doorOpened.error, paired: pairedPhone.status }))
  kept?.close()
  const windowGone = await until(() => !alive(kept?.pid), 15_000)
  const left = await until(() => !alive(keptDaemon), 12_000)
  const answers = left ? 0 : (await fetch(`${doorAt}/`).catch(() => null))?.status ?? 0
  check('the last window closed, the daemon is still there twelve seconds on and the door still answers', windowGone && !left && answers === 200, JSON.stringify({ windowGone, daemonLeft: left, answers }))
  const unpaired = left ? null : await verb({ op: 'phone-door', do: 'act', name: 'unpair', params: { device: 'close-drive-phone' } })
  check('the phone unpaired with no window open, the daemon leaves within fifteen seconds', unpaired?.result?.removed === true && (await until(() => !alive(keptDaemon), 15_000)), JSON.stringify({ unpaired, daemonAlive: alive(keptDaemon) }))
} finally {
  await api.close()
  for (const holder of holders) {
    if (childEnded(holder)) continue
    if (WINDOWS && holder.pid !== undefined) spawnSync(join(SYSTEM32, 'taskkill.exe'), ['/T', '/F', '/PID', String(holder.pid)], { stdio: 'ignore', windowsHide: true })
    else holder.kill('SIGKILL')
  }
  for (const pid of [daemonPid(), ...workers().map(rec => rec.pid)]) {
    if (!alive(pid)) continue
    try {
      process.kill(pid!, 'SIGKILL')
    } catch {
      continue
    }
  }
  removeScratch(SCRATCH)
}

console.log('\n============================================================')
console.log(failures === 0 ? ' ✅ THE LAST WINDOW ON A PROJECT STOPS ITS WORK AND SAYS SO' : ` ❌ ${failures} LAST-WINDOW-CLOSE CHECK(S) FAILED — ${HINT}`)
console.log('============================================================')
process.exit(failures === 0 ? 0 : 1)
