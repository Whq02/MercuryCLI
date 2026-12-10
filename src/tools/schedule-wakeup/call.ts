import type { z } from 'zod/v4'
import type { ToolCall } from '../kit/tool.js'
import { cronToHuman } from '../../daemon/saturn/cron.js'
import { detectSecrets } from '../../platform/secrets/detectSecrets.js'
import { saturnSecretProseRefusal } from '../../daemon/saturn/secretRefusal.js'
import { wakeDelaySpelling } from '../../engine/message-shapes/noticeRows.js'
import {
  applyWakeReason,
  armLocalWake,
  localWakeAvailable,
  scheduleSeatObserved,
  submitSessionScheduleEdit,
} from '../../daemon/saturn/sessionScheduleBridge.js'
import { SCHEDULE_WAKEUP_TOOL_NAME, WAKEUP_MAX_DELAY_SECONDS, WAKEUP_MIN_DELAY_SECONDS } from './prompt.js'
import type { InputSchema, WakeupOutput } from './ScheduleWakeupTool.js'

function clampDelaySeconds(requested: number): number {
  if (!Number.isFinite(requested)) return WAKEUP_MIN_DELAY_SECONDS
  return Math.min(
    WAKEUP_MAX_DELAY_SECONDS,
    Math.max(WAKEUP_MIN_DELAY_SECONDS, Math.round(requested)),
  )
}

function nextWakeInstantMs(delaySeconds: number, nowMs: number): number {
  const target = new Date(nowMs + delaySeconds * 1000)
  if (target.getSeconds() !== 0 || target.getMilliseconds() !== 0) {
    target.setSeconds(0, 0)
    target.setMinutes(target.getMinutes() + 1)
  }
  return target.getTime()
}

function buildOneShotCron(fireAtMs: number): string {
  const target = new Date(fireAtMs)
  const minute = target.getMinutes()
  const hour = target.getHours()
  const dom = target.getDate()
  const month = target.getMonth() + 1
  return `${minute} ${hour} ${dom} ${month} *`
}

export const scheduleWakeupCall: ToolCall<z.infer<InputSchema>, WakeupOutput> = async ({ delaySeconds, prompt, reason }) => {
  const secretReason = saturnSecretProseRefusal('prompt', prompt)
  if (secretReason !== null) {
    throw new Error(`ScheduleWakeup: ${secretReason}`)
  }
  const clamped = clampDelaySeconds(delaySeconds)
  const nowMs = Date.now()
  const fireAtMs = nextWakeInstantMs(clamped, nowMs)
  const cron = buildOneShotCron(fireAtMs)
  const safeReason = reason && detectSecrets(reason).length === 0 ? reason : undefined
  const fired = applyWakeReason(prompt, safeReason)
  const humanSchedule = cronToHuman(cron)
  if (scheduleSeatObserved()) {
    const submitted = submitSessionScheduleEdit({
      op: 'add',
      schedule: {
        when: { kind: 'at', atMs: fireAtMs, spelling: wakeDelaySpelling(clamped) },
        action: { kind: 'fire', prompt: fired, onParked: 'wake' },
        ...(safeReason !== undefined ? { note: safeReason } : {}),
      },
    })
    if (submitted.road === 'refused') {
      throw new Error(`${SCHEDULE_WAKEUP_TOOL_NAME}: ${submitted.reason}`)
    }
    return { data: { delaySeconds: clamped, humanSchedule, road: 'session' as const } }
  }
  if (!localWakeAvailable()) {
    throw new Error(
      `${SCHEDULE_WAKEUP_TOOL_NAME}: this surface has no wake queue — a one-shot run cannot take a later fire.`,
    )
  }
  const armed = armLocalWake(clamped, fired, {
    spelling: wakeDelaySpelling(clamped),
    ...(safeReason !== undefined ? { reason: safeReason } : {}),
  })
  if (!armed.ok) throw new Error(`${SCHEDULE_WAKEUP_TOOL_NAME}: ${armed.reason}`)
  return { data: { delaySeconds: clamped, humanSchedule, road: 'local' as const } }
}
