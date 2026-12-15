import { recordedSessionStart, recordedToolShell } from '../../sessions/transcripts/concurrentSessions.js'
import { readdirSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { execFileNoThrow } from './execFileNoThrow.js'
import { heldByJob, runnerAbove } from '../host-os/peerMembership.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { familyHomes } from '../profiles/profiles.js'
import { directoryIdentity } from '../../daemon/control/directoryIdentity.js'
import { processArguments, processHome } from './peerProcess.js'
import { SHELL_PARENT_GUARD } from '../shell/parentGuard.js'
import { powerShellPath } from '../shell/powershellDetection.js'
import { inspectSessionArgs } from '../../boot/sessionArgs.js'
import { sessionJobMaker, sessionJobsHolding, sessionOfJob, type SessionJobMaker } from './sessionJob.js'

const ANCESTOR_DEPTH = 64
const READ_TIMEOUT_MS = 5000
const START_CLOCK_SLACK_MS = 2000
const PROC_TICKS_PER_SECOND = 100
const PS = process.platform === 'darwin' ? '/bin/ps' : 'ps'

type ProcessRow = { ppid: number; group: number | null; session: number | null; startedAt: number | null }
type Member = { readonly id: number; readonly home: string; readonly key: string; readonly own: boolean }

const UNREADABLE = 'the processes that started it could not be read, so it cannot be told apart from a Mercury session'
const whose = (member: Member): string => (member.own ? 'this home' : `profile ${member.id}`)

function theFamily(): readonly Member[] {
  const own = directoryIdentity(getMercuryHome()).key
  return familyHomes().map(({ id, home }) => {
    const key = directoryIdentity(home).key
    return { id, home, key, own: key === own }
  })
}
const cim = (command: string): Promise<{ stdout: string; code: number }> => {
  const exe = powerShellPath()
  return exe === null ? Promise.resolve({ stdout: '', code: 1 }) : execFileNoThrow(exe, ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
}

function toolShellStamped(): boolean {
  const env: NodeJS.ProcessEnv = process.env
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

function procTable(): Map<number, ProcessRow> | null {
  let bootedAt: number
  let names: string[]
  try {
    bootedAt = Date.now() - Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]) * 1000
    names = readdirSync('/proc')
  } catch {
    return null
  }
  if (!Number.isFinite(bootedAt)) return null
  const table = new Map<number, ProcessRow>()
  for (const name of names) {
    const pid = Number(name)
    if (!Number.isInteger(pid)) continue
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const ticks = Number(fields[19])
      table.set(pid, { ppid: Number(fields[1]), group: idOf(fields[2]), session: idOf(fields[3]), startedAt: Number.isFinite(ticks) ? bootedAt + (ticks / PROC_TICKS_PER_SECOND) * 1000 : null })
    } catch {
      continue
    }
  }
  return table
}

async function psTable(): Promise<Map<number, ProcessRow> | null> {
  const listed = await execFileNoThrow(PS, ['-A', '-o', 'pid=,ppid=,pgid=,sess=,etime='], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
  if (listed.code !== 0) return null
  const now = Date.now()
  const table = new Map<number, ProcessRow>()
  for (const line of listed.stdout.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/)
    const pid = Number(fields[0])
    if (!Number.isInteger(pid) || fields.length < 5) continue
    const seconds = secondsOf(fields[4]!)
    table.set(pid, { ppid: Number(fields[1]), group: idOf(fields[2]), session: idOf(fields[3]), startedAt: seconds === null ? null : now - seconds * 1000 })
  }
  return table
}

async function processTable(): Promise<Map<number, ProcessRow> | null> {
  const table = process.platform === 'linux' ? procTable() : await psTable()
  return table?.has(process.pid) ? table : null
}

function forebears(table: Map<number, ProcessRow>, from = process.pid): number[] {
  const chain: number[] = []
  for (let pid = table.get(from)?.ppid; pid !== undefined && pid > 0 && chain.length < ANCESTOR_DEPTH && !chain.includes(pid); pid = table.get(pid)?.ppid) chain.push(pid)
  return chain
}

const startedBy = (row: ProcessRow | undefined, recordedAt: number): boolean => row !== undefined && row.startedAt !== null && row.startedAt <= recordedAt + START_CLOCK_SLACK_MS
const keptBy = (table: Map<number, ProcessRow>, leader: number): readonly number[] => (table.has(leader) ? forebears(table, leader) : [...table.keys()])

function insideOf(table: Map<number, ProcessRow>, pid: number): string | null {
  const chain = forebears(table, pid)
  const family = theFamily()
  for (const member of family) {
    for (const forebear of chain) {
      const recorded = recordedSessionStart(forebear, member.home)
      if (recorded === undefined) continue
      const row = table.get(forebear)
      if (row?.startedAt === null) return `it runs under process ${forebear}, which ${whose(member)} records as a Mercury session and whose start time could not be read`
      if (startedBy(row, recorded.startedAt)) return `it runs under Mercury session ${forebear}`
    }
  }
  const own = table.get(pid)!
  for (const member of family) {
    for (const leader of new Set([own.group, own.session])) {
      if (leader === null) continue
      const recorded = recordedToolShell(leader, member.home, keptBy(table, leader))
      if (recorded === undefined) continue
      const row = table.get(leader)
      if (row === undefined || row.startedAt === null || startedBy(row, recorded.at)) return `it was started from Mercury tool shell ${leader}`
    }
  }
  return null
}

async function insideMercury(): Promise<string | null> {
  if (toolShellStamped()) return 'it runs in a Mercury tool shell or hook'
  if (process.platform === 'win32') {
    const jobs = sessionJobsHolding(process.pid, undefined, theFamily().map(member => member.home))
    if ('reason' in jobs) return `whether it runs under a Mercury session cannot be told (${jobs.reason})`
    const above = await jobsAboveTheAnswerer(jobs.names)
    const unnamed = above.find(job => sessionJobMaker(job) === null)
    if (unnamed !== undefined) return `it runs under Mercury session ${sessionOfJob(unnamed)}`
    const makers = above.flatMap(job => sessionJobMaker(job) ?? [])
    const holder = makerOnRecord(makers) ?? (await makerHoldingASession(makers))
    if (typeof holder === 'string') return `whether it runs under a Mercury session cannot be told (${holder})`
    return holder === null ? null : `it runs under Mercury session ${holder.pid}`
  }
  const table = await processTable()
  if (table === null) return UNREADABLE
  const place = await answeredFrom(table)
  return (await underTheFamily(table, place)) ?? insideOf(table, place)
}

function starterOnRecord(job: string): boolean {
  const maker = sessionJobMaker(job)
  const recorded = maker === null ? undefined : recordedSessionStart(maker.pid)
  if (maker === null || recorded === undefined || maker.madeAtMs > recorded.startedAt + START_CLOCK_SLACK_MS) return false
  const held = sessionJobsHolding(maker.pid)
  return 'names' in held && held.names.includes(job)
}

async function jobsAboveTheAnswerer(jobs: readonly string[]): Promise<readonly string[]> {
  if (process.argv[1] === undefined || inspectSessionArgs(process.argv.slice(2)).command !== 'runner') return jobs
  const host = process.ppid
  const aboveHost = jobs.filter(job => sessionOfJob(job) !== host).sort((a, b) => (sessionJobMaker(b)?.madeAtMs ?? 0) - (sessionJobMaker(a)?.madeAtMs ?? 0))
  if (aboveHost.length === jobs.length) return jobs
  const argv = await processArgv(host)
  const program = basename(process.argv[1])
  const at = argv === null ? -1 : argv.findIndex(word => basename(word) === program)
  if (argv === null || at < 0 || inspectSessionArgs(argv.slice(at + 1)).command !== 'daemon') return jobs
  return aboveHost[0] !== undefined && starterOnRecord(aboveHost[0]) ? aboveHost.slice(1) : aboveHost
}

async function answeredFrom(table: Map<number, ProcessRow>): Promise<number> {
  if (inspectSessionArgs(process.argv.slice(2)).command !== 'runner') return process.pid
  const host = table.get(process.pid)!.ppid
  const rows = await above(table, process.pid)
  const daemon = typeof rows === 'string' ? undefined : rows.find(forebear => forebear.pid === host)
  if (daemon === undefined || daemon.words === null || inspectSessionArgs(daemon.words).command !== 'daemon') return process.pid
  const its = processHome(host)
  if (its === null || directoryIdentity(its).key !== directoryIdentity(getMercuryHome()).key) return process.pid
  const starter = table.get(host)?.ppid
  const recorded = starter === undefined ? undefined : recordedSessionStart(starter)
  return starter !== undefined && recorded !== undefined && startedBy(table.get(starter), recorded.startedAt) ? starter : host
}

export type PeerProcess = { readonly pid: number; readonly startedAtMs: number }
export type PeerVerdict = { readonly inside: string | null; readonly session: string | null }

export async function judgePeer(peer: PeerProcess, runnerSession: (pid: number) => string | undefined): Promise<PeerVerdict> {
  if (process.platform === 'win32') {
    const held = heldByJob(peer, runnerSession, theFamily())
    if (held === null) return { inside: null, session: null }
    if ('unread' in held) return { inside: `whether it runs under a Mercury session cannot be told (${held.unread})`, session: null }
    if ('runner' in held) return { inside: `it runs under runner ${held.runner} of this daemon`, session: held.session }
    const command = makerOnRecord(held.makers) ?? (await makerHoldingASession(held.makers))
    if (typeof command === 'string') return { inside: `whether it runs under a Mercury session cannot be told (${command})`, session: null }
    if (command !== null) return { inside: `it runs under Mercury command ${command.pid} of ${whose(command.of)}`, session: null }
    const session = makerOnRecord(held.makers)
    return { inside: session === undefined ? null : `it runs under Mercury session ${session.pid}`, session: null }
  }
  const table = await processTable()
  if (table === null) return { inside: UNREADABLE, session: null }
  const row = table.get(peer.pid)
  if (row === undefined) return { inside: `process ${peer.pid} ended before it could be told apart from a Mercury session`, session: null }
  if (row.startedAt === null || Math.abs(row.startedAt - peer.startedAtMs) > START_CLOCK_SLACK_MS) return { inside: `process ${peer.pid} is not the process that connected: its number now names another process`, session: null }
  const held = runnerAbove(forebears(table, peer.pid), runnerSession)
  if (held !== undefined) return { inside: `it runs under runner ${held.runner} of this daemon`, session: held.session }
  return { inside: (await underTheFamily(table, peer.pid)) ?? insideOf(table, peer.pid), session: null }
}

function sessionIn(table: Map<number, ProcessRow>, pid: number): string | null {
  const own = table.get(pid)!
  const held = (holder: number): string | undefined => {
    const recorded = recordedSessionStart(holder)
    return recorded !== undefined && startedBy(table.get(holder), recorded.startedAt) ? recorded.sessionId : undefined
  }
  for (const forebear of forebears(table, pid)) {
    const sessionId = held(forebear)
    if (sessionId !== undefined) return sessionId
  }
  for (const leader of new Set([own.group, own.session])) {
    const recorded = leader === null ? undefined : recordedToolShell(leader, undefined, keptBy(table, leader))
    const row = leader === null ? undefined : table.get(leader)
    if (recorded === undefined || (row !== undefined && row.startedAt !== null && !startedBy(row, recorded.at))) continue
    const sessionId = held(recorded.owner)
    if (sessionId !== undefined) return sessionId
  }
  return null
}

async function sessionOfProcess(pid: number): Promise<string | null> {
  if (process.platform === 'win32') {
    const jobs = sessionJobsHolding(pid)
    if ('reason' in jobs) return null
    const holders = jobs.names.flatMap(job => recordedSessionStart(sessionOfJob(job) ?? 0) ?? [])
    return holders.sort((a, b) => b.startedAt - a.startedAt)[0]?.sessionId ?? null
  }
  const table = await processTable()
  return table === null || !table.has(pid) ? null : sessionIn(table, pid)
}

export async function processCommand(pid: number): Promise<string | null> {
  if (process.platform !== 'win32') {
    const program = basename((await processArgv(pid))?.[0] ?? '')
    return program === '' ? null : program
  }
  const read = await cim(`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").Name`)
  const name = read.code === 0 ? read.stdout.trim().split(/\s+/)[0]!.split(/[\\/]/).pop() ?? '' : ''
  return name === '' ? null : name
}

export const callerSessionId = (): Promise<string | null> => sessionOfProcess(process.pid)

const wordsOf = (line: string): string[] => [...line.trim().matchAll(/"([^"]*)"|(\S+)/g)].map(word => word[1] ?? word[2]!)

function windowsArguments(line: string): string[] {
  const words: string[] = []
  let word: string | undefined
  let quoted = false
  for (let at = 0; at < line.length; at++) {
    let slashes = 0
    while (line[at + slashes] === '\\') slashes++
    at += slashes
    const char = line[at]
    const quote = char === '"'
    if (slashes > 0) word = (word ?? '') + '\\'.repeat(quote ? slashes >> 1 : slashes)
    if (quote && (slashes % 2 === 1 || (quoted && line[at + 1] === '"'))) {
      word = (word ?? '') + '"'
      if (slashes % 2 === 0) at++
    } else if (quote) {
      quoted = !quoted
      word ??= ''
    } else if (char === undefined || (!quoted && (char === ' ' || char === '\t'))) {
      if (word !== undefined) words.push(word)
      word = undefined
    } else word = (word ?? '') + char
  }
  return word === undefined ? words : [...words, word]
}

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
      const read = await cim(`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`)
      if (read.code === 0 && read.stdout.trim() !== '') argvs.set(pid, windowsArguments(read.stdout.trimEnd()))
    }
    return argvs
  }
  const read = await execFileNoThrow(PS, ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')], { timeout: READ_TIMEOUT_MS, preserveOutputOnError: false, useCwd: false })
  for (const line of read.stdout.split('\n')) {
    const [pid, ...argv] = wordsOf(line)
    if (pid !== undefined && pids.includes(Number(pid))) argvs.set(Number(pid), processArguments(Number(pid)) ?? argv)
  }
  return argvs
}

export async function processArgv(pid: number): Promise<readonly string[] | null> {
  return (await argvsOf([pid])).get(pid) ?? null
}

type Above = { readonly pid: number; readonly argv: readonly string[]; readonly words: readonly string[] | null }

async function above(table: Map<number, ProcessRow>, pid: number): Promise<readonly Above[] | string> {
  if (process.argv[1] === undefined) return 'this process cannot name its own program'
  const program = basename(process.argv[1])
  const row = table.get(pid)!
  const leaders = [row.group, row.session].filter((leader): leader is number => leader !== null && leader !== pid && table.has(leader))
  const pids = [...new Set([...forebears(table, pid), ...leaders.flatMap(leader => [leader, ...forebears(table, leader)])])]
  const argvs = await argvsOf(pids)
  const unread = pids.find(forebear => !argvs.has(forebear))
  if (unread !== undefined) return `the command line of process ${unread}, which it runs under, could not be read`
  return pids.map(forebear => {
    const argv = argvs.get(forebear)!
    const at = argv.findIndex(word => basename(word) === program)
    return { pid: forebear, argv, words: at < 0 ? null : argv.slice(at + 1) }
  })
}

export async function hostRefusal(host: PeerProcess): Promise<string | null> {
  if (process.platform === 'win32') return null
  const table = await processTable()
  if (table === null) return 'the system’s list of processes could not be read'
  const row = table.get(host.pid)
  if (row === undefined || row.startedAt === null || Math.abs(row.startedAt - host.startedAtMs) > START_CLOCK_SLACK_MS) return `process ${host.pid} ended, or its number now names another process`
  const rows = await above(table, host.pid)
  if (typeof rows === 'string') return rows
  const mercury = rows.find(forebear => forebear.words !== null)
  return mercury === undefined ? null : `it runs under another Mercury command, process ${mercury.pid}`
}

const SESSION_COMMANDS: ReadonlySet<string | undefined> = new Set(['run', 'runner', 'daemon'])
const holdsASession = (words: readonly string[], parentOfAToolShell: boolean): boolean => parentOfAToolShell || SESSION_COMMANDS.has(inspectSessionArgs(words).command)

function makerOnRecord<M extends SessionJobMaker>(makers: readonly M[]): M | undefined {
  const family = theFamily()
  return makers.find(maker =>
    family.some(member => {
      const recorded = recordedSessionStart(maker.pid, member.home)
      return recorded !== undefined && maker.madeAtMs <= recorded.startedAt + START_CLOCK_SLACK_MS
    }),
  )
}

async function makerHoldingASession<M extends SessionJobMaker>(makers: readonly M[]): Promise<M | string | null> {
  if (makers.length === 0) return null
  if (process.argv[1] === undefined) return 'this process cannot name its own program'
  const program = basename(process.argv[1])
  const read = await cim(`Get-CimInstance Win32_Process -Filter "${makers.map(maker => `ProcessId=${maker.pid} or ParentProcessId=${maker.pid}`).join(' or ')}" | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), ($_.CommandLine -replace '[\\r\\n]+', ' ') }`)
  if (read.code !== 0) return 'the Mercury commands that made the jobs it runs in could not be read'
  const rows = read.stdout.split(/\r?\n/).flatMap(line => {
    const [, pid, ppid, startedAt, words = ''] = /^(\d+) (\d+) (\d+) ?(.*)$/.exec(line.trim()) ?? []
    return pid === undefined ? [] : [{ pid: Number(pid), ppid: Number(ppid), startedAt: Number(startedAt), argv: windowsArguments(words) }]
  })
  let ended: number | undefined
  for (const maker of makers) {
    const own = rows.find(row => row.pid === maker.pid)
    if (own === undefined || own.startedAt > maker.madeAtMs + START_CLOCK_SLACK_MS) {
      ended ??= maker.pid
      continue
    }
    const at = own.argv.findIndex(word => basename(word) === program)
    const parentOfAToolShell = rows.some(row => row.ppid === maker.pid && row.startedAt >= own.startedAt && row.argv.includes(SHELL_PARENT_GUARD))
    if (at < 0 || holdsASession(own.argv.slice(at + 1), parentOfAToolShell)) return maker
  }
  return ended === undefined ? null : `Mercury command ${ended} made a job it runs in and has ended`
}

async function underTheFamily(table: Map<number, ProcessRow>, pid: number): Promise<string | null> {
  const rows = await above(table, pid)
  if (typeof rows === 'string') return `${rows}, so it cannot be told apart from a Mercury session`
  const family = theFamily()
  const shellParents = new Set(rows.filter(forebear => forebear.argv.includes(SHELL_PARENT_GUARD)).map(guard => table.get(guard.pid)?.ppid))
  for (const forebear of rows) {
    if (forebear.words === null || !holdsASession(forebear.words, shellParents.has(forebear.pid))) continue
    const its = forebear.pid === process.pid ? getMercuryHome() : processHome(forebear.pid)
    if (its === null) return `the home of Mercury command ${forebear.pid}, which it runs under, could not be read, so it cannot be told apart from a Mercury session`
    const key = directoryIdentity(its).key
    const member = family.find(each => each.key === key)
    if (member !== undefined) return `it runs under Mercury command ${forebear.pid} of ${whose(member)}`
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
