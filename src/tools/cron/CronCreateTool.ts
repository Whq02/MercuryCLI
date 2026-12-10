import { z } from 'zod/v4'

import type { Tool, ValidationResult } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { sessionScheduleRoster } from '../../daemon/saturn/sessionScheduleBridge.js'
import { cleanSaturnTitle, SATURN_SCHEDULE_CAP, SATURN_PROMPT_CAP, SATURN_TITLE_SHAPE } from '../../daemon/saturn/secretRefusal.js'
import { buildCronCreateDescription, buildCronCreatePrompt, CRON_CREATE_TOOL_NAME, cronToolsMountable } from './prompt.js'
import { CRON_CREATE_TOOL_META } from '../kit/meta/cron.js'
import { resolveCreateTime } from './createTime.js'
import { createResultText } from './createAnswer.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    cron: z.string().optional().describe('Repeating 5-field cron (min hr dom mon dow) in local time, never UTC; numbers, *, ranges (1-5), lists (1,15), steps (*/10), no names. Pass exactly one of cron, at, delayMinutes.'),
    at: z.string().optional().describe('Future one-shot local time "YYYY-MM-DDTHH:MM" (optional offset like "Z" or "+01:00").'),
    delayMinutes: semanticNumber(z.number().min(1).max(525_600)).optional().describe('One-shot delay in minutes (fires on next whole minute at or after delay).'),
    prompt: z.string().describe('Self-contained prompt (1–20,000 chars, no secrets); delivered verbatim at each fire with no memory of why it was set.'),
    recurring: semanticBoolean(z.boolean().optional()).describe('cron only: default true; false fires once then deletes itself (prefer at or delayMinutes for one-shots).'),
    onParked: z.enum(['wake', 'queue']).optional().describe("When parked: 'wake' (default) reactivates and delivers; 'queue' holds until next wake."),
    title: z.string().optional().describe('Short schedule name (one line of at most 200 characters) shown on chat/list rows instead of id; use the user\'s task name when given.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    submitted: z.boolean(),
    humanSchedule: z.string(),
    recurring: z.boolean(),
    note: z.string(),
    title: z.string().optional(),
    state: z.enum(['scheduled', 'queued']).optional(),
    id: z.string().optional(),
    cron: z.string().optional(),
    nextFireMs: z.number().optional(),
    nextFireLocal: z.string().optional(),
    nextFireUtc: z.string().optional(),
    timeZone: z.string().optional(),
    warnings: z.array(z.string()).optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type CreateOutput = z.infer<OutputSchema>

function refuse(message: string, errorCode = 1): ValidationResult {
  return { result: false, message, errorCode }
}

export const CronCreateTool: Tool<InputSchema, CreateOutput> = listedTool({
  name: CRON_CREATE_TOOL_NAME,
  userFacingName: CRON_CREATE_TOOL_META.userFacingName,
  isReadOnly: CRON_CREATE_TOOL_META.isReadOnly,
  searchHint: 'schedule a prompt once (after a delay or at a time) or repeating on cron; answers id and fire time',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  isEnabled: () => cronToolsMountable(),
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return buildCronCreateDescription()
  },
  async prompt() {
    return buildCronCreatePrompt()
  },
  validateInput(input: Input): ValidationResult {
    const resolved = resolveCreateTime(input, Date.now())
    if (typeof resolved === 'string') return refuse(resolved)
    const normalized = input.prompt.replace(/\r\n/g, '\n').trim()
    if (normalized.length === 0) {
      return refuse('prompt is empty: pass the words to run when the schedule fires. Nothing was scheduled.')
    }
    if (normalized.length > SATURN_PROMPT_CAP) {
      return refuse(
        `prompt is ${normalized.length.toLocaleString('en-US')} characters; a schedule holds at most 20,000. Put the long instructions in a file and schedule a short prompt that names the file. Nothing was scheduled.`,
      )
    }
    if (input.title !== undefined && cleanSaturnTitle(input.title) === null) {
      return refuse(`The title must be ${SATURN_TITLE_SHAPE}: shorten it, or leave title out. Nothing was scheduled.`)
    }
    const roster = sessionScheduleRoster()
    if (roster !== null && roster.length >= SATURN_SCHEDULE_CAP) {
      return refuse(
        `This session already holds ${SATURN_SCHEDULE_CAP} schedules (the cap). Call CronList, remove one with CronDelete, then call CronCreate again. Nothing was scheduled.`,
      )
    }
    return { result: true }
  },
  mapToolResultToToolResultBlockParam(output: CreateOutput, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: createResultText(output),
    }
  },
} satisfies ListedToolDef<InputSchema, CreateOutput>)
