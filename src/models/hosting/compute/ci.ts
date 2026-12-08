import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { shQuote as q } from '../boxExecution.js'
import { hostRunner } from '../ssh.js'
import { openRunnerLease, runnerSpec, type RunnerLease } from './lease.js'
import { syncCommit } from './sync.js'
import { checked, execute, remote, runnerSshArgs } from './transport.js'

interface CiIo { cwd: string; signal: AbortSignal; write(line: string): void }
function parse(args: string[]) {
  const split = args.indexOf('--'), command = args.slice(split + 1)
  if (split < 0 || command.length === 0 || !command[0]) throw new Error('Use cloud ci --target TARGET [--cap-usd USD] [--shards N] -- COMMAND [ARG …].')
  const flags = new Map<string, string>()
  const allowed = ['--target', '--cap-usd', '--shards', '--image', '--idle-seconds', '--max-seconds', '--cache-volume', '--runtime', '--parallel']
  for (let i = 0; i < split; i += 2) {
    const name = args[i]!, value = args[i + 1]
    if (!allowed.includes(name) || flags.has(name) || !value || i + 1 >= split) throw new Error('Unknown, repeated or incomplete cloud ci option: ' + name)
    flags.set(name, value)
  }
  const shards = Number(flags.get('--shards') ?? 1), target = flags.get('--target'), cap = flags.get('--cap-usd')
  if (!Number.isInteger(shards) || shards < 1 || shards > 64) throw new Error('Choose 1–64 parallel shards.')
  if (!target) throw new Error('Choose a target with --target box:NAME or --target modal:im-ID.')
  const parallel = Number(flags.get('--parallel') ?? Math.min(4, shards))
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > shards) throw new Error('Choose --parallel between one and the shard count.')
  const requested = flags.get('--runtime')
  if (requested !== undefined && requested !== 'bare-ssh') throw new Error('Omit --runtime for container-first or choose --runtime bare-ssh.')
  if (requested && flags.has('--image')) throw new Error('Choose an image or bare SSH, not both.')
  const image = flags.get('--image')
  if (image && !/^[a-z0-9][a-zA-Z0-9./:@_-]{0,254}$/.test(image)) throw new Error('Give a container image reference, not Docker arguments.')
  return { command, shards, parallel, requested, image, spec: runnerSpec(target, { capUsd: cap === undefined ? undefined : Number(cap), idleMs: flags.has('--idle-seconds') ? Number(flags.get('--idle-seconds')) * 1000 : undefined, maxMs: flags.has('--max-seconds') ? Number(flags.get('--max-seconds')) * 1000 : undefined, cacheVolume: flags.get('--cache-volume') }) }
}
type Runtime = 'bare-ssh' | 'dockerfile' | 'devcontainer' | 'image'
async function runtime(lease: RunnerLease, path: string, image?: string): Promise<Runtime> {
  const mode = await remote(lease.target, `set -eu; cd ${q(path)}; if ${image ? 'true' : 'false'}; then command -v docker >/dev/null; echo image; elif [ -f .devcontainer/devcontainer.json ] || [ -f .devcontainer.json ]; then command -v devcontainer >/dev/null || { echo 'Install devcontainer CLI on the runner for this repo' >&2; exit 1; }; echo devcontainer; elif command -v docker >/dev/null; then if [ -f Dockerfile ]; then echo dockerfile; else echo image; fi; elif [ -f Dockerfile ]; then echo 'Install Docker on the runner for this Dockerfile' >&2; exit 1; else echo bare-ssh; fi`, { signal: lease.signal })
  if (!['bare-ssh', 'dockerfile', 'devcontainer', 'image'].includes(mode)) throw new Error('Unrecognized runner runtime: ' + mode)
  return mode as Runtime
}
export async function runCloudCi(args: string[], io: CiIo): Promise<number> {
  const { command, shards, parallel, requested, image, spec } = parse(args)
  const cwd = await checked('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd, signal: io.signal })
  const key = createHash('sha256').update(realpathSync(cwd)).digest('hex').slice(0, 24)
  const lease = await openRunnerLease(spec, hostRunner, io.signal)
  const event = (row: object) => io.write(JSON.stringify({ runner: lease.id, ...row }) + '\n')
  let reason: 'completed' | 'failed' = 'failed'
  try { return await lease.active(async () => {
    event({ type: 'lease', vendor: lease.vendor, pricePerHour: lease.vendor === 'modal' ? lease.pricePerHour : undefined, expiresAt: lease.expiresAt })
    const { worktree, commit } = await syncCommit(lease, { repo: cwd, commit: 'HEAD', trackedPatch: true }, lease.signal)
    const mode = requested === 'bare-ssh' ? requested : await runtime(lease, worktree, image)
    event({ type: 'runtime', mode, commit, shards, parallel })
    let selected = image ?? 'debian:bookworm-slim'
    if (mode !== 'bare-ssh') await remote(lease.target, 'touch ' + q(lease.workdir + '/docker'), { signal: lease.signal })
    if (mode === 'dockerfile') {
      selected = 'mercury-ci:' + lease.id
      await remote(lease.target, `cd ${q(worktree)} && docker build --label mercury.runner=${lease.id} -t ${selected} .`, { signal: lease.signal, log: (stream, text) => { event({ type: 'build', stream, text }) } })
    }
    const runShard = async (shard: number) => {
      const start = performance.now()
      const dir = lease.workdir + '/shard-' + shard
      const argv = command.map(q).join(' ')
      const cachedir = spec.vendor === 'modal' && spec.cacheVolume ? q('/mercury-cache/' + key) : '"$HOME"/.cache/mercury-ci/' + key
      const vars = `CI_SHARD_INDEX=${shard} CI_SHARD_TOTAL=${shards}`
      const launch = mode === 'bare-ssh' ? `export ${vars} XDG_CACHE_HOME="$cache" BUN_INSTALL_CACHE_DIR="$cache/bun" npm_config_cache="$cache/npm" PIP_CACHE_DIR="$cache/pip"; exec ${argv}` : mode === 'devcontainer' ? `devcontainer up --workspace-folder "$PWD" --id-label mercury.runner=${lease.id} --id-label mercury.shard=${shard} --mount "type=bind,source=$cache,target=/mercury-cache"; exec devcontainer exec --workspace-folder "$PWD" --id-label mercury.runner=${lease.id} --id-label mercury.shard=${shard} --remote-env XDG_CACHE_HOME=/mercury-cache --remote-env CI_SHARD_INDEX=${shard} --remote-env CI_SHARD_TOTAL=${shards} ${argv}` : `exec docker run --rm --name mercury-${lease.id}-${shard} --label mercury.runner=${lease.id} --user "$(id -u):$(id -g)" -v "$PWD:/work" -v "$cache:/mercury-cache" -v "$home:/mercury-home" -e HOME=/mercury-home -e BUN_INSTALL_CACHE_DIR=/mercury-cache/bun -e npm_config_cache=/mercury-cache/npm -e PIP_CACHE_DIR=/mercury-cache/pip -w /work -e XDG_CACHE_HOME=/mercury-cache -e CI_SHARD_INDEX=${shard} -e CI_SHARD_TOTAL=${shards} --entrypoint ${q(command[0]!)} ${q(selected)} ${command.slice(1).map(q).join(' ')}`
      const expires = Math.max(1, Math.ceil((Date.parse(lease.expiresAt) - Date.now()) / 1000))
      const child = `echo $$ > ${q(lease.workdir + '/group-' + shard)}; exec timeout -k 2 ${expires} sh -ec ${q('unset MERCURY_RUNNER_ID; ' + launch)}`
      const script = `set -eu; umask 077; cp -a ${q(worktree)} ${q(dir)}; cd ${q(dir)}; cache=${cachedir}; home=${q(lease.workdir)}/home-${shard}; mkdir -p "$cache" "$home"; export cache home; export MERCURY_RUNNER_ID=${lease.id}; exec setsid --wait sh -ec ${q(child)}`
      event({ type: 'start', shard })
      const { code } = await execute('ssh', [...runnerSshArgs(lease.target), script], { signal: lease.signal, log: (stream, text) => { event({ type: 'log', shard, stream, text }) } })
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
  }) } finally { await lease.release(reason) }
}
