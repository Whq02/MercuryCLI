import { shQuote as q } from '../boxExecution.js'

export type Runtime = 'bare-ssh' | 'dockerfile' | 'devcontainer' | 'image'
export const forcedRuntimeForVendor = (vendor: 'box' | 'modal' | 'vast'): 'bare-ssh' | undefined =>
  vendor === 'vast' ? 'bare-ssh' : undefined
export function detectRuntime(path: string, image?: string): string {
  if (image) return "command -v docker >/dev/null || { echo 'Install Docker on the runner for --image' >&2; exit 1; }; echo image"
  return `set -eu; cd ${q(path)}
if [ -f .devcontainer/devcontainer.json ] || [ -f .devcontainer.json ]; then
  command -v devcontainer >/dev/null || { echo 'Install devcontainer CLI on the runner for this repo' >&2; exit 1; }; echo devcontainer
elif command -v docker >/dev/null; then
  if [ -f Dockerfile ]; then docker buildx version >/dev/null 2>&1 || { echo 'Install Docker Buildx on the runner for this Dockerfile or explicitly choose --runtime bare-ssh' >&2; exit 1; }; echo dockerfile; else echo image; fi
elif [ -f Dockerfile ]; then
  echo 'Install Docker on the runner for this Dockerfile or explicitly choose --runtime bare-ssh' >&2; exit 1
else echo bare-ssh; fi`
}
export const runnerBuilder = (id: string): string => 'mercury-' + id
export const buildImage = (worktree: string, id: string, image: string): string => `cd ${q(worktree)} && docker buildx create --name ${runnerBuilder(id)} --driver docker-container >/dev/null && docker buildx build --builder ${runnerBuilder(id)} --load --label mercury.runner=${id} -t ${q(image)} .`
function cacheEnvVars(mode: Runtime): string[] {
  const cache = mode === 'bare-ssh' ? '"$cache"' : '/mercury-cache'
  return [`XDG_CACHE_HOME=${cache}`, `BUN_INSTALL_CACHE_DIR=${cache}/bun`, `npm_config_cache=${cache}/npm`, `PIP_CACHE_DIR=${cache}/pip`, `CARGO_HOME=${cache}/cargo`, `GOCACHE=${cache}/go`, `GOMODCACHE=${cache}/modules`, `UV_CACHE_DIR=${cache}/uv`]
}
export function launchSetup(mode: Runtime, id: string, selected: string, setup: string): string {
  const env = cacheEnvVars(mode)
  const argv = ['sh', '-ec', setup].map(q).join(' ')
  if (mode === 'bare-ssh') return `export ${env.join(' ')}; exec ${argv}`
  const label = `mercury.runner=${id}`
  if (mode === 'devcontainer') {
    const workspace = `--workspace-folder "$PWD" --id-label ${label} --id-label mercury.shard=setup`
    return `devcontainer up ${workspace} --mount "type=bind,source=$cache,target=/mercury-cache"; exec devcontainer exec ${workspace} ${env.map(v => '--remote-env ' + v).join(' ')} ${argv}`
  }
  return `exec docker run --rm --name mercury-${id}-setup --label ${label} --user "$(id -u):$(id -g)" -v "$PWD:/work" -v "$cache:/mercury-cache" -v "$home:/mercury-home" -e HOME=/mercury-home -w /work ${env.map(v => '-e ' + v).join(' ')} --entrypoint sh ${q(selected)} -ec ${q(setup)}`
}
export function launchCommand(mode: Runtime, id: string, shard: number, shards: number, selected: string, command: string[]): string {
  const env = [`CI_SHARD_INDEX=${shard}`, `CI_SHARD_TOTAL=${shards}`, ...cacheEnvVars(mode)]
  const argv = command.map(q).join(' ')
  if (mode === 'bare-ssh') return `export ${env.join(' ')}; exec ${argv}`
  const label = `mercury.runner=${id}`
  if (mode === 'devcontainer') {
    const workspace = `--workspace-folder "$PWD" --id-label ${label} --id-label mercury.shard=${shard}`
    return `devcontainer up ${workspace} --mount "type=bind,source=$cache,target=/mercury-cache"; exec devcontainer exec ${workspace} ${env.map(v => '--remote-env ' + v).join(' ')} ${argv}`
  }
  return `exec docker run --rm --name mercury-${id}-${shard} --label ${label} --user "$(id -u):$(id -g)" -v "$PWD:/work" -v "$cache:/mercury-cache" -v "$home:/mercury-home" -e HOME=/mercury-home -w /work ${env.map(v => '-e ' + v).join(' ')} --entrypoint ${q(command[0]!)} ${q(selected)} ${command.slice(1).map(q).join(' ')}`
}
