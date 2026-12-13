import { createHash, randomBytes } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shQuote as q } from '../boxExecution.js'
import { hostRunner, type SshTarget } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { sealProjectSettings } from '../../../platform/settings/projectConsent.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { onOperatorStop, openRunnerLease, readRunnerRecord, releaseRunnerRecord, runnerSpec, savedRunnerBox, stoppedByOperator } from './lease.js'
import { modalDefaultImageFacts, prepareVastRental, type CloudRentalProgress, type VastRentalCardFacts, type VastRentOptions } from './rental.js'
import { publishRunnerGroup, publishRunnerPid } from './workspace.js'
import { failedRow, runnerEventWriter } from './events.js'
import { acquireRunnerFollower, detachedWords, followRemoteLog, RunnerLost } from './follow.js'
import { syncCommit } from './sync.js'
import { detectRuntime, buildImage, launchCommand, launchSetup, type Runtime } from './runtime.js'
import { checked, remote } from './transport.js'
import type { CiBudget } from './ciBudget.js'
import { NetworkLimitError } from './vastNetworkWatch.js'

type CiConsent = { target: string; shards: number; command: string[] } & (
  | { vendor: 'box'; capUsd?: never }
  | { vendor: 'modal'; capUsd: number; buildsDefaultImage?: boolean; defaultImageBuildEstimateSeconds?: number; defaultImageCountsAgainstLimit?: boolean; cachedImageId?: string }
  | { vendor: 'vast'; capUsd?: never; vast: VastRentalCardFacts; ratePerHourUsd: number; limitSeconds: number; estimatedComputeUsd: number; inetUpCostPerGb: number; inetDownCostPerGb: number; maxNetworkUsd: number; unconfirmedNotices: readonly string[] }
)
interface CiIo { budget?: CiBudget; cwd: string; signal: AbortSignal; write(line: string): void; confirm?(plan: CiConsent): Promise<boolean>; onProgress?(event: CloudRentalProgress): void }
function parse(args: string[]) {
  const split = args.indexOf('--'), command = args.slice(split + 1)
  if (split < 0 || command.length === 0 || !command[0]) throw new Error('Use cloud ci --target TARGET [--cap-usd USD] [--shards N] -- COMMAND [ARG …].')
  const flags = new Map<string, string>()
  const allowed = ['--target', '--cap-usd', '--max-network-usd', '--shards', '--image', '--idle-seconds', '--max-seconds', '--cache-volume', '--runtime', '--parallel', '--setup']
  for (let i = 0; i < split; i += 2) {
    const name = args[i]!, value = args[i + 1]
    if (!allowed.includes(name) || flags.has(name) || !value || i + 1 >= split) throw new Error('Unknown, repeated or incomplete cloud ci option: ' + name)
    flags.set(name, value)
  }
  const shards = Number(flags.get('--shards') ?? 1), target = flags.get('--target'), cap = flags.get('--cap-usd')
  if (!Number.isInteger(shards) || shards < 1 || shards > 64) throw new Error('Choose 1–64 parallel shards.')
  if (!target) throw new Error('Choose a target with --target box:NAME, --target modal[:im-ID], or --target vast.')
  const parallel = Number(flags.get('--parallel') ?? Math.min(4, shards))
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > shards) throw new Error('Choose --parallel between one and the shard count.')
  const requested = flags.get('--runtime')
  if (requested !== undefined && requested !== 'bare-ssh') throw new Error('Omit --runtime for container-first or choose --runtime bare-ssh.')
  if (requested && flags.has('--image')) throw new Error('Choose an image or bare SSH, not both.')
  const image = flags.get('--image')
  if (image && !/^[a-z0-9][a-zA-Z0-9./:@_-]{0,254}$/.test(image)) throw new Error('Give a container image name, not Docker arguments.')
  if (image && /^vast(?::|$)/.test(target)) throw new Error('A Vast.ai machine is itself a container and runs no Docker, so --image cannot be used with --target vast: the command runs on the machine itself. Leave --image off. Nothing was rented.')
  const setup = flags.get('--setup')
  return { target, command, setup, shards, parallel, requested, image, spec: runnerSpec(target, { capUsd: cap === undefined ? undefined : Number(cap), maxNetworkUsd: flags.has('--max-network-usd') ? Number(flags.get('--max-network-usd')) : undefined, idleMs: flags.has('--idle-seconds') ? Number(flags.get('--idle-seconds')) * 1000 : undefined, maxMs: flags.has('--max-seconds') ? Number(flags.get('--max-seconds')) * 1000 : undefined, cacheVolume: flags.get('--cache-volume') }) }
}
function repositoryCacheId(commonDir: string): string {
  const dir = join(hostDirectory(), 'ci-caches')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const held = join(dir, createHash('sha256').update(realpathSync(commonDir)).digest('hex'))
  if (!existsSync(held)) {
    const fresh = `${held}.${process.pid}.${randomBytes(6).toString('hex')}.part`
    writeFileSync(fresh, randomBytes(12).toString('hex'), { mode: 0o600 })
    try {
      linkSync(fresh, held)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    } finally {
      rmSync(fresh, { force: true })
    }
  }
  const id = readFileSync(held, 'utf8')
  if (!/^[0-9a-f]{24}$/.test(id)) throw new Error(`${held} does not hold a cache id. Remove it and start again; the next run names a new cache folder on the machine.`)
  return id
}

async function openCi(args: string[], io: CiIo) {
  const { target, command, setup, shards, parallel, requested, image, spec } = parse(args)
  io.signal.throwIfAborted()
  if (io.budget && io.budget.vendor !== spec.vendor) throw new Error(`This budget is only for ${io.budget.name}. Nothing was rented.`)
  const [cwd, commonDir] = (await checked('git', ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { cwd: io.cwd, signal: io.signal })).split('\n')
  if (cwd === undefined || commonDir === undefined) throw new Error('Git did not name this repository’s folders. Nothing was started.')
  if (spec.vendor === 'box') savedRunnerBox(spec.name)
  let preparedVast: VastRentOptions['prepared']
  if (spec.vendor === 'vast') preparedVast = await prepareVastRental(spec, io.signal)
  if (io.confirm) {
    const charge = spec.vendor === 'box'
      ? { vendor: spec.vendor }
      : spec.vendor === 'modal'
        ? { vendor: spec.vendor, capUsd: spec.capUsd, ...(spec.image ? {} : modalDefaultImageFacts()) }
        : {
          vendor: spec.vendor,
          vast: preparedVast!.facts,
          ratePerHourUsd: preparedVast!.facts.ratePerHourUsd,
          limitSeconds: preparedVast!.facts.limitSeconds,
          estimatedComputeUsd: preparedVast!.facts.estimatedComputeUsd,
          inetUpCostPerGb: preparedVast!.facts.inetUpCostPerGb,
          inetDownCostPerGb: preparedVast!.facts.inetDownCostPerGb,
          maxNetworkUsd: preparedVast!.facts.maxNetworkUsd,
          unconfirmedNotices: preparedVast!.facts.unconfirmedNotices,
        }
    if (!await io.confirm({ target, shards, command: [...command], ...charge })) return undefined
  }
  const key = repositoryCacheId(commonDir)
  sealProjectSettings(cwd)
  const pendingWarnings: string[] = []
  let warnSink: ((words: string) => void) | undefined
  const lease = await openRunnerLease(spec, hostRunner, io.signal, { onProgress: io.onProgress ?? (event => { io.write(JSON.stringify(event) + '\n') }), onWarning: words => { if (warnSink) warnSink(words); else pendingWarnings.push(words) }, prepared: preparedVast, targetLabel: target, kind: 'ci', budget: io.budget })
  return { lease, spec, cwd, key, command, setup, shards, parallel, requested, image, bindWarnings: (sink: (words: string) => void) => { warnSink = sink; for (const words of pendingWarnings.splice(0)) sink(words) } }
}

type StepState = {
  started?: boolean
  startedAtMs?: number
  outOffset: number
  errOffset: number
  code?: number
}

type CiRecord = {
  worktree: string
  commit: string
  mode: Runtime
  selected: string
  cachedir: string
  command: string[]
  setup?: string
  shards: number
  parallel: number
  build?: StepState
  setupStep?: StepState
  shardSteps: Record<number, StepState>
}

const ciRecordPath = (id: string): string => join(hostDirectory(), 'runners', id + '.ci')
const saveCi = (id: string, record: CiRecord): void => { publishAtomicSync(ciRecordPath(id), JSON.stringify(record) + '\n', { mode: 0o600 }) }

export function hasCloudCiRecord(id: string): boolean {
  if (!/^run-[0-9a-f-]{36}$/.test(id)) return false
  return existsSync(ciRecordPath(id))
}

export function forgetCloudCi(id: string): void {
  if (!/^run-[0-9a-f-]{36}$/.test(id)) return
  rmSync(ciRecordPath(id), { force: true })
}

type CiRunnerContext = {
  readonly id: string
  readonly target: SshTarget
  readonly workdir: string
  readonly expiresAt: string
}

function stepEnsureStarted(
  runner: CiRunnerContext,
  stepName: string,
  inner: string,
  envSetup?: { readonly cachedir: string; readonly homeSubdir: string },
): string {
  const stepDir = runner.workdir + '/step-' + stepName
  const out = q(stepDir + '/out'), err = q(stepDir + '/err')
  const settle = `printf '%s\\n' "$code" > ${q(stepDir + '/.exit.part')} && mv -f ${q(stepDir + '/.exit.part')} ${q(stepDir + '/exit')}`
  const expires = Math.max(1, Math.ceil((Date.parse(runner.expiresAt) - Date.now()) / 1000))
  const run = `${publishRunnerGroup(runner.workdir, 'group-' + stepName + '-run')}; ${inner}`
  const leader = `code=1; if (${publishRunnerPid(runner.workdir, 'group-' + stepName)}); then code=0; timeout -k 2 ${expires} sh -ec ${q(run)} >> ${out} 2>> ${err} || code=$?; fi; ${settle}`
  const folders = envSetup === undefined ? '' : ` && cache=${envSetup.cachedir} && home=${q(runner.workdir + '/' + envSetup.homeSubdir)} && mkdir -p "$cache" "$home" 2>> ${err} && export cache home`
  return `if mkdir -m 700 ${q(stepDir)} 2>/dev/null; then login=$(umask); umask 077; if : > ${out} && : > ${err}${folders}; then export MERCURY_RUNNER_ID=${runner.id}; umask "$login"; nohup setsid sh -ec ${q(leader)} </dev/null >/dev/null 2>&1 & else umask "$login"; code=1; ${settle}; fi; fi`
}

const OFFSETS_SAVED_EVERY_MS = 1000

async function runCiSteps(
  runner: CiRunnerContext,
  record: CiRecord,
  event: (row: object) => void,
  signal: AbortSignal,
): Promise<number> {
  const detachController = new AbortController()
  const stepSignal = AbortSignal.any([signal, detachController.signal])
  let offsetsSavedAt = Date.now()
  const received = (): void => {
    if (Date.now() - offsetsSavedAt < OFFSETS_SAVED_EVERY_MS) return
    offsetsSavedAt = Date.now()
    saveCi(runner.id, record)
  }
  const active = (): boolean => {
    try {
      const current = readRunnerRecord(runner.id)
      return current.status === 'running' && current.reason !== 'operator'
    } catch { return false }
  }
  const followStep = async (
    stepName: string,
    state: StepState,
    ensureStarted: string,
    emitOutput: (stream: 'stdout' | 'stderr', text: string) => void,
    waitingMeta: { readonly shard?: number; readonly step?: 'build' | 'setup' },
  ): Promise<number> => {
    const stepDir = 'step-' + stepName
    try {
      return await followRemoteLog(
        {
          id: runner.id,
          target: runner.target,
          workdir: runner.workdir,
          pidFile: 'group-follow-' + stepName,
          exitFile: stepDir + '/exit',
          ensureStarted,
          mode: {
            kind: 'streams',
            outFile: stepDir + '/out',
            errFile: stepDir + '/err',
            leaderPidFile: 'group-' + stepName,
            offsets: () => ({ out: state.outOffset, err: state.errOffset }),
            onData: (stream, text, bytes) => {
              if (stream === 'stdout') state.outOffset += bytes
              else state.errOffset += bytes
              emitOutput(stream, text)
              received()
            },
          },
        },
        {
          active,
          waiting: (words, waitMs) => { event({ type: 'reconnecting', ...waitingMeta, words, waitMs }) },
          connected: () => { event({ type: 'reconnected', ...waitingMeta }) },
        },
        stepSignal,
      )
    } catch (error) {
      if (error instanceof RunnerLost && !detachController.signal.aborted) detachController.abort(error)
      throw error
    } finally {
      saveCi(runner.id, record)
    }
  }

  if (record.mode === 'dockerfile' && record.build?.code === undefined) {
    if (stoppedByOperator(runner.id)) throw new Error('operator')
    const state = record.build ?? (record.build = { outOffset: 0, errOffset: 0 })
    if (!state.started) {
      state.started = true
      state.startedAtMs = Date.now()
      saveCi(runner.id, record)
    }
    const ensure = stepEnsureStarted(runner, 'build', `unset MERCURY_RUNNER_ID; ${buildImage(record.worktree, runner.id, record.selected)}`)
    const code = await followStep('build', state, ensure, (stream, text) => { event({ type: 'build', stream, text }) }, { step: 'build' })
    state.code = code
    saveCi(runner.id, record)
    if (stoppedByOperator(runner.id)) throw new Error('operator')
    if (code !== 0) throw new Error('Docker image build exited ' + code)
  }

  if (record.setup !== undefined && record.setupStep?.code === undefined) {
    const state = record.setupStep ?? (record.setupStep = { outOffset: 0, errOffset: 0 })
    if (!state.started) {
      if (stoppedByOperator(runner.id)) throw new Error('operator')
      state.started = true
      state.startedAtMs = Date.now()
      saveCi(runner.id, record)
      event({ type: 'setup-start' })
    }
    const launch = launchSetup(record.mode, runner.id, record.selected, record.setup)
    const ensure = stepEnsureStarted(runner, 'setup', `cd ${q(record.worktree)}; unset MERCURY_RUNNER_ID; ${launch}`, { cachedir: record.cachedir, homeSubdir: 'home-setup' })
    const code = await followStep('setup', state, ensure, (stream, text) => { event({ type: 'setup', stream, text }) }, { step: 'setup' })
    state.code = code
    saveCi(runner.id, record)
    if (stoppedByOperator(runner.id)) throw new Error('operator')
    event({ type: 'setup-verdict', code, wallMs: Math.max(0, Math.round(Date.now() - (state.startedAtMs ?? Date.now()))) })
    if (code !== 0) return 1
  }

  const inFlightShards: number[] = []
  const pendingShards: number[] = []
  for (let s = 0; s < record.shards; s++) {
    const st = record.shardSteps[s]
    if (st?.code !== undefined) continue
    if (st?.started) inFlightShards.push(s)
    else pendingShards.push(s)
  }
  const queue = [...inFlightShards, ...pendingShards]
  let cursor = 0
  const runShard = async (shard: number): Promise<void> => {
    const state = record.shardSteps[shard] ?? (record.shardSteps[shard] = { outOffset: 0, errOffset: 0 })
    if (!state.started) {
      if (stoppedByOperator(runner.id)) throw new Error('operator')
      state.started = true
      state.startedAtMs = Date.now()
      saveCi(runner.id, record)
      event({ type: 'start', shard })
    }
    const dir = runner.workdir + '/shard-' + shard
    const launch = launchCommand(record.mode, runner.id, shard, record.shards, record.selected, record.command)
    const ensure = stepEnsureStarted(runner, 'shard-' + shard, `cp -a ${q(record.worktree)} ${q(dir)}; cd ${q(dir)}; unset MERCURY_RUNNER_ID; ${launch}`, { cachedir: record.cachedir, homeSubdir: 'home-' + shard })
    const code = await followStep('shard-' + shard, state, ensure, (stream, text) => { event({ type: 'log', shard, stream, text }) }, { shard })
    state.code = code
    saveCi(runner.id, record)
    if (stoppedByOperator(runner.id)) throw new Error('operator')
    event({ type: 'verdict', shard, code, wallMs: Math.max(0, Math.round(Date.now() - (state.startedAtMs ?? Date.now()))) })
  }

  const workers = Math.min(record.parallel, Math.max(1, queue.length))
  const outcomes = await Promise.allSettled(Array.from({ length: workers }, async () => {
    while (cursor < queue.length) {
      stepSignal.throwIfAborted()
      const shard = queue[cursor++]!
      await runShard(shard)
    }
  }))
  if (detachController.signal.reason instanceof RunnerLost) throw detachController.signal.reason
  signal.throwIfAborted()
  const failed = outcomes.find(result => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
  const ok = Array.from({ length: record.shards }, (_, s) => record.shardSteps[s]?.code === 0).every(Boolean)
  return ok ? 0 : 1
}

export async function runCloudCi(args: string[], io: CiIo): Promise<number> {
  const opened = await openCi(args, io).catch((error: unknown) => { io.write(JSON.stringify(failedRow(error)) + '\n'); throw error })
  if (opened === undefined) return 0
  const { lease, spec, cwd, key, command, setup, shards, parallel, requested, image, bindWarnings } = opened
  let writer: ReturnType<typeof runnerEventWriter> | undefined
  const event = (row: object) => { const line = JSON.stringify({ runner: lease.id, ...row }); writer?.append(line); io.write(line + '\n') }
  let reason: 'completed' | 'failed' = 'failed'
  let lost: RunnerLost | undefined
  let networkError: NetworkLimitError | undefined
  let releaseFollower: (() => Promise<void>) | undefined
  let stopWatch: (() => void) | undefined
  try {
    stopWatch = onOperatorStop(lease.id, () => { void lease.release('operator').catch(passedOver) })
    releaseFollower = await acquireRunnerFollower(lease.id, 'ci')
    return await lease.active(async () => {
      writer = runnerEventWriter(lease.id)
      bindWarnings(words => { event({ type: 'warning', words }) })
      event({
        type: 'lease',
        vendor: lease.vendor,
        pricePerHour: lease.vendor === 'box' ? undefined : lease.pricePerHour,
        ...(lease.vendor === 'vast' ? { inetUpCostPerGb: lease.inetUpCostPerGb, inetDownCostPerGb: lease.inetDownCostPerGb, networkFree: lease.networkFree, maxNetworkUsd: lease.maxNetworkUsd } : {}),
        expiresAt: lease.expiresAt,
        ...(lease.hostKeySaved === undefined ? {} : { hostKeySaved: lease.hostKeySaved }),
      })
      const { worktree, commit } = await syncCommit(lease, { repo: cwd, commit: 'HEAD', trackedPatch: true }, lease.signal)
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      const mode = requested === 'bare-ssh' || lease.vendor === 'vast' ? 'bare-ssh' : await remote(lease.target, detectRuntime(worktree, image), { signal: lease.signal })
      if (mode !== 'bare-ssh' && mode !== 'dockerfile' && mode !== 'devcontainer' && mode !== 'image') throw new Error('Unknown runner runtime: ' + mode)
      event({ type: 'runtime', mode, commit, shards, parallel })
      let selected = image ?? 'debian:bookworm-slim'
      if (mode !== 'bare-ssh') {
        if (stoppedByOperator(lease.id)) throw new Error('operator')
        await remote(lease.target, 'touch ' + q(lease.workdir + '/docker'), { signal: lease.signal })
      }
      if (mode === 'dockerfile') selected = 'mercury-ci:' + lease.id
      const cachedir = spec.vendor === 'modal' && spec.cacheVolume ? q('/mercury-cache/' + key) : '"$HOME"/.cache/mercury-ci/' + key
      const record: CiRecord = { worktree, commit, mode, selected, cachedir, command: [...command], ...(setup === undefined ? {} : { setup }), shards, parallel, shardSteps: {} }
      saveCi(lease.id, record)
      const code = await runCiSteps({ id: lease.id, target: { ...lease.target, strictHostKey: true }, workdir: lease.workdir, expiresAt: lease.expiresAt }, record, event, lease.signal)
      reason = code === 0 ? 'completed' : 'failed'
      return code
    })
  } catch (error) {
    if (lease.signal.reason instanceof NetworkLimitError) {
      networkError = lease.signal.reason
      throw networkError
    }
    if (lease.signal.aborted || stoppedByOperator(lease.id)) return 1
    if (error instanceof RunnerLost) {
      lost = error
      return 1
    }
    event(failedRow(error))
    throw error
  } finally {
    stopWatch?.()
    try {
      if (lost === undefined) {
        const down = stoppedByOperator(lease.id)
        await lease.release(down ? 'operator' : networkError !== undefined ? 'network-limit' : reason)
        forgetCloudCi(lease.id)
        if (networkError !== undefined) event(failedRow(networkError))
        const elapsedMs = Date.now() - Date.parse(lease.startedAt)
        const finishedReason = down ? 'operator' : networkError !== undefined ? 'network-limit' : lease.signal.reason instanceof Error ? lease.signal.reason.message : reason
        event({ type: 'finished', reason: finishedReason, elapsedMs, estimatedComputeUsd: lease.vendor === 'box' ? 0 : lease.pricePerHour * Math.min(lease.providerSeconds, elapsedMs / 1000) / 3600 })
      } else {
        lease.detach()
        event({ type: 'detached', words: detachedWords(lease.vendor, lease.id, lost), expiresAt: lease.expiresAt })
      }
    } finally {
      await releaseFollower?.()
      writer?.close()
    }
  }
}

export async function attachCloudCi(id: string, io: Pick<CiIo, 'signal' | 'write'>): Promise<number> {
  const preLease = readRunnerRecord(id)
  if (preLease.status !== 'running' || preLease.target === undefined) throw new Error(`Runner ${id} is ${preLease.status}; mercury cloud ls lists the runners that still run.`)
  if (!existsSync(ciRecordPath(id))) throw new Error(`Runner ${id} has no command state saved from this computer to follow; mercury cloud logs ${id} shows its log.`)
  const releaseFollower = await acquireRunnerFollower(id, 'attach')
  const stopped = new AbortController()
  const signal = AbortSignal.any([io.signal, stopped.signal])
  let stopWatch: (() => void) | undefined
  try {
    stopWatch = onOperatorStop(id, () => { stopped.abort() })
    const lease = readRunnerRecord(id)
    if (lease.status !== 'running' || lease.target === undefined) throw new Error(`Runner ${id} is ${lease.status}; mercury cloud ls lists the runners that still run.`)
    if (!existsSync(ciRecordPath(id))) throw new Error(`Runner ${id} has no command state saved from this computer to follow; mercury cloud logs ${id} shows its log.`)
    const record = JSON.parse(readFileSync(ciRecordPath(id), 'utf8')) as CiRecord
    const writer = runnerEventWriter(id)
    const event = (row: object): void => {
      const line = JSON.stringify({ runner: id, ...row })
      writer.append(line)
      io.write(line + '\n')
    }
    const finished = (reason: 'completed' | 'failed' | 'operator'): void => {
      forgetCloudCi(id)
      const elapsedMs = Date.now() - Date.parse(lease.startedAt)
      event({ type: 'finished', reason, elapsedMs, estimatedComputeUsd: lease.vendor === 'box' ? 0 : lease.pricePerHour * Math.min(lease.providerSeconds, elapsedMs / 1000) / 3600 })
    }
    const ended = async (reason: 'completed' | 'failed'): Promise<void> => {
      await releaseRunnerRecord(id, reason)
      finished(reason)
    }
    try {
      const codes = Array.from({ length: record.shards }, (_, shard) => record.shardSteps[shard]?.code)
      event({ type: 'attached', shards: record.shards, completed: codes.filter(code => code !== undefined).length, passed: codes.filter(code => code === 0).length, running: Object.values(record.shardSteps).filter(step => step.started === true && step.code === undefined).length })
      let code: number
      try {
        code = await runCiSteps({ id, target: { ...lease.target, strictHostKey: true }, workdir: lease.workdir, expiresAt: lease.expiresAt }, record, event, signal)
      } catch (error) {
        if (stoppedByOperator(id)) {
          finished('operator')
          return 1
        }
        if (signal.aborted) throw error
        if (error instanceof RunnerLost) {
          event({ type: 'detached', words: detachedWords(lease.vendor, id, error), expiresAt: lease.expiresAt })
          return 1
        }
        event(failedRow(error))
        await ended('failed').catch(passedOver)
        throw error
      }
      await ended(code === 0 ? 'completed' : 'failed')
      return code
    } finally {
      writer.close()
    }
  } finally {
    stopWatch?.()
    await releaseFollower()
  }
}
