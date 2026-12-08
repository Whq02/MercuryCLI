import { shQuote as q } from '../boxExecution.js'

export const workspaceFor = (id: string): string => '/tmp/mercury-' + id
export function closeWorkspace(id: string): string {
  const d = q(workspaceFor(id))
  return `set -eu; d=${d}; [ -d "$d" ] || exit 0
for f in "$d"/group-* "$d/watch"; do
  [ -f "$f" ] || continue
  p=$(cat "$f"); case $p in ''|*[!0-9]*|0|1) exit 1;; esac
  if [ "$p" != "$$" ] && [ -r "/proc/$p/environ" ] && tr '\\0' '\\n' < "/proc/$p/environ" | grep -Fxq MERCURY_RUNNER_ID=${id}; then /bin/kill -KILL -- -"$p" || [ ! -e "/proc/$p" ]; fi
done
if [ -f "$d/docker" ]; then
  ids=$(docker ps -aq --filter label=mercury.runner=${id}); [ -z "$ids" ] || docker rm -f $ids >/dev/null
  images=$(docker image ls -q --filter label=mercury.runner=${id}); [ -z "$images" ] || docker image rm $images >/dev/null
fi
rm -rf -- "$d"`
}
export function openWorkspace(id: string, seconds: number): string {
  const d = q(workspaceFor(id))
  const watch = `echo $$ > ${d}/watch; sleep ${seconds}; ${closeWorkspace(id)}`
  return `set -eu; test "$(uname -s)" = Linux || { echo 'Runner requires Linux' >&2; exit 1; }; for t in git setsid timeout nohup; do command -v "$t" >/dev/null || { echo "Install $t on the runner" >&2; exit 1; }; done; umask 077; mkdir ${d}; MERCURY_RUNNER_ID=${id} nohup setsid sh -ec ${q(watch)} </dev/null >/dev/null 2>&1 &`
}
