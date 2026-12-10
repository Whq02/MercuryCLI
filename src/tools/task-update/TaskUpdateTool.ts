import { z } from 'zod'

import { listedTool } from '../kit/listedTool.js'
import { isTaskToolsEnabled, TASK_STATUSES } from '../../engine/task-framework/tasks.js'
import { TASK_UPDATE_TOOL_META } from '../kit/meta/taskUpdate.js'
import { TASK_UPDATE_TOOL_NAME } from '../kit/names/taskUpdate.js'
import { DESCRIPTION, getPrompt, getVerificationNudgeNote } from './prompt.js'

const inputSchema = z.strictObject({
  taskId: z.string().describe('The id of the task to update'),
  subject: z.string().optional().describe('New subject (imperative form)'),
  description: z.string().optional().describe('New description'),
  activeForm: z
    .string()
    .optional()
    .describe('Present-continuous phrase shown in the spinner while the task is in progress'),
  owner: z.string().optional().describe('The agent that owns this task'),
  status: z
    .enum([...TASK_STATUSES, 'deleted'])
    .optional()
    .describe('New status; "deleted" permanently removes the task'),
  addBlocks: z.array(z.string()).optional().describe('Task ids this task blocks'),
  addBlockedBy: z.array(z.string()).optional().describe('Task ids that block this task'),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Keys merge into the task metadata; a key set to null deletes that key'),
})

export type Input = z.infer<typeof inputSchema>

const outputSchema = z.object({
  success: z.boolean(),
  taskId: z.string(),
  updatedFields: z.array(z.string()),
  error: z.string().optional(),
  statusChange: z
    .object({
      from: z.string(),
      to: z.string(),
    })
    .optional(),
  verificationNudgeNeeded: z.boolean().optional(),
})

export type Output = z.infer<typeof outputSchema>

export const TaskUpdateTool = listedTool({
  name: TASK_UPDATE_TOOL_NAME,
  userFacingName: TASK_UPDATE_TOOL_META.userFacingName,
  searchHint: 'update a task',
  shouldDefer: true,
  isConcurrencySafe: () => false,
  isReadOnly: TASK_UPDATE_TOOL_META.isReadOnly,
  isEnabled: () => isTaskToolsEnabled(),
  maxResultSizeChars: 100_000,
  inputSchema,
  outputSchema,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return getPrompt()
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (!output.success) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: output.error ?? `Task ${output.taskId} not found`,
      }
    }
    let content = `Updated task ${output.taskId} (${output.updatedFields.join(', ')})`
    if (output.verificationNudgeNeeded) {
      content += `\n${getVerificationNudgeNote()}`
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content,
    }
  },
})
