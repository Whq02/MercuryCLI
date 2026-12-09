import { execFile } from 'node:child_process'
import { readlinkSync, statSync } from 'node:fs'
import { killChildOnAbort } from '../../platform/processes/processGroup.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import type { ProcessSweepObservation, ProcessSweepRead, ProcessSweepTable } from './processSweep.js'
import { isMercuryExecutableName, parseProcessStartToken, processNamesMercury } from './processSweep.js'
import { passedOver } from '../../platform/errors/passedOver.js'

function parsePosixProcessTable(text: string): ProcessSweepTable {
  const observations: ProcessSweepObservation[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S.*)$/.exec(line)
    if (match === null) return { observations, complete: false, error: 'the process table contained an unreadable row' }
    const token = match[6]!.trim()
    const terminal = match[4] === '??' || match[4] === '?' || match[4] === '-' ? null : match[4]!
    observations.push({
      process: { pid: Number(match[1]), ppid: Number(match[2]), exe: '', args: [], startedAtMs: parseProcessStartToken(token), user: match[3]!, terminal },
      startToken: token,
      state: match[5]!,
      terminalAlive: terminal === null ? false : null,
    })
  }
  return { observations, complete: true }
}

function parsePidColumn(text: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (match !== null) out.set(Number(match[1]), match[2]!.trim())
  }
  return out
}

const TERMINAL_FRESH_MS = 90_000

function probePosixTerminal(terminal: string, pid: number, table: readonly ProcessSweepObservation[], nowMs: number = Date.now(), freshMs: number = TERMINAL_FRESH_MS): ProcessSweepRead {
  if (!/^(?:ttys\d+|tty[A-Za-z0-9]+|pts\/\d+)$/.test(terminal)) return null
  const otherLeader = table.some(row => row.process.pid !== pid && row.process.terminal === terminal && row.state.includes('s') && !row.state.startsWith('Z'))
  if (otherLeader) return true
  try {
    const node = statSync(`/dev/${terminal}`)
    return Number.isFinite(node.mtimeMs) && nowMs - node.mtimeMs <= freshMs ? true : null
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null
  }
}

function linuxExecutableLink(pid: number): string | null {
  try {
    const target = readlinkSync(`/proc/${pid}/exe`)
    return target === '' ? null : target
  } catch (error) {
    passedOver(error)
    return null
  }
}

function lastPathSegment(path: string): string {
  const trimmed = path.trim()
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
}

function linuxExecutableName(pid: number, args: readonly string[], commandName: string, executableOf: (pid: number) => string | null): string {
  const first = args[0] ?? ''
  if (isMercuryExecutableName(first)) return lastPathSegment(first)
  const linked = executableOf(pid)
  if (linked !== null) {
    const name = lastPathSegment(linked.replace(/ \(deleted\)$/, ''))
    if (name !== '') return name
  }
  return commandName
}

export interface PosixProcessTableOptions {
  waitMs: number
  recordedPids: readonly number[]
  nowMs?: number
  platform?: NodeJS.Platform
  abortSignal?: AbortSignal
  ps?: (args: readonly string[]) => Promise<string>
  probeTerminal?: (terminal: string, pid: number, table: readonly ProcessSweepObservation[], nowMs: number) => ProcessSweepRead
  executableOf?: (pid: number) => string | null
}

export async function collectPosixProcessTable(options: PosixProcessTableOptions): Promise<ProcessSweepTable> {
  const ps = options.ps ?? ((args: readonly string[]): Promise<string> => new Promise((resolve, reject) => {
    if (options.abortSignal?.aborted) return reject(new Error('aborted'))
    const child = execFile('ps', [...args], { env: { ...subprocessEnv(), LC_ALL: 'C' }, timeout: options.waitMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8', ...(options.abortSignal !== undefined ? { signal: options.abortSignal, killSignal: 'SIGKILL' } : {}) }, (error, stdout) => {
      const failed = error as (NodeJS.ErrnoException & { killed?: boolean }) | null
      if (failed !== null && (!args.includes('-p') || failed.code === 'ENOENT' || failed.killed === true || typeof stdout !== 'string')) reject(failed)
      else resolve(stdout)
    })
    killChildOnAbort(child, options.abortSignal)
  }))
  try {
    const rows = await ps(['-Aww', '-o', 'pid=,ppid=,uid=,tty=,stat=,lstart='])
    if (rows.trim() === '') return { observations: [], complete: false, error: 'the process table read answered no rows' }
    const table = parsePosixProcessTable(rows)
    if (!table.complete) return table
    const argsText = await ps(['-Aww', '-o', 'pid=,args='])
    if (argsText.trim() === '') return { observations: [], complete: false, error: 'the command-line read answered no rows' }
    const args = parsePidColumn(argsText)
    for (const row of table.observations) row.process.args = (args.get(row.process.pid) ?? '').split(' ').filter(part => part !== '')
    const recorded = new Set(options.recordedPids)
    const candidates = table.observations.filter(row => recorded.has(row.process.pid) || processNamesMercury(row.process.args))
    if (candidates.length > 0) {
      const names = parsePidColumn(await ps(['-ww', '-o', 'pid=,ucomm=', '-p', candidates.map(row => row.process.pid).join(',')]))
      const platform = options.platform ?? process.platform
      const executableOf = options.executableOf ?? linuxExecutableLink
      for (const row of candidates) {
        const commandName = names.get(row.process.pid) ?? ''
        row.process.exe = platform === 'linux' ? linuxExecutableName(row.process.pid, row.process.args, commandName, executableOf) : commandName
        if (row.process.terminal !== null) row.terminalAlive = (options.probeTerminal ?? probePosixTerminal)(row.process.terminal, row.process.pid, table.observations, options.nowMs ?? Date.now())
      }
    }
    return table
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { observations: [], complete: false, error: `the process table could not be read (${typeof code === 'string' ? code : 'ps failed'})` }
  }
}
