import { z } from 'zod/v4'
import type { ToolUseContext, ValidationResult } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import {
  memoryVerbsEnabled,
  RECALL_RESULT_CAP_CHARS,
  type CorrectOutcome,
  type MemoryReadResult,
  type RecallResult,
  type RetainItemOutcome,
  type RuleAuthority,
} from '../../sessions/mneme/memoryVerbs.js'
import { memoryOffRefusal } from '../../sessions/mneme/memorySwitch.js'
import { memoryAskRefusal } from '../../sessions/mneme/memoryPinIntent.js'
import { gradeLines, recordGrade } from '../../sessions/mneme/memoryEvidence.js'
import { ruleCardAsk } from './ruleCard.js'
import { renderFootnotes } from '../../sessions/mneme/mnemeFootnotes.js'
import { POINTER_DEFAULT_LIMIT, POINTER_LIMIT, limitCutLine, renderPointerLine, type PointerResult } from '../../sessions/mneme/mnemePointers.js'
import {
  CORRECT_DESCRIPTION,
  CORRECT_PROMPT,
  CORRECT_TOOL_NAME,
  RECALL_DESCRIPTION,
  RECALL_PROMPT,
  RECALL_TOOL_NAME,
  REFLECT_DESCRIPTION,
  REFLECT_PROMPT,
  REFLECT_TOOL_NAME,
  RETAIN_DESCRIPTION,
  RETAIN_PROMPT,
  RETAIN_TOOL_NAME,
} from '../kit/names/memory.js'
import {
  CORRECT_TOOL_META,
  RECALL_TOOL_META,
  REFLECT_TOOL_META,
  RETAIN_TOOL_META,
} from '../kit/meta/memory.js'

function refusedWhileOff(): ValidationResult {
  const message = memoryOffRefusal()
  return message === null ? { result: true } : { result: false, message, errorCode: 1 }
}


const retainSchema = lazySchema(() =>
  z.strictObject({
    items: z
      .array(
        z.strictObject({
          content: z.string().describe('One durable fact; content and context together may contain at most 2000 characters.'),
          context: z.string().optional().describe('Provenance note.'),
          topic: z.string().optional().describe('Topic slug hint.'),
          pin: z.boolean().optional().describe("Pin the user's exact words as an always-loaded standing rule or preference, when they asked for that lasting rule."),
          replaces: z.string().optional().describe('Prior rule id (seq:<n>) the user explicitly replaced; keeps the old wording as history. For a user-requested rule, the user answers a yes/no card first (under sovereign, no card).'),
        }),
      )
      .min(1)
      .max(20),
  }),
)
export type RetainSchema = ReturnType<typeof retainSchema>
export interface RetainOutput {
  outcomes: RetainItemOutcome[]
  stored: number
  refused: number
  shelf?: { landed: boolean; reason: string }
}

function ruleAnswerWords(via: RuleAuthority | undefined, verb: string, history: boolean): string {
  if (via === 'card') return ` The user said yes on the card: the rule they asked Mercury to remember was ${verb} from the chat.`
  if (via === 'sovereign') return ` Under sovereign no card was asked: the rule the user asked Mercury to remember was ${verb} from the chat under sovereign${history ? ", and /memory's history says so" : ''}.`
  return ''
}

export const RetainTool = listedTool({
  name: RETAIN_TOOL_NAME,
  userFacingName: RETAIN_TOOL_META.userFacingName,
  searchHint: 'store requested facts and standing rules in project memory',
  searchKeywords: ['durable'],
  maxResultSizeChars: 20_000,
  shouldDefer: true,
  get inputSchema(): RetainSchema {
    return retainSchema()
  },
  isEnabled() {
    return memoryVerbsEnabled()
  },
  validateInput: refusedWhileOff,
  isConcurrencySafe() {
    return false
  },
  isReadOnly: RETAIN_TOOL_META.isReadOnly,
  async description() {
    return RETAIN_DESCRIPTION
  },
  async prompt() {
    return RETAIN_PROMPT
  },
  async checkPermissions(input: z.infer<RetainSchema>, context: ToolUseContext) {
    if (memoryAskRefusal(context.messages ?? [], context.agentId ? String(context.agentId) : undefined) !== null) return { behavior: 'allow' as const, updatedInput: input }
    return ruleCardAsk(context) ?? { behavior: 'allow' as const, updatedInput: input }
  },
  mapToolResultToToolResultBlockParam(output: RetainOutput, toolUseID) {
    const lines = output.outcomes.map(outcome =>
      outcome.status === 'refused'
        ? `- item ${outcome.index}: REFUSED — ${outcome.reason} (the fact was NOT stored)`
        : outcome.status === 'stored' && outcome.replaced !== undefined
          ? `- item ${outcome.index}: stored → ${outcome.id}, in place of seq ${outcome.replaced.seq}; the old wording is kept in history and the pin follows the new one.${ruleAnswerWords(outcome.replaced.via, 'replaced', true)}`
          : `- item ${outcome.index}: ${outcome.status} → ${outcome.id}`,
    )
    if (output.shelf) {
      lines.push(
        output.shelf.landed
          ? '- the pinned rule is on the shelf now and loads into every session from the next chat on'
          : `- the pinned rule lands on the shelf at the next maintenance pass (${output.shelf.reason})`,
      )
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `${output.stored} stored · ${output.refused} refused\n${lines.join('\n')}`,
      ...(output.refused > 0 && output.stored === 0 ? { is_error: true } : {}),
    }
  },
} satisfies ListedToolDef<RetainSchema, RetainOutput>)


const recallSchema = lazySchema(() =>
  z
    .strictObject({
      query: z.string().optional().describe('Search pages, archive, pending rows and lineage (phrases/regex match literally, else words). A pointer is an id, a title and footnotes: open one with read to see the record.'),
      read: z.string().optional().describe('Read record by id: seq:<n>, doc:<slug>, pending:<ts>, or ledger:<ordinal> (session + handoff).'),
      limit: z.number().int().min(1).max(POINTER_LIMIT).optional().describe(`Max pointers (default ${POINTER_DEFAULT_LIMIT}).`),
    })
    .refine(value => Boolean(value.query) !== Boolean(value.read), {
      message: 'pass exactly one of query or read',
    }),
)
export type RecallSchema = ReturnType<typeof recallSchema>
export type RecallOutput =
  | ({ kind: 'pointers'; ranking?: string } & PointerResult)
  | ({ kind: 'record' } & MemoryReadResult)

export const RecallTool = listedTool({
  name: RECALL_TOOL_NAME,
  userFacingName: RECALL_TOOL_META.userFacingName,
  searchHint: 'search project memory with stable ids and provenance',
  maxResultSizeChars: RECALL_RESULT_CAP_CHARS,
  shouldDefer: true,
  get inputSchema(): RecallSchema {
    return recallSchema()
  },
  isEnabled() {
    return memoryVerbsEnabled()
  },
  validateInput: refusedWhileOff,
  isConcurrencySafe() {
    return true
  },
  isReadOnly: RECALL_TOOL_META.isReadOnly,
  async description() {
    return RECALL_DESCRIPTION
  },
  async prompt() {
    return RECALL_PROMPT
  },
  mapToolResultToToolResultBlockParam(output: RecallOutput, toolUseID) {
    if (output.kind === 'record') {
      const footnotes = output.footnotes ? renderFootnotes(output.footnotes) : ''
      const content = output.found
        ? `${output.renderedContent ?? output.content ?? ''}${output.note ? `\n[${output.note}]` : ''}${footnotes ? `\n[footnotes: ${footnotes}]` : ''}`
        : `not found: ${output.id}${output.note ? ` — ${output.note}` : ''}`
      return { tool_use_id: toolUseID, type: 'tool_result', content, ...(output.found ? {} : { is_error: true }) }
    }
    if (output.pointers.length === 0) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content:
          'No memory matched. [elidable: this result carries no information — safe to drop from context]' +
          (output.catalog.length > 0
            ? `\nNearby topics: ${output.catalog.map(row => row.slug).join(', ')}`
            : ''),
      }
    }
    const catalog =
      output.catalog.length > 0
        ? `\nTopics: ${output.catalog.map(row => `${row.slug} (${row.summary.slice(0, 60)})`).join(' · ')}`
        : ''
    const cut = limitCutLine(output)
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `${output.pointers.length} pointer(s) — a pointer carries no content: open one with read:"<id>" before you rely on it\n${output.ranking ? `ranked by ${output.ranking}\n` : ''}${cut === null ? '' : `${cut}\n`}${output.pointers.map(renderPointerLine).join('\n')}${catalog}`,
    }
  },
} satisfies ListedToolDef<RecallSchema, RecallOutput>)


const reflectSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().describe('The question to answer over memory.'),
    context: z.string().optional().describe('Extra framing for the synthesis.'),
  }),
)
export type ReflectSchema = ReturnType<typeof reflectSchema>
export interface ReflectOutput {
  mode: 'synthesis' | 'recall-only'
  answer?: string
  citedIds?: string[]
  degradedReason?: string
  recall: RecallResult
}

export const ReflectTool = listedTool({
  name: REFLECT_TOOL_NAME,
  userFacingName: REFLECT_TOOL_META.userFacingName,
  searchHint: 'synthesize an answer over recalled memory with citations',
  maxResultSizeChars: 40_000,
  shouldDefer: true,
  get inputSchema(): ReflectSchema {
    return reflectSchema()
  },
  isEnabled() {
    return memoryVerbsEnabled()
  },
  validateInput: refusedWhileOff,
  isConcurrencySafe() {
    return true
  },
  isReadOnly: REFLECT_TOOL_META.isReadOnly,
  async description() {
    return REFLECT_DESCRIPTION
  },
  async prompt() {
    return REFLECT_PROMPT
  },
  mapToolResultToToolResultBlockParam(output: ReflectOutput, toolUseID) {
    if (output.mode === 'synthesis') {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: `${gradeLines(output.answer ?? '', '[memory synthesis · unverified]')}\n\n[cited: ${output.citedIds?.join(', ')}]`,
      }
    }
    const hits = output.recall.hits
      .map(hit => `- [${hit.id}] ${recordGrade(hit.id, hit.signature)} (${hit.label}) ${hit.preview}`)
      .join('\n')
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `[no synthesis — ${output.degradedReason}]\n${hits.length > 0 ? hits : '(nothing recalled; elidable)'}`,
    }
  },
} satisfies ListedToolDef<ReflectSchema, ReflectOutput>)


const correctSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(['supersede', 'amend', 'retract']).describe('supersede = new truth; amend = fix wording (needs full record read this session); retract = mark wrong.'),
    id: z.string().describe('Record id: seq:<n> (consolidated) or pending:<ts> (draft).'),
    content: z.string().optional().describe('New/corrected text (supersede, amend).'),
    replacementId: z.string().optional().describe('supersede: existing seq:<n> instead of content.'),
    reason: z.string().describe('Reason for correction.'),
  }),
)
export type CorrectSchema = ReturnType<typeof correctSchema>
export type CorrectToolOutput = CorrectOutcome

export const CorrectTool = listedTool({
  name: CORRECT_TOOL_NAME,
  userFacingName: CORRECT_TOOL_META.userFacingName,
  searchHint: 'supersede, amend or retract one project memory record by id',
  searchKeywords: ['correct', 'supersede', 'amend', 'retract', 'memory'],
  maxResultSizeChars: 20_000,
  shouldDefer: true,
  get inputSchema(): CorrectSchema {
    return correctSchema()
  },
  isEnabled() {
    return memoryVerbsEnabled()
  },
  validateInput: refusedWhileOff,
  isConcurrencySafe() {
    return false
  },
  isReadOnly: CORRECT_TOOL_META.isReadOnly,
  async description() {
    return CORRECT_DESCRIPTION
  },
  async prompt() {
    return CORRECT_PROMPT
  },
  async checkPermissions(input: z.infer<CorrectSchema>, context: ToolUseContext) {
    return ruleCardAsk(context) ?? { behavior: 'allow' as const, updatedInput: input }
  },
  mapToolResultToToolResultBlockParam(output: CorrectToolOutput, toolUseID) {
    const verb = output.op === 'retract' ? 'unpinned and struck' : 'corrected'
    const followed = output.followed === undefined ? '' : ` (${output.followed})`
    if (!output.ok && output.code === 'user-kept-rule') {
      return { tool_use_id: toolUseID, type: 'tool_result', content: `${output.message}${followed}` }
    }
    if (!output.ok && (output.code === 'not-asked' || output.code === 'crewmate')) {
      return { tool_use_id: toolUseID, type: 'tool_result', content: output.message, is_error: true }
    }
    if (output.ok && 'draft' in output) {
      const tail =
        output.newId !== null
          ? `the draft was replaced by ${output.newId}, which keeps the old draft's words as its history (read it with Recall read:"${output.newId}") until consolidation files the fact`
          : output.replacedBy !== undefined
            ? `the draft was struck and seq ${output.replacedBy} carries the truth; a draft that is struck is gone, it leaves no history and its bytes are gone from the buffer`
            : 'the draft was struck; a draft that is struck is gone, it leaves no history and its bytes are gone from the buffer'
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: `${output.op} landed on the pending row ${output.targetId}: ${tail}.${ruleAnswerWords(output.via, verb, false)}`,
      }
    }
    if (output.ok) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: `${output.op} landed: seq ${output.targetSeq} → ${output.newSeq} in topic-${output.slug}. The old record is retained under history.${ruleAnswerWords(output.via, verb, true)}${followed}`,
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `${output.op} refused (${output.code}): ${output.message}${followed}`,
      is_error: true,
    }
  },
} satisfies ListedToolDef<CorrectSchema, CorrectToolOutput>)
