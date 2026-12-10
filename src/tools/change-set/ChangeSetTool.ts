import { z } from 'zod/v4'
import { changeViewSearchText } from '../structure/StructureTool.js'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import type { InlineChangeViewData } from '../kit/inlineChangeViewData.js'
import {
  ANCHOR_PATCH_TEACHING,
  anchorPatchEnabled,
  parseAnchorPatch,
} from '../engines/change-transaction/anchorPatch.js'
import { CHANGESET_BOUNDS } from '../engines/change-transaction/changeSetContracts.js'
import { getChangeSetPlan } from '../engines/change-transaction/changeSetStore.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { controlCharacterPathRefusal, expandPath } from '../../platform/files/path.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { checkWritePermissionForTool, checkUncPathPermission } from '../../permissions/rules/filesystem.js'
import type { PermissionDecision } from '../../permissions/rules/permissionResult.js'
import { reasonForRule, refusalWithReason, ruleWords } from '../../permissions/rules/ruleReason.js'
import { CHANGESET_TOOL_META } from '../kit/meta/changeSet.js'
import { CHANGESET_TOOL_NAME } from '../kit/names/changeSet.js'

const OPS = ['preview', 'apply', 'status', 'discard'] as const

const baseShape = () => ({
  op: z.enum(OPS),
  changes: z
    .array(
      z.strictObject({
        file_path: z.string().describe('Absolute file path'),
        expected_anchor: z
          .string()
          .describe('Bare fa:… or ra:… from this file\'s latest "(anchor: …)"'),
        hunks: z
          .array(
            z.strictObject({
              lines: z
                .string()
                .describe('1-based line ("12") or inclusive range ("12-18")'),
              replace: z
                .string()
                .describe('Replacement text; "" deletes; inserted text with insert'),
              insert: z
                .enum(['before', 'after'])
                .optional()
                .describe('Insert beside the single line instead of replacing'),
            }),
          )
          .optional()
          .describe('Disjoint hunks on the anchored snapshot; pass hunks or edits (optional on move, omitted on delete)'),
        edits: z
          .array(
            z.strictObject({
              old_string: z.string().describe('Exact text to replace; unique unless replace_all'),
              new_string: z.string().describe('Replacement text; "" deletes'),
              replace_all: semanticBoolean(z.boolean().optional()).describe('Replace all occurrences'),
            }),
          )
          .optional()
          .describe('Disjoint exact-string edits instead of hunks'),
        op: z
          .enum(['edit', 'delete', 'move'])
          .optional()
          .describe('Default "edit"; "move" renames to new_path after any hunks/edits'),
        new_path: z
          .string()
          .optional()
          .describe('move: absolute destination path (must not exist)'),
      }),
    )
    .optional()
    .describe('preview/apply: one entry per existing text file'),
  plan_id: z
    .string()
    .optional()
    .describe('apply/status/discard: plan id (cs-…) from preview'),
})

const baseSchemaFactory = () => z.strictObject(baseShape())

const widestSchemaFactory = () =>
  z.strictObject({
    ...baseShape(),
    patch: z
      .string()
      .optional()
      .describe('preview/apply: anchored patch string instead of changes'),
  })

type WidestSchema = ReturnType<typeof widestSchemaFactory>
type SchemaType = z.ZodType<z.infer<WidestSchema>>

const inputSchema = lazySchema((): SchemaType => {
  if (!anchorPatchEnabled()) return baseSchemaFactory()
  return widestSchemaFactory()
})

export type Input = z.infer<SchemaType>
export type Output = {
  op: Input['op']
  result: string
  outcome: ToolEffectOutcome
  planId?: string
  changeView?: InlineChangeViewData
  repetitionStop?: boolean
}


export const pathShim = {
  name: CHANGESET_TOOL_NAME,
  getPath: (i: { file_path: string }) => i.file_path,
}

export const ChangeSetTool = listedTool({
  name: CHANGESET_TOOL_NAME,
  searchHint:
    'atomic multi-file edit: anchored hunks across several files, one reviewed change set, preview apply refactor',
  maxResultSizeChars: 60_000,
  strict: true,
  shouldDefer: true,
  loadInFullOnCloud: true,
  capability: {
    intents: [
      'apply one coordinated change across several files',
      'atomic multi-file edit with one review',
      'preview a multi-file change set before applying',
      'coordinated cross-file refactor with drift refusal',
    ],
    units: ['text-mutation'],
    class: 'mutation',
    transaction: { kind: 'file', receipts: true },
    evidence: ['change'],
    resources: ['file', 'receipt'],
    cancellation: 'cooperative',
    latency: 'fast',
    gate: 'MERCURY_CHANGESET',
    conditions: ['MERCURY_CHANGE_RECEIPTS and MERCURY_EDIT_HUNKS enabled'],
  },
  async description() {
    return 'Prepare, review, and apply one anchored text change across several existing files'
  },
  async prompt() {
    return `Applies edits, moves and deletions across existing text files atomically: every member is checked against its read anchor before writing and one approval covers the set; a drifted or invalid member refuses the whole set and nothing is written. preview builds a plan (cs-…) without writing; apply writes a plan or changes, verified by reread, naming any unsettled path; status and discard manage a plan. Up to ${CHANGESET_BOUNDS.maxFiles} files; plans live ${Math.round(CHANGESET_BOUNDS.planTtlMs / 60_000)} minutes.${
      anchorPatchEnabled() ? `\n\n${ANCHOR_PATCH_TEACHING}` : ''
    }`
  },
  userFacingName: CHANGESET_TOOL_META.userFacingName,
  getToolUseSummary: CHANGESET_TOOL_META.getToolUseSummary,
  getActivityDescription: CHANGESET_TOOL_META.getActivityDescription,
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: CHANGESET_TOOL_META.isReadOnly,
  async validateInput(input: Input) {
    for (const change of input.changes ?? []) {
      const pathRefusal = controlCharacterPathRefusal(change.file_path) ?? controlCharacterPathRefusal(change.new_path)
      if (pathRefusal !== null) return { result: false as const, message: pathRefusal, errorCode: 1 }
    }
    if (input.op === 'preview') {
      const hasChanges = input.changes != null && input.changes.length > 0
      const hasPatch = input.patch != null && input.patch.length > 0
      if (hasChanges === hasPatch) {
        return { result: false as const, behavior: 'ask' as const, message: 'preview takes one of changes (one member per file) or patch (the dialect string).', errorCode: 1 }
      }
      if (input.plan_id !== undefined) {
        return { result: false as const, behavior: 'ask' as const, message: 'preview takes changes/patch, not plan_id — plans are minted BY preview.', errorCode: 1 }
      }
    }
    if (input.op === 'apply') {
      const hasChanges = input.changes != null && input.changes.length > 0
      const hasPatch = typeof input.patch === 'string' && input.patch.length > 0
      const hasPlan = typeof input.plan_id === 'string' && input.plan_id.trim().length > 0
      const given = [hasChanges, hasPatch, hasPlan].filter(Boolean).length
      if (given !== 1) {
        const present = [hasChanges && 'changes', hasPatch && 'patch', hasPlan && 'plan_id'].filter(Boolean) as string[]
        const carried =
          present.length === 0
            ? 'this call provided none of them (empty values count as absent)'
            : `this call provided ${present.join(' and ')}`
        return {
          result: false as const,
          behavior: 'ask' as const,
          message: `apply takes one of changes (the fast path), patch (the dialect string), or plan_id (a previewed plan); got ${carried}.`,
          errorCode: 1,
        }
      }
    }
    if ((input.op === 'status' || input.op === 'discard') && input.patch !== undefined) {
      return { result: false as const, behavior: 'ask' as const, message: `${input.op} takes plan_id only.`, errorCode: 1 }
    }
    if ((input.op === 'status' || input.op === 'discard') && !input.plan_id) {
      return { result: false as const, behavior: 'ask' as const, message: `${input.op} requires plan_id.`, errorCode: 1 }
    }
    if ((input.op === 'status' || input.op === 'discard') && input.changes !== undefined) {
      return { result: false as const, behavior: 'ask' as const, message: `${input.op} takes plan_id only.`, errorCode: 1 }
    }
    return { result: true as const }
  },
  async checkPermissions(input: Input, context): Promise<PermissionDecision> {
    const remotePaths = input.changes?.flatMap(change => (change.new_path !== undefined ? [change.file_path, change.new_path] : [change.file_path])) ?? []
    if (input.patch) {
      const parsed = parseAnchorPatch(input.patch)
      if (parsed.ok) for (const section of parsed.sections) {
        remotePaths.push(section.path)
        for (const op of section.ops) if (op.kind === 'move-to') remotePaths.push(op.newPath)
      }
    }
    if (input.plan_id) {
      const plan = getChangeSetPlan(ownerFromToolUseContext(context), input.plan_id)
      remotePaths.push(...(plan?.changedPaths ?? []))
    }
    for (const path of remotePaths) {
      const remote = checkUncPathPermission(path, context.getAppState().toolPermissionContext, 'edit')
      if (remote && remote.behavior !== 'allow') return remote
    }
    if (input.op !== 'apply') {
      return { behavior: 'allow', updatedInput: input }
    }
    const permCtx = context.getAppState().toolPermissionContext
    let paths: string[]
    if (input.patch !== undefined) {
      const parsed = parseAnchorPatch(input.patch)
      if (!parsed.ok) {
        return { behavior: 'allow', updatedInput: input }
      }
      const set = new Set<string>()
      for (const section of parsed.sections) {
        set.add(expandPath(section.path))
        for (const op of section.ops) {
          if (op.kind === 'move-to') set.add(expandPath(op.newPath))
        }
      }
      paths = [...set]
    } else if (input.changes !== undefined) {
      paths = [...new Set(input.changes.flatMap(c => (c.new_path !== undefined ? [expandPath(c.file_path), expandPath(c.new_path)] : [expandPath(c.file_path)])))]
    } else {
      const owner = ownerFromToolUseContext(context)
      const plan = input.plan_id ? getChangeSetPlan(owner, input.plan_id) : undefined
      paths = plan?.changedPaths ?? []
    }
    if (paths.length === 0) {
      return { behavior: 'allow', updatedInput: input }
    }
    let needsAsk = false
    let safetyAsk: Extract<PermissionDecision, { behavior: 'ask' }> | undefined
    for (const p of new Set([...paths, ...remotePaths])) {
      const decision = checkWritePermissionForTool(pathShim, { file_path: p }, permCtx)
      if (decision.behavior === 'deny') {
        return {
          ...decision,
          message: decision.decisionReason.type === 'rule'
            ? refusalWithReason(`Editing ${p} is denied by ${ruleWords(decision.decisionReason.rule)} — a denied path refuses the whole change set (zero writes).`, reasonForRule(permCtx, decision.decisionReason.rule))
            : `${decision.message} A denied path refuses the whole change set (zero writes).`,
        }
      }
      if (decision.behavior !== 'allow') needsAsk = true
      if (decision.behavior === 'ask' && decision.decisionReason?.type === 'safetyCheck') safetyAsk ??= decision
    }
    if (needsAsk) {
      return {
        behavior: 'ask',
        ...(safetyAsk ? { decisionReason: safetyAsk.decisionReason } : {}),
        message: `Apply this change set (${paths.length} file${paths.length === 1 ? '' : 's'})? One decision covers every path; any denied path means zero writes.${safetyAsk ? ' ' + safetyAsk.message : ''}`,
      }
    }
    return { behavior: 'allow', updatedInput: input }
  },
  inputsEquivalent(a: Input, b: Input) {
    return (
      a.op === b.op &&
      a.plan_id === b.plan_id &&
      a.patch === b.patch &&
      JSON.stringify(a.changes ?? null) === JSON.stringify(b.changes ?? null)
    )
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
      ...(output.repetitionStop === true && { is_error: true }),
    }
  },
  extractSearchText({ result, changeView }) {
    return changeView ? `${result ?? ''}\n${changeViewSearchText(changeView)}` : (result ?? '')
  },
})

