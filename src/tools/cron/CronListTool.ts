import { z } from 'zod/v4'

import type { Tool } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import {
  buildCronListPrompt,
  CRON_CREATE_TOOL_NAME,
  CRON_LIST_DESCRIPTION,
  CRON_LIST_TOOL_NAME,
  cronToolsMountable,
} from './prompt.js'
import { CRON_LIST_TOOL_META } from '../kit/meta/cron.js'

const inputSchema = lazySchema(() => z.strictObject({}))
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    schedules: z.array(
      z.object({
        id: z.string(),
        when: z.string(),
        kind: z.enum(['fire', 'birth']),
        nextFireMs: z.number().nullable(),
        paused: z.boolean().optional(),
        title: z.string().optional(),
      }),
    ),
    rosterKnown: z.boolean(),
    pushedAtMs: z.number().optional(),
    pastDueHidden: z.number().optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type ListOutput = z.infer<OutputSchema>

function rosterPushedWords(pushedAtMs: number | undefined): string {
  return pushedAtMs === undefined ? '' : ` Roster as the daemon pushed it at ${new Date(pushedAtMs).toISOString()}.`
}

export const CronListTool: Tool<InputSchema, ListOutput> = listedTool({
  name: CRON_LIST_TOOL_NAME,
  userFacingName: CRON_LIST_TOOL_META.userFacingName,
  searchHint: 'list the active schedules',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  isEnabled: () => cronToolsMountable(),
  isReadOnly: CRON_LIST_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return CRON_LIST_DESCRIPTION
  },
  async prompt() {
    return buildCronListPrompt()
  },
  mapToolResultToToolResultBlockParam(output: ListOutput, toolUseID: string) {
    if (!output.rosterKnown) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: `No roster yet — the daemon pushes this session's schedules at the facts beat (a ${CRON_CREATE_TOOL_NAME} submission appears here once applied; a run without a session record holds none).`,
      }
    }
    const pushed = rosterPushedWords(output.pushedAtMs)
    const hiddenCount = output.pastDueHidden ?? 0
    const hidden =
      hiddenCount > 0
        ? ` ${hiddenCount} fire row${hiddenCount === 1 ? '' : 's'} whose fire time has passed ${hiddenCount === 1 ? 'is' : 'are'} not shown.`
        : ''
    if (output.schedules.length === 0) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: `No schedules on this session.${pushed}${hidden}`,
      }
    }
    const lines = output.schedules.map(row => {
      const title = row.title !== undefined ? ` · ${row.title}` : ''
      const next =
        row.nextFireMs === null
          ? row.paused
            ? 'paused'
            : 'no future fire'
          : `${row.nextFireMs <= Date.now() ? 'due' : 'next'} ${new Date(row.nextFireMs).toISOString()}`
      return `${row.id}${title}: ${row.when} (${row.kind}) — ${next}`
    })
    const footer = pushed !== '' || hidden !== '' ? `\n${pushed.trimStart()}${hidden}` : ''
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: `${lines.join('\n')}${footer}`,
    }
  },
} satisfies ListedToolDef<InputSchema, ListOutput>)
