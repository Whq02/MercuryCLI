import type { ToolCall } from '../kit/tool.js'
import { isRunInputClosed } from '../../boot/process-state/processState.js'
import type { AppState } from '../../screen/app-state/AppState.js'
import { clampWait } from '../kit/waitCeiling.js'
import { WORKER_MAX_SLEEP_SECONDS } from './prompt.js'
import { MAX_SLEEP_SECONDS, MIN_SLEEP_SECONDS, TRACKED_SETTLE_MODEL_TAIL } from '../kit/meta/sleep.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import type { Input, Output } from './SleepTool.js'

const TRACKED_SETTLE_POLL_MS = 250

const TRACKED_ARM_GRACE_TICKS = 4

const TRACKED_CREWMATE_TASK_TYPES: ReadonlySet<string> = new Set([
  'local_agent',
  'remote_agent',
])

const WAITER_OWN_TASK_TYPES: ReadonlySet<string> = new Set([
  'local_bash',
])

const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'killed',
])

function countTrackedRunningTasks(
  getAppState: () => AppState,
  selfTaskId?: string,
): number {
  let running = 0
  try {
    for (const task of Object.values(getAppState().tasks ?? {})) {
      const t = task as { id?: unknown; status?: unknown; type?: unknown; agentId?: unknown }
      if (typeof t.status === 'string' && TERMINAL_TASK_STATUSES.has(t.status)) continue
      if (selfTaskId !== undefined && t.id === selfTaskId) continue
      if (typeof t.type === 'string' && TRACKED_CREWMATE_TASK_TYPES.has(t.type)) running++
      else if ((selfTaskId !== undefined || isRunInputClosed()) && typeof t.type === 'string' && WAITER_OWN_TASK_TYPES.has(t.type) && t.agentId === selfTaskId) running++
    }
  } catch (error) {
    passedOver(error)
    return 0
  }
  return running
}

export const sleepCall: ToolCall<Input, Output> = async ({ seconds }, { abortController, getAppState, agentId }) => {
  const { flagEnv } = await import('../../platform/substrate/flagRegistry.js')
  const { NEW_INPUT_REASON, watchForNewInput } = await import('./newInputWatch.js')
  if (flagEnv('MERCURY_CONCOURSE_WORKER') === '1' && seconds > WORKER_MAX_SLEEP_SECONDS) {
    throw new Error(
      agentId === undefined
        ? 'refused: this background session must not hold its turn open — ending the turn IS idling here; the switchboard wakes it on the next delivery. Use waits under 300s only for real short backoffs.'
        : `refused: Sleep waits in this worker environment are capped at ${WORKER_MAX_SLEEP_SECONDS}s; use waits of ${WORKER_MAX_SLEEP_SECONDS}s or less (tracked background commands still wake Sleep early when they finish).`,
    )
  }
  const wait = clampWait('seconds', seconds, MIN_SLEEP_SECONDS, MAX_SLEEP_SECONDS, 's')
  const ms = wait.value * 1000
  const start = Date.now()
  let interrupted = false
  let armed = countTrackedRunningTasks(getAppState, agentId) > 0
  let newInput = false
  await new Promise<void>(resolve => {
    const signal = abortController.signal
    const watchAbort = new AbortController()
    let stopWatch: (() => void) | undefined
    const cleanup = (): void => {
      stopTimeout(timer)
      watchAbort.abort()
      stopWatch?.()
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      interrupted = true
      cleanup()
      resolve()
    }
    const onNewInput = (): void => {
      interrupted = true
      newInput = true
      cleanup()
      resolve()
    }
    const timer = startTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    if (signal.aborted) {
      interrupted = true
      cleanup()
      resolve()
      return
    }
    signal.addEventListener('abort', onAbort)
    stopWatch = watchForNewInput(agentId, onNewInput)
    let tick = 0
    void pollUntil<boolean, boolean, boolean>(
      () => {
        if (tick === 0) {
          tick++
          return undefined
        }
        if (!armed) {
          if (tick > TRACKED_ARM_GRACE_TICKS) return false
          armed = countTrackedRunningTasks(getAppState, agentId) > 0
          if (!armed) {
            tick++
            return undefined
          }
        }
        if (countTrackedRunningTasks(getAppState, agentId) === 0) {
          cleanup()
          resolve()
          return true
        }
        tick++
        return undefined
      },
      TRACKED_SETTLE_POLL_MS,
      Infinity,
      () => false,
      { signal: watchAbort.signal, onAbort: () => false, unref: true },
    )
  })
  const sleptSeconds = Math.round((Date.now() - start) / 1000)
  const settledEarly =
    armed && !interrupted && Date.now() - start < ms - TRACKED_SETTLE_POLL_MS
  return {
    data: {
      message: interrupted
        ? newInput
          ? `Sleep interrupted after ${sleptSeconds}s: ${NEW_INPUT_REASON}`
          : `Sleep interrupted after ${sleptSeconds}s`
        : settledEarly
          ? `Returned after ${sleptSeconds}s — the tracked work you were waiting on finished.${TRACKED_SETTLE_MODEL_TAIL}`
          : `Slept for ${sleptSeconds}s`,
      slept_seconds: sleptSeconds,
      interrupted,
      ...(wait.clause !== null ? { clamped: wait.clause } : {}),
    },
  }
}
