import { z } from 'zod/v4'
import { semanticNumber } from '../kit/semanticNumber.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { jsonStringify } from '../../platform/logs/slowOperations.js'
import { DESCRIPTION, SLEEP_TOOL_NAME, SLEEP_TOOL_PROMPT, WORKER_SLEEP_LIMIT_NOTE } from './prompt.js'
import { MAX_SLEEP_SECONDS, MIN_SLEEP_SECONDS, SLEEP_TOOL_META } from '../kit/meta/sleep.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    seconds: semanticNumber(z.number().min(0))
      .describe(
        `Seconds to wait (min ${MIN_SLEEP_SECONDS}, max ${MAX_SLEEP_SECONDS}; clamped outside bounds).`,
      ),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    message: z.string().describe('Human-readable result of the wait'),
    slept_seconds: z.number().describe('Seconds actually waited'),
    interrupted: z.boolean().describe('True if the user/turn interrupted the wait'),
    clamped: z.string().optional().describe('The clamp applied to the requested seconds, when one was'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const SleepTool = listedTool({
  shouldDefer: true,
  name: SLEEP_TOOL_NAME,
  searchHint: 'wait for a number of seconds without holding a shell',
  searchKeywords: ['wait', 'pause', 'rest', 'sleep', 'duration', 'delay'],
  maxResultSizeChars: 10_000,
  userFacingName: SLEEP_TOOL_META.userFacingName,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly: SLEEP_TOOL_META.isReadOnly,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    const { flagEnv } = await import('../../platform/substrate/flagRegistry.js')
    return flagEnv('MERCURY_CONCOURSE_WORKER') === '1'
      ? `${SLEEP_TOOL_PROMPT}${WORKER_SLEEP_LIMIT_NOTE}`
      : SLEEP_TOOL_PROMPT
  },
  getActivityDescription: SLEEP_TOOL_META.getActivityDescription,
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: jsonStringify(output),
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
