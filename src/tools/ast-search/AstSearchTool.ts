import { stat } from 'node:fs/promises'

import { z } from 'zod/v4'

import { listedTool } from '../kit/listedTool.js'
import { structurePolyglotEnabled } from '../engines/structure/contracts.js'
import { resolveGrammarEngineDir } from '../../platform/grammars/grammarFacility.js'
import {
  AST_BOUNDS,
  astLanguageNames,
  availableAstLanguages,
  GRAMMAR_PACK_REMEDY,
  resolveAstLanguage,
} from '../engines/structure/astPatterns.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { FILE_NOT_FOUND_CWD_NOTE, findSimilarFile, suggestPathUnderCwd } from '../../platform/files/file.js'
import { controlCharacterPathRefusal, expandPath } from '../../platform/files/path.js'
import { checkReadPermissionForTool } from '../../permissions/rules/filesystem.js'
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
  async checkPermissions(input, context): Promise<ReturnType<typeof checkReadPermissionForTool>> {
    return checkReadPermissionForTool(AstSearchTool, input, context.getAppState().toolPermissionContext)
  },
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
  async validateInput(input: Input) {
    const pathRefusal = controlCharacterPathRefusal(input.path)
    if (pathRefusal !== null) return { result: false as const, message: pathRefusal, errorCode: 1 }
    if (input.pattern.trim() === '') {
      return { result: false as const, message: 'pattern is empty — give a structural pattern such as "$FN($$$ARGS)".', errorCode: 1 }
    }
    if (input.lang !== undefined && input.lang.trim() !== '') {
      const resolved = resolveAstLanguage(input.lang)
      if (!resolved) {
        return {
          result: false as const,
          message: `Unknown language "${input.lang}". Supported languages: ${astLanguageNames().join(', ')}. Omit lang to detect the language per file from its extension.`,
          errorCode: 2,
        }
      }
      if (!availableAstLanguages().some(l => l.name === resolved.name)) {
        return {
          result: false as const,
          message: `lang "${input.lang}" routes to ${resolved.name}, but this build does not carry the ${resolved.name} grammar: ${GRAMMAR_PACK_REMEDY}. Languages this build carries: ${astLanguageNames().join(', ')}.`,
          errorCode: 2,
        }
      }
    }
    if (input.offset !== undefined && (!Number.isFinite(input.offset) || input.offset < 0)) {
      return { result: false as const, message: 'offset must be a non-negative number.', errorCode: 3 }
    }
    if (input.path !== undefined) {
      const expanded = expandPath(input.path)
      if (input.path.startsWith('\\\\') || input.path.startsWith('//')) {
        return { result: true as const }
      }
      try {
        await stat(expanded)
      } catch (err) {
        if (!isENOENT(err)) throw err
        let suggestion: string | undefined
        try {
          suggestion = await suggestPathUnderCwd(expanded)
        } catch {
          suggestion = undefined
        }
        if (suggestion === undefined) suggestion = findSimilarFile(expanded)
        return {
          result: false as const,
          message: `Path does not exist: ${input.path}. ${FILE_NOT_FOUND_CWD_NOTE} ${getCwd()}.${suggestion ? ` Did you mean ${suggestion}?` : ''}`,
          errorCode: 4,
        }
      }
    }
    return { result: true as const }
  },
  mapToolResultToToolResultBlockParam(data: Output, toolUseID: string) {
    return { tool_use_id: toolUseID, type: 'tool_result' as const, content: data.text }
  },
  extractSearchText(data: Output): string {
    return data.text
  },
})

