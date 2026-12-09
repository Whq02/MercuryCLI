import type { CrewmateTaskState } from './local-agent/crewmateTask.js'
import { isCrewmateTask } from './local-agent/crewmateTask.js'

const MAIN_SESSION_AGENT_TYPE = 'main-session'

type LocalMainSessionTaskState = CrewmateTaskState & {
  agentType: typeof MAIN_SESSION_AGENT_TYPE
}

export function isMainSessionTask(task: unknown): task is LocalMainSessionTaskState {
  return isCrewmateTask(task) && task.agentType === MAIN_SESSION_AGENT_TYPE
}
