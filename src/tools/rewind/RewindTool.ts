import { z } from 'zod/v4'
import { findActiveCheckpoint } from '../../engine/compaction/checkpointRewind.js'
import { buildTool, type ToolDef } from '../kit/tool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { contextOnlyTraits, refusal } from '../checkpoint/contextOnlyTool.js'
import { DESCRIPTION, REWIND_TOOL_NAME, REWIND_TOOL_PROMPT } from './prompt.js'
import { REWIND_TOOL_META } from '../kit/meta/rewind.js'
const inputSchema = lazySchema(() =>
  z.strictObject({
    report: z.string().describe('Non-empty handoff surviving the rewind: findings, decisions, exact paths, next steps.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    message: z.string().describe('Human-readable confirmation'),
    goal: z.string().describe('The checkpoint goal being returned to'),
    abandonedMessages: z.number().describe('How many messages the rewind will drop from context'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
type Output = z.infer<OutputSchema>

const emptyReport = (): Error => refusal('the report is empty — the report is the one artifact that survives the rewind; write the findings before rewinding.')

const noCheckpoint = (): Error => refusal('no active checkpoint — Checkpoint { goal } takes one before an exploration; a checkpoint already rewound cannot be rewound again.')

const accepted = (abandoned: number): string =>
  `Rewind accepted — applies at the end of this turn. The next model call sees the pre-exploration context ` +
  `(${abandoned} message(s) leave the model context; the operator's transcript keeps them; files/git untouched).`

export const RewindTool = buildTool({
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
  async call({ report }, context) {
    if (report.trim() === '') throw emptyReport()
    const messages = context.messages ?? []
    const active = findActiveCheckpoint(messages)
    if (active === null) throw noCheckpoint()
    const abandoned = Math.max(0, messages.length - (active.boundaryIndex + 1))
    const data: Output = { message: accepted(abandoned), goal: active.goal, abandonedMessages: abandoned }
    return { data }
  },
} satisfies ToolDef<InputSchema, Output>)
