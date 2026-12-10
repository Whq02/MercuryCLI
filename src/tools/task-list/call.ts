import type { ToolCall } from '../kit/tool.js'
import { getTaskListId, listTasks } from '../../engine/task-framework/tasks.js'
import type { Output, Row } from './TaskListTool.js'

type StoredTask = Awaited<ReturnType<typeof listTasks>>[number]

const visible = (task: StoredTask): boolean => !task.metadata?._internal

function rowOf(task: StoredTask, completed: ReadonlySet<string>): Row {
  const owned = task.owner === undefined ? {} : { owner: task.owner }
  return { id: task.id, subject: task.subject, status: task.status, ...owned, blockedBy: task.blockedBy.filter(id => !completed.has(id)) }
}

async function rowsOfCurrentList(): Promise<Output> {
  const shown = (await listTasks(getTaskListId())).filter(visible)
  const completed = new Set(shown.filter(task => task.status === 'completed').map(task => task.id))
  return { tasks: shown.map(task => rowOf(task, completed)) }
}

export const taskListCall: ToolCall<unknown, Output> = async () => ({ data: await rowsOfCurrentList() })
