import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { contextOnlyTraits } from './contextOnlyTool.js'
import { CHECKPOINT_TOOL_NAME, CHECKPOINT_TOOL_PROMPT, DESCRIPTION } from './prompt.js'
import { CHECKPOINT_TOOL_META } from '../kit/meta/checkpoint.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    goal: z.string().min(1).describe('What the exploration sets out to learn or attempt; echoed back at the rewind.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    message: z.string().describe('Human-readable confirmation'),
    goal: z.string().describe('The recorded goal'),
    messageCount: z.number().describe('Messages in the conversation at checkpoint time'),
    takenAt: z.string().describe('ISO timestamp of the checkpoint'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const CheckpointTool = listedTool({
  ...contextOnlyTraits(),
  name: CHECKPOINT_TOOL_NAME,
  searchHint: 'mark the conversation state before an exploration, for a later rewind',
  searchKeywords: ['checkpoint', 'mark', 'context', 'exploration', 'rewindable', 'rewind'],
  userFacingName: CHECKPOINT_TOOL_META.userFacingName,
  isReadOnly: CHECKPOINT_TOOL_META.isReadOnly,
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
    return CHECKPOINT_TOOL_PROMPT
  },
  getActivityDescription: CHECKPOINT_TOOL_META.getActivityDescription,
} satisfies ListedToolDef<InputSchema, Output>)
