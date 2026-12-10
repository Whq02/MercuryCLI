import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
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
export type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    delaySeconds: z.number(),
    humanSchedule: z.string(),
    road: z.enum(['session', 'local']),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type WakeupOutput = z.infer<OutputSchema>

export const ScheduleWakeupTool = listedTool({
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
} satisfies ListedToolDef<InputSchema, WakeupOutput>)
