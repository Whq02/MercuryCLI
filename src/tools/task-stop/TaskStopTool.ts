import { z } from 'zod/v4'
import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { DESCRIPTION as PROMPT, TASK_STOP_TOOL_NAME } from '../kit/names/taskStop.js'
import { TASK_STOP_TOOL_META } from '../kit/meta/taskStop.js'

const KILL_SHELL_ALIAS = 'KillShell'

const DESCRIPTION =
  'Stops a running background task by its id. A task that already finished is answered with how it ended, when, and where its output file is; nothing is stopped and that is not an error.'

const inputSchema = lazySchema(() =>
  z.strictObject({
    task_id: z.string().optional().describe('The id of the background task to stop'),
    shell_id: z
      .string()
      .optional()
      .describe('Deprecated: use task_id instead. The id of the background shell to stop.'),
  }),
)
export type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    message: z.string().describe('The human-readable stop outcome'),
    task_id: z.string().describe('The id of the stopped task'),
    task_type: z.string().describe("The stopped task's type"),
    command: z.string().optional().describe('The command the task was running'),
    settled: z.boolean().optional().describe('Whether the process settled within the kill grace'),
    exit_code: z
      .number()
      .optional()
      .describe(
        "The process exit code, when it settled — the platform's own detail (POSIX 137 for a stop, win32 the code cmd.exe reports under taskkill, 1)",
      ),
    interrupted: z
      .boolean()
      .optional()
      .describe(
        "The stop's provenance: true when the stop itself ended the process, on every platform; false when it had settled on its own first",
      ),
    processes_ended: z
      .number()
      .optional()
      .describe('How many processes the stop ended — the whole tree, not just the leader'),
    process_survivors: z.number().optional().describe('How many pids outlived the bounded reap, when any did'),
    already_finished: z
      .string()
      .optional()
      .describe(
        "Present when nothing was stopped because the task had already ended: how it ended (completed · failed · been stopped · timed out · been ended by policy; for a crewmate no longer in the registry, its transcript's end: completed · failed · stopped · cut off …)",
      ),
    finished_at: z.string().optional().describe('When the already-finished task ended (ISO 8601)'),
    output_path: z.string().optional().describe("Where the already-finished task's output file is"),
  }),
)
export type Output = z.infer<ReturnType<typeof outputSchema>>

export const TaskStopTool = listedTool({
  name: TASK_STOP_TOOL_NAME,
  aliases: [KILL_SHELL_ALIAS],
  userFacingName: TASK_STOP_TOOL_META.userFacingName,
  isReadOnly: TASK_STOP_TOOL_META.isReadOnly,
  searchHint: 'kill or stop a running background task',
  shouldDefer: true,
  isConcurrencySafe: () => false,
  maxResultSizeChars: 100_000,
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
    return PROMPT
  },
  validateInput: listedCheck(TASK_STOP_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: JSON.stringify(output),
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
