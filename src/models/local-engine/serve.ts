import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { getSessionId } from '../../boot/process-state/processState.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { getCwd } from '../../platform/files/cwd.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import { sleep } from '../../platform/async/sleep.js'
import { readAvailableRamBytes } from '../local-fit/availableMemory.js'
import { freeMemoryGapWords } from '../local-fit/evaluate.js'
import { admitLocalEngineStart, START_REFUSED_WORDS, startLocalEngineService, type LocalStartNeed } from '../local-fit/gate.js'
import { gibWords } from '../local-server/localServerMemory.js'
import type { ServiceRecord, ServiceSpec } from '../../tools/engines/project-services/contracts.js'
import { readRecord, reconcileRecord, stopService, waitForReady } from '../../tools/engines/project-services/serviceManager.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import type { EngineModelRow, EngineServeRequest, EngineServeRole, EngineServed } from './contracts.js'
import { ENGINE_COMMAND_WORDS, engineCommand, engineEntry, engineMachineOf, findLocalEngine, type EngineIo } from './engine.js'
import { engineLadder, engineLimits, engineStartTight, type EngineMachine } from './fit.js'
import { pullCommandLine } from './pull.js'
import { readEngineRefusal, type EngineRefusal } from './refusal.js'
import { forgetEnginePort, rememberEnginePort, rememberEngineWindow } from './remembered.js'
import { engineCheckpointOf, engineDeviceBytes, engineMemoryBytes, engineStartNeed, onCard, placeEngine, type EngineCheckpoint } from './server/models.js'
import { ENGINE_LOAD_WAIT_MS } from './server/identity.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const ENGINE_SERVICES: Readonly<Record<EngineServeRole, string>> = { session: 'mercury-engine', helper: 'mercury-engine-helper' }
const ENGINE_RECORD_FILES: Readonly<Record<EngineServeRole, string>> = { session: 'served.json', helper: 'helper.json' }
export const ENGINE_DEFAULT_PORT = 8080
export const ENGINE_HOST = '127.0.0.1'
const ENGINE_DRAIN_SECONDS = 4

type EngineServedRecord = EngineServed & { project: string; busy?: { port: number }; startNeed?: LocalStartNeed }

type EnginePortPick = { port: number; busy?: { port: number } }

export type ServeIo = EngineIo & {
  cwd?: string
  sessionId?: string
  owner?: OwnerKey
  role?: EngineServeRole
  startWaitMs?: number
  signal?: AbortSignal
  onLoading?: (seconds: number) => void
  onPort?: (pick: EnginePortPick) => void
  freeMemoryBytes?: () => Promise<number>
  machine?: EngineMachine
  rememberPort?: (port: number) => void
  rememberWindow?: (repo: string, window: number) => void
  forgetPort?: (port: number) => void
  servedFile?: string
  helperFile?: string
  serviceEnv?: Record<string, string>
  sleep?: (ms: number) => Promise<void>
}

export class EngineStartError extends Error {
  constructor(message: string, public readonly refusal: EngineRefusal | null, public readonly tight: { needBytes: number; freeBytes: number; offers: string[]; window?: number } | null = null) {
    super(message)
  }
}

type RoleIo = Pick<ServeIo, 'role' | 'servedFile' | 'helperFile'>

function roleOf(io: RoleIo): EngineServeRole {
  return io.role ?? 'session'
}

function otherRole(role: EngineServeRole): EngineServeRole {
  return role === 'session' ? 'helper' : 'session'
}

function recordFile(io: RoleIo = {}): string {
  const served = io.servedFile ?? join(getMercuryHome(), 'local-engine', ENGINE_RECORD_FILES.session)
  if (roleOf(io) === 'session') return served
  return io.helperFile ?? join(dirname(served), ENGINE_RECORD_FILES.helper)
}

export function helperFailureFile(io: Pick<RoleIo, 'servedFile' | 'helperFile'> = {}): string {
  return join(dirname(recordFile({ ...io, role: 'helper' })), 'helper-failure.json')
}

function readServedRecordStrict(io: RoleIo = {}): EngineServedRecord | null {
  let text: string
  try {
    text = readFileSync(recordFile(io), 'utf8')
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
  const raw: unknown = JSON.parse(text)
  if (raw === null) return null
  if (typeof raw === 'object' && typeof (raw as EngineServedRecord).repo === 'string' && typeof (raw as EngineServedRecord).port === 'number' && typeof (raw as EngineServedRecord).project === 'string') {
    return raw as EngineServedRecord
  }
  throw new SyntaxError("it is not a record of Mercury's engine")
}

export function readServedRecord(io: RoleIo = {}): EngineServedRecord | null {
  try {
    return readServedRecordStrict(io)
  } catch (error) {
    logForDebugging(`local-engine: served record at ${recordFile(io)} could not be read (${errorMessage(error)})`, { level: 'warn' })
    passedOver(error)
    return null
  }
}

function writeServedRecord(record: EngineServedRecord | null, io: RoleIo = {}): void {
  publishAtomicSync(recordFile(io), JSON.stringify(record) + '\n', { mode: 0o600 })
}

export function servedByEngine(io: RoleIo = {}): readonly EngineServed[] {
  const record = readServedRecord(io)
  if (record === null) return []
  const service = reconcileRecord(record.project, ENGINE_SERVICES[roleOf(io)])
  if (service === null || !['starting', 'ready', 'running'].includes(service.state) || service.pid === null) return []
  const { project: _project, busy: _busy, startNeed: _startNeed, ...served } = record
  return [{ ...served, pid: service.pid }]
}

function servedEngineRecord(io: RoleIo = {}): (EngineServedRecord & { service: ServiceRecord }) | null {
  const record = readServedRecord(io)
  if (record === null) return null
  const service = reconcileRecord(record.project, ENGINE_SERVICES[roleOf(io)])
  if (service === null) return null
  return { ...record, service }
}

function servedEngineRecordStrict(io: RoleIo = {}): (EngineServedRecord & { service: ServiceRecord }) | null {
  const record = readServedRecordStrict(io)
  if (record === null) return null
  const service = reconcileRecord(record.project, ENGINE_SERVICES[roleOf(io)])
  if (service === null) return null
  return { ...record, service }
}

export function engineServiceOf(root: string, io: Pick<RoleIo, 'servedFile' | 'helperFile'> = {}): { cwd: string; name: string; startNeed?: LocalStartNeed } | undefined {
  for (const role of ['session', 'helper'] as const) {
    const record = servedEngineRecord({ ...io, role })
    if (record !== null && LIVE_STATES.includes(record.service.state) && root === `http://${ENGINE_HOST}:${record.port}`) {
      return { cwd: record.project, name: ENGINE_SERVICES[role], ...(record.startNeed !== undefined ? { startNeed: record.startNeed } : {}) }
    }
  }
  return undefined
}

export function engineDied(root: string, pid: number, io: Pick<RoleIo, 'servedFile' | 'helperFile'> = {}): boolean {
  for (const role of ['session', 'helper'] as const) {
    const record = servedEngineRecord({ ...io, role })
    if (record === null || record.pid !== pid || root !== `http://${ENGINE_HOST}:${record.port}`) continue
    return !record.service.explicitStop && (record.service.state === 'failed' || record.service.state === 'stopped')
  }
  return false
}

export function rememberedEnginePort(io: RoleIo = {}): number | undefined {
  return readServedRecord(io)?.port
}

const LIVE_STATES = ['starting', 'ready', 'running']

export function engineHeldBytes(served: Pick<EngineServed, 'repo' | 'window' | 'promptCacheGib' | 'backend' | 'kv'>, where: 'memory' | 'gpu'): number {
  const point = engineCheckpointOf(served.repo)
  if (point === undefined) return 0
  const backend = served.backend ?? 'cpu'
  if (where === 'gpu' ? backend === 'cpu' : onCard(backend)) return 0
  return (where === 'gpu' ? engineDeviceBytes : engineMemoryBytes)({ ...point, promptCacheGib: served.promptCacheGib }, served.window, { backend, kv: served.kv ?? 'f16' })
}

function heldBytesOf(record: (EngineServedRecord & { service: ServiceRecord }) | null, states: readonly string[], where: 'memory' | 'gpu'): number {
  return record === null || !states.includes(record.service.state) ? 0 : engineHeldBytes(record, where)
}

type ServePoint = Pick<EngineCheckpoint, 'repo' | 'shortName' | 'promptCacheGib'>

function serveArgs(point: ServePoint, window: number, port: number, name = point.shortName, held: readonly string[] = []): string[] {
  return ['serve', point.repo, '--name', name, '--context', String(window), '--prompt-cache-gib', String(point.promptCacheGib), '--port', String(port), ...held]
}

export function engineWillRun(row: EngineModelRow, window: number, promptCacheGib?: number): string[] {
  const port = row.port ?? rememberedEnginePort() ?? ENGINE_DEFAULT_PORT
  const pulls = row.state === 'not-pulled' ? [pullCommandLine(row.repo)] : []
  const point = promptCacheGib !== undefined ? { ...row, promptCacheGib } : row
  return [...pulls, [ENGINE_COMMAND_WORDS, ...serveArgs(point, window, port)].join(' ')]
}

async function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

export type EngineAddress = { host: string; port: number }

export function engineAddressHeld(at: EngineAddress, waitMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(at)
    const settle = (held: boolean): void => {
      socket.destroy()
      resolve(held)
    }
    socket.setTimeout(waitMs, () => settle(true))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

async function pickEnginePort(preferred: number, free: (port: number) => Promise<boolean> = portFree, lost: readonly number[] = []): Promise<EnginePortPick> {
  for (let port = preferred; port < preferred + 50; port += 1) {
    if (!lost.includes(port) && (await free(port))) return port === preferred ? { port } : { port, busy: { port: preferred } }
  }
  throw new EngineStartError(`no free port from ${preferred} on`, null)
}

export async function defaultFreeMemory(platform: NodeJS.Platform): Promise<number> {
  return readAvailableRamBytes({ platform })
}

function memoryOffers(records: readonly { name: string }[], ollamaRunning: boolean): string[] {
  const offers: string[] = []
  if (ollamaRunning) offers.push('ollama stop frees its model')
  if (records.some(record => record.name === 'local-gguf')) offers.push("s on Mercury's own llama.cpp server stops it")
  return offers
}

function engineServiceSpec(entry: string, point: ServePoint, window: number, port: number, cwd: string, name?: string, extraEnv: Record<string, string> = {}, role: EngineServeRole = 'session', held: readonly string[] = []): ServiceSpec {
  const { command, args } = engineCommand(entry)
  return {
    name: ENGINE_SERVICES[role],
    command,
    args: [...args, ...serveArgs(point, window, port, name, held), '--drain-seconds', String(ENGINE_DRAIN_SECONDS)],
    cwd,
    env: extraEnv,
    readiness: [{ kind: 'http', url: `http://${ENGINE_HOST}:${port}/health` }],
    readinessMode: 'all',
    restart: 'never',
    lifecycle: role === 'helper' ? 'session' : 'project',
  }
}

function logTail(record: ServiceRecord | null, bytes = 65_536): string {
  if (record === null) return ''
  try {
    const log = openSync(record.logFile, 'r')
    try {
      const size = fstatSync(log).size
      const start = Math.max(record.logStartByte ?? 0, size - bytes)
      const tail = Buffer.alloc(Math.max(0, size - start))
      return tail.toString('utf8', 0, readSync(log, tail, 0, tail.length, start))
    } finally {
      closeSync(log)
    }
  } catch (error) {
    passedOver(error)
    return ''
  }
}

export async function startEngine(request: EngineServeRequest, io: ServeIo = {}): Promise<EngineServed & { warnings: readonly string[] }> {
  const warnings: string[] = []
  const role = request.role ?? io.role ?? 'session'
  const scoped: ServeIo = { ...io, role }
  const service = ENGINE_SERVICES[role]
  const entry = io.entry ?? engineEntry()
  const checkpoint = engineCheckpointOf(request.repo)
  if (checkpoint === undefined) throw new EngineStartError(`Mercury's engine has no checkpoint named ${request.repo}`, null)
  const point = { ...checkpoint, ...(request.promptCacheGib !== undefined ? { promptCacheGib: request.promptCacheGib } : {}) }
  const name = request.name ?? point.shortName
  const cwd = io.cwd ?? getCwd()
  const sessionId = io.sessionId ?? getSessionId()
  const pause = io.sleep ?? sleep
  const llama = io.machine === undefined ? (await findLocalEngine(io)).llamacpp : undefined
  const machine = io.machine ?? engineMachineOf(io, llama!)
  const line = { point, window: request.window, name }
  let existing: ReturnType<typeof servedEngineRecordStrict>
  try {
    existing = servedEngineRecordStrict(scoped)
  } catch (error) {
    throw new EngineStartError(`the record of what is already serving could not be read (${errorMessage(error)}) · nothing was started — delete ${recordFile(scoped)} if nothing is serving, then serve again`, null)
  }
  const live = existing !== null && LIVE_STATES.includes(existing.service.state) ? existing : null
  if (live !== null && role === 'helper') {
    const { project: _project, busy: _busy, startNeed: _startNeed, service: liveService, ...served } = live
    return { ...served, pid: liveService.pid ?? served.pid, warnings }
  }
  const other = servedEngineRecord({ ...scoped, role: otherRole(role) })
  const alone = placeEngine(point, request.window, engineLimits(machine, line))
  const shared =
    machine.gpu === undefined
      ? undefined
      : {
          ...machine.gpu,
          usableBytes: Math.max(
            0,
            machine.gpu.usableBytes + (onCard(machine.gpu.backend) ? heldBytesOf(live, LIVE_STATES, 'gpu') : 0) - heldBytesOf(other, LIVE_STATES, 'gpu'),
          ),
        }
  const raw = io.freeMemoryBytes !== undefined ? await io.freeMemoryBytes() : await defaultFreeMemory(machine.platform)
  const freeBytes = Math.max(0, raw + heldBytesOf(live, LIVE_STATES, 'memory') - heldBytesOf(other, ['starting'], 'memory'))
  const placedAt = (window: number, at: EngineMachine = machine): ReturnType<typeof placeEngine> =>
    placeEngine(point, window, engineLimits({ ...at, freeBytes: raw > 0 ? freeBytes : at.freeBytes, ...(shared !== undefined ? { gpu: shared } : {}) }, { ...line, window }))
  const placed = placedAt(request.window)
  const startNeed = engineStartNeed(placed)
  const needBytes = startNeed.needBytes
  const gate = await admitLocalEngineStart({ ...startNeed, platform: machine.platform, availableRamBytes: freeBytes })
  if (!gate.ok) {
    if (gate.reason === 'critical-pressure') throw new EngineStartError(gate.sentence, null)
    const ollama = await portFree(11434).then(free => !free)
    const offers = memoryOffers(role === 'session' && LIVE_STATES.includes(reconcileRecord(cwd, 'local-gguf')?.state ?? '') ? [{ name: 'local-gguf' }] : [], ollama)
    const holds = engineLadder(point, machine)
      .map(rung => rung.window)
      .filter(window => window < request.window)
      .reverse()
      .find(window => {
        const seat = placedAt(window)
        return seat.fits && !engineStartTight(seat, freeBytes)
      })
    throw new EngineStartError(
      `${gibWords(needBytes)} needed · ${gibWords(freeBytes)} free${live !== null ? ` once ${live.name} stops` : ''} · ${freeMemoryGapWords(needBytes, freeBytes)} · ${START_REFUSED_WORDS}`,
      null,
      { needBytes, freeBytes, offers, ...(holds !== undefined ? { window: holds } : {}) },
    )
  }
  const servedPoint = { ...point, promptCacheGib: request.promptCacheGib ?? placed.promptCacheGib }
  if (live !== null) warnings.push(...(await stopEngine(live.name, scoped)).warnings)
  const preferred = request.port ?? rememberedEnginePort(scoped) ?? ENGINE_DEFAULT_PORT
  const held = [...(alone.fits && alone.backend !== 'cpu' && !(placed.fits && placed.backend !== 'cpu') ? ['--backend', 'cpu'] : []), ...(placed.fits && placed.kv !== alone.kv ? ['--kv-cache', placed.kv] : [])]
  const begun = Date.now()
  const deadline = begun + (io.startWaitMs ?? ENGINE_LOAD_WAIT_MS)
  const lost: number[] = []
  let pick: EnginePortPick
  let record: EngineServedRecord
  for (;;) {
    pick = await pickEnginePort(preferred, portFree, lost)
    io.onPort?.(pick)
    const spec = engineServiceSpec(entry, servedPoint, request.window, pick.port, cwd, name, io.serviceEnv ?? {}, role, held)
    const started = await startLocalEngineService(gate.pass, { spec, sessionId, ...(io.owner !== undefined ? { owner: io.owner } : {}) })
    if ('error' in started) throw new EngineStartError(started.error, null)
    record = {
      repo: point.repo,
      name,
      port: pick.port,
      window: request.window,
      pid: started.record.pid ?? 0,
      startedAt: new Date(started.record.startedAt ?? Date.now()).toISOString(),
      project: cwd,
      ...(pick.busy !== undefined ? { busy: pick.busy } : {}),
      promptCacheGib: servedPoint.promptCacheGib,
      startNeed,
      ...(placed.fits ? { backend: placed.backend, placement: placed.placement, kv: placed.kv } : {}),
    }
    writeServedRecord(record, scoped)
    let outbid = false
    for (;;) {
      if (io.signal?.aborted) {
        await stopEngine(name, scoped)
        throw new EngineStartError('the start was stopped', null)
      }
      const ready = await waitForReady(cwd, service, 500)
      if (ready.ready) break
      const state = ready.record?.state
      if (ready.record === null || state === 'failed' || state === 'stopped') {
        const tail = logTail(ready.record)
        if (role === 'session' || readServedRecord(scoped)?.port === pick.port) writeServedRecord(null, scoped)
        const exit = { code: ready.record?.lastExitCode ?? null, signal: ready.record?.lastExitCode === -1 ? 'SIGKILL' : null }
        const refusal = readEngineRefusal(tail, { window: request.window, ladder: engineLadder(point, machine), exit })
        if (refusal.kind !== 'port' || refusal.port !== pick.port) throw new EngineStartError(refusal.line, refusal)
        outbid = true
        break
      }
      io.onLoading?.(Math.round((Date.now() - begun) / 1000))
      if (Date.now() >= deadline) {
        await stopEngine(name, scoped)
        throw new EngineStartError('the model did not finish loading', null)
      }
      await pause(0)
    }
    if (!outbid) break
    lost.push(pick.port)
  }
  try {
    ;(io.rememberPort ?? rememberEnginePort)(pick.port)
  } catch (error) {
    passedOver(error)
    const detail = `port ${pick.port} of Mercury's engine could not be remembered (${errorMessage(error)}) — local discovery does not look for it there`
    logError(new Error(detail))
    logForDebugging(`local-engine: ${detail}`, { level: 'error' })
    warnings.push(`port ${pick.port} could not be saved — the next start may pick another`)
  }
  if (role === 'session') {
    try {
      ;(io.rememberWindow ?? rememberEngineWindow)(point.repo, request.window)
    } catch (error) {
      passedOver(error)
      const detail = `the window ${request.window} for ${point.repo} could not be remembered (${errorMessage(error)}) — the next start offers the earlier window`
      logError(new Error(detail))
      logForDebugging(`local-engine: ${detail}`, { level: 'error' })
      warnings.push(`the window for ${name} could not be saved — the next start may offer the earlier window`)
    }
  }
  const settled = llama !== undefined ? placedAt(request.window, engineMachineOf(io, llama)) : placed
  if (settled.fits && (settled.backend !== record.backend || settled.placement !== record.placement || settled.kv !== record.kv)) {
    record.backend = settled.backend
    record.placement = settled.placement
    record.kv = settled.kv
    writeServedRecord(record, scoped)
  }
  const { project: _project, busy: _busy, startNeed: _startNeed, ...served } = record
  return { ...served, pid: readRecord(cwd, service)?.pid ?? record.pid, warnings }
}

export async function stopEngine(name: string, io: Pick<ServeIo, 'role' | 'servedFile' | 'helperFile' | 'forgetPort'> = {}): Promise<{ warnings: readonly string[]; readError?: string }> {
  let record: EngineServedRecord | null
  try {
    record = readServedRecordStrict(io)
  } catch (error) {
    logForDebugging(`local-engine: served record at ${recordFile(io)} could not be read (${errorMessage(error)})`, { level: 'warn' })
    passedOver(error)
    return { warnings: [], readError: errorMessage(error) }
  }
  if (record === null) return { warnings: [] }
  if (record.name !== name && record.repo !== name) return { warnings: [] }
  const warnings: string[] = []
  const stopped = await stopService(record.project, ENGINE_SERVICES[roleOf(io)])
  if (!('error' in stopped) && (await portFree(record.port))) {
    const { reapStaleChild } = await import('./server/serve.js')
    await reapStaleChild(record.port, process.platform, line => void warnings.push(line))
  }
  writeServedRecord(null, io)
  try {
    ;(io.forgetPort ?? forgetEnginePort)(record.port)
  } catch (error) {
    passedOver(error)
    logError(new Error(`port ${record.port} of the stopped engine could not be forgotten (${errorMessage(error)}) — discovery keeps probing it`))
    warnings.push(`port ${record.port} was not removed (${errorMessage(error)}), so discovery may still probe it`)
  }
  if ('error' in stopped) throw new Error(stopped.error)
  if (stopped.note !== undefined) throw new Error(stopped.note)
  return { warnings }
}
