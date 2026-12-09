import { createHash, randomBytes } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shQuote as q } from '../boxExecution.js'
import { hostRunner } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { sealProjectSettings } from '../../../platform/settings/projectConsent.js'
import { openRunnerLease, runnerSpec, savedRunnerBox, stoppedByOperator } from './lease.js'
import { modalDefaultImageFacts, prepareVastRental, type CloudRentalProgress, type VastRentalCardFacts, type VastRentOptions } from './rental.js'
import { publishRunnerPid } from './workspace.js'
import { failedRow, runnerEventWriter } from './events.js'
import { syncCommit } from './sync.js'
import { detectRuntime, buildImage, launchCommand, launchSetup } from './runtime.js'
import { checked, execute, remote, runnerSshArgs } from './transport.js'
import { NetworkLimitError } from './vastNetworkWatch.js'

type CiConsent = { target: string; shards: number; command: string[] } & (
  | { vendor: 'box'; capUsd?: never }
  | { vendor: 'modal'; capUsd: number; buildsDefaultImage?: boolean; defaultImageBuildEstimateSeconds?: number; defaultImageCountsAgainstLimit?: boolean; cachedImageId?: string }
  | { vendor: 'vast'; capUsd?: never; vast: VastRentalCardFacts; ratePerHourUsd: number; limitSeconds: number; estimatedComputeUsd: number; inetUpCostPerGb: number; inetDownCostPerGb: number; maxNetworkUsd: number; unconfirmedNotices: readonly string[] }
)
interface CiIo { cwd: string; signal: AbortSignal; write(line: string): void; confirm?(plan: CiConsent): Promise<boolean>; onProgress?(event: CloudRentalProgress): void }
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
  const lease = await openRunnerLease(spec, hostRunner, io.signal, { onProgress: io.onProgress ?? (event => { io.write(JSON.stringify(event) + '\n') }), onWarning: words => { if (warnSink) warnSink(words); else pendingWarnings.push(words) }, prepared: preparedVast, targetLabel: target, kind: 'ci' })
  return { lease, spec, cwd, key, command, setup, shards, parallel, requested, image, bindWarnings: (sink: (words: string) => void) => { warnSink = sink; for (const words of pendingWarnings.splice(0)) sink(words) } }
}

export async function runCloudCi(args: string[], io: CiIo): Promise<number> {
  const opened = await openCi(args, io).catch((error: unknown) => { io.write(JSON.stringify(failedRow(error)) + '\n'); throw error })
  if (opened === undefined) return 0
  const { lease, spec, cwd, key, command, setup, shards, parallel, requested, image, bindWarnings } = opened
  let writer: ReturnType<typeof runnerEventWriter> | undefined
  const event = (row: object) => { const line = JSON.stringify({ runner: lease.id, ...row }); writer?.append(line); io.write(line + '\n') }
  let reason: 'completed' | 'failed' = 'failed'
  let networkError: NetworkLimitError | undefined
  try { return await lease.active(async () => {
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
    if (mode === 'dockerfile') {
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      selected = 'mercury-ci:' + lease.id
      await remote(lease.target, buildImage(worktree, lease.id, selected), { signal: lease.signal, log: (stream, text) => { event({ type: 'build', stream, text }) } })
    }
    const cachedir = spec.vendor === 'modal' && spec.cacheVolume ? q('/mercury-cache/' + key) : '"$HOME"/.cache/mercury-ci/' + key
    if (setup !== undefined) {
      const start = performance.now()
      const launch = launchSetup(mode, lease.id, selected, setup)
      const expires = Math.max(1, Math.ceil((Date.parse(lease.expiresAt) - Date.now()) / 1000))
      const child = `exec 2>&3 3>&-; ${publishRunnerPid(lease.workdir, 'group-setup')}; exec timeout -k 2 ${expires} sh -ec ${q('unset MERCURY_RUNNER_ID; ' + launch)}`
      const script = `set -eu; login=$(umask); umask 077; cd ${q(worktree)}; cache=${cachedir}; home=${q(lease.workdir)}/home-setup; mkdir -p "$cache" "$home"; export cache home; export MERCURY_RUNNER_ID=${lease.id}; umask "$login"; rc=0; (exec 3>&2; setsid sh -ec ${q(child)} 2>/dev/null) || rc=$?; exit "$rc"`
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      event({ type: 'setup-start' })
      const { code } = await execute('ssh', [...runnerSshArgs(lease.target), script], { signal: lease.signal, log: (stream, text) => { event({ type: 'setup', stream, text }) } })
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      if (code === 255) event({ type: 'setup', stream: 'stderr', text: 'exit 255: ssh lost its connection to the machine, or the command itself exited 255\n' })
      event({ type: 'setup-verdict', code, wallMs: Math.round(performance.now() - start) })
      if (code !== 0) { reason = 'failed'; return 1 }
    }
    const runShard = async (shard: number) => {
      const start = performance.now()
      const dir = lease.workdir + '/shard-' + shard
      const launch = launchCommand(mode, lease.id, shard, shards, selected, command)
      const expires = Math.max(1, Math.ceil((Date.parse(lease.expiresAt) - Date.now()) / 1000))
      const child = `exec 2>&3 3>&-; ${publishRunnerPid(lease.workdir, 'group-' + shard)}; exec timeout -k 2 ${expires} sh -ec ${q('unset MERCURY_RUNNER_ID; ' + launch)}`
      const script = `set -eu; login=$(umask); umask 077; cp -a ${q(worktree)} ${q(dir)}; cd ${q(dir)}; cache=${cachedir}; home=${q(lease.workdir)}/home-${shard}; mkdir -p "$cache" "$home"; export cache home; export MERCURY_RUNNER_ID=${lease.id}; umask "$login"; rc=0; (exec 3>&2; setsid sh -ec ${q(child)} 2>/dev/null) || rc=$?; exit "$rc"`
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      event({ type: 'start', shard })
      const { code } = await execute('ssh', [...runnerSshArgs(lease.target), script], { signal: lease.signal, log: (stream, text) => { event({ type: 'log', shard, stream, text }) } })
      if (stoppedByOperator(lease.id)) throw new Error('operator')
      if (code === 255) event({ type: 'log', shard, stream: 'stderr', text: 'exit 255: ssh lost its connection to the machine, or the command itself exited 255\n' })
      event({ type: 'verdict', shard, code, wallMs: Math.round(performance.now() - start) }); return code
    }
    let next = 0
    const outcomes = await Promise.allSettled(Array.from({ length: parallel }, async () => {
      let result = 0
      while (next < shards) { lease.signal.throwIfAborted(); const code = await runShard(next++); if (code !== 0) result = 1 }
      return result
    }))
    lease.signal.throwIfAborted()
    const failed = outcomes.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') throw failed.reason
    const ok = outcomes.every(result => result.status === 'fulfilled' && result.value === 0)
    reason = ok ? 'completed' : 'failed'; return ok ? 0 : 1
  }) } catch (error) {
    if (lease.signal.reason instanceof NetworkLimitError) {
      networkError = lease.signal.reason
      throw networkError
    }
    if (lease.signal.aborted || stoppedByOperator(lease.id)) return 1
    event(failedRow(error))
    throw error
  } finally {
    try {
      const down = stoppedByOperator(lease.id)
      await lease.release(down ? 'operator' : networkError !== undefined ? 'network-limit' : reason)
      if (networkError !== undefined) event(failedRow(networkError))
      const elapsedMs = Date.now() - Date.parse(lease.startedAt)
      const finishedReason = down ? 'operator' : networkError !== undefined ? 'network-limit' : lease.signal.reason instanceof Error ? lease.signal.reason.message : reason
      event({ type: 'finished', reason: finishedReason, elapsedMs, estimatedComputeUsd: lease.vendor === 'box' ? 0 : lease.pricePerHour * Math.min(lease.providerSeconds, elapsedMs / 1000) / 3600 })
    } finally { writer?.close() }
  }
}
