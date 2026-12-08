import { passedOver } from '../../../platform/errors/passedOver.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { runnerComputeSeconds } from '../costs.js'
import { readBox } from '../boxes.js'
import { closeWorkspace, openWorkspace, workspaceFor } from './workspace.js'
import { hostDirectory } from '../store.js'
import { hostRunner, type HostRunner, type SshTarget } from '../ssh.js'
import { remote } from './transport.js'

export interface RunnerSpec { target: string; capUsd: number; idleMs?: number; maxMs?: number; cacheVolume?: string }
export interface RunnerRecord { id: string; vendor: string; target?: SshTarget; workdir: string; startedAt: string; pricePerHour: number; expiresAt: string; resourceId?: string; status: 'opening' | 'running' | 'released' | 'unconfirmed'; reason?: string }
export interface RunnerLease extends RunnerRecord { target: SshTarget; signal: AbortSignal; touch(): void; release(reason: string): Promise<void> }
const directory = () => { const dir = join(hostDirectory(), 'runners'); mkdirSync(dir, { mode: 0o700, recursive: true }); return dir }
const pathOf = (id: string) => {
  if (!/^run-[0-9a-f-]{36}$/.test(id)) throw new Error('Give the runner id from cloud ls.')
  return join(directory(), id + '.json')
}
const save = (record: RunnerRecord) => publishAtomicSync(pathOf(record.id), JSON.stringify(record) + '\n', { mode: 0o600 })
export const readRunnerRecord = (id: string): RunnerRecord => JSON.parse(readFileSync(pathOf(id), 'utf8'))
export const listRunnerRecords = (): RunnerRecord[] => readdirSync(directory()).filter(file => file.endsWith('.json')).map(file => readRunnerRecord(file.slice(0, -5)))
export async function releaseRunnerRecord(id: string, reason: string, runner: HostRunner = hostRunner): Promise<void> {
  const record = readRunnerRecord(id)
  if (record.status === 'released') return
  try {
    if (record.vendor === 'box') {
      if (!record.target) throw new Error('Missing SSH target on stored runner record.')
      await remote(record.target, closeWorkspace(id), { signal: AbortSignal.timeout(30_000) })
    } else {
      const { endRental } = await import('./rental.js')
      await endRental(record, runner)
    }
    save({ ...record, status: 'released', reason })
  } catch (error) { save({ ...record, status: 'unconfirmed', reason: String(error) }); throw new Error(`Runner ${id} teardown is unconfirmed. Check ${record.vendor} ${record.resourceId ?? record.target?.host} before renting again: ${error}`) }
}
export async function openRunnerLease(spec: RunnerSpec, runner: HostRunner, signal: AbortSignal): Promise<RunnerLease> {
  signal.throwIfAborted()
  const idle = spec.idleMs ?? 300_000, max = spec.maxMs ?? 3600_000
  if (!Number.isSafeInteger(idle) || idle < 1000 || idle > 86_400_000) throw new Error('Runner idle timeout must be between one second and one day.')
  runnerComputeSeconds(spec.capUsd, 0, max)
  const startedAt = new Date().toISOString(), id = 'run-' + randomUUID(), workdir = workspaceFor(id)
  let resource: { vendor: string; target: SshTarget; pricePerHour: number; seconds: number; resourceId?: string }
  if (spec.target.startsWith('box:')) {
    if (spec.cacheVolume) throw new Error('Cloud cache volumes attach at rental creation, not to registered SSH boxes.')
    const box = readBox(spec.target.slice(4))
    if (!box?.target || box.os !== 'linux') throw new Error('Choose a registered Linux SSH computer with box:NAME.')
    resource = { target: box.target, vendor: 'box', pricePerHour: 0, seconds: runnerComputeSeconds(spec.capUsd, 0, max) }
  } else {
    const { rent } = await import('./rental.js')
    let requested = false
    try {
      resource = await rent(spec, id, runner, signal, (pricePerHour, seconds) => {
        save({ id, vendor: 'modal', workdir, startedAt, pricePerHour, expiresAt: new Date(Date.parse(startedAt) + 1000 * seconds).toISOString(), status: 'opening' }); requested = true
      })
    } catch (error) {
      if (requested) await releaseRunnerRecord(id, 'Rental setup failed: ' + String(error), runner)
      throw error
    }
  }
  const { seconds, ...identity } = resource
  const expires = Date.parse(startedAt) + 1000 * seconds
  const record: RunnerRecord = { id, ...identity, workdir, startedAt, expiresAt: new Date(expires).toISOString(), status: 'opening' }
  const controller = new AbortController()
  let ending: Promise<void> | undefined, idleTimer: NodeJS.Timeout | undefined, deadline: NodeJS.Timeout | undefined
  const release = (reason: string): Promise<void> => {
    if (ending) return ending
    stopTimeout(idleTimer); stopTimeout(deadline); signal.removeEventListener('abort', cancel)
    controller.abort(new Error(reason))
    ending = releaseRunnerRecord(id, reason, runner)
    return ending
  }
  const stop = (reason: string) => { void release(reason).catch(passedOver) }
  const cancel = () => stop('Runner cancelled')
  const touch = () => { if (!controller.signal.aborted) { stopTimeout(idleTimer); idleTimer = startTimeout(() => stop('Runner idle timeout'), idle) } }
  try {
    save(record)
    signal.addEventListener('abort', cancel, { once: true }); signal.throwIfAborted()
    deadline = startTimeout(() => stop('Runner compute cap or duration reached'), Math.max(0, expires - Date.now())); touch()
    await remote(resource.target, openWorkspace(id, Math.max(1, Math.ceil((expires - Date.now()) / 1000))), { signal: controller.signal })
    controller.signal.throwIfAborted(); record.status = 'running'; save(record)
    return { ...record, target: resource.target, signal: controller.signal, touch, release }
  } catch (error) { await release(String(error)); throw error }
}
