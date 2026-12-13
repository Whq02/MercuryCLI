import { passedOver } from '../../../platform/errors/passedOver.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { modalComputeRate, runnerComputeSeconds } from '../costs.js'
import { HostCreateError } from '../vendors/http.js'
import type { CiBudget, CiReservation } from './ciBudget.js'
import { listBoxes, readBox } from '../boxes.js'
import { reachBox, type HostKeySaved } from './firstContact.js'
import { closeWorkspace, openWorkspace, workspaceFor } from './workspace.js'
import type { RunnerSpec } from './admission.js'
export { runnerSpec } from './admission.js'
import type { CloudRentalProgress, VastRentOptions } from './rental.js'
import { hostDirectory, watchHostDirectory } from '../store.js'
import { hostRunner, type HostRunner, type SshTarget } from '../ssh.js'
import { remote, remoteOnceReached } from './transport.js'
import { NetworkLimitError } from './vastNetworkWatch.js'

type Reason = 'completed' | 'failed' | 'cancelled' | 'idle' | 'deadline' | 'operator' | 'network-limit'
interface Times { id: string; workdir: string; startedAt: string; expiresAt: string }
type Resource =
  | { vendor: 'box'; target: SshTarget }
  | { vendor: 'modal'; target: SshTarget; pricePerHour: number; resourceId: string; providerSeconds: number }
  | { vendor: 'vast'; target: SshTarget; pricePerHour: number; resourceId: string; providerSeconds: number; inetUpCostPerGb?: number; inetDownCostPerGb?: number; networkFree?: boolean; maxNetworkUsd?: number }
export type RunnerRecord = Times & (
  | { vendor: 'box'; target: SshTarget }
  | { vendor: 'modal'; target?: SshTarget; pricePerHour: number; resourceId?: string; providerSeconds: number }
  | { vendor: 'vast'; target?: SshTarget; pricePerHour: number; resourceId?: string; providerSeconds: number }
) & { kind?: 'ci' | 'agent'; status: 'opening' | 'running' | 'released' | 'unconfirmed'; reason?: string; targetLabel?: string; endedAt?: string }
export type RunnerLease = Times & Resource & { hostKeySaved?: HostKeySaved; signal: AbortSignal; active<T>(run: () => Promise<T>): Promise<T>; detach(): void; release(reason: Reason): Promise<void> }
export interface OpenLeaseOptions {
  readonly budget?: CiBudget
  readonly onProgress?: (event: CloudRentalProgress) => void
  readonly onWarning?: (words: string) => void
  readonly prepared?: VastRentOptions['prepared']
  readonly targetLabel: string
  readonly kind?: 'ci' | 'agent'
}
const directory = () => { const dir = join(hostDirectory(), 'runners'); mkdirSync(dir, { mode: 0o700, recursive: true }); return dir }
const pathOf = (id: string) => {
  if (!/^run-[0-9a-f-]{36}$/.test(id)) throw new Error('Give the runner id from cloud ls.')
  return join(directory(), id + '.json')
}
const save = (record: RunnerRecord) => publishAtomicSync(pathOf(record.id), JSON.stringify(record) + '\n', { mode: 0o600 })
export const readRunnerRecord = (id: string): RunnerRecord => JSON.parse(readFileSync(pathOf(id), 'utf8'))
export const listRunnerRecords = (): RunnerRecord[] => readdirSync(directory()).filter(file => file.endsWith('.json')).map(file => readRunnerRecord(file.slice(0, -5)))
export function markRunnerStopping(id: string, reason: Reason): void {
  const record = readRunnerRecord(id)
  if (record.status === 'released' || record.reason === reason) return
  save({ ...record, reason })
}
export function stoppedByOperator(id: string): boolean {
  try { return readRunnerRecord(id).reason === 'operator' } catch { return false }
}
export function onOperatorStop(id: string, stop: () => void): () => void {
  const name = id + '.json'
  let told = false
  const look = (file: string | null): void => {
    if (told || (file !== null && file !== name) || !stoppedByOperator(id)) return
    told = true
    stop()
  }
  const close = watchHostDirectory(directory(), look)
  look(null)
  return close
}
export async function releaseRunnerRecord(id: string, reason: Reason, runner: HostRunner = hostRunner): Promise<void> {
  const record = readRunnerRecord(id)
  if (record.status === 'released') return
  await releaseRecord(record, reason, runner)
}
async function releaseRecord(record: RunnerRecord, reason: Reason, runner: HostRunner): Promise<string | undefined> {
  const { id } = record
  let stopped: string | undefined
  const effectiveReason = record.reason === 'operator' ? 'operator' : reason
  try {
    if (record.vendor === 'box') {
      await remote(record.target, closeWorkspace(id), { signal: AbortSignal.timeout(30_000) })
    } else {
      const { endRental } = await import('./rental.js')
      stopped = await endRental(record, runner)
      if (record.target?.pinnedHostsFile) {
        rmSync(join(hostDirectory(), 'runner-keys', record.id), { force: true })
        rmSync(join(hostDirectory(), 'runner-keys', record.id + '.known_hosts'), { force: true })
      }
    }
    save({ ...record, status: 'released', reason: effectiveReason, endedAt: new Date().toISOString() })
    return stopped
  } catch (error) {
    save({ ...record, status: 'unconfirmed', reason: String(error) })
    if (record.vendor === 'vast' && error instanceof Error) throw error
    throw new Error(`Runner ${id} teardown is unconfirmed. Check ${record.vendor} ${record.vendor === 'box' ? record.target.host : record.resourceId ?? record.id} before renting again: ${error}`)
  }
}
export function savedRunnerBox(name: string): SshTarget {
  const box = readBox(name)
  if (!box) {
    const saved = listBoxes().filter(other => other.kind === 'ssh' && other.os === 'linux').map(other => other.name)
    throw new Error(`No computer is saved as ${name}. Save one: mercury host add ${name} --ssh HOST --os linux [--user USER] [--port PORT] [--key PATH]${saved.length ? `\nSaved: ${saved.join(', ')}` : ''}`)
  }
  if (!box.target || box.os !== 'linux') throw new Error('Choose a registered Linux SSH computer with box:NAME.')
  return box.target
}
export async function openRunnerLease(spec: RunnerSpec, runner: HostRunner, signal: AbortSignal, options: OpenLeaseOptions): Promise<RunnerLease> {
  signal.throwIfAborted()
  const { idleMs, maxMs } = spec
  const { targetLabel, kind, budget } = options
  if (budget && spec.vendor !== budget.vendor) throw new Error(`This budget is only for ${budget.name}. Nothing was rented.`)
  const startedAt = new Date().toISOString(), id = 'run-' + randomUUID(), workdir = workspaceFor(id)
  let resource: Resource, seconds: number, expires = Date.parse(startedAt), hostKeySaved: HostKeySaved | undefined
  let hold: CiReservation | undefined, created: string | undefined, actualRate: number | undefined
  let chargeStart = performance.now(), lifetimeMs = Infinity
  let retry: Promise<void> | undefined
  const endedElsewhere = (): boolean => {
    try { return readRunnerRecord(id).status === 'released' } catch { return false }
  }
  const settle = async (stopped: string | undefined): Promise<void> => {
    const instance = stopped ?? created
    if (!instance || !hold) return
    const client = options.prepared?.client
    const bill = client && spec.vendor === 'vast' ? () => client.instanceBill(instance, Math.floor(Date.parse(startedAt) / 1000), AbortSignal.timeout(10_000)) : undefined
    await hold.stopped(Math.min(lifetimeMs, performance.now() - chargeStart), bill, actualRate)
  }
  const outstanding = (record: RunnerRecord): void => {
    const stop = async (): Promise<void> => {
      if (!endedElsewhere()) return finish(record, 'operator')
      const { endRental } = await import('./rental.js')
      await settle(await endRental(record, runner))
    }
    hold?.outstanding(() => retry ??= stop().finally(() => { retry = undefined }), endedElsewhere)
  }
  const finish = async (record: RunnerRecord, reason: Reason): Promise<void> => {
    if (!hold) return releaseRunnerRecord(id, reason, runner)
    let stopped: string | undefined
    try { stopped = await releaseRecord(record, reason, runner) } catch (error) { outstanding(record); throw error }
    await settle(stopped)
  }
  if (spec.vendor === 'box') {
    const target = savedRunnerBox(spec.name)
    hostKeySaved = await reachBox(targetLabel, target, signal)
    resource = { target, vendor: 'box' }; seconds = runnerComputeSeconds(0, 0, maxMs); expires = Date.parse(startedAt) + 1000 * seconds
  } else {
    const { rent } = await import('./rental.js')
    let opening: RunnerRecord | undefined
    const beforeCreate = (pricePerHour: number, providerSeconds: number, lifetime?: number): void => {
      signal.throwIfAborted()
      chargeStart = performance.now()
      if (lifetime !== undefined) lifetimeMs = lifetime * 1000
      const record: RunnerRecord = { id, vendor: spec.vendor, workdir, startedAt, pricePerHour, providerSeconds, targetLabel, ...(kind === undefined ? {} : { kind }), expiresAt: new Date(Date.parse(startedAt) + 1000 * providerSeconds).toISOString(), status: 'opening' }
      save(record)
      opening = record
    }
    try {
      if (spec.vendor === 'modal') {
        hold = budget?.reserve({ vendor: spec.vendor, pricePerHour: modalComputeRate, seconds: runnerComputeSeconds(spec.capUsd, modalComputeRate, spec.maxMs), networkUsd: 0 })
        const rental = await rent(spec, id, runner, signal, beforeCreate, { onProgress: options.onProgress })
        seconds = rental.totalSeconds; expires = Date.parse(rental.expiresAt); resource = { vendor: 'modal', target: rental.target, pricePerHour: rental.pricePerHour, resourceId: rental.resourceId, providerSeconds: seconds }
      } else {
        const prepared = options.prepared
        if (budget) {
          if (!prepared) throw new Error('The Vast.ai offer has not been priced. Nothing was rented.')
          hold = budget.reserve({ vendor: spec.vendor, pricePerHour: prepared.offer.dphTotal, seconds: runnerComputeSeconds(0, 0, maxMs), networkUsd: prepared.offer.networkFree ? 0 : prepared.facts.maxNetworkUsd })
        }
        const rental = await rent(spec, id, runner, signal, beforeCreate, { onProgress: options.onProgress, prepared, onCreated: (instance, rate) => { created = instance; actualRate = rate > 0 ? rate : undefined } })
        seconds = rental.totalSeconds; expires = Date.parse(rental.expiresAt)
        resource = { vendor: 'vast', target: rental.target, pricePerHour: rental.pricePerHour, resourceId: rental.resourceId, providerSeconds: seconds, inetUpCostPerGb: rental.inetUpCostPerGb, inetDownCostPerGb: rental.inetDownCostPerGb, networkFree: rental.networkFree, maxNetworkUsd: rental.maxNetworkUsd }
      }
    } catch (error) {
      if (!opening || error instanceof HostCreateError && error.outcome === 'refused') hold?.notStarted()
      if (opening) try { await finish(opening, 'failed') } catch (cleanup) { throw new AggregateError([error, cleanup], `${error}; ${cleanup}`) }
      throw error
    }
  }
  const lease = { id, ...resource, workdir, startedAt, expiresAt: new Date(expires).toISOString() }
  const record: RunnerRecord = { ...lease, ...(kind === undefined ? {} : { kind }), status: 'opening', targetLabel }
  const controller = new AbortController()
  const watchController = new AbortController()
  let ending: Promise<void> | undefined, idleTimer: NodeJS.Timeout | undefined, deadline: NodeJS.Timeout | undefined
  let attached = true
  const detach = (): void => {
    if (!attached) return
    attached = false
    watchController.abort()
    stopTimeout(idleTimer); stopTimeout(deadline); signal.removeEventListener('abort', cancel)
  }
  const release = (reason: Reason): Promise<void> => {
    if (ending) return ending
    if (!attached) return Promise.resolve()
    detach()
    if (!controller.signal.aborted) controller.abort(new Error(reason))
    ending = finish(record, reason)
    return ending
  }
  const stop = (reason: Reason) => { void release(reason).catch(passedOver) }
  const cancel = () => {
    let reason: Reason = 'cancelled'
    try { if (readRunnerRecord(id).reason === 'operator') reason = 'operator' } catch {}
    stop(reason)
  }
  let scopes = 0
  const armIdle = () => { if (attached && scopes === 0) idleTimer = startTimeout(() => stop('idle'), idleMs) }
  async function active<T>(run: () => Promise<T>): Promise<T> {
    controller.signal.throwIfAborted()
    if (!attached) throw new Error('The runner was detached; attach to it before starting more work.')
    stopTimeout(idleTimer); scopes++
    try { return await run() } finally { scopes--; armIdle() }
  }
  try {
    save(record)
    signal.addEventListener('abort', cancel, { once: true }); signal.throwIfAborted()
    deadline = startTimeout(() => stop('deadline'), Math.max(0, expires - Date.now()))
    if (resource.vendor === 'vast' && !resource.networkFree && resource.maxNetworkUsd !== undefined) {
      const { startVastNetworkWatch } = await import('./rental.js')
      void startVastNetworkWatch(resource.resourceId, targetLabel, resource.maxNetworkUsd, Date.parse(startedAt), watchController.signal, {
        onWarning: words => { options.onWarning?.(words) },
        onExceeded: error => { if (!controller.signal.aborted) controller.abort(error) },
      }).catch(passedOver)
    }
    await remoteOnceReached(resource.target, openWorkspace(id, Math.max(1, Math.ceil((expires - Date.now()) / 1000))), controller.signal)
    controller.signal.throwIfAborted(); record.status = 'running'; save(record)
    armIdle(); return { ...lease, ...(hostKeySaved === undefined ? {} : { hostKeySaved }), signal: controller.signal, active, detach: () => { detach(); outstanding(record) }, release }
  } catch (error) {
    const net = controller.signal.reason instanceof NetworkLimitError ? controller.signal.reason : undefined
    await release(net === undefined ? 'failed' : 'network-limit')
    throw net ?? error
  }
}
