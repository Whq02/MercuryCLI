import type { TaskState } from '../../engine/tasks/taskState.js'
import {
  isPanelCrewmateTask,
} from '../../engine/tasks/local-agent/crewmateTask.js'
import type { AppState } from './AppStateStore.js'

export function composerTargetTaskId(
  appState: Pick<AppState, 'viewingCrewmateTaskId' | 'mainChatTaskId'>,
): string | undefined {
  return appState.mainChatTaskId ?? appState.viewingCrewmateTaskId
}

type ViewedCrewmate = {
  kind: 'local_agent'
  taskId: string
  name: string
  color?: string
  statusLabel: string
  isWorking: boolean
  subtitle: string
  escAction: 'interrupt' | 'main'
  task: TaskState
}

function getViewedEscAction(_task: TaskState): 'interrupt' | 'main' {
  return 'main'
}

function projectViewedCrewmate(
  task: TaskState,
  agentNameRegistry: ReadonlyMap<string, string>,
): ViewedCrewmate | undefined {
  if (isPanelCrewmateTask(task)) {
    let registeredName: string | undefined
    for (const [name, taskId] of agentNameRegistry) {
      if (taskId === task.id) registeredName = name
    }
    return {
      kind: 'local_agent',
      taskId: task.id,
      name: registeredName ?? task.description,
      statusLabel: task.status,
      isWorking: task.status === 'running',
      subtitle: task.description,
      escAction: getViewedEscAction(task),
      task,
    }
  }
  return undefined
}

export function getViewedCrewmate(
  appState: Pick<AppState, 'viewingCrewmateTaskId' | 'tasks' | 'crewmateNameRegistry'>,
): ViewedCrewmate | undefined {
  const taskId = appState.viewingCrewmateTaskId
  if (!taskId) return undefined
  const task = appState.tasks[taskId]
  if (!task) return undefined
  return projectViewedCrewmate(task, appState.crewmateNameRegistry)
}
