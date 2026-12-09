import { daemonControlRpc, predecessorSockPath } from './controlSocket.js'
import type { DaemonReplyTo } from './protocol.js'

type Stopped = DaemonReplyTo<'shutdown'>

export async function stopEveryDaemon(timeoutMs: number): Promise<Stopped> {
  const hello = await daemonControlRpc({ op: 'hello' }, { timeoutMs: Math.min(timeoutMs, 1500) })
  const earlier = hello.ok && hello.op === 'hello' ? (hello.predecessorPids ?? []) : []
  const plane = await daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs })
  const helpers = await Promise.all(earlier.map(pid => daemonControlRpc({ op: 'shutdown', reapWorkers: true }, { timeoutMs, path: predecessorSockPath(pid) })))
  if (!plane.ok || plane.op !== 'shutdown') return plane
  let reaped = plane.reaped
  const workers = [...(plane.workers ?? [])]
  for (const reply of helpers) {
    if (!reply.ok || reply.op !== 'shutdown') continue
    reaped += reply.reaped
    workers.push(...(reply.workers ?? []))
  }
  return { ...plane, reaped, workers }
}
