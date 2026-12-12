
import { registerSyncExit } from '../../../platform/processes/syncExit.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { registerCleanup } from '../../../platform/processes/cleanupRegistry.js'
import { encodePtyFrame, ptyHostLaunch } from './ptyHost.js'
import { endProcessTree } from '../../../platform/processes/processGroup.js'
import { subprocessEnv } from '../../../platform/processes/subprocessEnv.js'
import { execFileNoThrowWithCwd } from '../../../platform/processes/execFileNoThrow.js'
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { connect } from 'node:net'
import * as path from 'node:path'
import { getProcessStartToken, getProcessStartTokenAsync, getProcessStartTokenCachedOrRefresh } from '../../../daemon/control/ownerWatch.js'
import type { OwnerKey } from '../../../engine/run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../../../engine/run-owner/ownerLifecycle.js'
import { durableAtomicPublishSync } from '../../../platform/substrate/durablePublish.js'
import { getMercuryHome } from '../../../platform/environment/envUtils.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { killSignalForChild, posixProcessTableSupported, supportsGracefulSigterm, syncStartTokenSupported } from '../../../platform/host-os/processes.js'
import {
  describeCondition,
  SERVICE_NAME_RE,
  type ReadinessCondition,
  type ReadinessStatus,
  type ServiceInputMode,
  type ServiceRecord,
  type ServiceSpec,
} from './contracts.js'
import {
  installServiceExecutionDomain,
  projectServiceExecution,
} from './executionProjection.js'
import { pollUntil } from '../../../platform/async/deadline.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { recordToolShellGroup } from '../../../platform/shell/parentGuard.js'

const RESTART_BACKOFF_BASE_MS = 500
const RESTART_BACKOFF_MAX_MS = 15_000
const MAX_AUTO_RESTARTS = 5
const WAIT_REGISTRATION_GRACE_MS = 2_000
const OUTPUT_POLL_MS = 25
const OUTPUT_QUIET_MS = 100


function projectSlug(cwd: string): string {
  return path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-').slice(-80)
}

function servicesDir(cwd: string): string {
  return path.join(getMercuryHome(), 'services', projectSlug(cwd))
}

function recordPath(cwd: string, name: string): string {
  return path.join(servicesDir(cwd), `${name}.json`)
}

function logPath(cwd: string, name: string): string {
  return path.join(servicesDir(cwd), `${name}.log`)
}

function writeRecord(cwd: string, record: ServiceRecord): void {
  mkdirSync(servicesDir(cwd), { recursive: true })
  durableAtomicPublishSync(
    recordPath(cwd, record.spec.name),
    JSON.stringify(record, null, 2),
  )
  projectServiceExecution(cwd, record)
}

type StrictRecordRead = { ok: true; record: ServiceRecord | null } | { ok: false; error: string }

function readRecordStrict(cwd: string, name: string): StrictRecordRead {
  const file = recordPath(cwd, name)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, record: null }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  let raw: ServiceRecord
  try {
    raw = JSON.parse(text) as ServiceRecord
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (raw === null || typeof raw !== 'object' || raw.schema !== 1 || !raw.spec?.name) {
    return { ok: false, error: `invalid service record at ${file}` }
  }
  return { ok: true, record: raw }
}

export function readRecord(cwd: string, name: string): ServiceRecord | null {
  try {
    const raw = JSON.parse(readFileSync(recordPath(cwd, name), 'utf8')) as ServiceRecord
    if (raw.schema !== 1 || !raw.spec?.name) return null
    return raw
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function listRecords(cwd: string): ServiceRecord[] {
  try {
    const dir = servicesDir(cwd)
    const names = existsSync(dir)
      ? readFileSyncDirNames(dir)
      : []
    return names
      .map(n => readRecord(cwd, n))
      .filter((r): r is ServiceRecord => r !== null)
      .sort((a, b) => a.spec.name.localeCompare(b.spec.name))
  } catch (error) {
    passedOver(error)
    return []
  }
}

function readFileSyncDirNames(dir: string): string[] {
  const { readdirSync } = require('node:fs') as typeof import('node:fs')
  return readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => f.slice(0, -5))
}


const liveChildren = new Map<string, ChildProcess>()

const childSessions = new WeakMap<ChildProcess, string>()

export function serviceChildNamed(pid: number): { readonly name: string; readonly session: string | undefined } | undefined {
  for (const [key, child] of liveChildren) if (child.pid === pid && child.exitCode === null && child.signalCode === null) return { name: key, session: childSessions.get(child) }
  return undefined
}
const projectChildren = new Set<string>()
const restartTimers = new Map<string, ReturnType<typeof setTimeout>>()
const startedBy = new Map<string, { cwd: string; name: string; owner: OwnerKey }>()

const projectKeyOf = (spec: ServiceSpec): string => spec.project ?? spec.cwd

function childKey(cwd: string, name: string): string {
  return `${path.resolve(cwd)}::${name}`
}

export function liveServiceChildren(): Array<{ key: string; pid: number | undefined }> {
  return [...liveChildren.entries()]
    .filter(([, child]) => child.exitCode === null && child.signalCode === null)
    .map(([key, child]) => ({ key, pid: child.pid }))
}

registerCleanup(async () => {
  const children = [...liveChildren].filter(([key]) => !projectChildren.has(key))
  for (const [key] of children) liveChildren.delete(key)
  await Promise.all(children.map(([, child]) => endProcessTree(child, 'SIGTERM').catch(passedOverAs(undefined))))
})

registerSyncExit(() => {
  for (const [key, child] of liveChildren) {
    if (projectChildren.has(key)) continue
    try {
      child.kill('SIGTERM')
    } catch (error) {
      passedOver(error)
    }
  }
})


function processAlive(pid: number | null, startToken: string | null): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false
  }
  if (startToken) {
    const current = getProcessStartTokenCachedOrRefresh(pid, undefined, startToken)
    if (current !== null && current !== startToken) return false
  }
  return true
}

const TOKEN_BACKFILL_RETRY_MS = [500, 1500, 3500] as const

function captureStartTokenAsync(cwd: string, name: string, pid: number, attempt = 0): void {
  void getProcessStartTokenAsync(pid)
    .then(token => {
      const current = readRecord(cwd, name)
      if (!current || current.pid !== pid || current.startToken !== null) return
      if (token === null) {
        const delay = TOKEN_BACKFILL_RETRY_MS[attempt]
        if (delay === undefined) return
        const timer = startTimeout(() => captureStartTokenAsync(cwd, name, pid, attempt + 1), delay)
        timer.unref?.()
        return
      }
      if (token === '') return
      writeRecord(cwd, { ...current, startToken: token, updatedAt: Date.now() })
    })
    .catch(passedOver)
}

function ownedLiveChild(cwd: string, name: string, pid: number): boolean {
  const child = liveChildren.get(childKey(cwd, name))
  return child !== undefined && child.pid === pid && child.exitCode === null && child.signalCode === null
}

function reconcileLoadedRecord(cwd: string, record: ServiceRecord): ServiceRecord {
  const liveStates = new Set(['starting', 'ready', 'running', 'stopping'])
  if (liveStates.has(record.state) && !processAlive(record.pid, record.startToken)) {
    const reconciled: ServiceRecord = {
      ...record,
      state: record.explicitStop ? 'stopped' : 'failed',
      pid: null,
      startToken: null,
      stoppedAt: record.stoppedAt ?? Date.now(),
      updatedAt: Date.now(),
    }
    writeRecord(cwd, reconciled)
    return reconciled
  }
  return record
}

export function reconcileRecordStrict(cwd: string, name: string): StrictRecordRead {
  const loaded = readRecordStrict(cwd, name)
  if (!loaded.ok || loaded.record === null) return loaded
  return { ok: true, record: reconcileLoadedRecord(cwd, loaded.record) }
}

export function reconcileAllStrict(
  cwd: string,
): { ok: true; records: ServiceRecord[]; unreadable: Array<{ name: string; error: string }> } | { ok: false; error: string } {
  const dir = servicesDir(cwd)
  let names: string[]
  try {
    names = readFileSyncDirNames(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, records: [], unreadable: [] }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const records: ServiceRecord[] = []
  const unreadable: Array<{ name: string; error: string }> = []
  for (const name of names) {
    const loaded = reconcileRecordStrict(cwd, name)
    if (!loaded.ok) unreadable.push({ name, error: loaded.error })
    else if (loaded.record !== null) records.push(loaded.record)
  }
  records.sort((a, b) => a.spec.name.localeCompare(b.spec.name))
  unreadable.sort((a, b) => a.name.localeCompare(b.name))
  return { ok: true, records, unreadable }
}

export function reconcileRecord(cwd: string, name: string): ServiceRecord | null {
  const record = readRecord(cwd, name)
  if (!record) return null
  return reconcileLoadedRecord(cwd, record)
}

export function reconcileAll(cwd: string): ServiceRecord[] {
  return listRecords(cwd)
    .map(r => reconcileRecord(cwd, r.spec.name))
    .filter((r): r is ServiceRecord => r !== null)
}

installServiceExecutionDomain({
  stop: (cwd, name) => stopService(cwd, name),
})


async function checkCondition(
  record: ServiceRecord,
  condition: ReadinessCondition,
  startedAt: number,
): Promise<ReadinessStatus> {
  const base = { condition, met: false, detail: describeCondition(condition) }
  try {
    switch (condition.kind) {
      case 'log': {
        const re = new RegExp(condition.regex, 'm')
        let text = ''
        try {
          text = readFileSync(record.logFile, 'utf8')
        } catch {
          return { ...base, detail: `${base.detail} — no log yet` }
        }
        const fromThisStart = text.slice(record.logStartByte ?? 0)
        return re.test(fromThisStart)
          ? { ...base, met: true, detail: `${base.detail} — matched` }
          : { ...base, detail: `${base.detail} — not yet` }
      }
      case 'tcp': {
        const ok = await new Promise<boolean>(resolve => {
          const socket = connect(
            { host: condition.host ?? '127.0.0.1', port: condition.port, timeout: 1_000 },
            () => {
              socket.destroy()
              resolve(true)
            },
          )
          socket.on('error', () => resolve(false))
          socket.on('timeout', () => {
            socket.destroy()
            resolve(false)
          })
        })
        return ok
          ? { ...base, met: true, detail: `${base.detail} — accepting` }
          : { ...base, detail: `${base.detail} — refused` }
      }
      case 'http': {
        try {
          const res = await fetch(condition.url, {
            method: condition.method ?? 'GET',
            signal: AbortSignal.timeout(2_000),
          })
          const wantStatus = condition.status ?? 200
          if (res.status !== wantStatus) {
            return { ...base, detail: `${base.detail} — got ${res.status}` }
          }
          if (condition.bodyRegex) {
            const body = await res.text()
            if (!new RegExp(condition.bodyRegex, 'm').test(body)) {
              return { ...base, detail: `${base.detail} — status ok, body mismatch` }
            }
          }
          return { ...base, met: true, detail: `${base.detail} — ok` }
        } catch (e) {
          return { ...base, detail: `${base.detail} — ${e instanceof Error ? e.message.slice(0, 60) : 'unreachable'}` }
        }
      }
      case 'file': {
        try {
          if (condition.contentRegex) {
            const text = readFileSync(condition.path, 'utf8')
            return new RegExp(condition.contentRegex, 'm').test(text)
              ? { ...base, met: true, detail: `${base.detail} — matched` }
              : { ...base, detail: `${base.detail} — content not yet` }
          }
          statSync(condition.path)
          return { ...base, met: true, detail: `${base.detail} — exists` }
        } catch {
          return { ...base, detail: `${base.detail} — absent` }
        }
      }
      case 'stable': {
        const aliveFor = Date.now() - startedAt
        const alive = processAlive(record.pid, record.startToken)
        return alive && aliveFor >= condition.ms
          ? { ...base, met: true, detail: `${base.detail} — stable (${aliveFor}ms)` }
          : { ...base, detail: alive ? `${base.detail} — ${aliveFor}ms so far` : `${base.detail} — process not alive` }
      }
    }
  } catch (e) {
    return { ...base, detail: `${base.detail} — check failed: ${e instanceof Error ? e.message.slice(0, 60) : String(e)}` }
  }
}

async function withPortHolder(cwd: string, status: ReadinessStatus): Promise<ReadinessStatus> {
  if (!posixProcessTableSupported()) return status
  const condition = status.condition
  let host: string
  let port: number
  if (condition.kind === 'tcp') {
    host = condition.host ?? '127.0.0.1'
    port = condition.port
  } else if (condition.kind === 'http') {
    try {
      const url = new URL(condition.url)
      host = url.hostname
      port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    } catch { return status }
  } else return status
  host = host.replace(/^\[|\]$/g, '')
  if (!['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'].includes(host)) return status
  const result = await execFileNoThrowWithCwd('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn'], { cwd, timeout: 1_000, maxBuffer: 4096 })
  if (result.code !== 0) return status
  let pid = ''
  let command = ''
  for (const line of result.stdout.split('\n')) {
    if (/^p\d+$/.test(line)) { pid = line.slice(1); command = '' }
    else if (line.startsWith('c')) command = line.slice(1).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200)
    else if (line.startsWith('n') && pid) {
      const address = line.slice(1, line.lastIndexOf(':')).replace(/^\[|\]$/g, '')
      if (address === '*' || address === host || host === 'localhost' || host === '0.0.0.0' || host === '::') {
        return { ...status, met: false, detail: `${describeCondition(condition)} — held by PID ${pid}${command ? ` (${command})` : ''}` }
      }
    }
  }
  return status
}

export async function evaluateReadiness(
  cwd: string,
  record: ServiceRecord,
): Promise<{ ready: boolean; statuses: ReadinessStatus[] }> {
  const startedAt = record.startedAt ?? Date.now()
  const statuses = await Promise.all(
    record.spec.readiness.map(async c => {
      const status = await checkCondition(record, c, startedAt)
      return record.state === 'failed' ? withPortHolder(cwd, status) : status
    }),
  )
  const ready =
    statuses.length === 0
      ? processAlive(record.pid, record.startToken)
      : record.spec.readinessMode === 'any'
        ? statuses.some(s => s.met)
        : statuses.every(s => s.met)
  return { ready, statuses }
}

export async function waitForReady(
  cwd: string,
  name: string,
  timeoutMs: number,
): Promise<{ ready: boolean; statuses: ReadinessStatus[]; record: ServiceRecord | null; error?: string }> {
  type ReadyResult = { ready: boolean; statuses: ReadinessStatus[]; record: ServiceRecord | null; error?: string }
  const deadline = Date.now() + timeoutMs
  const registrationGraceMs = Math.min(timeoutMs, WAIT_REGISTRATION_GRACE_MS)
  const registration = await pollUntil<
    { kind: 'record'; record: ServiceRecord } | { kind: 'done'; result: ReadyResult },
    { kind: 'done'; result: ReadyResult }
  >(
    () => {
      const loaded = reconcileRecordStrict(cwd, name)
      if (!loaded.ok) return { kind: 'done', result: { ready: false, statuses: [], record: null, error: loaded.error } }
      if (loaded.record) return { kind: 'record', record: loaded.record }
      return undefined
    },
    100,
    registrationGraceMs,
    () => ({ kind: 'done', result: { ready: false, statuses: [], record: null } }),
  )
  if (registration.kind === 'done') return registration.result

  let initial: ServiceRecord | null = registration.record
  let lastRecord: ServiceRecord = registration.record
  let lastStatuses: ReadinessStatus[] = []
  return pollUntil(
    async () => {
      let record: ServiceRecord | null = initial
      initial = null
      if (!record) {
        const loaded = reconcileRecordStrict(cwd, name)
        if (!loaded.ok) return { ready: false, statuses: [], record: null, error: loaded.error }
        record = loaded.record
        if (!record) return { ready: false, statuses: [], record: null }
      }
      if (record.state === 'failed' || record.state === 'stopped') {
        const { statuses } = await evaluateReadiness(cwd, record)
        return { ready: false, statuses, record }
      }
      const { ready, statuses } = await evaluateReadiness(cwd, record)
      lastRecord = record
      lastStatuses = statuses
      if (ready) {
        if (record.state === 'starting') {
          const updated: ServiceRecord = {
            ...record,
            state: 'ready',
            readiness: statuses,
            updatedAt: Date.now(),
          }
          writeRecord(cwd, updated)
          return { ready: true, statuses, record: updated }
        }
        return { ready: true, statuses, record }
      }
      return undefined
    },
    250,
    Math.max(0, deadline - Date.now()),
    () => {
      const updated: ServiceRecord = { ...lastRecord, readiness: lastStatuses, updatedAt: Date.now() }
      writeRecord(cwd, updated)
      return { ready: false, statuses: lastStatuses, record: updated }
    },
  )
}


export interface StartOptions {
  spec: ServiceSpec
  sessionId: string
  owner?: OwnerKey
}

async function stopServicesOf(owner: OwnerKey): Promise<void> {
  const mine = [...startedBy].filter(([, row]) => row.owner === owner)
  await Promise.all(
    mine.map(async ([key, row]) => {
      let ok = false
      try {
        const res = await stopService(row.cwd, row.name)
        ok = !('error' in res) && res.note === undefined
        if (!ok) logForDebugging(`service ${row.name}: owner stop did not complete: ${'error' in res ? res.error : res.note}`)
      } catch (error) {
        logForDebugging(`service ${row.name}: owner stop failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (!ok) {
        const child = liveChildren.get(key)
        if (child && child.exitCode === null && child.signalCode === null) {
          try {
            await endProcessTree(child, 'SIGTERM')
            ok = true
          } catch (error) {
            logForDebugging(`service ${row.name}: owner fallback stop failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      if (ok) startedBy.delete(key)
    }),
  )
}

registerOwnerScopedStore({
  name: 'project-services',
  live: true,
  dispose(owner) {
    void stopServicesOf(owner)
  },
  disposeAsync(owner) {
    return stopServicesOf(owner)
  },
  clearAllForShutdown() {
    startedBy.clear()
  },
  get size() {
    return startedBy.size
  },
})

function validateSpec(spec: ServiceSpec): string | null {
  if (!SERVICE_NAME_RE.test(spec.name)) {
    return `invalid service name '${spec.name}' (want ${SERVICE_NAME_RE})`
  }
  if (!spec.command) return 'command is required'
  return null
}

export async function startService(
  opts: StartOptions,
): Promise<{ record: ServiceRecord } | { error: string }> {
  const { spec, sessionId, owner } = opts
  const invalid = validateSpec(spec)
  if (invalid) return { error: invalid }
  const project = projectKeyOf(spec)
  const loaded = reconcileRecordStrict(project, spec.name)
  if (!loaded.ok) return { error: loaded.error }
  const existing = loaded.record
  if (existing && ['starting', 'ready', 'running', 'stopping'].includes(existing.state)) {
    return {
      error: `service '${spec.name}' is already ${existing.state} (pid ${existing.pid}) — stop or restart it instead`,
    }
  }

  mkdirSync(servicesDir(project), { recursive: true })
  const logFile = logPath(project, spec.name)
  let logStartByte = 0
  try {
    logStartByte = statSync(logFile, { throwIfNoEntry: false })?.size ?? 0
  } catch {
    logStartByte = 0
  }
  let logFd: number
  try {
    logFd = openSync(logFile, 'a')
  } catch (e) {
    return { error: `cannot open log file ${logFile}: ${e instanceof Error ? e.message : String(e)}` }
  }

  const launch = spec.pty === true ? await ptyHostLaunch(spec) : { command: spec.command, args: spec.args }
  if ('error' in launch) {
    closeSync(logFd)
    return { error: launch.error }
  }
  let child: ChildProcess
  try {
    child = spawn(launch.command, launch.args, {
      windowsHide: true,
      cwd: spec.cwd,
      env: { ...subprocessEnv(), ...(spec.env ?? {}) },
      stdio: ['pipe', logFd, logFd],
      detached: spec.lifecycle === 'project',
    })
  } catch (e) {
    closeSync(logFd)
    return { error: `spawn failed: ${e instanceof Error ? e.message : String(e)}` }
  }
  closeSync(logFd)
  if (!child.pid) {
    child.on('error', () => {})
    return { error: 'spawn produced no pid' }
  }
  if (spec.lifecycle === 'project') {
    child.unref()
    recordToolShellGroup(child.pid)
  }

  const record: ServiceRecord = {
    schema: 1,
    spec,
    state: 'starting',
    pid: child.pid,
    startToken: syncStartTokenSupported() ? getProcessStartToken(child.pid) : null,
    startedAt: Date.now(),
    stoppedAt: null,
    lastExitCode: null,
    explicitStop: false,
    restartCount: existing?.restartCount ?? 0,
    readiness: [],
    logFile,
    ownerSessionId: sessionId,
    logStartByte,
    updatedAt: Date.now(),
  }
  writeRecord(project, record)
  liveChildren.set(childKey(project, spec.name), child)
  childSessions.set(child, sessionId)
  if (spec.lifecycle === 'project') projectChildren.add(childKey(project, spec.name))
  if (owner !== undefined && spec.lifecycle === 'session') startedBy.set(childKey(project, spec.name), { cwd: project, name: spec.name, owner })
  captureStartTokenAsync(project, spec.name, child.pid)

  child.on('exit', (code, signal) => {
    if (liveChildren.get(childKey(project, spec.name)) === child) {
      liveChildren.delete(childKey(project, spec.name))
      projectChildren.delete(childKey(project, spec.name))
      startedBy.delete(childKey(project, spec.name))
    }
    const current = readRecord(project, spec.name)
    if (!current || current.startedAt !== record.startedAt) return
    const explicit = current.explicitStop
    const exited: ServiceRecord = {
      ...current,
      state: explicit ? 'stopped' : code === 0 ? 'stopped' : 'failed',
      pid: null,
      startToken: null,
      stoppedAt: Date.now(),
      lastExitCode: code ?? (signal ? -1 : null),
      updatedAt: Date.now(),
    }
    writeRecord(project, exited)
    if (
      !explicit &&
      exited.state === 'failed' &&
      spec.restart === 'on-failure' &&
      exited.restartCount < MAX_AUTO_RESTARTS
    ) {
      const backoff = Math.min(
        RESTART_BACKOFF_BASE_MS * 2 ** exited.restartCount,
        RESTART_BACKOFF_MAX_MS,
      )
      const timer = startTimeout(() => {
        restartTimers.delete(childKey(project, spec.name))
        const latest = readRecord(project, spec.name)
        if (!latest || latest.explicitStop) return
        void startService({ spec, sessionId, ...(owner !== undefined ? { owner } : {}) }).then(result => {
          if ('record' in result) {
            writeRecord(project, {
              ...result.record,
              restartCount: exited.restartCount + 1,
              updatedAt: Date.now(),
            })
          } else {
            logForDebugging(`service ${spec.name}: auto-restart failed: ${result.error}`)
          }
        })
      }, backoff)
      timer.unref?.()
      restartTimers.set(childKey(project, spec.name), timer)
    }
  })

  return { record }
}

function signalPid(pid: number, signal: NodeJS.Signals): void {
  const sig = killSignalForChild(signal)
  if (sig === undefined) {
    process.kill(pid)
  } else {
    process.kill(pid, sig)
  }
}

type ServiceStrikeVerdict = 'no-process' | 'strike' | 'refuse-unverified' | 'refuse-reused'

function decideServiceStrike(facts: {
  pid: number | null
  startToken: string | null
  currentToken: string | null
  ownedHandle?: boolean
}): ServiceStrikeVerdict {
  if (!facts.pid) return 'no-process'
  if (facts.ownedHandle === true) return 'strike'
  if (facts.currentToken === '') return 'no-process'
  if (facts.startToken === null || facts.currentToken === null) return 'refuse-unverified'
  return facts.currentToken === facts.startToken ? 'strike' : 'refuse-reused'
}

function strikeRefusalNote(name: string, pid: number, verdict: ServiceStrikeVerdict): string {
  return verdict === 'refuse-reused'
    ? `service '${name}' was not force-stopped: pid ${pid} now belongs to a DIFFERENT process (the pid was reused) — the record is cleared and nothing was killed`
    : `service '${name}' was not force-stopped: pid ${pid} could not be confirmed as this service (no start-time identity to check it against) — the record is cleared and nothing was killed; check the process yourself if it is still running`
}

export async function stopService(
  cwd: string,
  name: string,
): Promise<{ record: ServiceRecord; note?: string } | { error: string }> {
  const loaded = reconcileRecordStrict(cwd, name)
  if (!loaded.ok) return { error: loaded.error }
  const record = loaded.record
  if (!record) return { error: `no service '${name}' in this project` }
  const pending = restartTimers.get(childKey(cwd, name))
  if (pending) {
    stopTimeout(pending)
    restartTimers.delete(childKey(cwd, name))
  }
  const marked: ServiceRecord = { ...record, explicitStop: true, state: record.pid ? 'stopping' : 'stopped', updatedAt: Date.now() }
  writeRecord(cwd, marked)
  const clear = (note?: string): { record: ServiceRecord; note?: string } => {
    const stopped: ServiceRecord = {
      ...marked,
      state: 'stopped',
      pid: null,
      startToken: null,
      stoppedAt: marked.stoppedAt ?? Date.now(),
      updatedAt: Date.now(),
      ...(note !== undefined ? { stopNote: note } : {}),
    }
    writeRecord(cwd, stopped)
    return { record: stopped, ...(note !== undefined ? { note } : {}) }
  }
  if (!record.pid || !processAlive(record.pid, record.startToken)) return clear()

  const owned = ownedLiveChild(cwd, name, record.pid)
  const live = owned ? null : await getProcessStartTokenAsync(record.pid, record.startToken)
  const verdict = decideServiceStrike({ pid: record.pid, startToken: record.startToken, currentToken: live, ownedHandle: owned })
  if (verdict === 'no-process') return clear()
  if (verdict !== 'strike') {
    const note = strikeRefusalNote(name, record.pid, verdict)
    logForDebugging(`[services] ${note}`)
    return clear(note)
  }

  if (!supportsGracefulSigterm()) {
    await endProcessTree(record.pid, 'SIGKILL')
  } else {
    try {
      signalPid(record.pid, 'SIGTERM')
    } catch (error) {
      passedOver(error)
    }
  }
  await pollUntil(
    () => (!processAlive(record.pid, record.startToken) ? true : undefined),
    100,
    5_000,
    () => false,
  )
  if (processAlive(record.pid, record.startToken)) {
    const stillOwned = ownedLiveChild(cwd, name, record.pid)
    const stillOurs = decideServiceStrike({
      pid: record.pid,
      startToken: record.startToken,
      currentToken: stillOwned ? null : await getProcessStartTokenAsync(record.pid, record.startToken),
      ownedHandle: stillOwned,
    })
    if (stillOurs === 'strike') await endProcessTree(record.pid, 'SIGKILL')
    else if (stillOurs !== 'no-process') return clear(strikeRefusalNote(name, record.pid, stillOurs))
  }
  const final = reconcileRecord(cwd, name) ?? marked
  if (final.state !== 'stopped') {
    const stopped: ServiceRecord = { ...final, state: 'stopped', pid: null, startToken: null, stoppedAt: Date.now(), updatedAt: Date.now() }
    writeRecord(cwd, stopped)
    return { record: stopped }
  }
  return { record: final }
}

export async function restartService(
  cwd: string,
  name: string,
  sessionId: string,
  owner?: OwnerKey,
): Promise<{ record: ServiceRecord } | { error: string }> {
  const loaded = readRecordStrict(cwd, name)
  if (!loaded.ok) return { error: loaded.error }
  const record = loaded.record
  if (!record) return { error: `no service '${name}' in this project — start it first` }
  const keeper = startedBy.get(childKey(cwd, name))?.owner ?? owner
  const stopped = await stopService(cwd, name)
  if ('error' in stopped) return stopped
  if (stopped.note !== undefined) {
    return { error: `restart failed: ${stopped.note}` }
  }
  const started = await startService({ spec: record.spec, sessionId, ...(keeper !== undefined ? { owner: keeper } : {}) })
  if ('error' in started) return started
  const bumped: ServiceRecord = {
    ...started.record,
    restartCount: record.restartCount + 1,
    updatedAt: Date.now(),
  }
  writeRecord(cwd, bumped)
  return { record: bumped }
}

export function sendInput(
  cwd: string,
  name: string,
  text: string,
  sessionId: string,
  mode: ServiceInputMode = 'submit',
): { ok: true; pty: boolean } | { error: string } {
  const loaded = reconcileRecordStrict(cwd, name)
  if (!loaded.ok) return { error: loaded.error }
  const record = loaded.record
  if (!record) return { error: `no service '${name}' in this project` }
  if (!record.pid) return { error: `service '${name}' is ${record.state} — nothing to write to` }
  const child = liveChildren.get(childKey(cwd, name))
  if (!child || !child.stdin || child.stdin.destroyed) {
    return {
      error:
        record.ownerSessionId && record.ownerSessionId !== sessionId
          ? `service '${name}' was spawned by another session (${record.ownerSessionId}) — its stdin lives there`
          : `service '${name}' has no writable stdin in this session`,
    }
  }
  if (record.spec.pty === true) {
    child.stdin.write(encodePtyFrame(mode === 'eof' ? { t: 'eof' } : { t: mode, text }))
    return { ok: true, pty: true }
  }
  if (mode === 'eof') child.stdin.end()
  else if (mode === 'write') child.stdin.write(text)
  else child.stdin.write(text.endsWith('\n') ? text : text + '\n')
  return { ok: true, pty: false }
}


export function logEnd(cwd: string, name: string): number {
  const record = readRecord(cwd, name)
  if (!record) return 0
  try {
    return statSync(record.logFile).size
  } catch (error) {
    passedOver(error)
    return 0
  }
}

export async function awaitOutput(
  cwd: string,
  name: string,
  cursor: number,
  timeoutMs: number,
): Promise<{ record: ServiceRecord | null; grew: boolean }> {
  let lastGrowth: number | null = null
  let seen = cursor
  let lastRecord: ServiceRecord | null = null
  return pollUntil(
    () => {
      const record = reconcileRecord(cwd, name)
      lastRecord = record
      const size = logEnd(cwd, name)
      if (size > seen) {
        seen = size
        lastGrowth = Date.now()
      }
      if (record === null || record.pid === null) return { record, grew: seen > cursor }
      if (lastGrowth !== null && Date.now() - lastGrowth >= OUTPUT_QUIET_MS) return { record, grew: true }
      return undefined
    },
    left => Math.min(OUTPUT_POLL_MS, left),
    timeoutMs,
    () => ({ record: lastRecord, grew: seen > cursor }),
  )
}

export async function readLogs(
  cwd: string,
  name: string,
  opts: { cursor?: number; limitLines?: number; filterRegex?: string; tail?: boolean },
): Promise<
  | { lines: string[]; nextCursor: number; eof: boolean; totalBytes: number }
  | { error: string }
> {
  const loaded = readRecordStrict(cwd, name)
  if (!loaded.ok) return { error: loaded.error }
  const record = loaded.record
  if (!record) return { error: `no service '${name}' in this project` }
  let size = 0
  try {
    size = statSync(record.logFile).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { lines: [], nextCursor: 0, eof: true, totalBytes: 0 }
    }
    return { error: error instanceof Error ? error.message : String(error) }
  }
  const limit = Math.min(opts.limitLines ?? 100, 1000)
  let start = opts.cursor ?? 0
  if (opts.tail && opts.cursor === undefined) {
    start = Math.max(0, size - 64 * 1024)
  }
  if (start >= size) return { lines: [], nextCursor: size, eof: true, totalBytes: size }
  let text: string
  try {
    text = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      createReadStream(record.logFile, { start, end: Math.min(size - 1, start + 512 * 1024) })
        .on('data', chunk => {
          chunks.push(chunk as Buffer)
        })
        .on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        .on('error', reject)
    })
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  let lines = text.split('\n')
  const consumedBytes = Buffer.byteLength(text, 'utf8')
  const atEof = start + consumedBytes >= size
  if (!atEof && lines.length > 1) lines.pop()
  if (opts.filterRegex) {
    try {
      const re = new RegExp(opts.filterRegex)
      lines = lines.filter(l => re.test(l))
    } catch {
      return { error: `invalid filter regex: ${opts.filterRegex}` }
    }
  }
  const shown = opts.tail ? lines.slice(-limit) : lines.slice(0, limit)
  const nextCursor = start + consumedBytes
  return {
    lines: shown.filter(l => l.length > 0),
    nextCursor,
    eof: atEof,
    totalBytes: size,
  }
}
