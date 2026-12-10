import { z } from 'zod/v4'

import { listedCheck, listedTool } from '../kit/listedTool.js'
import type { InlineChangeViewData } from '../kit/inlineChangeViewData.js'
import { structurePolyglotEnabled } from '../engines/structure/contracts.js'
import { resolveGrammarEngineDir } from '../../platform/grammars/grammarFacility.js'
import { getCwd } from '../../platform/files/cwd.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { AST_GLOB_FIELD, AST_PATH_FIELD, AST_PATTERN_FIELD, astLanguageField } from '../ast-search/prompt.js'
import { AST_EDIT_TOOL_NAME, getAstEditDescription } from './prompt.js'
import { AST_EDIT_TOOL_META } from '../kit/meta/astEdit.js'

const ruleSchema = z.strictObject({
  pattern: z.string(),
  rewrite: z.string(),
})

const inputSchema = z.strictObject({
  pattern: z.string().optional().describe(AST_PATTERN_FIELD),
  rewrite: z
    .string()
    .optional()
    .describe('Replacement code in target language: $NAME and $$$NAME insert captured source ($_/$$$ cannot be inserted; every meta-variable must be captured); "" deletes the node (and its line when owned).'),
  rules: z
    .array(ruleSchema)
    .optional()
    .describe('Pattern/rewrite pairs applied in one pass over the original text, in place of pattern and rewrite.'),
  path: z.string().optional().describe(AST_PATH_FIELD),
  glob: z.string().optional().describe(AST_GLOB_FIELD),
  lang: z.string().optional().describe(astLanguageField()),
  apply: semanticBoolean(z.boolean().optional()).describe(
    'Default false dry-runs (returns diff + plan token); true writes using plan.',
  ),
  plan: z.string().optional().describe('The plan token (ae-…) the dry run returned; apply refuses when a file, the pattern, the rewrite, the rules or the scope differs from that dry run.'),
})

export type Input = z.infer<typeof inputSchema>

export type Output = {
  state: 'dry-run' | 'applied' | 'no-change' | 'no-matches'
  pattern: string
  rewrite: string
  scope: string
  text: string
  plan?: string
  matchCount: number
  fileCount: number
  changedPaths: string[]
  changeView?: InlineChangeViewData
}

const outputSchema = z.object({
  state: z.enum(['dry-run', 'applied', 'no-change', 'no-matches']),
  pattern: z.string(),
  rewrite: z.string(),
  scope: z.string(),
  text: z.string(),
  plan: z.string().optional(),
  matchCount: z.number(),
  fileCount: z.number(),
  changedPaths: z.array(z.string()),
  changeView: z.any().optional(),
})

export const AstEditTool = listedTool({
  shouldDefer: true,
  name: AST_EDIT_TOOL_NAME,
  strict: true,
  keepEmptyInputs: ['rewrite'],
  straightQuoteInputs: ['pattern', 'path', 'glob'],
  maxResultSizeChars: 60_000,
  searchHint: 'structural code rewrite by syntax pattern across files, dry-run diff then apply',
  capability: {
    intents: [
      'rewrite every match of a code pattern',
      'rewrite a matched pattern in many files',
      'rename a function or call shape across files',
      'structural refactor with a dry-run diff',
      'delete every occurrence of a code construct',
      'codemod by syntax pattern in python go rust or typescript',
    ],
    units: ['structural-mutation', 'text-mutation'],
    class: 'mutation',
    transaction: { kind: 'file', receipts: true },
    evidence: ['change'],
    resources: ['file', 'receipt'],
    preview: true,
    cancellation: 'cooperative',
    latency: 'fast',
    gate: 'MERCURY_STRUCTURE_POLYGLOT',
    conditions: ['the packaged tree-sitter grammar engine (dist/vendor/treesitter beside the bundle, or the workspace package)'],
  },
  inputSchema,
  outputSchema,
  isEnabled() {
    return structurePolyglotEnabled() && resolveGrammarEngineDir().state === 'ok'
  },
  isReadOnly: AST_EDIT_TOOL_META.isReadOnly,
  isConcurrencySafe(input: Input) {
    return input?.apply !== true
  },
  userFacingName: AST_EDIT_TOOL_META.userFacingName,
  getToolUseSummary: AST_EDIT_TOOL_META.getToolUseSummary,
  getActivityDescription: AST_EDIT_TOOL_META.getActivityDescription,
  getPath(input: Partial<Input> | undefined): string {
    return input?.path || getCwd()
  },
  async description(): Promise<string> {
    return getAstEditDescription()
  },
  async prompt(): Promise<string> {
    return getAstEditDescription()
  },
  validateInput: listedCheck(AST_EDIT_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(AST_EDIT_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam(data: Output, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result' as const, content: data.text }
  },
  extractSearchText(data: Output): string {
    return data.text
  },
})

