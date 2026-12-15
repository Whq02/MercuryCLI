import type { getSessionId } from '../../../boot/process-state/processState.js'
import { armWorkerParentWatch } from '../../../daemon/concourse-workers/workerParentWatch.js'
import { engageCommitGate } from '../../../permissions/guards/commitGate.js'
import { registerRunStopGuard } from '../../../permissions/guards/runStop.js'
import { registerStructuredOutputGuard, releaseStructuredOutputGuard } from '../../../permissions/guards/structuredOutput.js'
import { registerWardsGuard } from '../../../permissions/guards/wardsGuard.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../../tools/kit/names/structuredOutput.js'
import type { ConversationConfig } from '../turn.js'

export function armTurnGuards(config: ConversationConfig, sessionId: ReturnType<typeof getSessionId>): void {
  const hasSyntheticOutputTool = config.tools.some(tool => tool.name === STRUCTURED_OUTPUT_TOOL_NAME)
  if (config.jsonSchema && hasSyntheticOutputTool) registerStructuredOutputGuard(sessionId)
  else releaseStructuredOutputGuard(sessionId)
  registerWardsGuard(config.setAppState, sessionId)
  registerRunStopGuard(sessionId)
  engageCommitGate(sessionId)
  armWorkerParentWatch()
}
