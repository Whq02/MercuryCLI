import { readFileSync } from 'node:fs'

import type { ToolCall, ToolChecks } from '../kit/tool.js'
import { anchorPatchEnabled } from '../engines/change-transaction/anchorPatch.js'
import { fileGeneration, holdShownRows } from '../engines/change-transaction/seenLines.js'
import { staleEditRecoveryEnabled } from '../engines/change-transaction/stalePatchRecovery.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import {
  AST_BOUNDS,
  isAstRefusal,
  patternErrorText,
  patternRefusedEverywhere,
  renderMatch,
  renderSearchTrailer,
  resolveAstScope,
  searchAstPattern,
  type AstMatch,
} from '../engines/structure/astPatterns.js'
import { getCwd } from '../../platform/files/cwd.js'
import { expandPath } from '../../platform/files/path.js'
import { checkReadPermissionForTool, getResolvedWorkingDirPaths, matchingRuleForInput, ruleMatcherFor } from '../../permissions/rules/filesystem.js'
import { mercurySecretPath } from '../../permissions/rules/protectedPaths.js'
import { plural } from '../../platform/text/strings.js'
import { AstSearchTool, type Input, type Output } from './AstSearchTool.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { FILE_NOT_FOUND_CWD_NOTE } from '../../platform/files/file.js'
import { GRAMMAR_PACK_REMEDY } from '../engines/structure/astPatterns.js'
import { astLanguageNames } from '../engines/structure/astPatterns.js'
import { availableAstLanguages } from '../engines/structure/astPatterns.js'
import { controlCharacterPathRefusal } from '../../platform/files/path.js'
import { findSimilarFile } from '../../platform/files/file.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { resolveAstLanguage } from '../engines/structure/astPatterns.js'
import { stat } from 'node:fs/promises'
import { suggestPathUnderCwd } from '../../platform/files/file.js'

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return AST_BOUNDS.defaultLimit
  return Math.min(Math.max(Math.floor(limit), 1), AST_BOUNDS.maxLimit)
}

function countText(matches: AstMatch[], capped: boolean): { rows: string[]; files: number } {
  const perFile = new Map<string, number>()
  for (const m of matches) perFile.set(m.rel, (perFile.get(m.rel) ?? 0) + 1)
  const rows = [...perFile.entries()].map(([rel, n]) => `${rel}: ${n}${capped ? '+' : ''}`)
  return { rows, files: perFile.size }
}

export const astSearchCall: ToolCall<Input, Output> = async (input, context) => {
  const mode = input.mode ?? 'matches'
  const permCtx = context.getAppState().toolPermissionContext
  let denyRules = ruleMatcherFor(permCtx, 'read', 'deny')
  if (denyRules !== null) denyRules = ruleMatcherFor(permCtx, 'read', 'deny', getResolvedWorkingDirPaths(getCwd()))
  const scope = resolveAstScope({
    ...(input.path !== undefined && { path: expandPath(input.path) }),
    ...(input.glob !== undefined && { glob: input.glob }),
    ...(input.lang !== undefined && { lang: input.lang }),
    cwd: getCwd(),
    trackLinks: denyRules !== null,
    readable: (abs, throughLink) => mercurySecretPath(abs) === null && (denyRules !== null
      ? denyRules(abs).length === 0 && (!throughLink || checkReadPermissionForTool(AstSearchTool, { path: abs }, permCtx).behavior !== 'deny')
      : matchingRuleForInput(abs, permCtx, 'read', 'deny') === null),
  })
  if (isAstRefusal(scope)) throw new Error(scope.refused)
  scope.display = input.path === undefined || input.path === '' ? '.' : input.path

  const limit = clampLimit(input.limit)
  const offset = input.offset === undefined ? 0 : Math.max(0, Math.floor(input.offset))
  const result = await searchAstPattern(scope, {
    pattern: input.pattern,
    signal: context.abortController.signal,
    matchCap: mode === 'count' ? AST_BOUNDS.matchCap : Math.min(AST_BOUNDS.matchCap, Math.max(offset + limit + 1, AST_BOUNDS.maxLimit * 2)),
  })
  if (isAstRefusal(result)) throw new Error(result.refused)
  if (patternRefusedEverywhere(scope, result)) throw new Error(patternErrorText(input.pattern, result))

  const trailer = renderSearchTrailer(scope, result)
  const base = {
    mode,
    pattern: input.pattern,
    scope: scope.display,
    matchCount: result.matches.length,
    fileCount: result.filesWithMatches,
    filesSearched: result.filesParsed,
    offset,
    capped: result.capped,
    parseFailures: result.parseFailures.length + (result.recovered?.length ?? 0),
  }

  if (scope.files.length === 0) {
    const text = [
      `Nothing searched: no files with a supported language ${scope.singleFile ? scope.display : `under ${scope.display}`}${scope.glob ? ` matching ${scope.glob}` : ''}${scope.lang ? ` in ${scope.lang.name}` : ''}.`,
      ...trailer.slice(1),
    ].join('\n')
    return { data: { ...base, text, shown: 0, truncated: false } satisfies Output }
  }

  if (result.matches.length === 0) {
    const text = [`No matches for ${JSON.stringify(input.pattern)}.`, ...trailer].join('\n')
    return { data: { ...base, text, shown: 0, truncated: false } satisfies Output }
  }

  if (mode === 'count') {
    const { rows, files } = countText(result.matches, result.capped)
    const total = result.matches.length
    const text = [
      ...rows,
      `${total}${result.capped ? '+' : ''} ${plural(total, 'match', 'matches')} across ${files} ${plural(files, 'file')}${result.capped ? ` (counting stopped at ${AST_BOUNDS.matchCap} — narrow the scope for an exact total)` : ''}.`,
      ...trailer,
    ].join('\n')
    return { data: { ...base, text, shown: rows.length, truncated: result.capped } satisfies Output }
  }

  const window = result.matches.slice(offset, offset + limit)
  const lines: string[] = []
  for (const m of window) lines.push(...renderMatch(m))
  const total = result.matches.length
  const remaining = Math.max(0, total - offset - window.length)
  const truncated = remaining > 0 || result.capped
  if (window.length === 0) {
    lines.push(`offset ${offset} is past the last match (${total}${result.capped ? '+' : ''} in total).`)
  } else if (truncated) {
    lines.push(
      `Showing ${offset + 1}-${offset + window.length} of ${total}${result.capped ? '+' : ''} ${plural(total, 'match', 'matches')} in ${result.filesWithMatches} ${plural(result.filesWithMatches, 'file')} — ${remaining}${result.capped ? '+' : ''} more; pass offset: ${offset + window.length} for the next page.`,
    )
  } else {
    lines.push(`${total} ${plural(total, 'match', 'matches')} in ${result.filesWithMatches} ${plural(result.filesWithMatches, 'file')}.`)
  }
  lines.push(...trailer)

  if (anchorPatchEnabled() || staleEditRecoveryEnabled()) {
    try {
      const owner = ownerFromToolUseContext(context)
      const files = new Map<string, { generation: string; lines: string[] } | null>()
      for (const m of window) {
        if (!files.has(m.abs)) {
          const generation = fileGeneration(m.abs)
          files.set(m.abs, generation === null ? null : { generation, lines: readFileSync(m.abs, 'utf8').split('\n') })
        }
        const file = files.get(m.abs)
        if (file == null) continue
        const rows = renderMatch(m)
        const shown: Array<{ row: number; line: number }> = []
        for (let i = 0; i < Math.min(m.endLine - m.startLine + 1, 4); i++) {
          if (anchorPatchEnabled() || rows[1 + i]?.trim() === file.lines[m.startLine - 1 + i]?.trim()) shown.push({ row: 1 + i, line: m.startLine + i })
        }
        if (shown.length > 0) holdShownRows(context, owner, { path: m.abs, generation: file.generation, rows, lines: shown })
      }
    } catch (error) {
      passedOver(error)
    }
  }

  return {
    data: { ...base, text: lines.join('\n'), shown: window.length, truncated } satisfies Output,
  }
}

export const astSearchChecks = {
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
  async checkPermissions(input, context): Promise<ReturnType<typeof checkReadPermissionForTool>> {
    return checkReadPermissionForTool(AstSearchTool, input, context.getAppState().toolPermissionContext)
  },
} satisfies ToolChecks<Input>
