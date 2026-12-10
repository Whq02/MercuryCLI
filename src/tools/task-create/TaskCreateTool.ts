import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { isTaskToolsEnabled } from '../../engine/task-framework/tasks.js'
import { TASK_CREATE_TOOL_META } from '../kit/meta/taskCreate.js'
import { TASK_CREATE_TOOL_NAME } from '../kit/names/taskCreate.js'
import { DESCRIPTION, getPrompt } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    subject: z.string().describe('A brief title for the task, in the imperative form'),
    description: z.string().describe('What needs to be done'),
    activeForm: z
      .string()
      .optional()
      .describe('Present-continuous phrase shown in the spinner while the task is in progress'),
    metadata: z.record(z.string(), z.unknown()).optional().describe('Free-form metadata for the task'),
  }),
)
const outputSchema = lazySchema(() =>
  z.object({
    task: z.object({
      id: z.string(),
      subject: z.string(),
    }),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>
export type Output = z.infer<ReturnType<typeof outputSchema>>

export const TaskCreateTool = listedTool({
  name: TASK_CREATE_TOOL_NAME,
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  searchHint: 'create a new task in the task list',
  isEnabled: () => isTaskToolsEnabled(),
  isReadOnly: TASK_CREATE_TOOL_META.isReadOnly,
  userFacingName: TASK_CREATE_TOOL_META.userFacingName,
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
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: `Task #${output.task.id} created successfully: ${output.task.subject}`,
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
