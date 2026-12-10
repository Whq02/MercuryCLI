import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { contextOnlyTraits } from '../checkpoint/contextOnlyTool.js'
import { DESCRIPTION, REWIND_TOOL_NAME, REWIND_TOOL_PROMPT } from './prompt.js'
import { REWIND_TOOL_META } from '../kit/meta/rewind.js'
const inputSchema = lazySchema(() =>
  z.strictObject({
    report: z.string().describe('Non-empty handoff surviving the rewind: findings, decisions, exact paths, next steps.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    message: z.string().describe('Human-readable confirmation'),
    goal: z.string().describe('The checkpoint goal being returned to'),
    abandonedMessages: z.number().describe('How many messages the rewind will drop from context'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const RewindTool = listedTool({
  ...contextOnlyTraits(),
  name: REWIND_TOOL_NAME,
  searchHint: 'rewind context to the checkpoint, carry a report back',
  userFacingName: REWIND_TOOL_META.userFacingName,
  isReadOnly: REWIND_TOOL_META.isReadOnly,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return REWIND_TOOL_PROMPT
  },
  getActivityDescription: REWIND_TOOL_META.getActivityDescription,
} satisfies ListedToolDef<InputSchema, Output>)
