import { z } from 'zod/v4'

import { listedCheck, listedTool } from '../kit/listedTool.js'
import { structurePolyglotEnabled } from '../engines/structure/contracts.js'
import { resolveGrammarEngineDir } from '../../platform/grammars/grammarFacility.js'
import { AST_BOUNDS } from '../engines/structure/ast-patterns/languages.js'
import { getCwd } from '../../platform/files/cwd.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { AST_GLOB_FIELD, AST_PATH_FIELD, AST_PATTERN_FIELD, AST_SEARCH_TOOL_NAME, astLanguageField, getAstSearchDescription } from './prompt.js'
import { AST_SEARCH_TOOL_META } from '../kit/meta/astSearch.js'

const inputSchema = z.strictObject({
  pattern: z.string().describe(AST_PATTERN_FIELD),
  path: z.string().optional().describe(AST_PATH_FIELD),
  glob: z.string().optional().describe(AST_GLOB_FIELD),
  lang: z.string().optional().describe(astLanguageField()),
  mode: z
    .enum(['matches', 'count'])
    .optional()
    .describe('Default "matches" (each match + captures); "count" tallies per file'),
  limit: semanticNumber(z.number().optional()).describe(
    `Max matches (default ${AST_BOUNDS.defaultLimit}, max ${AST_BOUNDS.maxLimit}; rest counted)`,
  ),
  offset: semanticNumber(z.number().optional()).describe('Matches skipped before limit (default 0)'),
})

export type Input = z.infer<typeof inputSchema>

export type Output = {
  mode: 'matches' | 'count'
  pattern: string
  scope: string
  text: string
  matchCount: number
  fileCount: number
  filesSearched: number
  shown: number
  offset: number
  truncated: boolean
  capped: boolean
  parseFailures: number
}

const outputSchema = z.object({
  mode: z.enum(['matches', 'count']),
  pattern: z.string(),
  scope: z.string(),
  text: z.string(),
  matchCount: z.number(),
  fileCount: z.number(),
  filesSearched: z.number(),
  shown: z.number(),
  offset: z.number(),
  truncated: z.boolean(),
  capped: z.boolean(),
  parseFailures: z.number(),
})

export const AstSearchTool = listedTool({
  shouldDefer: true,
  name: AST_SEARCH_TOOL_NAME,
  strict: true,
  straightQuoteInputs: ['pattern', 'path', 'glob'],
  maxResultSizeChars: 30_000,
  searchHint: 'structural code search by syntax pattern with meta-variables across languages',
  capability: {
    intents: [
      'find code by its syntax shape',
      'find this code structure across languages',
      'search for calls with a given argument shape',
      'find a construct inside another construct',
      'count occurrences of a code pattern per file',
      'search python go rust or typescript structurally',
    ],
    units: ['source-reading', 'code-intelligence'],
    class: 'observation',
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
  isReadOnly: AST_SEARCH_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  checkPermissions: listedCheck(AST_SEARCH_TOOL_NAME, 'checkPermissions'),
  isSearchOrReadCommand: AST_SEARCH_TOOL_META.isSearchOrReadCommand,
  userFacingName: AST_SEARCH_TOOL_META.userFacingName,
  getToolUseSummary: AST_SEARCH_TOOL_META.getToolUseSummary,
  getActivityDescription: AST_SEARCH_TOOL_META.getActivityDescription,
  getPath(input: Partial<Input> | undefined): string {
    return input?.path || getCwd()
  },
  async description(): Promise<string> {
    return getAstSearchDescription()
  },
  async prompt(): Promise<string> {
    return getAstSearchDescription()
  },
  validateInput: listedCheck(AST_SEARCH_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(data: Output, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result' as const, content: data.text }
  },
  extractSearchText(data: Output): string {
    return data.text
  },
})

