import { realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import picomatch from 'picomatch'
import type { CanUseToolFn, ToolChecks, ToolPermissionContext, ToolUseContext, ValidationResult } from '../kit/tool.js'
import type { PermissionResult } from '../../permissions/rules/permissions.js'
import type { AssistantMessage } from '../../engine/message-shapes/message.js'
import { isRemotePath } from '../../platform/remote-file-target/target.js'
import { anchorPatchEnabled } from '../engines/change-transaction/anchorPatch.js'
import { staleEditRecoveryEnabled } from '../engines/change-transaction/stalePatchRecovery.js'
import { fileGeneration, holdShownRows } from '../engines/change-transaction/seenLines.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { discoveryPoolWidth, mapWithConcurrency } from '../../platform/async/concurrency.js'
import {
  LEFT_DOUBLE_CURLY_QUOTE,
  LEFT_SINGLE_CURLY_QUOTE,
  RIGHT_DOUBLE_CURLY_QUOTE,
  RIGHT_SINGLE_CURLY_QUOTE,
} from '../../platform/text/curlyQuotes.js'
import { getCwd } from '../../platform/files/cwd.js'
import { formatFileSize } from '../../platform/text/format.js'
import { globSearchDepth, resolveSearchGlob, splitGrepGlobField } from '../glob/globPattern.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { FILE_NOT_FOUND_CWD_NOTE, findSimilarFile, suggestPathUnderCwd } from '../../platform/files/file.js'
import { controlCharacterPathRefusal, expandPath, toRelativePath } from '../../platform/files/path.js'
import {
  checkReadPermissionForTool,
  envFileReadAsk,
  envFileTargetsInGlob,
  getFileReadIgnorePatterns,
  isProjectEnvFileName,
  normalizePatternsToPath,
  readDenialFilter,
} from '../../permissions/rules/filesystem.js'
import { modeBypassesPermissions } from '../../permissions/rules/permissionMode.js'
import { windowsPathNeedsPermission } from '../../permissions/rules/windowsPath.js'
import { ripGrepAnswer, RipgrepTimeoutError, RipgrepUsageError, type RipgrepAnswer } from '../../platform/shell/ripgrep.js'
import { plural } from '../../platform/text/strings.js'
import { GREP_TOOL_NAME } from './prompt.js'
import { discoveryArgs, documentTypeArgs, MAX_DOCUMENTS, searchDocuments } from './documentSearch.js'
import { rankedRefusal, rankedScope, rankedSearch, renderRanked, type RankedPass } from './rankedSearch.js'
import { isSearchableDocument, SEARCHABLE_DOCUMENT_EXTENSIONS } from '../kit/documentText.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { DEFAULT_PER_FILE_MATCHES, type Input, type Output, readElsewhere, paginate, GrepTool } from './GrepTool.js'

export function rankedDocumentRefusal(path: string): string {
  return `output_mode "ranked" ranks text files, and ${path} is a document: search its text with a pattern in another mode.`
}

function envFileTargetsInGlobField(glob: string | undefined): string[] {
  return glob ? splitGrepGlobField(glob).flatMap(envFileTargetsInGlob) : []
}

const RANKED_CLOCK_MS = 20_000

const RANKED_CLOCK_REASON = 'the search timed out after 20 seconds — the walk did not finish, so this ranking is PARTIAL; narrow the path or the glob'

const VCS_EXCLUDED_DIRECTORIES = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']

type OutputMode = NonNullable<Output['mode']>

function envFilesWithheld(permission: ToolPermissionContext, givenRoot: string): boolean {
  if (modeBypassesPermissions(permission.mode)) return false
  return !isProjectEnvFileName(givenRoot)
}

function envFileCoverage(glob: string | undefined, searchRoot: string): (file: string) => boolean {
  const tokens = glob ? splitGrepGlobField(glob).filter(token => envFileTargetsInGlob(token).length > 0) : []
  if (tokens.length === 0) return () => false
  const named = picomatch(tokens.map(token => token.replace(/^(?:\.\/|\/)+/, '')), { dot: true, basename: true })
  return file => {
    const under = relative(searchRoot, file).replaceAll('\\', '/')
    return under !== '' && !under.startsWith('..') && named(under)
  }
}

function restoreSeparator(file: string, rest: string, numbered: boolean): string {
  const number = /^(\d+)([:-])/.exec(rest)
  if (!number) return `${file}:${rest}`
  return numbered ? `${file}${number[2]}${rest}` : `${file}${number[2]}${rest.slice(number[0].length)}`
}

function withholdEnvFileLines(
  lines: readonly string[],
  mode: OutputMode,
  numbered: boolean,
  permission: ToolPermissionContext,
  covered: (file: string) => boolean,
  preserveNull = false,
): { lines: string[]; withheld: string | undefined } {
  const kept: string[] = []
  const counts = new Map<string, number>()
  const verdicts = new Map<string, boolean>()
  const withheld = (file: string): boolean => {
    let verdict = verdicts.get(file)
    if (verdict === undefined) {
      verdict = isProjectEnvFileName(file) && !covered(file) && envFileReadAsk(file, permission) !== null
      verdicts.set(file, verdict)
    }
    return verdict
  }
  for (const raw of lines) {
    const nul = mode === 'files_with_matches' ? raw.length : raw.indexOf('\0')
    if (nul === -1) {
      if (raw !== '--' || (kept.length > 0 && kept[kept.length - 1] !== '--')) kept.push(raw)
      continue
    }
    const file = raw.slice(0, nul)
    if (withheld(file)) {
      counts.set(file, (counts.get(file) ?? 0) + (mode === 'count' ? Number(raw.slice(nul + 1)) : 1))
      continue
    }
    kept.push(mode === 'files_with_matches' || preserveNull ? raw : restoreSeparator(file, raw.slice(nul + 1), numbered))
  }
  if (kept[kept.length - 1] === '--') kept.pop()
  if (counts.size === 0) return { lines: kept, withheld: undefined }
  const named = [...counts].map(([file, count]) =>
    mode === 'files_with_matches' ? toRelativePath(file) : `${toRelativePath(file)} (${count} ${mode === 'count' ? plural(count, 'match', 'matches') : plural(count, 'line')})`,
  )
  return {
    lines: kept,
    withheld: `Withheld: ${named.join(', ')} — Mercury asks before reading a .env file; search it by name (path or glob) to be asked.`,
  }
}

function withoutDeniedFiles(lines: string[], mode: OutputMode, denied: (file: string) => boolean): string[] {
  const verdicts = new Map<string, boolean>()
  const kept: string[] = []
  for (const line of lines) {
    if (mode === 'content' && line === '--') {
      if (kept.length > 0 && kept[kept.length - 1] !== '--') kept.push(line)
      continue
    }
    const nul = line.indexOf('\0')
    const file = mode === 'files_with_matches' ? line : nul !== -1 ? line.slice(0, nul) : mode === 'count' && /:\d+$/.test(line) ? line.slice(0, line.lastIndexOf(':')) : null
    if (file !== null) {
      let verdict = verdicts.get(file)
      if (verdict === undefined) verdicts.set(file, (verdict = denied(file)))
      if (verdict) continue
    }
    kept.push(line)
  }
  if (mode === 'content' && kept[kept.length - 1] === '--') kept.pop()
  return kept
}

function prefixSplitIndex(line: string, splitOn: 'first' | 'last'): number {
  const searchFrom = /^[A-Za-z]:[\\/]/.test(line) ? 2 : 0
  return splitOn === 'first' ? line.indexOf(':', searchFrom) : line.lastIndexOf(':')
}

function relativizePrefixed(line: string, splitOn: 'first' | 'last'): string {
  const index = prefixSplitIndex(line, splitOn)
  if (index === -1) return line
  const pathPart = line.slice(0, index)
  return `${toRelativePath(pathPart)}${line.slice(index)}`
}

function sharedPrefix(first: string, second: string): string {
  const limit = Math.min(first.length, second.length)
  let end = 0
  while (end < limit && first.charCodeAt(end) === second.charCodeAt(end)) end++
  return first.slice(0, end)
}

function relativizeContentLines(lines: readonly string[], from: number, count: number): string[] {
  const relativized: string[] = []
  let shared = ''
  let groupEnd = from
  for (let at = from; at < from + count; at++) {
    const line = lines[at]!
    if (line === '--') {
      relativized.push(line)
      continue
    }
    if (at >= groupEnd) {
      let groupStart = at
      while (groupStart > 0 && lines[groupStart - 1] !== '--') groupStart--
      groupEnd = at + 1
      while (groupEnd < lines.length && lines[groupEnd] !== '--') groupEnd++
      shared = lines[groupStart]!
      for (let index = groupStart + 1; index < groupEnd; index++) shared = sharedPrefix(shared, lines[index]!)
    }
    const isContext = shared !== '' && line.startsWith(shared) && line.charAt(shared.length) === '-'
    relativized.push(isContext ? `${toRelativePath(shared)}${line.slice(shared.length)}` : relativizePrefixed(line, 'first'))
  }
  return relativized
}

const SINGLE_QUOTE_CLASS = `['${LEFT_SINGLE_CURLY_QUOTE}${RIGHT_SINGLE_CURLY_QUOTE}]`

const DOUBLE_QUOTE_CLASS = `["${LEFT_DOUBLE_CURLY_QUOTE}${RIGHT_DOUBLE_CURLY_QUOTE}]`

function quoteTolerantPattern(pattern: string): string {
  if (!pattern.includes("'") && !pattern.includes('"')) return pattern
  let out = ''
  let depth = 0
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!
    if (char === '\\') {
      out += char + (pattern[i + 1] ?? '')
      i++
      continue
    }
    if (depth > 0) {
      if (char === '[') depth++
      else if (char === ']') depth--
      out += char
      continue
    }
    if (char === '[') {
      depth = 1
      out += char
      if (pattern[i + 1] === '^') {
        out += '^'
        i++
      }
      if (pattern[i + 1] === ']') {
        out += ']'
        i++
      }
      continue
    }
    out += char === "'" ? SINGLE_QUOTE_CLASS : char === '"' ? DOUBLE_QUOTE_CLASS : char
  }
  return out
}

function realSearchRoot(root: string): string {
  try {
    return realpathSync(root)
  } catch {
    return root
  }
}

function respellRoot(line: string, real: string, given: string): string {
  if (!line.startsWith(real)) return line
  const next = line.charAt(real.length)
  return next === '' || next === '/' || next === '\\' || next === ':' || next === '-' || next === '\0' ? `${given}${line.slice(real.length)}` : line
}

async function buildArgs(input: Input, context: ToolUseContext, searchRoot: string, withholdEnvFiles: boolean): Promise<string[]> {
  const mode = input.output_mode ?? 'files_with_matches'
  const args: string[] = ['--hidden', ...documentTypeArgs()]
  for (const dir of VCS_EXCLUDED_DIRECTORIES) {
    args.push('--glob', `!${dir}`)
  }
  args.push('--max-columns', '500')

  if (input.multiline) args.push('-U', '--multiline-dotall')
  if (input.literal) args.push('-F')
  if (input['-i']) args.push('-i')
  if (mode === 'files_with_matches') args.push('-l')
  if (mode === 'count') args.push('--count-matches')
  if (mode === 'content' || (withholdEnvFiles && mode === 'count')) args.push('--null')
  if (mode === 'content') args.push('-n')
  if (mode === 'content') {
    args.push('--with-filename')
    if (input.context !== undefined) {
      args.push('-C', String(input.context))
    } else if (input['-C'] !== undefined) {
      args.push('-C', String(input['-C']))
    } else {
      if (input['-B'] !== undefined) args.push('-B', String(input['-B']))
      if (input['-A'] !== undefined) args.push('-A', String(input['-A']))
    }
  }
  const pattern = input.literal ? input.pattern : quoteTolerantPattern(input.pattern)
  if (pattern.startsWith('-')) {
    args.push('-e', pattern)
  } else {
    args.push(pattern)
  }
  if (input.type) args.push('--type', input.type)
  if (input.glob) {
    const patterns = splitGrepGlobField(input.glob).flatMap(pattern => resolveSearchGlob(pattern, searchRoot))
    const anchored = patterns.every(value => value.startsWith('!') || value.includes('/'))
    const depth = anchored ? globSearchDepth(patterns) : undefined
    if (depth !== undefined) args.push('--max-depth', String(depth))
    for (const value of patterns) {
      args.push('--glob', value)
    }
  }
  const ignoreByRoot = getFileReadIgnorePatterns(
    context.getAppState().toolPermissionContext,
  )
  for (const pattern of normalizePatternsToPath(ignoreByRoot, searchRoot)) {
    args.push('--iglob', pattern.startsWith('/') ? `!${pattern}` : `!**/${pattern}`)
  }
  return args
}

type PcreOnlyConstruct = 'lookaround' | 'a backreference' | 'lookaround and a backreference'

function pcreOnlyConstruct(pattern: string): PcreOnlyConstruct | null {
  let lookaround = false
  let backreference = false
  let depth = 0
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!
    if (char === '\\') {
      const next = pattern[i + 1] ?? ''
      if (depth === 0 && next >= '1' && next <= '9') backreference = true
      i++
      continue
    }
    if (depth > 0) {
      if (char === '[') depth++
      else if (char === ']') depth--
      continue
    }
    if (char === '[') {
      depth = 1
      if (pattern[i + 1] === '^') i++
      if (pattern[i + 1] === ']') i++
      continue
    }
    if (char !== '(' || pattern[i + 1] !== '?') continue
    const third = pattern[i + 2]
    if (third === '=' || third === '!') lookaround = true
    else if (third === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!')) lookaround = true
  }
  if (lookaround && backreference) return 'lookaround and a backreference'
  if (lookaround) return 'lookaround'
  if (backreference) return 'a backreference'
  return null
}

const LOOKAROUND_REWRITE = 'use \\b word boundaries instead of lookaround ((?<![A-Za-z])system(?![A-Za-z]) becomes \\bsystem\\b)'

const BACKREFERENCE_REWRITE =
  'spell the repeated text out instead of a backreference ((foo)\\1 becomes foofoo), or search for the group alone and check the repeat in the lines it returns'

function rewriteWithoutPcre2(construct: PcreOnlyConstruct): string {
  if (construct === 'lookaround') return LOOKAROUND_REWRITE
  if (construct === 'a backreference') return BACKREFERENCE_REWRITE
  return `${LOOKAROUND_REWRITE}; ${BACKREFERENCE_REWRITE}`
}

function pcre2Refused(original: RipgrepUsageError, construct: PcreOnlyConstruct, refusal: string): RipgrepUsageError {
  if (!/PCRE2 is not available/i.test(refusal)) return new RipgrepUsageError(refusal)
  return new RipgrepUsageError(
    `${original.diagnostic} — this ripgrep build has no PCRE2, so ${construct} cannot run: ${rewriteWithoutPcre2(construct)}`,
  )
}

async function answerWithPcre2Fallback(
  pattern: string,
  args: string[],
  searchRoot: string,
  signal: AbortSignal,
): Promise<{ answer: RipgrepAnswer; engine?: string }> {
  const cwd = (await stat(searchRoot)).isDirectory() ? searchRoot : dirname(searchRoot)
  try {
    return { answer: await ripGrepAnswer(args, searchRoot, signal, { cwd }) }
  } catch (error) {
    if (!(error instanceof RipgrepUsageError) || !/regex parse error/i.test(error.diagnostic)) throw error
    const construct = pcreOnlyConstruct(pattern)
    if (construct === null) throw error
    try {
      const answer = await ripGrepAnswer(['--pcre2', ...args], searchRoot, signal, { cwd })
      return { answer, engine: `matched with PCRE2: the pattern uses ${construct}` }
    } catch (retryError) {
      if (retryError instanceof RipgrepUsageError) throw pcre2Refused(error, construct, retryError.diagnostic)
      throw retryError
    }
  }
}

async function rankedCall(input: Input, context: ToolUseContext, searchRoot: string, givenRoot: string, withholding: boolean): Promise<Output> {
  const refusal = isSearchableDocument(searchRoot) ? rankedDocumentRefusal(input.path ?? givenRoot) : rankedRefusal(input.pattern)
  if (refusal !== null) throw new Error(refusal)
  const signal = context.abortController.signal
  const permission = context.getAppState().toolPermissionContext
  const grepArgs = await buildArgs({ ...input, pattern: 'x', output_mode: 'files_with_matches', multiline: false, literal: false, '-i': false }, context, searchRoot, withholding)
  const scope = [...rankedScope(grepArgs), ...SEARCHABLE_DOCUMENT_EXTENSIONS.flatMap(ext => ['--iglob', `!*.${ext}`])]
  const cwd = (await stat(searchRoot)).isDirectory() ? searchRoot : dirname(searchRoot)
  const deadline = Date.now() + RANKED_CLOCK_MS
  const run = async (args: string[], target: string): Promise<RankedPass> => {
    signal.throwIfAborted()
    const left = deadline - Date.now()
    if (left <= 0) return { lines: [], complete: false, reason: RANKED_CLOCK_REASON }
    try {
      const pass = await ripGrepAnswer(args, target, signal, { cwd, timeoutMs: left })
      signal.throwIfAborted()
      return pass.complete || Date.now() < deadline ? pass : { ...pass, reason: RANKED_CLOCK_REASON }
    } catch (error) {
      if (error instanceof RipgrepTimeoutError) return { lines: [], complete: false, reason: RANKED_CLOCK_REASON }
      throw error
    }
  }
  let withheld: string | undefined
  const denied = readDenialFilter(permission, searchRoot)
  const withhold = (files: string[]): string[] => {
    const readable = files.filter(file => !denied(file))
    if (!withholding) return readable
    const kept = withholdEnvFileLines(readable, 'files_with_matches', true, permission, envFileCoverage(input.glob, searchRoot))
    withheld = kept.withheld
    return kept.lines
  }
  const answer = await rankedSearch({ pattern: input.pattern, root: searchRoot, scope, run, withhold })
  const shown = renderRanked(answer, file => toRelativePath(searchRoot === givenRoot ? file : respellRoot(file, searchRoot, givenRoot)))
  return {
    numFiles: shown.rows.length,
    filenames: shown.rows,
    ranked: shown.text,
    ...(answer.incomplete !== undefined ? { incomplete: answer.incomplete } : {}),
    ...(withheld !== undefined ? { withheld } : {}),
  }
}

async function searchElsewhere(
  input: Input,
  context: ToolUseContext,
  canUseTool?: CanUseToolFn,
  parentMessage?: AssistantMessage,
): Promise<{ data: Output }> {
  const bridge = await import('../../platform/remote-files/bridge.js')
  const mirror = await bridge.remoteMirror(
    GREP_TOOL_NAME,
    input.path!,
    context,
    typeof canUseTool === 'function' && parentMessage !== undefined
      ? path => canUseTool(GrepTool, { ...input, path }, context, parentMessage, `${context.toolUseId ?? 'grep'}-resolved`)
      : null,
    0,
    input.type !== undefined || !input.glob ? null : bridge.remoteSearchNames(splitGrepGlobField(input.glob)),
  )
  try {
    const inner = { ...context, getAppState: () => ({ ...context.getAppState(), toolPermissionContext: mirror.rules }) } as ToolUseContext
    const local = { ...input, path: mirror.dir }
    const root = realSearchRoot(mirror.dir)
    const cwd = (await stat(root)).isDirectory() ? root : dirname(root)
    const pattern = input.literal ? input.pattern : quoteTolerantPattern(input.pattern)
    const listed = await ripGrepAnswer(discoveryArgs(await buildArgs(local, inner, root, false), pattern), root, context.abortController.signal, { cwd })
    const files = listed.lines.map(path => (isAbsolute(path) ? path : join(cwd, path)))
    const documents = new Set(files.filter(isSearchableDocument).sort().slice(0, MAX_DOCUMENTS))
    const matched =
      input.output_mode === 'ranked'
        ? null
        : await mirror.matching({ ignoreCase: input['-i'] === true, literal: input.literal === true, multiline: input.multiline === true }, pattern, files.filter(file => !isSearchableDocument(file)))
    const pulled = await mirror.pull(matched === null ? files : [...matched, ...documents], cwd === root ? documents : new Set([...documents, root]))
    const answer = await grepCall(local, inner)
    const data = mirror.rename(answer.data)
    const from = `read ${pulled.files} ${plural(pulled.files, 'file')}, ${formatFileSize(pulled.bytes).replace(/(\d)([KMGT]B)$/, '$1 $2')}, from ${mirror.host}`
    readElsewhere.set(data, mirror.ripgrep ? from : `${from}: it has no ripgrep; with rg installed there the search runs on the host`)
    return { data }
  } finally {
    mirror.close()
  }
}

function capContentMatches(
  lines: readonly string[],
  afterSpan: number,
  cap: number,
): { lines: string[]; capped: Set<string> } {
  const kept: string[] = []
  const matchesByFile = new Map<string, number>()
  const lastShownMatchLine = new Map<string, number>()
  const capped = new Set<string>()
  let pendingSeparator = false
  const push = (line: string): void => {
    if (pendingSeparator) {
      kept.push('--')
      pendingSeparator = false
    }
    kept.push(line)
  }
  for (const line of lines) {
    if (line === '--') {
      if (kept.length > 0) pendingSeparator = true
      continue
    }
    const nul = line.indexOf('\0')
    if (nul === -1) {
      push(line)
      continue
    }
    const file = line.slice(0, nul)
    const rest = line.slice(nul + 1)
    const parsed = /^(\d+)([:-])/.exec(rest)
    if (!parsed) {
      push(line)
      continue
    }
    const lineNum = Number(parsed[1])
    const kind = parsed[2]
    if (kind === ':') {
      const count = (matchesByFile.get(file) ?? 0) + 1
      matchesByFile.set(file, count)
      if (count <= cap) {
        lastShownMatchLine.set(file, lineNum)
        push(line)
      } else {
        capped.add(file)
      }
      continue
    }
    const count = matchesByFile.get(file) ?? 0
    if (count < cap) {
      push(line)
      continue
    }
    const last = lastShownMatchLine.get(file)
    if (last !== undefined && lineNum > last && lineNum <= last + afterSpan) {
      push(line)
    }
  }
  return { lines: kept, capped }
}

function holdVisibleMatches(
  pageItems: readonly string[],
  shownRows: readonly string[],
  rawFiles: readonly (string | null)[],
  pageStart: number,
  context: ToolUseContext,
): void {
  try {
    const owner = ownerFromToolUseContext(context)
    const generations = new Map<string, string | null>()
    for (let index = 0; index < pageItems.length; index++) {
      const line = pageItems[index]!
      const rawFile = rawFiles[pageStart + index] ?? null
      let file: string
      let rest: string
      if (rawFile !== null) {
        if (!line.startsWith(`${rawFile}:`)) continue
        file = rawFile
        rest = line.slice(rawFile.length)
      } else {
        const split = prefixSplitIndex(line, 'first')
        if (split <= 0) continue
        file = line.slice(0, split)
        rest = line.slice(split)
      }
      if (isSearchableDocument(file)) continue
      const match = /^:(\d+):([\s\S]*)$/.exec(rest)
      if (!match) continue
      const lineNum = Number(match[1])
      if (lineNum < 1) continue
      let generation = generations.get(file)
      if (generation === undefined) {
        generation = fileGeneration(file)
        generations.set(file, generation)
        if (generation !== null) {
          context.nestedMemoryAttachmentTriggers?.add(file)
        }
      }
      if (generation === null) continue
      const text = match[2]!
      const omitted = text === '[Omitted long matching line]' || text === '[Omitted long context line]'
      holdShownRows(context, owner, { path: file, generation, rows: [shownRows[index]!], lines: [{ row: 0, line: lineNum, ...(omitted ? { visibleChars: 0 } : {}) }] })
    }
  } catch (error) {
    passedOver(error)
  }
}

export const grepCall: (
  input: Input,
  context: ToolUseContext,
  canUseTool?: CanUseToolFn,
  parentMessage?: AssistantMessage,
) => Promise<{ data: Output }> = async (input, context, canUseTool, parentMessage) => {
  if (input.path && isRemotePath(input.path)) {
    return searchElsewhere(input, context, canUseTool, parentMessage)
  }
  const givenRoot = input.path ? expandPath(input.path) : getCwd()
  const searchRoot = realSearchRoot(givenRoot)
  const mode = input.output_mode ?? 'files_with_matches'
  const permission = context.getAppState().toolPermissionContext
  const withholding = envFilesWithheld(permission, givenRoot)
  if (mode === 'ranked') {
    return { data: await rankedCall(input, context, searchRoot, givenRoot, withholding) }
  }
  const signal = context.abortController.signal
  const args = await buildArgs(input, context, searchRoot, withholding)
  const searchPattern = input.literal ? input.pattern : quoteTolerantPattern(input.pattern)
  const directDocument = isSearchableDocument(searchRoot)
  const nativeArgs = [...args, ...SEARCHABLE_DOCUMENT_EXTENSIONS.flatMap(ext => ['--iglob', `!*.${ext}`])]
  const emptyNative: { answer: RipgrepAnswer; engine?: string } = {
    answer: { lines: [], complete: true },
  }
  let documentEngine: string | undefined
  const [nativeRun, docsRun] = await Promise.allSettled([
    directDocument ? emptyNative : answerWithPcre2Fallback(input.pattern, nativeArgs, searchRoot, signal),
    searchDocuments({
      root: searchRoot,
      args,
      pattern: searchPattern,
      mode,
      permission,
      signal,
      search: async (docArgs, docPath) => {
        const result = await answerWithPcre2Fallback(input.pattern, docArgs, docPath, signal)
        documentEngine ??= result.engine
        return result
      },
    }),
  ])
  if (nativeRun.status === 'rejected') throw nativeRun.reason
  if (docsRun.status === 'rejected') throw docsRun.reason
  const native = nativeRun.value
  const docs = docsRun.value
  const engine = native.engine ?? documentEngine
  const incomplete = native.answer.complete ? undefined : (native.answer.reason ?? 'the search did not finish')
  const combined = [...native.answer.lines, ...docs.lines]
  const denied = readDenialFilter(permission, searchRoot)
  const readable = withoutDeniedFiles(combined, mode, denied)
  const numbered = input['-n'] !== false
  let lines: string[]
  let envWithheld: string | undefined
  if (withholding) {
    const filtered = withholdEnvFileLines(
      readable,
      mode,
      numbered,
      permission,
      envFileCoverage(input.glob, searchRoot),
      mode === 'content',
    )
    lines = filtered.lines
    envWithheld = filtered.withheld
  } else {
    lines = readable
  }
  const noticeParts = [envWithheld, docs.note].filter((part): part is string => part !== undefined && part !== '')
  const withheld = noticeParts.length > 0 ? noticeParts.join(' ') : undefined
  if (searchRoot !== givenRoot) {
    lines = lines.map(line => respellRoot(line, searchRoot, givenRoot))
  }
  const tail = {
    ...(incomplete !== undefined ? { incomplete } : {}),
    ...(engine !== undefined ? { engine } : {}),
    ...(withheld !== undefined ? { withheld } : {}),
  }
  if (mode === 'content') {
    const isDirectory = (await stat(searchRoot)).isDirectory()
    const afterSpan = input.context ?? input['-C'] ?? input['-A'] ?? 0
    const cappedResult =
      input.head_limit === undefined && isDirectory
        ? capContentMatches(lines, afterSpan, DEFAULT_PER_FILE_MATCHES)
        : { lines, capped: new Set<string>() }
    const rawFiles: (string | null)[] = []
    const formattedLines: string[] = []
    for (const line of cappedResult.lines) {
      const nul = line.indexOf('\0')
      if (nul === -1) {
        rawFiles.push(null)
        formattedLines.push(line)
      } else {
        const file = line.slice(0, nul)
        rawFiles.push(file)
        formattedLines.push(restoreSeparator(file, line.slice(nul + 1), numbered))
      }
    }
    const page = paginate(formattedLines, input.head_limit, input.offset)
    const contextSpan = input.context ?? input['-C'] ?? Math.max(input['-B'] ?? 0, input['-A'] ?? 0)
    const visibleLines =
      contextSpan > 0
        ? relativizeContentLines(formattedLines, page.start, page.items.length)
        : page.items.map(line => relativizePrefixed(line, 'first'))
    const cappedFiles: string[] = []
    if (cappedResult.capped.size > 0) {
      const seen = new Set<string>()
      for (let index = page.start; index < page.start + page.items.length; index++) {
        const file = rawFiles[index]
        if (file !== undefined && file !== null && cappedResult.capped.has(file) && !seen.has(file)) {
          seen.add(file)
          cappedFiles.push(toRelativePath(file))
        }
      }
    }
    if (numbered && (anchorPatchEnabled() || staleEditRecoveryEnabled())) {
      holdVisibleMatches(page.items, visibleLines, rawFiles, page.start, context)
    }
    return {
      data: {
        mode: 'content',
        numFiles: 0,
        filenames: [],
        content: visibleLines.join('\n'),
        numLines: visibleLines.length,
        ...(cappedFiles.length > 0 ? { cappedFiles } : {}),
        ...(page.appliedLimit !== undefined ? { appliedLimit: page.appliedLimit } : {}),
        ...(page.appliedOffset !== undefined ? { appliedOffset: page.appliedOffset } : {}),
        ...tail,
      },
    }
  }
  if (mode === 'count') {
    const page = paginate(lines, input.head_limit, input.offset)
    let numMatches = 0
    let numFiles = 0
    const rendered: string[] = []
    for (const line of page.items) {
      if (/^\d+$/.test(line)) {
        numMatches += Number(line)
        numFiles++
        rendered.push(line)
        continue
      }
      const split = prefixSplitIndex(line, 'last')
      if (split !== -1) {
        const countText = line.slice(split + 1)
        if (/^\d+$/.test(countText)) {
          numMatches += Number(countText)
          numFiles++
          rendered.push(`${toRelativePath(line.slice(0, split))}:${countText}`)
          continue
        }
      }
      rendered.push(line)
    }
    return {
      data: {
        mode: 'count',
        numFiles,
        filenames: [],
        content: rendered.join('\n'),
        numMatches,
        ...(page.appliedLimit !== undefined ? { appliedLimit: page.appliedLimit } : {}),
        ...(page.appliedOffset !== undefined ? { appliedOffset: page.appliedOffset } : {}),
        ...tail,
      },
    }
  }
  let sorted: string[]
  if (process.env.NODE_ENV === 'test') {
    sorted = [...lines].sort()
  } else {
    const withTimes = await mapWithConcurrency(lines, discoveryPoolWidth(), async file => {
      try {
        const info = await stat(file)
        return { file, mtimeMs: info.mtimeMs }
      } catch (error) {
        passedOver(error)
        return { file, mtimeMs: 0 }
      }
    })
    withTimes.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    sorted = withTimes.map(entry => entry.file)
  }
  const page = paginate(sorted, input.head_limit, input.offset)
  const filenames = page.items.map(file => toRelativePath(file))
  return {
    data: {
      mode: 'files_with_matches',
      numFiles: filenames.length,
      filenames,
      ...(page.appliedLimit !== undefined ? { appliedLimit: page.appliedLimit } : {}),
      ...(page.appliedOffset !== undefined ? { appliedOffset: page.appliedOffset } : {}),
      ...tail,
    },
  }
}

async function checkGrepPermissions(input: Input, context: ToolUseContext): Promise<PermissionResult> {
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
  return checkReadPermissionForTool(GrepTool, input, permissionContext)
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

export const grepChecks = { checkPermissions: checkGrepPermissions, validateInput: validateGrepInput } satisfies ToolChecks<Input>
