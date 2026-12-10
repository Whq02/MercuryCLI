import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getProcessStartTokenAsync } from '../../../daemon/control/ownerWatch.js'
import { sleep } from '../../../platform/async/sleep.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { acquirePidLock, holderAlive, releasePidLock, type PidLockHolder } from '../../../platform/substrate/pidLock.js'
import { getEngineModel, parseUserSpecifiedModel } from '../../catalogue/engineModel.js'
import { isChooseAModel } from '../../facts/chooseAModel.js'
import { failedRow, runnerEventWriter } from '../../hosting/compute/events.js'
import { onOperatorStop, openRunnerLease, readRunnerRecord, releaseRunnerRecord, runnerSpec, savedRunnerBox, stoppedByOperator } from '../../hosting/compute/lease.js'
import { modalDefaultImageFacts, prepareVastRental, type CloudRentalProgress, type VastRentalCardFacts, type VastRentOptions } from '../../hosting/compute/rental.js'
import { syncCommit } from '../../hosting/compute/sync.js'
import { checked } from '../../hosting/compute/transport.js'
import { NetworkLimitError } from '../../hosting/compute/vastNetworkWatch.js'
import { hostRunner } from '../../hosting/ssh.js'
import { sealProjectSettings } from '../../../platform/settings/projectConsent.js'
import { hostDirectory } from '../../hosting/store.js'
import { callModelForRunner, modelRefusalBeforeAnyRequest } from '../../roads/callModelRouter.js'
import { modelPricingBasis } from '../../usage/modelCost.js'
import { stageRunnerPayload } from './payload.js'
import { pullBack, pullBackRef, type PulledAdvisories, type PulledCommit } from './pullBack.js'
import { startModelRelay } from './relayServer.js'
import { followRunner, launchRunner, RunnerLost, type RunnerPlace } from './runnerSession.js'
import type { RunnerRuntime } from './relayMux.js'

export type AgentPlan = {
  target: string
  vendor: 'box' | 'modal' | 'vast'
  capUsd?: number
  buildsDefaultImage?: boolean
  defaultImageBuildEstimateSeconds?: number
  defaultImageCountsAgainstLimit?: boolean
  cachedImageId?: string
  vast?: VastRentalCardFacts
  ratePerHourUsd?: number
  limitSeconds?: number
  estimatedComputeUsd?: number
  inetUpCostPerGb?: number
  inetDownCostPerGb?: number
  maxNetworkUsd?: number
  unconfirmedNotices?: readonly string[]
  models: readonly string[]
  modelBudgetUsd: number
  maxCalls: number
  callsInFlight: number
}

export interface AgentIo { cwd: string; signal: AbortSignal; write(line: string): void; fetchImpl?: typeof fetch; confirm?: (plan: AgentPlan) => Promise<boolean>; onProgress?: (event: CloudRentalProgress) => void }
type AgentRecord = {
  capability: string
  models: [string, ...string[]]
  maxUsd: number
  maxCalls: number
  calls: number
  spentUsd: number
  repo: string
  base: string
  worktree: string
  offset: number
  pulled: string
  runtime?: RunnerRuntime
}

const CLOUD_AGENT_CALLS_IN_FLIGHT = 4
const DEFAULT_MAX_CALLS = 1000
const USAGE = 'Use cloud agent --target TARGET --model-budget USD [--model MODEL] [--also-model MODEL,…] [--max-calls N] [--cap-usd USD] [--max-seconds N] [--idle-seconds N] [--cache-volume NAME] -- TASK.'

const recordPath = (id: string): string => join(hostDirectory(), 'runners', id + '.relay')
const followerLockPath = (id: string): string => join(hostDirectory(), 'runners', id + '.follower.lock')
const save = (id: string, record: AgentRecord): void => { publishAtomicSync(recordPath(id), JSON.stringify(record) + '\n', { mode: 0o600 }) }

type FollowerKind = 'agent' | 'attach'

function readFollowerKind(path: string): FollowerKind | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { kind?: unknown }
    return parsed.kind === 'agent' || parsed.kind === 'attach' ? parsed.kind : undefined
  } catch { return undefined }
}

async function acquireFollower(id: string, kind: FollowerKind): Promise<() => Promise<void>> {
  const path = followerLockPath(id)
  const owner = randomUUID()
  const claim = await acquirePidLock(path, owner, { liveness: 'assume-alive', extra: { kind } })
  if (!claim.held) {
    const holderKind = readFollowerKind(path)
    const pid = claim.by?.pid ? ` (PID ${claim.by.pid})` : ''
    if (holderKind === 'agent') {
      throw new Error(`The terminal that started runner ${id} is still following it${pid}, and a runner has one follower, so this one did not attach. Its lines so far: mercury cloud logs ${id}. Stop it: mercury cloud down ${id}. Ctrl+C in that terminal ends the agent.`)
    }
    throw new Error(`Another mercury cloud attach is following runner ${id}${pid}, and a runner has one follower, so this one did not attach. Its lines so far: mercury cloud logs ${id}. To follow here, press Ctrl+C there first; the agent goes on.`)
  }
  return async () => { await releasePidLock(path, owner) }
}

export async function stopCloudAgentFollower(id: string): Promise<void> {
  const path = followerLockPath(id)
  if (!existsSync(path)) return
  let holder: PidLockHolder | null = null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<PidLockHolder>
    if (typeof parsed.pid === 'number' && typeof parsed.owner === 'string') {
      holder = { owner: parsed.owner, pid: parsed.pid, acquiredAt: typeof parsed.acquiredAt === 'number' ? parsed.acquiredAt : 0, ...(typeof parsed.procStart === 'string' ? { procStart: parsed.procStart } : {}) }
    }
  } catch { return }
  if (!holder || holder.pid === process.pid) return
  const token = holder.procStart ? await getProcessStartTokenAsync(holder.pid, holder.procStart) : undefined
  if (!holderAlive(holder, 'assume-dead', token)) return
  if (process.platform !== 'win32') try { process.kill(holder.pid, 'SIGTERM') } catch { return }
  for (let i = 0; i < 50; i++) {
    const live = holder.procStart ? await getProcessStartTokenAsync(holder.pid, holder.procStart) : undefined
    if (!holderAlive(holder, 'assume-dead', live)) return
    await sleep(100)
  }
}

export function forgetCloudAgent(id: string): void {
  rmSync(recordPath(id), { force: true })
}

function parse(args: string[]) {
  const split = args.indexOf('--')
  const task = split < 0 ? '' : args.slice(split + 1).join(' ').trim()
  if (task === '') throw new Error(USAGE)
  const flags = new Map<string, string>()
  const allowed = ['--target', '--model', '--also-model', '--model-budget', '--max-calls', '--cap-usd', '--max-network-usd', '--max-seconds', '--idle-seconds', '--cache-volume']
  for (let i = 0; i < split; i += 2) {
    const name = args[i]!, value = args[i + 1]
    if (!allowed.includes(name) || flags.has(name) || !value || i + 1 >= split) throw new Error('Unknown, repeated or incomplete cloud agent option: ' + name)
    flags.set(name, value)
  }
  const target = flags.get('--target')
  if (!target) throw new Error('Choose a target with --target box:NAME, --target modal[:im-ID], or --target vast.')
  const maxUsd = Number(flags.get('--model-budget'))
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error('Give --model-budget USD: once this runner’s model calls have cost that much on your accounts, this computer takes no new one.')
  const maxCalls = Number(flags.get('--max-calls') ?? DEFAULT_MAX_CALLS)
  if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new Error('Give --max-calls a whole number of model calls, one or more.')
  const model = flags.has('--model') ? parseUserSpecifiedModel(flags.get('--model')!) : getEngineModel()
  if (isChooseAModel(model)) throw new Error('No default model is set; name one with --model.')
  const also = (flags.get('--also-model') ?? '').split(',').map(name => name.trim()).filter(name => name !== '').map(parseUserSpecifiedModel)
  const cap = flags.get('--cap-usd')
  const seconds = (name: string): number | undefined => flags.has(name) ? Number(flags.get(name)) * 1000 : undefined
  const models: [string, ...string[]] = [model, ...also.filter((name, at) => name !== model && also.indexOf(name) === at)]
  const unpriced = models.filter(name => modelPricingBasis(name) === 'unpriced')
  if (unpriced.length && !flags.has('--max-calls')) throw new Error(`Give --max-calls for ${unpriced.join(', ')}: Mercury has no price for this model, so a dollar budget cannot limit it.`)
  return { target, task, maxUsd, maxCalls, models, spec: runnerSpec(target, { capUsd: cap === undefined ? undefined : Number(cap), maxNetworkUsd: flags.has('--max-network-usd') ? Number(flags.get('--max-network-usd')) : undefined, idleMs: seconds('--idle-seconds'), maxMs: seconds('--max-seconds'), cacheVolume: flags.get('--cache-volume') }) }
}

type Followed = PulledAdvisories & { code: number; ref?: string; head?: string; commits: number; log?: readonly PulledCommit[] }

function advisoriesOf(source: PulledAdvisories): PulledAdvisories {
  return {
    ...(source.steers?.length ? { steers: source.steers } : {}),
    ...(source.links?.length ? { links: source.links } : {}),
    ...(source.collides?.length ? { collides: source.collides } : {}),
    ...(source.controlChars?.length ? { controlChars: source.controlChars } : {}),
    ...(source.uninspected ? { uninspected: source.uninspected } : {}),
  }
}

function returnAdvisories(source: PulledAdvisories): PulledAdvisories & { warning?: string } {
  const found = advisoriesOf(source)
  if (found.uninspected) return { ...found, warning: found.uninspected }
  return Object.keys(found).length > 0 ? { ...found, warning: 'these run or steer on this computer once merged; read them first' } : {}
}
function lostWords(vendor: 'box' | 'modal' | 'vast', id: string, lost: RunnerLost): string {
  const kept = `Commits fetched so far are at ${pullBackRef(id)}.`
  if (vendor === 'modal') return `${lost.message}. If the sandbox still runs, mercury cloud attach ${id} follows it again; Modal stops a sandbox nobody is connected to after --idle-seconds, so it may already be gone. ${kept}`
  if (vendor === 'vast') return `${lost.message}. If the Vast.ai instance still runs, it keeps billing until Mercury destroys it (mercury cloud down ${id}) or your balance runs out; mercury cloud attach ${id} follows it again. ${kept}`
  return `${lost.message}. The runner goes on until its time limit; mercury cloud attach ${id} follows it again. ${kept}`
}

async function follow(place: RunnerPlace, record: AgentRecord, event: (row: object) => void, signal: AbortSignal): Promise<Followed> {
  const relay = await startModelRelay(
    {
      lease: place.id,
      capability: record.capability,
      models: record.models,
      maxUsd: record.maxUsd,
      maxCalls: record.maxCalls,
      maxInFlight: CLOUD_AGENT_CALLS_IN_FLIGHT,
      running: () => {
        const runner = readRunnerRecord(place.id)
        return runner.status === 'running' && runner.reason !== 'operator'
      },
    },
    callModelForRunner,
    { calls: record.calls, spentUsd: record.spentUsd },
    {
      settled: ledger => {
        record.calls = ledger.calls
        record.spentUsd = ledger.spentUsd
        save(place.id, record)
      },
      waiting: state => event({ type: 'model-wait', waiting: state.calls, spentUsd: state.spentUsd, heldUsd: state.heldUsd, budgetUsd: record.maxUsd }),
    },
  )
  const source = { target: place.target, worktree: place.worktree, base: record.base }
  const committing = new Set<string>()
  const posting = new Map<string, object>()
  const pulled: Followed = { code: 1, commits: 0 }
  const pullOnce = async (): Promise<void> => {
    const got = await pullBack(source, record.repo, place.id, record.pulled, signal)
    if (got === null) return
    record.pulled = got.head
    save(place.id, record)
    Object.assign(pulled, got)
    event({ type: 'commits', ref: got.ref, head: got.head, commits: got.commits, log: got.log, ...advisoriesOf(got) })
  }
  let pulling: Promise<void> | undefined
  let again = false
  const pull = (): void => {
    if (pulling !== undefined) {
      again = true
      return
    }
    pulling = (async () => {
      do {
        again = false
        await pullOnce().catch((error: unknown) => event({ type: 'commits', failed: errorMessage(error) }))
      } while (again)
      pulling = undefined
    })()
  }
  try {
    pulled.code = await followRunner(place, relay.door, {
      offset: () => record.offset,
      active: () => { try { return readRunnerRecord(place.id).status === 'running' } catch { return false } },
      waiting: (words, waitMs) => event({ type: 'reconnecting', words, waitMs }),
      rows: (lines, bytes) => {
        for (const line of lines) {
          let row: Record<string, unknown>
          try {
            row = JSON.parse(line) as Record<string, unknown>
          } catch {
            event({ type: 'agent', text: line })
            continue
          }
          event({ type: 'agent', row })
          const call = typeof row.call_id === 'string' ? row.call_id : ''
          if (row.type === 'tool_call' && (row.tool === 'Bash' || row.tool === 'Git')) committing.add(call)
          if (row.type === 'tool_call' && row.tool === 'CrewBoard') {
            const post = row.input as { op?: unknown; kind?: unknown; text?: unknown; about?: unknown } | null
            if (post?.op === 'post' && typeof post.text === 'string') posting.set(call, { type: 'board', kind: post.kind, about: post.about, text: post.text })
          }
          if (row.type === 'tool_result') {
            const posted = posting.get(call)
            posting.delete(call)
            if (posted !== undefined && row.status !== 'error') event(posted)
          }
          if ((row.type === 'tool_result' && committing.delete(call)) || row.type === 'outcome') pull()
        }
        record.offset += bytes
        save(place.id, record)
      },
    }, signal)
    await pulling
    await pullOnce()
    return pulled
  } finally {
    await relay.close()
    event({ type: 'model', calls: relay.calls(), spentUsd: relay.spentUsd(), budgetUsd: record.maxUsd })
  }
}

async function openAgent(args: string[], io: AgentIo) {
  const plan = parse(args)
  for (const model of plan.models) {
    const refusal = await modelRefusalBeforeAnyRequest(model)
    if (refusal) throw new Error(refusal)
  }
  const repo = await checked('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd, signal: io.signal })
  if (plan.spec.vendor === 'box') savedRunnerBox(plan.spec.name)
  let preparedVast: VastRentOptions['prepared']
  if (plan.spec.vendor === 'vast') preparedVast = await prepareVastRental(plan.spec, io.signal)
  const rentalPlanExtras = plan.spec.vendor === 'modal'
    ? (plan.spec.image ? {} : modalDefaultImageFacts())
    : plan.spec.vendor === 'vast'
      ? {
        vast: preparedVast!.facts,
        ratePerHourUsd: preparedVast!.facts.ratePerHourUsd,
        limitSeconds: preparedVast!.facts.limitSeconds,
        estimatedComputeUsd: preparedVast!.facts.estimatedComputeUsd,
        inetUpCostPerGb: preparedVast!.facts.inetUpCostPerGb,
        inetDownCostPerGb: preparedVast!.facts.inetDownCostPerGb,
        maxNetworkUsd: preparedVast!.facts.maxNetworkUsd,
        unconfirmedNotices: preparedVast!.facts.unconfirmedNotices,
      }
      : {}
  if (io.confirm !== undefined && !await io.confirm({ target: plan.target, vendor: plan.spec.vendor, capUsd: plan.spec.vendor === 'modal' ? plan.spec.capUsd : undefined, ...rentalPlanExtras, models: plan.models, modelBudgetUsd: plan.maxUsd, maxCalls: plan.maxCalls, callsInFlight: CLOUD_AGENT_CALLS_IN_FLIGHT })) return undefined
  sealProjectSettings(repo)
  const pendingWarnings: string[] = []
  let warnSink: ((words: string) => void) | undefined
  const lease = await openRunnerLease(plan.spec, hostRunner, io.signal, { onProgress: io.onProgress ?? (event => { io.write(JSON.stringify(event) + '\n') }), onWarning: words => { if (warnSink) warnSink(words); else pendingWarnings.push(words) }, prepared: preparedVast, targetLabel: plan.target, kind: 'agent' })
  return { plan, repo, lease, bindWarnings: (sink: (words: string) => void) => { warnSink = sink; for (const words of pendingWarnings.splice(0)) sink(words) } }
}

export async function runCloudAgent(args: string[], io: AgentIo): Promise<number> {
  const opened = await openAgent(args, io).catch((error: unknown) => { io.write(JSON.stringify(failedRow(error)) + '\n'); throw error })
  if (opened === undefined) return 0
  const { plan, repo, lease, bindWarnings } = opened
  const writer = runnerEventWriter(lease.id)
  const event = (row: object): void => {
    const line = JSON.stringify({ runner: lease.id, ...row })
    writer.append(line)
    io.write(line + '\n')
  }
  let reason: 'completed' | 'failed' = 'failed'
  let lost: RunnerLost | undefined
  let networkError: NetworkLimitError | undefined
  let releaseFollower: (() => Promise<void>) | undefined
  const stopWatch = onOperatorStop(lease.id, () => { void lease.release('operator').catch(passedOver) })
  const scratch = mkdtempSync(join(tmpdir(), 'runner-launch-'))
  try {
    releaseFollower = await acquireFollower(lease.id, 'agent')
    return await lease.active(async () => {
      bindWarnings(words => { event({ type: 'warning', words }) })
      event({
        type: 'lease',
        vendor: lease.vendor,
        pricePerHour: lease.vendor === 'box' ? undefined : lease.pricePerHour,
        ...(lease.vendor === 'vast' ? { inetUpCostPerGb: lease.inetUpCostPerGb, inetDownCostPerGb: lease.inetDownCostPerGb, networkFree: lease.networkFree, maxNetworkUsd: lease.maxNetworkUsd } : {}),
        expiresAt: lease.expiresAt,
        ...(lease.hostKeySaved === undefined ? {} : { hostKeySaved: lease.hostKeySaved }),
      })
      const { worktree, commit } = await syncCommit(lease, { repo, commit: 'HEAD' }, lease.signal)
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      const payload = await stageRunnerPayload(lease.target, lease.signal, { cacheRoot: plan.spec.vendor === 'modal' && plan.spec.cacheVolume ? '/mercury-cache/mercury-runner' : undefined, fetchImpl: io.fetchImpl, onNode: arrival => { event({ type: 'node', ...arrival }) } })
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      event({ type: 'staged', commit, uploaded: payload.uploaded, uploadedBytes: payload.uploadedBytes, node: payload.nodeArrival })
      const record: AgentRecord = { capability: randomBytes(32).toString('hex'), models: plan.models, maxUsd: plan.maxUsd, maxCalls: plan.maxCalls, calls: 0, spentUsd: 0, repo, base: commit, worktree, offset: 0, pulled: commit, runtime: { node: payload.node, ...(payload.libraries === undefined ? {} : { libraries: payload.libraries }) } }
      save(lease.id, record)
      const place: RunnerPlace = { id: lease.id, target: { ...lease.target, strictHostKey: true }, workdir: lease.workdir, worktree, runtime: record.runtime }
      const capabilityFile = join(scratch, 'capability'), promptFile = join(scratch, 'prompt')
      writeFileSync(capabilityFile, record.capability + '\n', { mode: 0o600 })
      writeFileSync(promptFile, plan.task, { mode: 0o600 })
      await launchRunner(place, { node: payload.node, ...(payload.libraries === undefined ? {} : { libraries: payload.libraries }), entry: payload.entry, model: plan.models[0], seconds: Math.max(1, Math.ceil((Date.parse(lease.expiresAt) - Date.now()) / 1000)), capabilityFile, promptFile }, lease.signal)
      rmSync(capabilityFile, { force: true })
      event({ type: 'started', models: plan.models, modelBudgetUsd: plan.maxUsd, maxCalls: plan.maxCalls, ref: pullBackRef(lease.id) })
      const followed = await follow(place, record, event, lease.signal)
      reason = followed.code === 0 ? 'completed' : 'failed'
      event({ type: 'returned', code: followed.code, ref: followed.ref, head: followed.head, commits: followed.commits, ...returnAdvisories(followed) })
      return followed.code
    })
  } catch (error) {
    if (lease.signal.reason instanceof NetworkLimitError) {
      networkError = lease.signal.reason
      throw networkError
    }
    if (lease.signal.aborted || stoppedByOperator(lease.id)) return 1
    if (!(error instanceof RunnerLost)) {
      event(failedRow(error))
      throw error
    }
    lost = error
    return 1
  } finally {
    stopWatch()
    rmSync(scratch, { recursive: true, force: true })
    try {
      if (lost === undefined) {
        const down = stoppedByOperator(lease.id)
        await lease.release(down ? 'operator' : networkError !== undefined ? 'network-limit' : reason)
        forgetCloudAgent(lease.id)
        if (networkError !== undefined) event(failedRow(networkError))
        const elapsedMs = Date.now() - Date.parse(lease.startedAt)
        const finishedReason = down ? 'operator' : networkError !== undefined ? 'network-limit' : lease.signal.reason instanceof Error ? lease.signal.reason.message : reason
        event({ type: 'finished', reason: finishedReason, elapsedMs, estimatedComputeUsd: lease.vendor === 'box' ? 0 : lease.pricePerHour * Math.min(lease.providerSeconds, elapsedMs / 1000) / 3600 })
      } else {
        lease.detach()
        event({ type: 'detached', words: lostWords(lease.vendor, lease.id, lost), expiresAt: lease.expiresAt })
      }
    } finally {
      await releaseFollower?.()
      writer.close()
    }
  }
}

export async function attachCloudAgent(id: string, io: AgentIo): Promise<number> {
  const preLease = readRunnerRecord(id)
  if (preLease.status !== 'running' || preLease.target === undefined) throw new Error(`Runner ${id} is ${preLease.status}; mercury cloud ls lists the runners that still run.`)
  if (!existsSync(recordPath(id))) throw new Error(`Runner ${id} has no agent started from this computer to follow; mercury cloud logs ${id} shows its log.`)
  const releaseFollower = await acquireFollower(id, 'attach')
  const stopped = new AbortController()
  const stopWatch = onOperatorStop(id, () => { stopped.abort() })
  const signal = AbortSignal.any([io.signal, stopped.signal])
  try {
    const lease = readRunnerRecord(id)
    if (lease.status !== 'running' || lease.target === undefined) throw new Error(`Runner ${id} is ${lease.status}; mercury cloud ls lists the runners that still run.`)
    if (!existsSync(recordPath(id))) throw new Error(`Runner ${id} has no agent started from this computer to follow; mercury cloud logs ${id} shows its log.`)
    const record = JSON.parse(readFileSync(recordPath(id), 'utf8')) as AgentRecord
    const writer = runnerEventWriter(id)
    const event = (row: object): void => {
      const line = JSON.stringify({ runner: id, ...row })
      writer.append(line)
      io.write(line + '\n')
    }
    try {
      event({ type: 'attached', offset: record.offset, calls: record.calls, spentUsd: record.spentUsd })
      const followed = await follow({ id, target: { ...lease.target, strictHostKey: true }, workdir: lease.workdir, worktree: record.worktree, runtime: record.runtime }, record, event, signal).catch((error: unknown) => {
        if (signal.aborted) {
          try { if (readRunnerRecord(id).reason === 'operator') return null } catch {}
        }
        throw error instanceof RunnerLost ? new Error(lostWords(lease.vendor, id, error)) : error
      })
      if (followed === null) {
        event({ type: 'finished', reason: 'operator' })
        return 1
      }
      event({ type: 'returned', code: followed.code, ref: followed.ref, head: followed.head, commits: followed.commits, ...returnAdvisories(followed) })
      await releaseRunnerRecord(id, followed.code === 0 ? 'completed' : 'failed')
      forgetCloudAgent(id)
      event({ type: 'finished', reason: followed.code === 0 ? 'completed' : 'failed' })
      return followed.code
    } finally {
      writer.close()
    }
  } finally {
    stopWatch()
    await releaseFollower()
  }
}
