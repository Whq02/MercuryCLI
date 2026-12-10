import type { ToolCall, ToolUseContext } from '../kit/tool.js'
import { createTask, getTaskListId } from '../../engine/task-framework/tasks.js'
import type { Input, Output } from './TaskCreateTool.js'

const pendingTask = ({ subject, description, activeForm, metadata }: Input) => ({
  subject, description, activeForm, status: 'pending' as const,
  owner: undefined, blocks: [] as string[], blockedBy: [] as string[], metadata,
})

const expandTasks = (state: ReturnType<ToolUseContext['getAppState']>) =>
  state.expandedView === 'tasks' ? state : { ...state, expandedView: 'tasks' as const }

export const taskCreateCall: ToolCall<Input, Output> = async (input, context) => {
  const list = getTaskListId()
  const id = await createTask(list, pendingTask(input))
  context.setAppState(expandTasks)
  return { data: { task: { id, subject: input.subject } } }
}
