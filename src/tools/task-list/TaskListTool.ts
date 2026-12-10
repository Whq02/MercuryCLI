import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { isTaskToolsEnabled, TASK_STATUSES } from '../../engine/task-framework/tasks.js'
import { TASK_LIST_TOOL_META } from '../kit/meta/taskList.js'
import { TASK_LIST_TOOL_NAME } from '../kit/names/taskList.js'
import { DESCRIPTION, getPrompt } from './prompt.js'

const inputSchema = lazySchema(() => z.strictObject({}))
const taskRow = lazySchema(() => z.object({ id: z.string(), subject: z.string(), status: z.enum(TASK_STATUSES), owner: z.string().optional(), blockedBy: z.string().array() }))
const outputSchema = lazySchema(() => z.object({ tasks: taskRow().array() }))
type InputSchema = ReturnType<typeof inputSchema>
export type Output = z.infer<ReturnType<typeof outputSchema>>

export type Row = Output['tasks'][number]

const NO_TASKS = 'No tasks found'

const hashed = (ids: string[]): string => ids.map(id => `#${id}`).join(', ')

function lineOf(task: Row): string {
  const parts = [`#${task.id} [${task.status}] ${task.subject}`]
  if (task.owner) parts.push(` (${task.owner})`)
  if (task.blockedBy.length > 0) parts.push(` [blocked by ${hashed(task.blockedBy)}]`)
  return parts.join('')
}

export const TaskListTool = listedTool({
  name: TASK_LIST_TOOL_NAME,
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  searchHint: 'list all tasks in the task list',
  isEnabled: () => isTaskToolsEnabled(),
  isReadOnly: TASK_LIST_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  userFacingName: TASK_LIST_TOOL_META.userFacingName,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return getPrompt()
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: output.tasks.length === 0 ? NO_TASKS : output.tasks.map(lineOf).join('\n'),
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
