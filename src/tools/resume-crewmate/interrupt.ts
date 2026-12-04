import type { CanUseToolFn, ToolUseContext } from '../kit/tool.js'
import type { resumeCrewmateBackground } from '../crewmate/resumeCrewmate.js'
import type { EffortLevel } from '../../models/effort/effort.js'
import { stopCrewmateByOperator } from '../../crew/agents/operatorStop.js'
import { CREWMATE_CUT_BY_LEAD_POST, CREWMATE_INTERRUPT_BY_OPERATOR, isCrewmateTask, type CrewmateTaskState } from '../../engine/tasks/local-agent/crewmateTask.js'
import { flushSessionStorage } from '../../sessions/transcripts/sessionStorage.js'
import { errorMessage } from '../../platform/errors/errors.js'

type NextTurn = { prompt: string; boardEventIds?: string[]; invokingRequestId?: string; model?: string; effort?: EffortLevel }
type CrewmateCut =
  | { outcome: 'refused'; reason: string }
  | { outcome: 'resumed'; task: CrewmateTaskState | undefined; resumed: Awaited<ReturnType<typeof resumeCrewmateBackground>> }
  | { outcome: 'unresumed'; task: CrewmateTaskState | undefined; reason: string }

export async function interruptCrewmate(agentId: string, context: ToolUseContext, canUseTool: CanUseToolFn, next: NextTurn): Promise<CrewmateCut> {
  const stopped = await stopCrewmateByOperator(agentId, {
    getAppState: context.getAppState,
    setAppState: context.setAppStateForTasks ?? context.setAppState,
  }, { reason: next.boardEventIds === undefined ? CREWMATE_INTERRUPT_BY_OPERATOR : CREWMATE_CUT_BY_LEAD_POST })
  if (stopped.outcome === 'refused') return { outcome: 'refused', reason: stopped.reason }
  await flushSessionStorage()
  context.abortController.signal.throwIfAborted()
  const after = context.getAppState().tasks[agentId]
  const task = isCrewmateTask(after) ? after : undefined
  try {
    const resumed = await (await import('../crewmate/resumeCrewmate.js')).resumeCrewmateBackground({
      agentId, prompt: next.prompt, toolUseContext: context, canUseTool, invokingRequestId: next.invokingRequestId,
      model: next.model, effort: next.effort,
      ...(next.boardEventIds === undefined ? {} : { boardEventIds: next.boardEventIds, automatic: true, cut: true as const }),
    })
    return { outcome: 'resumed', task, resumed }
  } catch (error) {
    return { outcome: 'unresumed', task, reason: errorMessage(error) }
  }
}
