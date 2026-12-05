import type { NormalizedAssistantMessage, RenderableMessage } from '../../engine/message-shapes/message.js'
import { thinkingTextWithheld } from './AssistantThinkingMessage.js'
import { collapsedGroupShowsNothing } from './collapseReadSearch.js'

export type ThinkingRunHides = {
  opened: boolean
  lastThinkingBlockId: string | null
  withheld: { hidden: ReadonlySet<string>; byRow: ReadonlyMap<string, unknown> }
}

export const NO_THINKING_HIDES: ThinkingRunHides = {
  opened: false,
  lastThinkingBlockId: null,
  withheld: { hidden: new Set(), byRow: new Map() },
}

type ThinkingRunRow = NormalizedAssistantMessage & { thinkingRun: readonly string[] }

export function thinkingRunOf(row: object): readonly string[] | null {
  const run = (row as { thinkingRun?: unknown }).thinkingRun
  return Array.isArray(run) ? run : null
}

function shownThoughtOf(row: RenderableMessage, hides: ThinkingRunHides): string | null {
  if (row.type !== 'assistant') return null
  const block = row.message.content[0]
  if (block?.type !== 'thinking' || block.thinking === '') return null
  if (hides.lastThinkingBlockId !== null && hides.lastThinkingBlockId !== `${row.uuid}:0`) return null
  return block.thinking
}

function drawsNothing(row: RenderableMessage, hides: ThinkingRunHides): boolean {
  if (row.type === 'collapsed_read_search') return !hides.opened && collapsedGroupShowsNothing(row)
  if (row.type !== 'assistant') return false
  const block = row.message.content[0]
  if (block?.type === 'redacted_thinking') return !hides.opened
  if (block?.type !== 'thinking') return false
  if (block.thinking !== '') return true
  if (!hides.opened) return true
  return hides.withheld.hidden.has(row.uuid) ? !hides.withheld.byRow.has(row.uuid) : !thinkingTextWithheld(block)
}

export function thinkingRunRows(rows: RenderableMessage[], hides: ThinkingRunHides): RenderableMessage[] {
  const out: RenderableMessage[] = []
  let lead: NormalizedAssistantMessage | null = null
  let texts: string[] = []
  let at = -1
  let joined = false
  const close = (): void => {
    if (lead !== null && texts.length > 1) {
      const run: ThinkingRunRow = { ...lead, thinkingRun: texts }
      out[at] = run
      joined = true
    }
    lead = null
    texts = []
  }
  for (const row of rows) {
    const thought = shownThoughtOf(row, hides)
    if (thought !== null) {
      if (lead === null) {
        lead = row as NormalizedAssistantMessage
        at = out.length
        out.push(row)
      }
      texts.push(thought)
      continue
    }
    if (!drawsNothing(row, hides)) close()
    out.push(row)
  }
  close()
  return joined ? out : rows
}
