import { stat } from 'node:fs/promises'
import { z } from 'zod/v4'
import type { Tool, ToolUseContext, ValidationResult } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { isRemotePath } from '../../platform/remote-file-target/target.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { GREP_TOOL_META } from '../kit/meta/grep.js'
import { splitGrepGlobField } from '../glob/globPattern.js'
import { FILE_NOT_FOUND_CWD_NOTE, findSimilarFile, suggestPathUnderCwd } from '../../platform/files/file.js'
import { controlCharacterPathRefusal, expandPath } from '../../platform/files/path.js'
import { envFileTargetsInGlob } from '../../permissions/rules/filesystem.js'
import { checkReadPermissionForTool } from '../../permissions/rules/filesystem.js'
import { windowsPathNeedsPermission } from '../../permissions/rules/windowsPath.js'
import { matchWildcardPattern } from '../../permissions/rules/shellRuleMatching.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { plural } from '../../platform/text/strings.js'
import { getDescription, GREP_TOOL_NAME, rankedModeEnabled } from './prompt.js'
import { rankedRefusal } from './rankedSearch.js'
import { isSearchableDocument } from '../kit/documentText.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const DEFAULT_HEAD_LIMIT = 250

export const DEFAULT_PER_FILE_MATCHES = 25

const inputSchema = z.strictObject({
  pattern: z
    .string()
    .describe('The ripgrep regular expression to search for; lookaround and backreferences fall back to PCRE2'),
  path: z
    .string()
    .optional()
    .describe('The file or directory to search; the current working directory when omitted.'),
  glob: z
    .string()
    .optional()
    .describe('Search only files matching this glob (rg --glob)'),
  output_mode: z
    .enum(['content', 'files_with_matches', 'count'])
    .optional()
    .describe(
      'What comes back: "files_with_matches" (the default) lists the paths that match, declarations and documents among them; "content" prints each matching line with its path — the mode for reading or counting call sites; "count" tallies matches per file.',
    ),
  '-B': semanticNumber(z.number().optional()).describe('Context lines printed before each hit (rg -B; "content" mode only).'),
  '-A': semanticNumber(z.number().optional()).describe('Context lines printed after each hit (rg -A; "content" mode only).'),
  '-C': semanticNumber(z.number().optional()).describe('Context lines printed both sides of each hit (rg -C; "content" mode only).'),
  context: semanticNumber(z.number().optional()).describe('Same as -C.'),
  '-n': semanticBoolean(z.boolean().optional()).describe('Prefix output with line numbers (rg -n; "content" mode only). On by default.'),
  '-i': semanticBoolean(z.boolean().optional()).describe('Match case-insensitively (rg -i)'),
  type: z.string().optional().describe('Search only one file type (rg --type): js, py, rust, go and the like.'),
  head_limit: semanticNumber(z.number().optional()).describe(
    `Cap the output at the first N lines/entries (default ${DEFAULT_HEAD_LIMIT}); applies in every output mode; 0 lifts the cap.`,
  ),
  offset: semanticNumber(z.number().optional()).describe(
    'Skip this many lines/entries before the head_limit window applies (paging). Default 0.',
  ),
  multiline: semanticBoolean(z.boolean().optional()).describe(
    'Let patterns span line boundaries, with . matching newlines (rg -U --multiline-dotall). Off by default.',
  ),
  literal: semanticBoolean(z.boolean().optional()).describe(
    'Match the pattern as exact text, not a regex (rg -F). Off by default.',
  ),
})

const rankedInputSchema = inputSchema.extend({
  output_mode: z
    .enum(['content', 'files_with_matches', 'count', 'ranked'])
    .optional()
    .describe(
      'What comes back: "files_with_matches" (the default) lists the paths that match, declarations and documents among them; "content" prints each matching line with its path — the mode for reading or counting call sites; "count" tallies matches per file; "ranked" reads pattern as plain words, not a regex, and returns the files and line ranges that hold them most densely — the mode for finding where a behaviour is implemented before its names are known.',
    ),
})

export type Input = z.infer<typeof rankedInputSchema>

export type Output = {
  mode?: 'content' | 'files_with_matches' | 'count'
  numFiles: number
  filenames: string[]
  ranked?: string
  content?: string
  numLines?: number
  numMatches?: number
  appliedLimit?: number
  appliedOffset?: number
  incomplete?: string
  engine?: string
  withheld?: string
  cappedFiles?: string[]
}

const outputSchema = z.object({
  mode: z.enum(['content', 'files_with_matches', 'count']).optional(),
  numFiles: z.number(),
  filenames: z.array(z.string()),
  content: z.string().optional(),
  numLines: z.number().optional(),
  numMatches: z.number().optional(),
  appliedLimit: z.number().optional(),
  appliedOffset: z.number().optional(),
  incomplete: z.string().optional(),
  engine: z.string().optional(),
  withheld: z.string().optional(),
  cappedFiles: z.array(z.string()).optional(),
})

const rankedOutputSchema = outputSchema.extend({ ranked: z.string().optional() })

function envFileTargetsInGlobField(glob: string | undefined): string[] {
  return glob ? splitGrepGlobField(glob).flatMap(envFileTargetsInGlob) : []
}

function effectiveLimit(headLimit: number | undefined): number | undefined {
  if (headLimit === 0) return undefined
  return headLimit ?? DEFAULT_HEAD_LIMIT
}

function pageWord(appliedOffset?: number): string {
  return appliedOffset !== undefined && appliedOffset > 0 ? 'This page' : 'First page'
}

function paginationNote(appliedLimit?: number, appliedOffset?: number): string {
  const parts: string[] = []
  if (appliedLimit !== undefined) parts.push(`first ${appliedLimit} results`)
  if (appliedOffset !== undefined && appliedOffset > 0) parts.push(`offset ${appliedOffset}`)
  if (parts.length === 0) return ''
  return ` (showing ${parts.join(', ')} — use offset to paginate)`
}

export function rankedDocumentRefusal(path: string): string {
  return `output_mode "ranked" ranks text files, and ${path} is a document: search its text with a pattern in another mode.`
}

function grepToolItself(): Tool {
  return GrepTool
}

export const readElsewhere = new WeakMap<object, string>()

type PageResult<T> = {
  items: T[]
  start: number
  appliedLimit?: number
  appliedOffset?: number
}

export function paginate<T>(items: readonly T[], headLimit: number | undefined, offset: number | undefined): PageResult<T> {
  const limit = effectiveLimit(headLimit)
  const rawOffset = offset !== undefined && offset > 0 ? offset : 0
  const start = Math.min(rawOffset, items.length)
  const appliedOffset = rawOffset > 0 ? rawOffset : undefined
  const rest = items.slice(start)
  if (limit !== undefined && rest.length > limit) {
    return {
      items: rest.slice(0, limit),
      start,
      appliedLimit: limit,
      ...(appliedOffset !== undefined ? { appliedOffset } : {}),
    }
  }
  return {
    items: rest,
    start,
    ...(appliedOffset !== undefined ? { appliedOffset } : {}),
  }
}

async function checkGrepPermissions(input: Input, context: ToolUseContext) {
  if (input.path && isRemotePath(input.path)) {
    const { remotePermission } = await import('../../platform/remote-files/bridge.js')
    return remotePermission(GREP_TOOL_NAME, input.path, null, input, context, 'read')
  }
  const permissionContext = context.getAppState().toolPermissionContext
  const base = input.path ? expandPath(input.path) : getCwd()
  if (input.glob) {
    const literalTarget = expandPath(input.glob, base)
    const literalDecision = checkReadPermissionForTool(
      { name: GREP_TOOL_NAME, getPath: () => literalTarget },
      input,
      permissionContext,
    )
    if (literalDecision.behavior === 'deny') return literalDecision
    const envTargets = envFileTargetsInGlobField(input.glob)
    let firstNonAllow: ReturnType<typeof checkReadPermissionForTool> | null = null
    for (const target of envTargets) {
      const resolved = expandPath(target, base)
      const decision = checkReadPermissionForTool(
        { name: GREP_TOOL_NAME, getPath: () => resolved },
        input,
        permissionContext,
      )
      if (decision.behavior === 'deny') return decision
      if (decision.behavior !== 'allow' && firstNonAllow === null) {
        firstNonAllow = decision
      }
    }
    if (firstNonAllow !== null) return firstNonAllow
  }
  return checkReadPermissionForTool(grepToolItself(), input, permissionContext)
}

async function validateGrepInput(input: Input, context: ToolUseContext): Promise<ValidationResult> {
  if (input.output_mode === 'ranked') {
    const targetPath = input.path ? (isRemotePath(input.path) ? input.path : expandPath(input.path)) : getCwd()
    const refusal = isSearchableDocument(targetPath)
      ? rankedDocumentRefusal(input.path ?? targetPath)
      : rankedRefusal(input.pattern)
    if (refusal !== null) {
      return { result: false, message: refusal, errorCode: 1 }
    }
  }
  if (input.path) {
    const control = controlCharacterPathRefusal(input.path)
    if (control !== null) {
      return { result: false, message: control, errorCode: 1 }
    }
    if (isRemotePath(input.path)) {
      const { remoteValidation } = await import('../../platform/remote-files/bridge.js')
      return remoteValidation(input.path, null, 'read', 'Searching', context)
    }
    if (windowsPathNeedsPermission(input.path)) {
      return { result: true }
    }
    const expanded = expandPath(input.path)
    try {
      await stat(expanded)
    } catch (error) {
      if (isENOENT(error)) {
        let suggestion: string | undefined
        try {
          suggestion = await suggestPathUnderCwd(input.path)
        } catch (suggestionError) {
          passedOver(suggestionError)
        }
        if (!suggestion) {
          suggestion = findSimilarFile(expanded)
        }
        const hint = suggestion ? ` Did you mean ${suggestion}?` : ''
        return {
          result: false,
          message: `Path does not exist: ${input.path}. ${FILE_NOT_FOUND_CWD_NOTE} ${getCwd()}.${hint}`,
          errorCode: 1,
        }
      }
      throw error
    }
  }
  return { result: true }
}

function mapGrepResultToBlock(output: Output, toolUseID: string) {
  const note = paginationNote(output.appliedLimit, output.appliedOffset)
  let text: string
  if (output.ranked !== undefined) {
    text = output.ranked
  } else if (output.mode === 'content') {
    const trimmed = note.trim()
    text = output.content ? (trimmed ? `${output.content}\n${trimmed}` : output.content) : 'No matches found'
    if (output.cappedFiles && output.cappedFiles.length > 0) {
      text += `\nMore than ${DEFAULT_PER_FILE_MATCHES} matches in ${output.cappedFiles.join(', ')}; pass path: ${JSON.stringify(output.cappedFiles[0])} to see that file, or head_limit: 0 for all matches.`
    }
  } else if (output.mode === 'count') {
    const body = output.content || 'No matches found'
    const matches = output.numMatches ?? 0
    const files = output.numFiles
    const summary = `${matches} ${plural(matches, 'match', 'matches')} across ${files} ${plural(files, 'file')}`
    const countLine =
      output.appliedLimit !== undefined
        ? `${pageWord(output.appliedOffset)}: ${summary}; more exist${note}`
        : `${summary}${note}`
    text = `${body}\n${countLine}`
  } else {
    if (output.numFiles === 0) {
      text = 'No files found'
    } else {
      const files = output.numFiles
      const header =
        output.appliedLimit !== undefined
          ? `${pageWord(output.appliedOffset)}: ${files} ${plural(files, 'file')}; more exist${note}`
          : `Found ${files} ${plural(files, 'file')}${note}`
      text = `${header}\n${output.filenames.join('\n')}`
    }
  }
  if (output.engine !== undefined) {
    text += `\n(${output.engine})`
  }
  if (output.withheld !== undefined) {
    text += `\n(${output.withheld})`
  }
  const remote = readElsewhere.get(output)
  if (remote !== undefined) {
    text += `\n(${remote})`
  }
  if (output.incomplete !== undefined) {
    text += `\n(INCOMPLETE SEARCH — ${output.incomplete})`
  }
  return {
    tool_use_id: toolUseID,
    type: 'tool_result' as const,
    content: text,
  }
}

export const GrepTool = listedTool({
  name: GREP_TOOL_NAME,
  strict: true,
  userFacingName: GREP_TOOL_META.userFacingName,
  isReadOnly: GREP_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  maxResultSizeChars: 20_000,
  straightQuoteInputs: ['pattern', 'path', 'glob'],
  get inputSchema() {
    return rankedModeEnabled() ? rankedInputSchema : inputSchema
  },
  get outputSchema() {
    return rankedModeEnabled() ? rankedOutputSchema : outputSchema
  },
  isSearchOrReadCommand: GREP_TOOL_META.isSearchOrReadCommand,
  getToolUseSummary: GREP_TOOL_META.getToolUseSummary,
  getActivityDescription: GREP_TOOL_META.getActivityDescription,
  getPath(input?: Partial<Input>) {
    return input?.path || getCwd()
  },
  preparePermissionMatcher(input: Input) {
    return (rulePattern: string) => matchWildcardPattern(rulePattern, input.pattern)
  },
  async description() {
    return getDescription()
  },
  async prompt(options?: { tools?: readonly Tool[] }) {
    return getDescription(options?.tools ? new Set(options.tools.map(tool => tool.name)) : null)
  },
  checkPermissions: checkGrepPermissions,
  validateInput: validateGrepInput,
  extractSearchText(output: Output) {
    if (output.mode === 'content') return output.content ?? ''
    return output.filenames.join('\n')
  },
  mapToolResultToToolResultBlockParam: mapGrepResultToBlock,
})
