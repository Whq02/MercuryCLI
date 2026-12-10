import { recordedSessionStarts, recordedToolShells } from '../../sessions/transcripts/concurrentSessions.js'
import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute } from 'node:path'
import { execFileNoThrow } from './execFileNoThrow.js'
import { holdingRunner } from '../host-os/peerMembership.js'

const ANCESTOR_DEPTH = 64
const READ_TIMEOUT_MS = 5000
const START_CLOCK_SLACK_MS = 2000

type ProcessRow = { ppid: number; group: number | null; session: number | null; startedAt: number | null }

const UNREADABLE = 'the processes that started it could not be read, so it cannot be told apart from a Mercury session'
const WINDOWS_TABLE = 'Get-CimInstance Win32_Process | ForEach-Object { "{0} {1} {2}" -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { "-" }) }'

function toolShellStamped(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MERCURY === '1' || env.AGENT === '1' || env.AI_AGENT === 'mercury' || env.MERCURY_HOOK_EVENT !== undefined
}

function secondsOf(elapsed: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(elapsed)
  if (match === null) return null
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)
}

const idOf = (value: string | undefined): number | null => {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

async function processTable(): Promise<Map<number, ProcessRow> | null> {
  const windows = process.platform === 'win32'
  const listed = windows
    ? await execFileNoThrow('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TABLE], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
    : await execFileNoThrow('ps', ['-A', '-o', 'pid=,ppid=,pgid=,sess=,etime='], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
  if (listed.code !== 0) return null
  const now = Date.now()
  const table = new Map<number, ProcessRow>()
  for (const line of listed.stdout.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/)
    const pid = Number(fields[0])
    if (!Number.isInteger(pid) || fields.length < (windows ? 3 : 5)) continue
    if (windows) {
      const created = Number(fields[2])
      table.set(pid, { ppid: Number(fields[1]), group: null, session: null, startedAt: Number.isFinite(created) ? created : null })
      continue
    }
    const seconds = secondsOf(fields[4]!)
    table.set(pid, { ppid: Number(fields[1]), group: idOf(fields[2]), session: idOf(fields[3]), startedAt: seconds === null ? null : now - seconds * 1000 })
  }
  return table.has(process.pid) ? table : null
}

function forebears(table: Map<number, ProcessRow>, from = process.pid): number[] {
  const chain: number[] = []
  for (let pid = table.get(from)?.ppid; pid !== undefined && pid > 0 && chain.length < ANCESTOR_DEPTH && !chain.includes(pid); pid = table.get(pid)?.ppid) chain.push(pid)
  return chain
}

const startedBy = (row: ProcessRow | undefined, recordedAt: number): boolean => row !== undefined && row.startedAt !== null && row.startedAt <= recordedAt + START_CLOCK_SLACK_MS

async function insideOf(table: Map<number, ProcessRow>, pid: number, helpersOfHome: () => Promise<ReadonlySet<number>>): Promise<string | null> {
  const chain = forebears(table, pid)
  const sessions = recordedSessionStarts()
  for (const forebear of chain) {
    const recorded = sessions.get(forebear)
    if (recorded === undefined) continue
    const row = table.get(forebear)
    if (row?.startedAt === null) return `it runs under process ${forebear}, which this home records as a Mercury session and whose start time could not be read`
    if (startedBy(row, recorded.startedAt)) return `it runs under Mercury session ${forebear}`
  }
  const own = table.get(pid)!
  const shells = recordedToolShells()
  for (const leader of new Set([own.group, own.session])) {
    if (leader === null) continue
    const recorded = shells.get(leader)
    if (recorded === undefined) continue
    const row = table.get(leader)
    if (row === undefined || row.startedAt === null || startedBy(row, recorded.at)) return `it was started from Mercury tool shell ${leader}`
  }
  const helpers = await helpersOfHome()
  const helper = chain.find(forebear => helpers.has(forebear))
  return helper === undefined ? null : `it runs under Mercury's background service ${helper}`
}

async function insideMercury(): Promise<string | null> {
  if (toolShellStamped()) return 'it runs in a Mercury tool shell or hook'
  const table = await processTable()
  if (table === null) return UNREADABLE
  return insideOf(table, process.pid, async () => {
    const { helperPidsOfHome } = await import('../../daemon/control/status.js')
    return new Set(await helperPidsOfHome())
  })
}

export type PeerProcess = { readonly pid: number; readonly startedAtMs: number }
export type PeerVerdict = { readonly inside: string | null; readonly session: string | null }

export type PeerJudge = { readonly helpers: ReadonlySet<number>; readonly runnerSession: (pid: number) => string | undefined }

export async function judgePeer(peer: PeerProcess, judge: PeerJudge): Promise<PeerVerdict> {
  const table = await processTable()
  if (table === null) return { inside: UNREADABLE, session: null }
  const row = table.get(peer.pid)
  if (row === undefined) return { inside: `process ${peer.pid} ended before it could be told apart from a Mercury session`, session: null }
  if (row.startedAt === null || Math.abs(row.startedAt - peer.startedAtMs) > START_CLOCK_SLACK_MS) return { inside: `process ${peer.pid} is not the process that connected: its number now names another process`, session: null }
  const held = holdingRunner()(peer.pid, forebears(table, peer.pid), judge.runnerSession)
  if (held !== undefined) return { inside: `it runs under runner ${held.runner} of this daemon`, session: held.session }
  return { inside: await insideOf(table, peer.pid, async () => judge.helpers), session: null }
}

function sessionIn(table: Map<number, ProcessRow>, pid: number): string | null {
  const own = table.get(pid)!
  const sessions = recordedSessionStarts()
  const held = (holder: number): string | undefined => {
    const recorded = sessions.get(holder)
    return recorded !== undefined && startedBy(table.get(holder), recorded.startedAt) ? recorded.sessionId : undefined
  }
  for (const forebear of forebears(table, pid)) {
    const sessionId = held(forebear)
    if (sessionId !== undefined) return sessionId
  }
  const shells = recordedToolShells()
  for (const leader of new Set([own.group, own.session])) {
    const recorded = leader === null ? undefined : shells.get(leader)
    const row = leader === null ? undefined : table.get(leader)
    if (recorded === undefined || (row !== undefined && row.startedAt !== null && !startedBy(row, recorded.at))) continue
    const sessionId = held(recorded.owner)
    if (sessionId !== undefined) return sessionId
  }
  return null
}

async function sessionOfProcess(pid: number): Promise<string | null> {
  const table = await processTable()
  return table === null || !table.has(pid) ? null : sessionIn(table, pid)
}

export async function processCommand(pid: number): Promise<string | null> {
  const read = process.platform === 'win32'
    ? await execFileNoThrow('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").Name`], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
    : await execFileNoThrow('ps', ['-o', 'args=', '-p', String(pid)], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
  const name = read.code === 0 ? read.stdout.trim().split(/\s+/)[0]!.split(/[\\/]/).pop() ?? '' : ''
  return name === '' ? null : name
}

export const callerSessionId = (): Promise<string | null> => sessionOfProcess(process.pid)

const wordsOf = (line: string): string[] => [...line.trim().matchAll(/"([^"]*)"|(\S+)/g)].map(word => word[1] ?? word[2]!)

async function argvsOf(pids: readonly number[]): Promise<Map<number, readonly string[]>> {
  const argvs = new Map<number, readonly string[]>()
  if (process.platform === 'linux') {
    for (const pid of pids) {
      try {
        argvs.set(pid, readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1))
      } catch {
        continue
      }
    }
    return argvs
  }
  if (process.platform === 'win32') {
    for (const pid of pids) {
      const read = await execFileNoThrow('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
      if (read.code === 0 && read.stdout.trim() !== '') argvs.set(pid, wordsOf(read.stdout))
    }
    return argvs
  }
  const read = await execFileNoThrow('ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
  for (const line of read.stdout.split('\n')) {
    const [pid, ...argv] = wordsOf(line)
    if (pid !== undefined && pids.includes(Number(pid))) argvs.set(Number(pid), argv)
  }
  return argvs
}

export async function processArgv(pid: number): Promise<readonly string[] | null> {
  return (await argvsOf([pid])).get(pid) ?? null
}

const SESSION_ROLES: ReadonlySet<string> = new Set(['runner', 'run', 'daemon'])

const realPath = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function sessionRoleIn(argv: readonly string[], bundle: { name: string; install: string }): string | undefined {
  for (const [at, word] of argv.entries()) {
    if (!isAbsolute(word) || basename(word) !== bundle.name) continue
    const role = argv[at + 1]
    if (role !== undefined && SESSION_ROLES.has(role) && dirname(dirname(realPath(word))) === bundle.install) return role
  }
  return undefined
}

export const sameProcess = (a: PeerProcess, b: PeerProcess): boolean => a.pid === b.pid && Math.abs(a.startedAtMs - b.startedAtMs) <= START_CLOCK_SLACK_MS

export async function hostRefusal(host: PeerProcess): Promise<string | null> {
  const entry = process.argv[1]
  if (entry === undefined || !isAbsolute(entry)) return 'cannot be told apart from one started inside a session: this window cannot name its own program'
  const own = realPath(entry)
  const bundle = { name: basename(own), install: dirname(dirname(own)) }
  const table = await processTable()
  if (table === null) return `cannot be told apart from one started inside a session: ${UNREADABLE}`
  const row = table.get(host.pid)
  if (row === undefined || row.startedAt === null || Math.abs(row.startedAt - host.startedAtMs) > START_CLOCK_SLACK_MS) return `cannot be told apart from one started inside a session: process ${host.pid} ended or its number now names another process`
  const leaders = [row.group, row.session].filter((leader): leader is number => leader !== null && leader !== host.pid && table.has(leader))
  const above = [...new Set([...forebears(table, host.pid), ...leaders.flatMap(leader => [leader, ...forebears(table, leader)])])]
  const argvs = await argvsOf(above)
  for (const pid of above) {
    const argv = argvs.get(pid)
    if (argv === undefined) return `cannot be told apart from one started inside a session: the command line of process ${pid}, which it runs under, could not be read`
    const role = sessionRoleIn(argv, bundle)
    if (role !== undefined) return `was started from inside a session: it runs under process ${pid}, Mercury’s ${role === 'run' ? 'mercury run' : role}`
  }
  return null
}

let verdict: Promise<string | null> | undefined
let settled: { inside: string | null } | undefined

export function callerInsideMercury(): Promise<string | null> {
  verdict ??= insideMercury().then(inside => {
    settled = { inside }
    return inside
  })
  return verdict
}

export function settledCallerInsideMercury(): { inside: string | null } | undefined {
  return settled
}
