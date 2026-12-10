import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { stampFlagOnEnv } from '../../platform/substrate/flagRegistry.js'
import { daemonDir, daemonLastUnreachableAt, readDaemonState } from '../control/controlSocket.js'
import { ensureDaemonHomeDir, publishInDaemonHome } from '../control/daemonHome.js'
import type { DaemonHandshakeVerdict } from '../control/handshake.js'
import type { SpawnedDaemonHandle } from '../control/ownedDaemon.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import { acquirePidLock, probePidLock, releasePidLock } from '../../platform/substrate/pidLock.js'
import { getCwd } from '../../platform/files/cwd.js'
import { daemonHaltStanddownActive } from '../control/daemonStanddown.js'
import { runnerArgvFromBoot } from './runnerArgv.js'
import { startScreenPresenceBeat } from './screenPresence.js'
import { sleep } from '../../platform/async/sleep.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type Handshake = typeof import('../control/handshake.js')
type Pause = (ms: number) => Promise<void>

export const DAEMON_START_LIMIT_MS = 60_000
const DAEMON_POLL_MS = 250
const DAEMON_WAIT_NOTICE_AFTER_MS = 2_000
const STALLED_TERMINATE_GRACE_MS = 2_000

export type DaemonStartWaitKind = 'starting' | 'waiting-other' | 'stopping' | 'restarting'

export interface DaemonStartWaitStatus {
  readonly kind: DaemonStartWaitKind
  readonly pid: number | null
  readonly startedAt: number
  readonly elapsedSeconds: number
  readonly line: string
}

export type DaemonStartFailure =
  | {
      readonly kind: 'exited'
      readonly pid: number
      readonly code: number | null
      readonly signal: NodeJS.Signals | null
      readonly error?: string
      readonly elapsedMs: number
      readonly logPath: string
      readonly logTail: string
    }
  | {
      readonly kind: 'timed-out'
      readonly pid: number
      readonly elapsedMs: number
      readonly limitMs: number
      readonly logPath: string
      readonly logTail: string
    }
  | {
      readonly kind: 'other-start-timed-out'
      readonly pid: number | null
      readonly elapsedMs: number
      readonly limitMs: number
      readonly logPath: string
      readonly logTail: string
    }
  | {
      readonly kind: 'standdown' | 'spawn-refused'
      readonly detail: string
      readonly logPath?: string
    }

export type EnsureDaemonOutcome =
  | { readonly ok: true; readonly pid: number | null }
  | { readonly ok: false; readonly failure: DaemonStartFailure; readonly reason: string }

export interface EnsureDaemonOptions {
  sleep?: Pause
  limitMs?: number
  allowRetry?: boolean
  onWait?: (status: DaemonStartWaitStatus) => void
}

let currentWait: DaemonStartWaitStatus | null = null
const waitSubscribers = new Set<() => void>()
let lastFailure: DaemonStartFailure | null = null

export function currentDaemonStartWait(): DaemonStartWaitStatus | null {
  return currentWait
}

export function subscribeDaemonStartWait(cb: () => void): () => void {
  waitSubscribers.add(cb)
  return () => {
    waitSubscribers.delete(cb)
  }
}

export function lastDaemonStartFailure(): DaemonStartFailure | null {
  return lastFailure
}

function publishWait(next: DaemonStartWaitStatus | null): void {
  if (currentWait === null && next === null) return
  if (currentWait !== null && next !== null && currentWait.line === next.line && currentWait.kind === next.kind) return
  currentWait = next
  for (const cb of waitSubscribers) {
    try {
      cb()
    } catch (error) {
      passedOver(error)
    }
  }
}

function formatDaemonStartWaitLine(kind: DaemonStartWaitKind, pid: number | null, elapsedSeconds: number): string {
  const who = pid !== null ? ` (pid ${pid})` : ''
  switch (kind) {
    case 'starting':
      return `starting the daemon${who} — waited ${elapsedSeconds}s`
    case 'waiting-other':
      return `waiting for the daemon to start${who} — waited ${elapsedSeconds}s`
    case 'stopping':
      return `waiting for the previous daemon${who} to stop — waited ${elapsedSeconds}s`
    case 'restarting':
      return `waiting for the restarted daemon — waited ${elapsedSeconds}s`
  }
}

export function formatDaemonStartFailure(failure: DaemonStartFailure): string {
  switch (failure.kind) {
    case 'exited': {
      const how = failure.error
        ? `failed to launch (${failure.error})`
        : failure.signal !== null
          ? `exited on ${failure.signal} while starting`
          : failure.code !== null
            ? `exited with code ${failure.code} while starting`
            : 'exited while starting'
      const tail =
        failure.logTail !== '' ? ` — ${failure.logTail}` : ` before logging anything (see ${failure.logPath})`
      return `daemon (pid ${failure.pid}) ${how}${tail}`
    }
    case 'timed-out': {
      const secs = Math.max(1, Math.round(failure.limitMs / 1000))
      const tail =
        failure.logTail !== '' ? ` — ${failure.logTail}` : ` (nothing logged yet; see ${failure.logPath})`
      return `daemon (pid ${failure.pid}) did not become ready within ${secs}s and was stopped${tail}`
    }
    case 'other-start-timed-out': {
      const secs = Math.max(1, Math.round(failure.limitMs / 1000))
      const who = failure.pid !== null ? ` (pid ${failure.pid})` : ''
      const tail = failure.logTail !== '' ? ` — ${failure.logTail}` : ''
      return `another daemon start${who} did not become ready within ${secs}s${tail} — \`mercury daemon stop\` clears a daemon that holds the pipe but never answers`
    }
    case 'standdown':
    case 'spawn-refused':
      return failure.detail
  }
}

function failOutcome(failure: DaemonStartFailure): EnsureDaemonOutcome {
  lastFailure = failure
  return { ok: false, failure, reason: formatDaemonStartFailure(failure) }
}

function noteWaitProgress(
  kind: DaemonStartWaitKind,
  pid: number | null,
  startedAt: number,
  onWait?: (status: DaemonStartWaitStatus) => void,
): void {
  const elapsedMs = Date.now() - startedAt
  if (elapsedMs < DAEMON_WAIT_NOTICE_AFTER_MS) return
  const elapsedSeconds = Math.max(1, Math.floor(elapsedMs / 1000))
  const status: DaemonStartWaitStatus = {
    kind,
    pid,
    startedAt,
    elapsedSeconds,
    line: formatDaemonStartWaitLine(kind, pid, elapsedSeconds),
  }
  publishWait(status)
  onWait?.(status)
}

let healing: Promise<EnsureDaemonOutcome> | null = null

function usable(hs: Handshake, v: DaemonHandshakeVerdict): boolean {
  if (v.state === 'matched') return true
  if (v.state !== 'rebuilt' && v.state !== 'older' && v.state !== 'newer') return false
  return !hs.handoverInFlightFor(v.daemon?.pid ?? null)
}

const USABLE_MEMO_TTL_MS = 5_000
let usableMemo: { at: number; pid: number | null } | null = null
function usableMemoActive(now = Date.now()): boolean {
  return usableMemo !== null && now - usableMemo.at < USABLE_MEMO_TTL_MS && daemonLastUnreachableAt() < usableMemo.at
}
function rememberUsable(pid: number | null = null): EnsureDaemonOutcome {
  usableMemo = { at: Date.now(), pid }
  lastFailure = null
  return { ok: true, pid }
}
export function _daemonUsableMemoActiveForProofs(): boolean {
  return usableMemoActive()
}
export function _resetDaemonUsableMemoForProofs(): void {
  usableMemo = null
  lastFailure = null
}

function adoptIfOurs(v: DaemonHandshakeVerdict): void {
  const d = v.daemon
  if (d === null || d.ownerPid !== process.pid || d.pid === null) return
  const pid = d.pid
  void import('../control/ownedDaemon.js')
    .then(m => m.adoptOwnedDaemonPid(pid))
    .catch(passedOver)
}

interface StartLockMeta {
  owner: string
  pid: number
  acquiredAt?: number
  procStart?: string
  startedAt?: number
  daemonPid?: number
  logOffset?: number
}

function startLockPath(): string {
  return join(daemonDir(), 'daemon.starting.lock')
}

function daemonLogPath(): string {
  return join(daemonDir(), 'daemon.log')
}

function readStartLockMeta(path: string): StartLockMeta | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<StartLockMeta>
    if (typeof parsed.owner !== 'string' || typeof parsed.pid !== 'number') return null
    return parsed as StartLockMeta
  } catch (error) {
    passedOver(error)
    return null
  }
}

type PlaneHold =
  | { readonly state: 'clear' }
  | { readonly state: 'stopping'; readonly pid: number }
  | { readonly state: 'held'; readonly pid: number | null; readonly kind: 'running' | 'locked' | 'starting'; readonly logOffset?: number }

async function planeHold(): Promise<PlaneHold> {
  const record = await readDaemonState()
  if (record !== null && isProcessAlive(record.pid)) {
    return record.state === 'stopping'
      ? { state: 'stopping', pid: record.pid }
      : { state: 'held', pid: record.pid, kind: 'running' }
  }
  const holder = await probePidLock(join(daemonDir(), 'daemon.lock'), { liveness: 'assume-alive', cachedLiveness: true })
  if (holder !== null) return { state: 'held', pid: holder.pid, kind: 'locked' }
  const sPath = startLockPath()
  const meta = readStartLockMeta(sPath)
  if (meta !== null) {
    const spawnerAlive = (await probePidLock(sPath, { liveness: 'assume-alive', cachedLiveness: true })) !== null
    const daemonAlive = typeof meta.daemonPid === 'number' && meta.daemonPid > 0 && isProcessAlive(meta.daemonPid)
    if (spawnerAlive || daemonAlive) {
      return {
        state: 'held',
        pid: daemonAlive ? meta.daemonPid! : (meta.daemonPid ?? meta.pid),
        kind: 'starting',
        ...(meta.logOffset !== undefined ? { logOffset: meta.logOffset } : {}),
      }
    }
    await probePidLock(sPath, { liveness: 'assume-alive', reclaimStale: true })
  }
  return { state: 'clear' }
}

async function stopStalledDaemon(spawned: SpawnedDaemonHandle, pause: Pause): Promise<void> {
  if (spawned.exitNow() !== null) return
  spawned.terminate('SIGTERM')
  await Promise.race([spawned.exited, pause(STALLED_TERMINATE_GRACE_MS)])
  if (spawned.exitNow() === null) {
    spawned.terminate('SIGKILL')
    await Promise.race([spawned.exited, pause(500)])
  }
}

async function awaitSpawnedUsable(
  hs: Handshake,
  pause: Pause,
  spawned: SpawnedDaemonHandle,
  limitMs: number,
  readLogTail: (path: string, offset: number) => string,
  onWait?: (status: DaemonStartWaitStatus) => void,
): Promise<EnsureDaemonOutcome> {
  const startedAt = Date.now()
  const deadline = startedAt + limitMs
  for (;;) {
    const earlyExit = spawned.exitNow()
    if (earlyExit !== null) {
      return failOutcome({
        kind: 'exited',
        pid: spawned.pid,
        code: earlyExit.code,
        signal: earlyExit.signal,
        ...(earlyExit.error !== undefined ? { error: earlyExit.error } : {}),
        elapsedMs: Date.now() - startedAt,
        logPath: spawned.logPath,
        logTail: readLogTail(spawned.logPath, spawned.logOffset),
      })
    }
    const v = await hs.handshakeDaemon({ timeoutMs: 500 })
    if (usable(hs, v)) {
      adoptIfOurs(v)
      return rememberUsable(v.daemon?.pid ?? spawned.pid)
    }
    const afterProbeExit = spawned.exitNow()
    if (afterProbeExit !== null) {
      return failOutcome({
        kind: 'exited',
        pid: spawned.pid,
        code: afterProbeExit.code,
        signal: afterProbeExit.signal,
        ...(afterProbeExit.error !== undefined ? { error: afterProbeExit.error } : {}),
        elapsedMs: Date.now() - startedAt,
        logPath: spawned.logPath,
        logTail: readLogTail(spawned.logPath, spawned.logOffset),
      })
    }
    if (!isProcessAlive(spawned.pid)) {
      const settled = await Promise.race([spawned.exited, pause(50).then(() => spawned.exitNow())])
      return failOutcome({
        kind: 'exited',
        pid: spawned.pid,
        code: settled?.code ?? null,
        signal: settled?.signal ?? null,
        ...(settled?.error !== undefined ? { error: settled.error } : {}),
        elapsedMs: Date.now() - startedAt,
        logPath: spawned.logPath,
        logTail: readLogTail(spawned.logPath, spawned.logOffset),
      })
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    noteWaitProgress('starting', spawned.pid, startedAt, onWait)
    await Promise.race([pause(Math.min(DAEMON_POLL_MS, remaining)), spawned.exited])
  }
  const finalCheck = await hs.handshakeDaemon({ timeoutMs: 500 })
  if (usable(hs, finalCheck)) {
    adoptIfOurs(finalCheck)
    return rememberUsable(finalCheck.daemon?.pid ?? spawned.pid)
  }
  await stopStalledDaemon(spawned, pause)
  return failOutcome({
    kind: 'timed-out',
    pid: spawned.pid,
    elapsedMs: Date.now() - startedAt,
    limitMs,
    logPath: spawned.logPath,
    logTail: readLogTail(spawned.logPath, spawned.logOffset),
  })
}

async function awaitUsableOrGone(
  hs: Handshake,
  pause: Pause,
  limitMs: number,
  onWait?: (status: DaemonStartWaitStatus) => void,
): Promise<{ outcome: 'usable'; pid: number | null } | { outcome: 'gone' } | { outcome: 'timeout'; pid: number | null; elapsedMs: number; logOffset: number }> {
  const startedAt = Date.now()
  const deadline = startedAt + limitMs
  let lastPid: number | null = null
  let lastLogOffset = 0
  for (;;) {
    const v = await hs.handshakeDaemon({ timeoutMs: 500 })
    if (usable(hs, v)) {
      const pid = v.daemon?.pid ?? null
      adoptIfOurs(v)
      rememberUsable(pid)
      return { outcome: 'usable', pid }
    }
    const hold = await planeHold()
    if (hold.state === 'clear' && v.state === 'absent') return { outcome: 'gone' }
    if (hold.state !== 'clear') {
      lastPid = hold.pid
      if (hold.state === 'held' && hold.logOffset !== undefined) lastLogOffset = hold.logOffset
    } else if (v.daemon?.pid !== undefined) {
      lastPid = v.daemon.pid
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { outcome: 'timeout', pid: lastPid, elapsedMs: Date.now() - startedAt, logOffset: lastLogOffset }
    noteWaitProgress(hold.state === 'stopping' ? 'stopping' : 'waiting-other', lastPid, startedAt, onWait)
    await pause(Math.min(DAEMON_POLL_MS, remaining))
  }
}

async function awaitDeparture(
  hs: Handshake,
  pause: Pause,
  limitMs: number,
  onWait?: (status: DaemonStartWaitStatus) => void,
): Promise<{ outcome: 'clear' } | { outcome: 'usable'; pid: number | null } | { outcome: 'timeout'; pid: number | null; elapsedMs: number; logOffset: number }> {
  const startedAt = Date.now()
  const deadline = startedAt + limitMs
  let lastPid: number | null = null
  let lastLogOffset = 0
  for (;;) {
    const hold = await planeHold()
    if (hold.state === 'clear') return { outcome: 'clear' }
    lastPid = hold.pid
    if (hold.state === 'held') {
      if (hold.logOffset !== undefined) lastLogOffset = hold.logOffset
      const v = await hs.handshakeDaemon({ timeoutMs: 500 })
      if (usable(hs, v)) {
        const pid = v.daemon?.pid ?? null
        adoptIfOurs(v)
        rememberUsable(pid)
        return { outcome: 'usable', pid }
      }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { outcome: 'timeout', pid: lastPid, elapsedMs: Date.now() - startedAt, logOffset: lastLogOffset }
    noteWaitProgress(hold.state === 'stopping' ? 'stopping' : 'waiting-other', lastPid, startedAt, onWait)
    await pause(Math.min(DAEMON_POLL_MS, remaining))
  }
}

async function awaitSuccessor(
  hs: Handshake,
  pause: Pause,
  oldPid: number | null,
  limitMs: number,
  onWait?: (status: DaemonStartWaitStatus) => void,
): Promise<EnsureDaemonOutcome | null> {
  const startedAt = Date.now()
  const deadline = startedAt + limitMs
  for (;;) {
    const v = await hs.handshakeDaemon({ timeoutMs: 500 })
    if (usable(hs, v) && (v.daemon?.pid ?? null) !== oldPid) {
      const pid = v.daemon?.pid ?? null
      adoptIfOurs(v)
      return rememberUsable(pid)
    }
    if (v.state === 'absent' && (await planeHold()).state === 'clear') return null
    const remaining = deadline - Date.now()
    if (remaining <= 0) return null
    noteWaitProgress('restarting', null, startedAt, onWait)
    await pause(Math.min(DAEMON_POLL_MS, remaining))
  }
}

export async function warmSessionRunner(workspaceDir: string, retiring?: string): Promise<boolean> {
  try {
    if (!(await ensureOwnedDaemon())) return false
    const { daemonControlRpc } = await import('../control/controlSocket.js')
    const { bootBirthFacts, carriedConsentOf, carriedKitOf } = await import('./bootBirthFacts.js')
    const reply = await daemonControlRpc(
      {
        op: 'concourseWarm',
        workspaceDir,
        ...(retiring !== undefined ? { retiring } : {}),
        ...carriedConsentOf(bootBirthFacts()),
        ...(bootCarriesRunnerOptions() ? { runnerOptionsPresent: true } : {}),
        ...carriedKitOf(bootBirthFacts()),
      },
      { timeoutMs: 5_000 },
    )
    return reply.ok === true && (reply.state === 'warmed' || reply.state === 'kept')
  } catch (error) {
    passedOver(error)
    return false
  }
}

let bootRunnerOptionsMemo: boolean | null = null
function bootCarriesRunnerOptions(): boolean {
  if (bootRunnerOptionsMemo !== null) return bootRunnerOptionsMemo
  try {
    bootRunnerOptionsMemo = runnerArgvFromBoot(process.argv.slice(2)).length > 0
  } catch {
    bootRunnerOptionsMemo = false
  }
  return bootRunnerOptionsMemo
}

let waiting: Promise<{ outcome: 'usable'; pid: number | null } | { outcome: 'gone' } | { outcome: 'timeout'; pid: number | null; elapsedMs: number; logOffset: number }> | null = null

export async function ensureOwnedDaemonWithOutcome(options: EnsureDaemonOptions = {}): Promise<EnsureDaemonOutcome> {
  const outcome = await ensureOwnedDaemonInner(options, false)
  if (outcome.ok) startScreenPresenceBeat()
  return outcome
}

export async function ensureOwnedDaemon(options: EnsureDaemonOptions = {}): Promise<boolean> {
  const outcome = await ensureOwnedDaemonWithOutcome(options)
  return outcome.ok
}

async function ensureOwnedDaemonInner(options: EnsureDaemonOptions, reentered: boolean): Promise<EnsureDaemonOutcome> {
  const pause = options.sleep ?? sleep
  const limitMs = options.limitMs ?? DAEMON_START_LIMIT_MS
  const onWait = options.onWait
  void import('../control/ownedDaemon.js')
    .then(m => {
      m.armDaemonSignInPoke()
      m.armDaemonExtensionsPoke()
    })
    .catch(passedOver)
  if (usableMemoActive() && !daemonHaltStanddownActive()) return { ok: true, pid: usableMemo?.pid ?? null }
  const hs = await import('../control/handshake.js')
  const first = await hs.handshakeDaemon({ timeoutMs: 500 })
  if (first.state === 'starting') {
    waiting ??= awaitUsableOrGone(hs, pause, limitMs, onWait).finally(() => {
      waiting = null
      publishWait(null)
    })
    const res = await waiting
    if (res.outcome === 'usable') return { ok: true, pid: res.pid }
    if (res.outcome === 'gone' && !reentered) return ensureOwnedDaemonInner(options, true)
    const { readDaemonLogTail } = await import('../control/ownedDaemon.js')
    const logPath = daemonLogPath()
    return failOutcome({
      kind: 'other-start-timed-out',
      pid: res.outcome === 'timeout' ? res.pid : null,
      elapsedMs: res.outcome === 'timeout' ? res.elapsedMs : limitMs,
      limitMs,
      logPath,
      logTail: readDaemonLogTail(logPath, res.outcome === 'timeout' ? res.logOffset : 0),
    })
  }
  if (usable(hs, first)) {
    const pid = first.daemon?.pid ?? null
    adoptIfOurs(first)
    if (first.state === 'matched') return rememberUsable(pid)
    const heal = await hs.healDaemonVersion(first, { by: `screen ${process.pid}` })
    if (heal.state !== 'restarting') return rememberUsable(pid)
    try {
      const successor = await awaitSuccessor(hs, pause, pid, limitMs, onWait)
      if (successor !== null) return successor
    } finally {
      publishWait(null)
    }
  }
  if (daemonHaltStanddownActive()) {
    return failOutcome({
      kind: 'standdown',
      detail: 'the daemon is standing down after a halt',
    })
  }
  if (healing === null) {
    healing = (async (): Promise<EnsureDaemonOutcome> => {
      const sPath = startLockPath()
      const owner = `start-${process.pid}-${randomUUID().slice(0, 8)}`
      let lockHeld = false
      const cleanupLockSync = (): void => {
        if (!lockHeld) return
        const current = readStartLockMeta(sPath)
        if (current !== null && current.owner === owner) {
          try {
            unlinkSync(sPath)
          } catch (error) {
            passedOver(error)
          }
        }
      }
      try {
        const dep = await awaitDeparture(hs, pause, limitMs, onWait)
        if (dep.outcome === 'usable') return { ok: true, pid: dep.pid }
        if (dep.outcome === 'timeout') {
          const { readDaemonLogTail } = await import('../control/ownedDaemon.js')
          const logPath = daemonLogPath()
          return failOutcome({
            kind: 'other-start-timed-out',
            pid: dep.pid,
            elapsedMs: dep.elapsedMs,
            limitMs,
            logPath,
            logTail: readDaemonLogTail(logPath, dep.logOffset),
          })
        }
        ensureDaemonHomeDir(daemonDir())
        const lock = await acquirePidLock(sPath, owner, { liveness: 'assume-alive', extra: { startedAt: Date.now() } })
        if (!lock.held) {
          const waited = await awaitUsableOrGone(hs, pause, limitMs, onWait)
          if (waited.outcome === 'usable') return { ok: true, pid: waited.pid }
          if (waited.outcome === 'gone' && !reentered) {
            healing = null
            return ensureOwnedDaemonInner(options, true)
          }
          const { readDaemonLogTail } = await import('../control/ownedDaemon.js')
          const logPath = daemonLogPath()
          return failOutcome({
            kind: 'other-start-timed-out',
            pid: waited.outcome === 'timeout' ? waited.pid : (lock.by?.pid ?? null),
            elapsedMs: waited.outcome === 'timeout' ? waited.elapsedMs : limitMs,
            limitMs,
            logPath,
            logTail: readDaemonLogTail(logPath, waited.outcome === 'timeout' ? waited.logOffset : 0),
          })
        }
        lockHeld = true
        process.once('exit', cleanupLockSync)
        const recheck = await hs.handshakeDaemon({ timeoutMs: 500 })
        if (usable(hs, recheck)) {
          adoptIfOurs(recheck)
          return rememberUsable(recheck.daemon?.pid ?? null)
        }
        const existingRecord = await readDaemonState()
        const existingDaemonLock = await probePidLock(join(daemonDir(), 'daemon.lock'), { liveness: 'assume-alive', cachedLiveness: true })
        if ((existingRecord !== null && isProcessAlive(existingRecord.pid)) || existingDaemonLock !== null) {
          lockHeld = false
          process.off('exit', cleanupLockSync)
          await releasePidLock(sPath, owner)
          const waited = await awaitUsableOrGone(hs, pause, limitMs, onWait)
          if (waited.outcome === 'usable') return { ok: true, pid: waited.pid }
          const { readDaemonLogTail } = await import('../control/ownedDaemon.js')
          const logPath = daemonLogPath()
          return failOutcome({
            kind: 'other-start-timed-out',
            pid: waited.outcome === 'timeout' ? waited.pid : (existingDaemonLock?.pid ?? existingRecord?.pid ?? null),
            elapsedMs: waited.outcome === 'timeout' ? waited.elapsedMs : limitMs,
            limitMs,
            logPath,
            logTail: readDaemonLogTail(logPath, waited.outcome === 'timeout' ? waited.logOffset : 0),
          })
        }
        const { readDaemonLogTail, spawnOwnedDaemonHandle } = await import('../control/ownedDaemon.js')
        const daemonExtraEnv: Record<string, string> = {}
        if (bootCarriesRunnerOptions()) {
          stampFlagOnEnv(daemonExtraEnv, 'MERCURY_DAEMON_NO_SELF_WARM', '1')
        } else {
          const { bootBirthFacts } = await import('./bootBirthFacts.js')
          if (bootBirthFacts().bypassConsent) stampFlagOnEnv(daemonExtraEnv, 'MERCURY_DAEMON_SELF_WARM_CONSENT', '1')
        }
        const spawned = spawnOwnedDaemonHandle(getCwd(), {
          label: 'switchboard',
          ...(options.allowRetry === true ? { allowRetry: true } : {}),
          ...(Object.keys(daemonExtraEnv).length > 0 ? { extraEnv: daemonExtraEnv } : {}),
        })
        if (!spawned.ok) {
          return failOutcome({
            kind: 'spawn-refused',
            detail: spawned.detail,
            ...(spawned.logPath !== undefined ? { logPath: spawned.logPath } : {}),
          })
        }
        const currentMeta = readStartLockMeta(sPath)
        if (currentMeta !== null && currentMeta.owner === owner) {
          publishInDaemonHome(
            'the daemon start lock',
            sPath,
            JSON.stringify({ ...currentMeta, daemonPid: spawned.handle.pid, logOffset: spawned.handle.logOffset }),
          )
        }
        return await awaitSpawnedUsable(hs, pause, spawned.handle, limitMs, readDaemonLogTail, onWait)
      } catch (error) {
        passedOver(error)
        return failOutcome({
          kind: 'spawn-refused',
          detail: `the daemon could not start (${error instanceof Error ? error.message : String(error)})`,
          logPath: daemonLogPath(),
        })
      } finally {
        publishWait(null)
        process.off('exit', cleanupLockSync)
        if (lockHeld) {
          lockHeld = false
          await releasePidLock(sPath, owner).catch(passedOver)
        }
        healing = null
      }
    })()
  }
  return healing
}
