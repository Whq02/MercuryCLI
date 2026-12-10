import type { ToolCall, ToolChecks } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import {
  captureProjectInstruction,
  describeCaptureResult,
  resolveCaptureTargetPath,
  type CaptureResult,
  planProjectInstruction,
} from '../../sessions/instructions/projectInstructionWriter.js'
import { RECORD_CONVENTION_TOOL_NAME } from './prompt.js'
import { type RecordConventionOutput, UNANSWERED_ASK, type CallInput } from './RecordConventionTool.js'
import { checkWritePermissionForTool, leaseDenialForWrite } from '../../permissions/rules/filesystem.js'

function toOutput(result: CaptureResult): RecordConventionOutput {
  return {
    action: result.action,
    path: 'path' in result ? result.path : undefined,
    detail: describeCaptureResult(result),
  }
}

function unansweredConventionNote(rule: string, path: string): string {
  return `Not recorded — this run has no one to answer the ask, so nothing was written. Mercury would have asked permission to write "${rule}" into ${path}. Tell the user the convention was not recorded; a run launched with --allowed-tools ${RECORD_CONVENTION_TOOL_NAME} records it without the ask.`
}

export const recordConventionCall: ToolCall<CallInput, RecordConventionOutput> = async input => {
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
}

export const recordConventionChecks = {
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
} satisfies ToolChecks
