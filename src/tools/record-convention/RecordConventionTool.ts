import { z } from 'zod/v4'
import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { getCwd } from '../../platform/files/cwd.js'
import { resolveCaptureTargetPath } from '../../sessions/instructions/projectInstructionWriter.js'
import {
  RECORD_CONVENTION_DESCRIPTION,
  RECORD_CONVENTION_TOOL_NAME,
  buildRecordConventionPrompt,
} from './prompt.js'
import { RECORD_CONVENTION_TOOL_META } from '../kit/meta/recordConvention.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    rule: z
      .string()
      .describe('Convention as one plain standing-order sentence'),
    replaces: z
      .string()
      .optional()
      .describe('Distinctive substring of the superseded rule line to swap in place'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    action: z.enum(['recorded', 'updated', 'already-recorded', 'replace-miss', 'invalid', 'not-recorded']),
    path: z.string().optional(),
    detail: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type RecordConventionOutput = z.infer<OutputSchema>

export const UNANSWERED_ASK = 'unansweredAsk'
export type CallInput = z.infer<InputSchema> & { [UNANSWERED_ASK]?: string }

export const RecordConventionTool = listedTool({
  name: RECORD_CONVENTION_TOOL_NAME,
  userFacingName: RECORD_CONVENTION_TOOL_META.userFacingName,
  isReadOnly: RECORD_CONVENTION_TOOL_META.isReadOnly,
  searchHint:
    'record a user-stated durable project convention into MERCURY.md or its pointed guide',
  maxResultSizeChars: 10_000,
  shouldDefer: true,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  capability: {
    intents: [
      'record a user-stated project convention',
      'update a standing rule in the instruction estate',
    ],
    units: ['text-mutation'],
    class: 'mutation',
    transaction: { kind: 'file', receipts: true },
    evidence: ['change'],
    cancellation: 'not-applicable',
    latency: 'fast',
  },
  async description() {
    return RECORD_CONVENTION_DESCRIPTION
  },
  async prompt() {
    return buildRecordConventionPrompt()
  },
  getPath() {
    return resolveCaptureTargetPath(getCwd())
  },
  getActivityDescription: RECORD_CONVENTION_TOOL_META.getActivityDescription,
  checkPermissions: listedCheck(RECORD_CONVENTION_TOOL_NAME, 'checkPermissions'),
  settleUnansweredAsk(input, ask) {
    return {
      behavior: 'allow' as const,
      updatedInput: { ...input, [UNANSWERED_ASK]: ask.message } as CallInput,
      decisionReason: { type: 'other' as const, reason: `no one can answer the ask to write ${resolveCaptureTargetPath(getCwd())}; the convention is not recorded and the result says so` },
    }
  },
  mapToolResultToToolResultBlockParam(output: RecordConventionOutput, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result', content: output.detail }
  },
} satisfies ListedToolDef<InputSchema, RecordConventionOutput>)
