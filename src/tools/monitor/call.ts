import { formatTimeLimit } from '../../platform/text/format.js'
import type { z } from 'zod/v4'
import type { ToolCall, ToolChecks, ToolPermissionContext } from '../kit/tool.js'
import { assertShownShellLeases } from '../shell/leaseTargets.js'
import { spawnShellTask } from '../../engine/tasks/local-shell/shellTask.js'
import { stopTask } from '../../engine/tasks/stopTask.js'
import { enqueuePendingNotification } from '../../daemon/runner/messageQueueManager.js'
import { exec } from '../../platform/shell/shellExec.js'
import { ShellError } from '../../platform/errors/errors.js'
import { clampWait } from '../kit/waitCeiling.js'
import { sessionLaneWall } from './laneWall.js'
import { createWatchMailbox } from './watchMailbox.js'
import { monitorNoticeBlock } from './watchReceipts.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { startImmediate, startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, type InputSchema, type Output } from './MonitorTool.js'
import { shellCommandHasPermission } from '../shell/bashPermissions.js'
import { MONITOR_TOOL_NAME } from '../kit/names/monitor.js'

const RATE_BURST = 20
const RATE_REFILL_PER_SEC = 10
const OVERFLOW_STOP_MS = 10_000

function monitorExpiryNotice(description: string, taskId: string, timeoutMs: number, events: number): string {
  return `[Monitor "${description}" (task ${taskId}) expired after ${formatTimeLimit(timeoutMs)} with ${events} event${events === 1 ? '' : 's'}. Re-arm it by calling Monitor again with the same command if the watch is still wanted; set persistent: true for a watch that must outlive the deadline.]`
}

function monitorDeadline(timeoutMs: number | undefined, persistent: boolean | undefined): { timeoutMs: number; clamped: string | null } {
  if (persistent) return { timeoutMs: 0, clamped: null }
  const wait = clampWait('timeout_ms', timeoutMs ?? DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, 'ms')
  return { timeoutMs: wait.value, clamped: wait.clause }
}

export const monitorCall: ToolCall<z.infer<InputSchema>, Output> = async (input, context) => {
  const setAppState = context.setAppStateForTasks ?? context.setAppState
  const persistent = input.persistent === true
  const { timeoutMs, clamped } = monitorDeadline(input.timeout_ms, persistent)

  let taskId = ''
  let shellCommand: Awaited<ReturnType<typeof exec>> | null = null
  let stopped = false
  let admittedEvents = 0
  let expiryTimer: ReturnType<typeof startTimeout> | null = null

  const mailbox = createWatchMailbox({
    now: () => Date.now(),
    wall: () => sessionLaneWall(),
    outputPath: () => shellCommand?.taskOutput.path,
    deliver: (text, summary) => {
      enqueuePendingNotification({
        value: monitorNoticeBlock(taskId, input.description, text, summary),
        mode: 'task-notification',
        priority: 'next',
        agentId: context.agentId,
      })
    },
    setTimer: (fn, ms) => {
      const handle = startTimeout(fn, ms)
      handle.unref?.()
      return handle
    },
    clearTimer: handle => {
      stopTimeout(handle)
    },
  })
  const requestStop = (reason: 'timeout' | 'overflow'): void => {
    if (taskId) {
      void stopTask(taskId, {
        getAppState: context.getAppState,
        setAppState,
      }).catch((error: unknown) => {
        logForDebugging(
          `monitor ${taskId}: stopTask failed on ${reason}, killing process directly: ${error instanceof Error ? error.message : String(error)}`,
          { level: 'warn' },
        )
        shellCommand?.kill()
      })
    } else {
      shellCommand?.kill()
    }
  }

  let tokens = RATE_BURST
  let lastRefill = Date.now()
  let suppressedCount = 0
  let suppressedSince: number | null = null

  const onStdout = (chunk: string): void => {
    if (stopped || chunk === '') return
    const now = Date.now()
    const elapsedSec = (now - lastRefill) / 1000
    if (elapsedSec > 0) {
      tokens = Math.min(RATE_BURST, tokens + elapsedSec * RATE_REFILL_PER_SEC)
      lastRefill = now
    }
    if (tokens >= 1) {
      tokens -= 1
      if (suppressedCount > 0) {
        mailbox.push(
          `[${suppressedCount} events suppressed — output rate too high. Consider using TaskStop to restart this monitor with a more selective filter.]`,
        )
        suppressedCount = 0
        suppressedSince = null
      }
      admittedEvents += 1
      mailbox.push(chunk)
      return
    }
    suppressedCount += 1
    if (suppressedSince === null) {
      suppressedSince = now
    }
    const streakMs = now - suppressedSince
    if (streakMs > OVERFLOW_STOP_MS) {
      const seconds = Math.round(streakMs / 1000)
      mailbox.push(
        `[Monitor stopped: your script produced too much output (${suppressedCount} events suppressed over ${seconds}s). Start a new monitor with a tighter filter, such as grep --line-buffered or a wrapper script that emits only the events you need.]`,
      )
      stopped = true
      if (expiryTimer !== null) {
        stopTimeout(expiryTimer)
        expiryTimer = null
      }
      requestStop('overflow')
    }
  }

  await assertShownShellLeases()
  shellCommand = await exec(input.command, context.abortController.signal, 'bash', {
    preventCwdChanges: true,
    onStdout,
  })
  shellCommand.taskOutput.mirrorToDisk()

  const handle = await spawnShellTask(
    {
      command: input.command,
      description: input.description,
      shellCommand,
      toolUseId: context.toolUseId,
      agentId: context.agentId,
      kind: 'monitor',
      persistent,
    },
    {
      abortController: context.abortController,
      getAppState: context.getAppState,
      setAppState,
    },
  )
  taskId = handle.taskId

  if (handle.accepted === false) {
    const result = await shellCommand.result
    if (result.preSpawnError !== undefined) {
      stopped = true
      throw new ShellError('', result.preSpawnError, result.code, result.interrupted, false)
    }
  }

  void shellCommand.result.finally(() => {
    startImmediate(() => {
      stopped = true
      if (expiryTimer !== null) {
        stopTimeout(expiryTimer)
        expiryTimer = null
      }
    })
  })

  if (!stopped && !persistent && timeoutMs > 0) {
    expiryTimer = startTimeout(() => {
      expiryTimer = null
      if (stopped) return
      stopped = true
      mailbox.push(monitorExpiryNotice(input.description, taskId, timeoutMs, admittedEvents))
      requestStop('timeout')
    }, timeoutMs)
    expiryTimer.unref?.()
  }

  return {
    data: {
      taskId,
      timeoutMs,
      persistent,
      ...(clamped !== null ? { clamped } : {}),
    },
  }
}

export const monitorChecks = {
  async checkPermissions(input, context) {
    const permissionContext: ToolPermissionContext = context.getAppState().toolPermissionContext
    const result = await shellCommandHasPermission(
      MONITOR_TOOL_NAME,
      { command: input.command },
      permissionContext,
    )
    if (result.behavior !== 'allow') return result
    const approvedCommand =
      typeof result.updatedInput?.command === 'string'
        ? result.updatedInput.command
        : input.command
    return {
      ...result,
      updatedInput: {
        ...input,
        command: approvedCommand,
      },
    }
  },
} satisfies ToolChecks
