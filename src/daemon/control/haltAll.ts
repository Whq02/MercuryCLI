import { stopEveryDaemon } from './stopDaemons.js'
import { markDaemonHaltStanddown } from './daemonStanddown.js'
import { stopTask } from '../../engine/tasks/stopTask.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { runningTaskIds, type HaltResult } from './haltDecide.js'

export { summarizeHalt } from './haltDecide.js'

type LooseTask = { id: string; status: string }
type HaltContext = {
  getAppState: () => { tasks?: Record<string, LooseTask> }
  setAppState: (updater: (prev: unknown) => unknown) => void
}

export async function haltAll(ctx: HaltContext): Promise<HaltResult> {
  const tasksStopped: string[] = []
  const tasksFailed: string[] = []
  for (const id of runningTaskIds(ctx.getAppState().tasks)) {
    try {
      await stopTask(id, ctx as Parameters<typeof stopTask>[1])
      tasksStopped.push(id)
    } catch {
      tasksFailed.push(id)
    }
  }
  markDaemonHaltStanddown()
  let daemon: HaltResult['daemon']
  try {
    const { reply, stayed } = await stopEveryDaemon(3000)
    daemon =
      reply.ok && reply.op === 'shutdown'
        ? { ok: true, reaped: reply.reaped, workers: reply.workers, stayed }
        : { ok: false, reason: !reply.ok && reply.code !== 'ENOCONN' ? reply.error : 'no daemon running', stayed }
  } catch (error) {
    daemon = { ok: false, reason: errorMessage(error) }
  }
  return { tasksStopped, tasksFailed, daemon }
}
