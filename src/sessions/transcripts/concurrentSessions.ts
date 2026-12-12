import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { getOriginalCwd, getSessionId, onSessionSwitch } from '../../boot/process-state/processState.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { gracefulShutdown } from '../../platform/processes/gracefulShutdown.js'
import { ownSessionJob } from '../../platform/processes/sessionJob.js'
import { recordToolShellsWith } from '../../platform/shell/parentGuard.js'

type SessionKind = 'interactive' | 'headless'

type SessionRecord = {
  pid: number
  sessionId: string
  cwd: string
  startedAt: number
  kind: SessionKind
  entrypoint?: string
  name?: string
  bridgeSessionId?: string | null
}

const PRIVATE_DIR = 0o700
const PRIVATE_FILE = 0o600

const sessionsDir = (home: string = getMercuryHome()): string => join(home, 'sessions')
const recordPathOf = (pid: number): string => join(sessionsDir(), `${pid}.json`)
const shellsPathOf = (pid: number): string => join(sessionsDir(), `${pid}.shells`)

const note = (what: string, err: unknown): void => logForDebugging(`concurrentSessions: ${what}: ${String(err)}`)

const unlinkQuietly = async (path: string): Promise<void> => unlink(path).catch(passedOver)

const writeOwnRecord = (record: SessionRecord): Promise<void> =>
  writeFile(recordPathOf(process.pid), JSON.stringify(record), { mode: PRIVATE_FILE })

async function patchOwnRecord(patch: Partial<SessionRecord>): Promise<void> {
  try {
    const current = JSON.parse(await readFile(recordPathOf(process.pid), 'utf8')) as SessionRecord
    await writeOwnRecord({ ...current, ...patch })
  } catch (err) {
    note('patch failed', err)
  }
}

let ownRecordStaysUntil: (() => Promise<unknown>) | undefined

export function keepOwnRecordUntil(settled: () => Promise<unknown>): void {
  ownRecordStaysUntil = settled
}

export async function registerSession(kind: SessionKind): Promise<boolean> {
  if (process.platform === 'win32' && ownSessionJob() === undefined) {
    process.stderr.write("This session holds no process job of its own, so it does not go on: on Windows that job is how mercury trust and the cloud's yes tell its tool shells from your own terminal.\n")
    await gracefulShutdown(1)
    return false
  }
  registerCleanup(async () => {
    await ownRecordStaysUntil?.()
    await unlinkQuietly(recordPathOf(process.pid))
  })
  recordToolShellsWith(noteToolShells)
  try {
    const dir = sessionsDir()
    await mkdir(dir, { recursive: true, mode: PRIVATE_DIR })
    await chmod(dir, PRIVATE_DIR)
    await writeOwnRecord({ pid: process.pid, sessionId: getSessionId(), cwd: getOriginalCwd(), startedAt: Date.now(), kind, entrypoint: flagEnv('MERCURY_ENTRYPOINT') })
    onSessionSwitch(sessionId => { void patchOwnRecord({ sessionId }) })
    return true
  } catch (error) {
    note('registration failed', error)
    return false
  }
}

function recordedStarts(home?: string): Array<Pick<SessionRecord, 'pid' | 'startedAt' | 'sessionId'> & { kind?: SessionKind; cwd?: string }> {
  const starts: ReturnType<typeof recordedStarts> = []
  let names: string[]
  try {
    names = readdirSync(sessionsDir(home))
  } catch (error) {
    passedOver(error)
    return starts
  }
  for (const name of names) {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1])
    if (!Number.isInteger(pid)) continue
    try {
      const record = JSON.parse(readFileSync(join(sessionsDir(home), name), 'utf8')) as Partial<SessionRecord>
      if (record.pid === pid && typeof record.startedAt === 'number' && typeof record.sessionId === 'string') starts.push({ pid, startedAt: record.startedAt, sessionId: record.sessionId, kind: record.kind, cwd: record.cwd })
    } catch (error) {
      passedOver(error)
    }
  }
  return starts
}

export function recordedSessionStarts(home?: string): Map<number, { startedAt: number; sessionId: string }> {
  return new Map(recordedStarts(home).map(({ pid, startedAt, sessionId }) => [pid, { startedAt, sessionId }]))
}

export function recordedWindows(): Array<{ pid: number; folder: string; recordedAtMs: number }> {
  return recordedStarts()
    .filter(record => record.kind === 'interactive' && typeof record.cwd === 'string' && record.cwd !== '')
    .sort((a, b) => a.startedAt - b.startedAt)
    .map(record => ({ pid: record.pid, folder: record.cwd!, recordedAtMs: record.startedAt }))
}

export async function recordOwnFolder(folder: string): Promise<void> {
  await patchOwnRecord({ cwd: folder })
}

const ownShells = new Map<number, number>()

function groupStillHolds(leader: number): boolean {
  if (process.platform === 'win32') return false
  try {
    process.kill(-leader, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function keepLiveShellGroups(): Promise<void> {
  const live = [...ownShells].filter(([leader]) => groupStillHolds(leader))
  if (live.length === 0) return unlinkQuietly(shellsPathOf(process.pid))
  await writeFile(shellsPathOf(process.pid), live.map(([leader, at]) => `${leader} ${at}\n`).join(''), { mode: PRIVATE_FILE }).catch(passedOver)
}

function noteToolShells(pids: readonly number[]): void {
  try {
    if (ownShells.size === 0) {
      mkdirSync(sessionsDir(), { recursive: true, mode: PRIVATE_DIR })
      registerCleanup(keepLiveShellGroups)
    }
    const at = Date.now()
    for (const pid of pids) ownShells.set(pid, at)
    appendFileSync(shellsPathOf(process.pid), pids.map(pid => `${pid} ${at}\n`).join(''), { mode: PRIVATE_FILE })
  } catch (error) {
    note('tool shell not recorded', error)
  }
}

export function recordedToolShells(home?: string): Map<number, { at: number; owner: number }> {
  const shells = new Map<number, { at: number; owner: number }>()
  let names: string[]
  try {
    names = readdirSync(sessionsDir(home))
  } catch (error) {
    passedOver(error)
    return shells
  }
  for (const name of names) {
    const owner = Number(/^(\d+)\.shells$/.exec(name)?.[1])
    if (!Number.isInteger(owner)) continue
    try {
      for (const line of readFileSync(join(sessionsDir(home), name), 'utf8').split('\n')) {
        const [pid, at] = line.split(' ').map(Number)
        if (Number.isInteger(pid) && Number.isFinite(at)) shells.set(pid!, { at: at!, owner })
      }
    } catch (error) {
      passedOver(error)
    }
  }
  return shells
}

export async function updateSessionName(name: string | undefined): Promise<void> {
  if (name) await patchOwnRecord({ name })
}
