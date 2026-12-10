import type { ToolCall } from '../kit/tool.js'
import { getTask, getTaskListId } from '../../engine/task-framework/tasks.js'
import type { Input, Output } from './TaskGetTool.js'

export const taskGetCall: ToolCall<Input, Output> = async ({ taskId }) => {
  const found = await getTask(getTaskListId(), taskId)
  let task: Output['task'] = null
  if (found) {
    const { id, subject, description, status, blocks, blockedBy } = found
    task = { id, subject, description, status, blocks, blockedBy }
  }
  return { data: { task } }
}
