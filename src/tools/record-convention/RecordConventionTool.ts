import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../kit/tool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { getCwd } from '../../platform/files/cwd.js'
import { checkWritePermissionForTool, leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import {
  captureProjectInstruction,
  describeCaptureResult,
  planProjectInstruction,
  resolveCaptureTargetPath,
  type CaptureResult,
} from '../../sessions/instructions/projectInstructionWriter.js'
import {
  RECORD_CONVENTION_DESCRIPTION,
  RECORD_CONVENTION_TOOL_NAME,
  buildRecordConventionPrompt,
} from './prompt.js'
import {
  renderRecordConventionResultMessage,
  renderRecordConventionToolUseMessage,
} from './rows.js'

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

function toOutput(result: CaptureResult): RecordConventionOutput {
  return {
    action: result.action,
    path: 'path' in result ? result.path : undefined,
    detail: describeCaptureResult(result),
  }
}

export const UNANSWERED_ASK = 'unansweredAsk'
type CallInput = z.infer<InputSchema> & { [UNANSWERED_ASK]?: string }

export function unansweredConventionNote(rule: string, path: string): string {
  return `Not recorded — this run has no one to answer the ask, so nothing was written. Mercury would have asked permission to write "${rule}" into ${path}. Tell the user the convention was not recorded; a run launched with --allowed-tools ${RECORD_CONVENTION_TOOL_NAME} records it without the ask.`
}

export const RecordConventionTool = buildTool({
  name: RECORD_CONVENTION_TOOL_NAME,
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
  getActivityDescription(input): string {
    return input?.rule ? 'Recording a project convention' : 'Recording'
  },
  async checkPermissions(input, context) {
    const plan = planProjectInstruction({ cwd: getCwd(), rule: input.rule, replaces: input.replaces })
    const leased = plan.write ? leaseDenialForWrite([plan.path]) : null
    if (leased !== null) return leased
    return checkWritePermissionForTool(
      {
        name: RECORD_CONVENTION_TOOL_NAME,
        getPath: () => resolveCaptureTargetPath(getCwd()),
      },
      input,
      context.getAppState().toolPermissionContext,
    )
  },
  settleUnansweredAsk(input, ask) {
    return {
      behavior: 'allow' as const,
      updatedInput: { ...input, [UNANSWERED_ASK]: ask.message } as CallInput,
      decisionReason: { type: 'other' as const, reason: `no one can answer the ask to write ${resolveCaptureTargetPath(getCwd())}; the convention is not recorded and the result says so` },
    }
  },
  async call(input) {
    const startedAt = Date.now()
    const cwd = getCwd()
    const intendedPath = resolveCaptureTargetPath(cwd)
    if (typeof (input as CallInput)[UNANSWERED_ASK] === 'string') {
      const detail = unansweredConventionNote(input.rule, intendedPath)
      return {
        data: { action: 'not-recorded' as const, detail },
        changeIntent: { targetPaths: [intendedPath] },
        effect: { outcome: 'no-change' as const, operation: 'file.convention', changedPaths: [], evidence: detail, startedAt, completedAt: Date.now() },
      }
    }
    const result = captureProjectInstruction({
      cwd,
      rule: input.rule,
      replaces: input.replaces,
    })
    const output = toOutput(result)
    const wrote = result.action === 'recorded' || result.action === 'updated'
    return {
      data: output,
      changeIntent: { targetPaths: [intendedPath] },
      effect: {
        outcome: wrote ? ('succeeded' as const) : ('no-change' as const),
        operation: 'file.convention',
        changedPaths: wrote && output.path !== undefined ? [output.path] : [],
        evidence: output.detail,
        startedAt,
        completedAt: Date.now(),
      },
    }
  },
  mapToolResultToToolResultBlockParam(output: RecordConventionOutput, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result', content: output.detail }
  },
  renderToolUseMessage: renderRecordConventionToolUseMessage,
  renderToolResultMessage: renderRecordConventionResultMessage,
} satisfies ToolDef<InputSchema, RecordConventionOutput>)
