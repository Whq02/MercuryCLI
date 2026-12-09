import { daemonControlRpc, predecessorSockPath } from './controlSocket.js'
import type { DaemonReplyTo } from './protocol.js'

export type DaemonsStopped = { readonly reply: DaemonReplyTo<'shutdown'>; readonly stayed: readonly string[] }

export async function stopEveryDaemon(timeoutMs: number): Promise<DaemonsStopped> {
  const hello = await daemonControlRpc({ op: 'hello' }, { timeoutMs: Math.min(timeoutMs, 1500) })
  const earlier = hello.ok && hello.op === 'hello' ? (hello.predecessorPids ?? []) : []
  const [plane, ...helpers] = await Promise.all([
    daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs }),
    ...earlier.map(pid => daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs, path: predecessorSockPath(pid) })),
  ])
  const stayed = helpers.flatMap((reply, at) => (reply!.ok ? [] : [`the earlier daemon (process ${earlier[at]}) did not stop: ${reply!.error}`]))
  if (!plane!.ok || plane!.op !== 'shutdown') return { reply: plane!, stayed }
  let reaped = plane!.reaped
  const workers = [...(plane!.workers ?? [])]
  for (const reply of helpers) {
    if (!reply!.ok || reply!.op !== 'shutdown') continue
    reaped += reply!.reaped
    workers.push(...(reply!.workers ?? []))
  }
  return { reply: { ...plane!, reaped, workers }, stayed }
}
