import type { ToolCall, ToolPermissionContext } from '../kit/tool.js'
import {
  isFlowGateEnabled,
  setPermissionModeWithGuards,
} from '../../permissions/rules/permissionSetup.js'
import {
  permissionModeTitle,
  type PermissionMode,
} from '../../permissions/rules/permissionMode.js'
import type { Input, Output } from './ApolloReviewTool.js'

export const apolloReviewCall: ToolCall<Input, Output> = async (input, context) => {
  const blockers = input.blockers ?? []
  const specFiles = input.specFiles ?? []
  const base = {
    summary: input.summary,
    blockers,
    specFiles,
    ...(input.runNote ? { runNote: input.runNote } : {}),
  }

  if (blockers.length > 0) {
    return { data: { ...base, buildStarted: false } as Output }
  }

  if (input.decision === 'more-questions') {
    return {
      data: {
        ...base,
        buildStarted: false,
        interviewContinues: true,
        ...(input.refineNote ? { refineNote: input.refineNote } : {}),
      } as Output,
    }
  }

  const updateAppState = (
    updater: (ctx: ToolPermissionContext) => ToolPermissionContext,
  ): void => {
    context.setAppState(prev => ({
      ...prev,
      toolPermissionContext: updater(
        prev.toolPermissionContext as ToolPermissionContext,
      ) as typeof prev.toolPermissionContext,
    }))
  }
  const targets: PermissionMode[] =
    input.decision === 'build-ask-first'
      ? ['default']
      : isFlowGateEnabled()
        ? ['flow', 'implement']
        : ['implement']
  let settled: PermissionMode | null = null
  for (const target of targets) {
    const result = setPermissionModeWithGuards(
      target,
      context.getAppState().toolPermissionContext as ToolPermissionContext,
      updateAppState,
      'review-approval',
    )
    if (result.ok) {
      settled = result.mode
      break
    }
  }

  return {
    data: {
      ...base,
      buildStarted: true,
      ...(settled
        ? { buildMode: settled, buildModeTitle: permissionModeTitle(settled) }
        : {}),
    } as Output,
  }
}
