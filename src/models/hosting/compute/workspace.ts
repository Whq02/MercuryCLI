import { shQuote as q } from '../boxExecution.js'
import { runnerBuilder } from './runtime.js'

export const workspaceFor = (id: string): string => '/tmp/mercury-' + id
export function publishRunnerPid(dir: string, name: string): string {
  const pending = q(dir + '/.' + name + '.part')
  return `echo $$ > ${pending} && mv -f ${pending} ${q(dir + '/' + name)} || exit 1`
}
export function publishRunnerGroup(dir: string, name: string): string {
  const pending = q(dir + '/.' + name + '.part')
  return `pg=$(sed 's/.*) //' /proc/self/stat | cut -d' ' -f3); echo "$pg" > ${pending} && mv -f ${pending} ${q(dir + '/' + name)} || exit 1`
}
export function closeWorkspace(id: string): string {
  const d = q(workspaceFor(id))
  return `set -eu; d=${d}; [ -d "$d" ] || exit 0
for f in "$d"/group-* "$d/watch"; do
  [ -f "$f" ] || continue
  if ! p=$(cat "$f" 2>/dev/null); then [ -e "$f" ] || continue; echo "Could not read runner process file: $f" >&2; exit 1; fi
  case $p in ''|*[!0-9]*|0|1) exit 1;; esac
  if [ "$p" != "$$" ] && [ -r "/proc/$p/environ" ] && tr '\\0' '\\n' < "/proc/$p/environ" | grep -Fxq MERCURY_RUNNER_ID=${id}; then
    kill -TERM -"$p" 2>/dev/null || [ ! -e "/proc/$p" ]
    i=0; while [ $i -lt 5 ] && kill -0 -"$p" 2>/dev/null; do sleep 0.2; i=$((i + 1)); done
    if kill -0 -"$p" 2>/dev/null; then kill -KILL -"$p" 2>/dev/null || ! kill -0 -"$p" 2>/dev/null; fi
  fi
done
if [ -f "$d/docker" ]; then
  containers() { docker ps -aq --filter label=mercury.runner=${id}; }
  images() { docker image ls -q --filter label=mercury.runner=${id}; }
  ids=$(containers); if [ -n "$ids" ]; then docker rm -f $ids >/dev/null || { ids=$(containers); test -z "$ids"; }; fi
  ids=$(images); if [ -n "$ids" ]; then docker image rm $ids >/dev/null || { ids=$(images); test -z "$ids"; }; fi
  docker buildx rm -f ${runnerBuilder(id)} >/dev/null 2>&1 || ! docker buildx inspect ${runnerBuilder(id)} >/dev/null 2>&1
fi
rm -rf -- "$d"`
}
export function runnerNeeds(): string {
  return `test "$(uname -s)" = Linux || { echo 'That machine is not Linux, and a runner needs Linux. Nothing was started.' >&2; exit 1; }; for t in git setsid timeout nohup kill sha256sum tar find sed cut tr grep; do command -v "$t" >/dev/null || { echo "Install $t on the machine before starting again. Nothing was started." >&2; exit 1; }; done`
}
export function openWorkspace(id: string, seconds: number): string {
  const d = q(workspaceFor(id))
  const watch = `${publishRunnerPid(workspaceFor(id), 'watch')}; sleep ${seconds}; ${closeWorkspace(id)}`
  return `set -eu; ${runnerNeeds()}; umask 077; mkdir ${d}; MERCURY_RUNNER_ID=${id} nohup setsid sh -ec ${q(watch)} </dev/null >/dev/null 2>&1 &`
}
