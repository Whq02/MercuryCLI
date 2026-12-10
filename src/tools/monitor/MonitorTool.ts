import { z } from 'zod/v4'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { stringInputField, type ToolPermissionContext } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { shellCommandHasPermission } from '../shell/bashPermissions.js'
import { MONITOR_TOOL_META } from '../kit/meta/monitor.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { MONITOR_TOOL_NAME } from '../kit/names/monitor.js'
import { BURST_WINDOW_MS, DELIVERY_INTERVAL_MS } from './watchMailbox.js'
import { WATCH_STARTED_LINE } from './watchReceipts.js'

export const DEFAULT_TIMEOUT_MS = 300_000
export const MIN_TIMEOUT_MS = 1_000
export const MAX_TIMEOUT_MS = 3_600_000

const DESCRIPTION = `Starts a background watch on a command and delivers each line of its stdout as a notification in the chat while you keep working. A notification is an event of the watch, not a reply from the user, even when it lands while you are waiting for their answer; lines within ${BURST_WINDOW_MS}ms fold into one notification, ongoing output is delivered at most once every ${DELIVERY_INTERVAL_MS / 1000} seconds with its line count and last line, and events that land while the session's usage window is closed are held and delivered together on your first turn after it reopens. The watch ends when the command exits, when its timeout passes with one expiry notice, or, with persistent, when it is stopped or the session ends.`

const COMMAND_DESCRIPTION =
  'The shell command; each stdout line is an event, and its exit ends the watch.'

const inputSchema = lazySchema(() =>
  z.strictObject({
    description: z
      .string()
      .describe('A few words naming what is watched, shown in each notification.'),
    timeout_ms: semanticNumber(
      z.number().min(0).optional().default(DEFAULT_TIMEOUT_MS),
    ).describe(
      `The watch is killed after this many milliseconds. Default ${DEFAULT_TIMEOUT_MS}, min ${MIN_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS}; a value outside the bounds is clamped to them and the result says so. Ignored when persistent is true.`,
    ),
    persistent: semanticBoolean(
      z.boolean().optional().default(false),
    ).describe(
      'true runs the watch for the life of the session, with no timeout, until it is stopped or the session ends.',
    ),
    command: z.string().describe(COMMAND_DESCRIPTION),
  }),
)
export type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    taskId: z.string().describe('ID of the background monitor task.'),
    timeoutMs: z
      .number()
      .describe('Timeout deadline in milliseconds (0 when persistent).'),
    persistent: z
      .boolean()
      .optional()
      .describe('No timeout — runs until TaskStop or session end.'),
    clamped: z
      .string()
      .optional()
      .describe('The clamp applied to timeout_ms, when one was.'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const MonitorTool = listedTool({
  name: MONITOR_TOOL_NAME,
  userFacingName: MONITOR_TOOL_META.userFacingName,
  isReadOnly: MONITOR_TOOL_META.isReadOnly,
  searchHint: 'watch a command, log or process and deliver each new line as a notification',
  shouldDefer: true,
  isConcurrencySafe: () => false,
  maxResultSizeChars: 10_000,
  straightQuoteInputs: ['command'],
  shellCommandOf(input: unknown) {
    return stringInputField(input, 'command')
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return DESCRIPTION
  },
  getActivityDescription: MONITOR_TOOL_META.getActivityDescription,
  async checkPermissions(input, context) {
    const permissionContext: ToolPermissionContext = context.getAppState().toolPermissionContext
    const result = await shellCommandHasPermission(
      MONITOR_TOOL_NAME,
      { command: input.command },
      permissionContext,
    )
    if (result.behavior !== 'allow') return result
    const approvedCommand =
      typeof result.updatedInput?.command === 'string'
        ? result.updatedInput.command
        : input.command
    return {
      ...result,
      updatedInput: {
        ...input,
        command: approvedCommand,
      },
    }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    const schedule = output.persistent
      ? 'persistent — runs until TaskStop or session end'
      : `timeout ${output.timeoutMs}ms${output.clamped ? `; ${output.clamped}` : ''}`
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: `${WATCH_STARTED_LINE}${output.taskId}, ${schedule}). You will receive batched events, at most once every 30 seconds during ongoing output. Keep working — do not poll or sleep. Events may arrive while you are waiting for the user — an event is not their reply.`,
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
