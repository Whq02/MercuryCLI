import { z } from 'zod/v4'
import type { ValidationResult } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import type { CrewMessageInput, MessageOutput } from './crewAddress.js'
import { crewPayloadsField, writtenPayloads } from '../../crew/payloads/contracts.js'
import { RESUME_CREWMATE_TOOL_NAME } from '../kit/names/resumeCrewmate.js'
import { RESUME_CREWMATE_TOOL_META } from '../kit/meta/resumeCrewmate.js'
import { DESCRIPTION, getPrompt } from './prompt.js'
import { EFFORT_LEVELS, type EffortLevel } from '../../models/effort/effortLadder.js'

type ResumeCrewmateToolOutput = MessageOutput
export type Input = CrewMessageInput & { model?: string; effort?: EffortLevel; interrupt?: boolean }
async function validateCrewMessage(input: CrewMessageInput): Promise<ValidationResult> {
  if (input.to.trim() === '') return { result: false, message: 'Recipient ("to") must not be empty.', errorCode: 9 }
  if (input.message.trim() === '') return { result: false, message: 'The message must not be empty.', errorCode: 9 }
  const written = writtenPayloads(input.payloads)
  if (!written.ok) return { result: false, message: `${written.reason}. Nothing was sent.`, errorCode: 9 }
  return { result: true }
}

function mapMessageResult(output: MessageOutput, toolUseID: string) {
  return {
    tool_use_id: toolUseID,
    type: 'tool_result' as const,
    content: [{ type: 'text' as const, text: output.message }],
    ...(output.success ? {} : { is_error: true }),
  }
}

const inputSchema = lazySchema(() => z.object({
  to: z.string().describe('The crewmate to resume: the id its launch receipt names or the name its launch gave it, running or finished; a name two launches carried reaches the newest'),
  message: z.string().describe('Its next turn: what to do, written as you would brief it'),
  payloads: crewPayloadsField(),
  model: z.string().optional().describe('Model for the resumed turn of a finished crewmate; omitted, its recorded model stays. Read mercury://models for available ids.'),
  effort: z.enum(EFFORT_LEVELS).optional().describe('Effort for the resumed turn; omitted, its recorded effort stays. Max is admitted; an unsupported lower tier is refused, not clamped.'),
  interrupt: z.boolean().optional().describe('Interrupt a running turn and start this message as its next turn; omitted or false, deliver it at the next tool boundary.'),
}))
type InputSchema = ReturnType<typeof inputSchema>
const outputSchema = lazySchema(() => z.object({ success: z.boolean(), message: z.string() }))

export const ResumeCrewmateTool = listedTool({
  name: RESUME_CREWMATE_TOOL_NAME,
  userFacingName: RESUME_CREWMATE_TOOL_META.userFacingName,
  searchHint: 'give a crewmate of this session a new turn, resuming it from its transcript if it has finished',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  get inputSchema() { return inputSchema() },
  get outputSchema() { return outputSchema() },
  isReadOnly: RESUME_CREWMATE_TOOL_META.isReadOnly,
  async description() { return DESCRIPTION },
  async prompt() { return getPrompt() },
  async checkPermissions(input: Input) { return { behavior: 'allow' as const, updatedInput: input } },
  validateInput: validateCrewMessage,
  mapToolResultToToolResultBlockParam: mapMessageResult,
} satisfies ListedToolDef<InputSchema, ResumeCrewmateToolOutput>)
