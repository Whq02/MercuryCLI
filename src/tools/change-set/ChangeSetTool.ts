import { z } from 'zod/v4'
import { changeViewSearchText } from '../structure/StructureTool.js'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import type { InlineChangeViewData } from '../kit/inlineChangeViewData.js'
import { ANCHOR_PATCH_TEACHING, anchorPatchEnabled } from '../engines/change-transaction/anchorPatch.js'
import { CHANGESET_BOUNDS } from '../engines/change-transaction/changeSetContracts.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { CHANGESET_TOOL_META } from '../kit/meta/changeSet.js'
import { CHANGESET_TOOL_NAME } from '../kit/names/changeSet.js'

const OPS = ['preview', 'apply', 'status', 'discard'] as const

const baseShape = () => ({
  op: z.enum(OPS),
  changes: z
    .array(z.union([
      z.strictObject({
        op: z.literal('create'),
        file_path: z.string().min(1).describe('New text file; must not exist'),
        content: z.string(),
      }),
      z.strictObject({
        file_path: z.string().describe('Absolute file path'),
        expected_anchor: z
          .string()
          .optional()
          .describe('Bare fa:… or ra:… from this file\'s latest "(anchor: …)"; hunks need it, move and delete need fa:…, edits none'),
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
              new_string: z.string().describe('Replacement text; "" deletes old_string, including the following line break for nonblank whole lines'),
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
    ]))
    .optional()
    .describe('preview/apply: one entry per text file'),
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
  creations?: string[]
  parseErrors?: string[]
  repetitionStop?: boolean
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
    return 'Prepare, review, and apply one anchored text change across new and existing files'
  },
  async prompt() {
    return `Creates, edits, moves and deletes text files atomically. Use {op:"create",file_path,content} for a new file. In an existing file, exact-string edits need current read coverage of the lines they touch (a Read, a Grep match line or an edit result) and no anchor; hunks need its read anchor, moves and deletions its full-file anchor (fa:…). One approval covers the set; a drifted or invalid member refuses the whole set and nothing is written. preview builds a plan (cs-…) without writing; apply writes a plan or changes, verified by reread, naming any unsettled path; status and discard manage a plan. Up to ${CHANGESET_BOUNDS.maxFiles} files; plans live ${Math.round(CHANGESET_BOUNDS.planTtlMs / 60_000)} minutes.${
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
  validateInput: listedCheck(CHANGESET_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(CHANGESET_TOOL_NAME, 'checkPermissions'),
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

