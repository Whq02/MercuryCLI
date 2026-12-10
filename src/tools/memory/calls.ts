import type { z } from 'zod/v4'
import type { ToolCall, ToolUseContext } from '../kit/tool.js'
import { getSessionId } from '../../boot/process-state/processState.js'
import {
  consolidatedIdOf,
  correctionPreflight,
  correctMemoryJudged,
  readMemoryRecord,
  recallQuery,
  retainItemsJudged,
  type RetainItemOutcome,
} from '../../sessions/mneme/memoryVerbs.js'
import { mnemeLibraryDir } from '../../sessions/mneme/mnemeGates.js'
import { CREWMATE_CORRECT_REFUSAL, correctAskRefusal, latestPinIntent, memoryAskRefusal } from '../../sessions/mneme/memoryPinIntent.js'
import { searchPointers } from '../../sessions/mneme/mnemePointers.js'
import { recallRankingWords } from '../../sessions/mneme/mnemeIndex.js'
import { MEMORY_EVIDENCE_CONTRACT, recordGrade } from '../../sessions/mneme/memoryEvidence.js'
import { confirmCitedFacts } from '../../sessions/mneme/mnemeFootnotes.js'
import { synthesisCitations } from '../../sessions/mneme/memoryCitations.js'
import { runDueMaintenance } from '../../sessions/mneme/mnemeMaintenance.js'
import { askedReplacements, askedRuleOf, askRuleCard, correctionChange, ruleCardText } from './ruleCard.js'
import { CORRECT_TOOL_NAME, RETAIN_TOOL_NAME } from '../kit/names/memory.js'
import {
  CorrectTool,
  RetainTool,
  type CorrectSchema,
  type CorrectToolOutput,
  type RecallOutput,
  type RecallSchema,
  type ReflectOutput,
  type ReflectSchema,
  type RetainOutput,
  type RetainSchema,
} from './MemoryTools.js'

function safeSession(): string {
  return String(getSessionId())
}

function abortOf(context: Partial<ToolUseContext>): { signal?: AbortSignal } {
  const signal = context.abortController?.signal
  return signal === undefined ? {} : { signal }
}

function pinnedItemStored(items: Array<{ pin?: boolean; replaces?: string }>, outcomes: RetainItemOutcome[]): boolean {
  return outcomes.some(outcome => {
    const item = items[outcome.index]
    return outcome.status === 'stored' && outcome.replaced === undefined && (item?.pin === true || (item?.replaces ?? '').trim() !== '')
  })
}

export const retainCall: ToolCall<z.infer<RetainSchema>, RetainOutput> = async (input, context, canUseTool, parentMessage) => {
  const unasked = memoryAskRefusal(context.messages ?? [], context.agentId ? String(context.agentId) : undefined)
  if (unasked !== null) {
    const outcomes: RetainItemOutcome[] = input.items.map((_, index) => ({ index, status: 'refused', reason: unasked }))
    return { data: { outcomes, stored: 0, refused: outcomes.length } }
  }
  const asked = askedReplacements(input.items, mnemeLibraryDir())
  const verdict =
    asked.length === 0
      ? null
      : await askRuleCard({
          tool: RetainTool,
          toolInput: input,
          card: ruleCardText(RETAIN_TOOL_NAME, asked.map(a => a.change)),
          rules: asked.map(a => a.change.rule),
          context,
          canUseTool,
          parentMessage,
        })
  const outcomes = await retainItemsJudged(
    input.items,
    {
      session: safeSession(),
      pinIntent: latestPinIntent(context.messages ?? [], context.agentId ? String(context.agentId) : undefined),
      ...(context.agentId ? { agent: String(context.agentId) } : {}),
      ...(verdict?.ok === true ? { authority: verdict.via } : {}),
    },
    abortOf(context),
  )
  if (verdict !== null && !verdict.ok) {
    for (const { index } of asked) {
      const outcome = outcomes[index]
      if (outcome?.status === 'refused') outcome.reason = verdict.message
    }
  }
  const stored = outcomes.filter(o => o.status === 'stored').length
  const refused = outcomes.filter(o => o.status === 'refused').length
  if (!pinnedItemStored(input.items, outcomes)) return { data: { outcomes, stored, refused } }
  const landed = await runDueMaintenance('retain')
  return { data: { outcomes, stored, refused, shelf: { landed: landed.consolidated === true, reason: landed.reason } } }
}

export const recallCall: ToolCall<z.infer<RecallSchema>, RecallOutput> = async input => {
  if (input.read) {
    return { data: { kind: 'record' as const, ...readMemoryRecord(input.read) } }
  }
  return {
    data: {
      kind: 'pointers' as const,
      ...searchPointers(input.query ?? '', input.limit !== undefined ? { limit: input.limit } : {}),
      ranking: recallRankingWords(),
    },
  }
}

export const reflectCall: ToolCall<z.infer<ReflectSchema>, ReflectOutput> = async (input, context) => {
  const recall = recallQuery(input.query, { limit: 12 })
  if (recall.hits.length === 0) {
    return { data: { mode: 'recall-only' as const, degradedReason: 'nothing recalled — nothing to synthesize', recall } }
  }
  let pendingIndex = 0
  const citable = new Set<string>()
  const sheetLines: string[] = []
  for (const hit of recall.hits) {
    if (hit.label === 'pending') {
      pendingIndex += 1
      citable.add(`pending ${pendingIndex}`)
      sheetLines.push(`[pending ${pendingIndex}] ${recordGrade(hit.id, hit.signature)} ${hit.preview} <${hit.signature}>`)
      continue
    }
    const seqMatch = /^seq:(\d+)$/.exec(hit.id)
    if (seqMatch) {
      citable.add(`seq ${seqMatch[1]}`)
      sheetLines.push(`[seq ${seqMatch[1]}] ${recordGrade(hit.id, hit.signature)} ${hit.preview} <${hit.signature}>`)
    }
  }
  if (sheetLines.length === 0) {
    return {
      data: {
        mode: 'recall-only' as const,
        degradedReason: 'no citable records recalled (only topic headings matched) — here is the raw recall',
        recall,
      },
    }
  }
  const sheet = sheetLines.join('\n')
  try {
    const { oneShotCompletion } = await import('../engines/eval-kernels/oneShotCompletion.js')
    const answer = await oneShotCompletion({
      model: context.options.engineModel,
      system:
        'You synthesize an answer STRICTLY from the memory records provided. Every claim-bearing sentence cites its record like [seq 12] or [pending 1]. If the records do not answer the question, say exactly that (still citing what you checked). Never invent a record id. ' + MEMORY_EVIDENCE_CONTRACT,
      prompt: `Question: ${input.query}${input.context ? `\nFraming: ${input.context}` : ''}\n\nMemory records:\n${sheet}`,
      signal: context.abortController.signal,
    })
    const cited = synthesisCitations(answer)
    const invented = cited.filter(id => !citable.has(id))
    if (cited.length === 0 || invented.length > 0) {
      return {
        data: {
          mode: 'recall-only' as const,
          degradedReason:
            cited.length === 0
              ? 'the synthesis cited nothing — refused (grounding is structural); here is the raw recall'
              : `the synthesis invented record id(s) ${invented.join(', ')} — refused; here is the raw recall`,
          recall,
        },
      }
    }
    confirmCitedFacts(answer)
    return { data: { mode: 'synthesis' as const, answer, citedIds: cited, recall } }
  } catch (error) {
    return {
      data: {
        mode: 'recall-only' as const,
        degradedReason: `no synthesis: ${error instanceof Error ? error.message : String(error)}`,
        recall,
      },
    }
  }
}

export const correctCall: ToolCall<z.infer<CorrectSchema>, CorrectToolOutput> = async (input, context, canUseTool, parentMessage) => {
  if (context.agentId) return { data: { ok: false as const, op: input.op, code: 'crewmate', message: CREWMATE_CORRECT_REFUSAL } }
  const dir = mnemeLibraryDir()
  const consolidated = consolidatedIdOf(input.id, dir)
  const id = consolidated ?? input.id
  const followed = consolidated === null ? {} : { followed: `${input.id} had consolidated as ${consolidated}; the correction followed it` }
  const correction = {
    op: input.op,
    id,
    ...(input.content !== undefined ? { content: input.content } : {}),
    ...(input.replacementId !== undefined ? { replacementId: input.replacementId } : {}),
    reason: input.reason,
    session: safeSession(),
  }
  const rule = askedRuleOf(id, dir)
  if (rule === null) {
    const unasked = correctAskRefusal(context.messages ?? [])
    if (unasked !== null) return { data: { ok: false as const, op: input.op, code: 'not-asked', message: unasked, ...followed } }
    return { data: { ...(await correctMemoryJudged(correction, abortOf(context))), ...followed } }
  }
  const early = correctionPreflight(correction, dir)
  if (early !== null) return { data: { ...early, ...followed } }
  const verdict = await askRuleCard({
    tool: CorrectTool,
    toolInput: { ...input, id },
    card: ruleCardText(CORRECT_TOOL_NAME, [{ rule, change: correctionChange({ ...input, id }, dir) }], input.reason),
    rules: [rule],
    context,
    canUseTool,
    parentMessage,
  })
  if (!verdict.ok) return { data: { ok: false as const, op: input.op, code: verdict.code, message: verdict.message, ...followed } }
  return { data: { ...(await correctMemoryJudged({ ...correction, authority: verdict.via }, abortOf(context))), ...followed } }
}
