import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../kit/tool.js'
import { cronToHuman } from '../../daemon/saturn/cron.js'
import { detectSecrets } from '../../platform/secrets/detectSecrets.js'
import { saturnSecretProseRefusal } from '../../daemon/saturn/secretRefusal.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { wakeDelaySpelling } from '../../engine/message-shapes/noticeRows.js'
import {
  applyWakeReason,
  armLocalWake,
  localWakeAvailable,
  scheduleSeatObserved,
  submitSessionScheduleEdit,
} from '../../daemon/saturn/sessionScheduleBridge.js'
import {
  buildScheduleWakeupPrompt,
  isScheduleWakeupEnabled,
  SCHEDULE_WAKEUP_DESCRIPTION,
  SCHEDULE_WAKEUP_TOOL_NAME,
  WAKEUP_MAX_DELAY_SECONDS,
  WAKEUP_MIN_DELAY_SECONDS,
} from './prompt.js'
import { SCHEDULE_WAKEUP_TOOL_META } from '../kit/meta/scheduleWakeup.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    delaySeconds: z
      .number()
      .describe(
        `Seconds to wait (clamped to ${WAKEUP_MIN_DELAY_SECONDS}–${WAKEUP_MAX_DELAY_SECONDS}; fires on next minute boundary).`,
      ),
    prompt: z.string().describe('Prompt enqueued at wake.'),
    reason: z
      .string()
      .optional()
      .describe('Short continuity note heading the woken prompt and wake row.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    delaySeconds: z.number(),
    humanSchedule: z.string(),
    road: z.enum(['session', 'local']),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type WakeupOutput = z.infer<OutputSchema>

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

export const ScheduleWakeupTool = buildTool({
  name: SCHEDULE_WAKEUP_TOOL_NAME,
  userFacingName: SCHEDULE_WAKEUP_TOOL_META.userFacingName,
  isReadOnly: SCHEDULE_WAKEUP_TOOL_META.isReadOnly,
  searchHint: 'schedule your own next wake after a short delay',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isEnabled() {
    return isScheduleWakeupEnabled()
  },
  async description() {
    return SCHEDULE_WAKEUP_DESCRIPTION
  },
  async prompt() {
    return buildScheduleWakeupPrompt()
  },
  async call({ delaySeconds, prompt, reason }) {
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
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const where =
      output.road === 'session'
        ? 'On the session record — the daemon fires it once (the receipt confirms), then it removes itself.'
        : 'Process-local — it fires once inside this run and dies with it.'
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `Wake armed in ~${output.delaySeconds}s (${output.humanSchedule}). ${where} Call ${SCHEDULE_WAKEUP_TOOL_NAME} again from the fired prompt to continue a self-paced loop.`,
    }
  },
} satisfies ToolDef<InputSchema, WakeupOutput>)
