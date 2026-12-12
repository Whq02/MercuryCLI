import { diffArrays, structuredPatch } from 'diff'

import {
  convertLeadingTabsToSpaces,
  addLineNumbers,
  readFileSyncCached,
} from '../files/file.js'
import { DIFF_TIMEOUT_MS, getPatchFromContents, type StructuredPatchHunk } from './diff.js'
import { isENOENT } from '../errors/errors.js'
import { logError } from '../logs/errorLog.js'
import { expandPath } from '../files/path.js'
import { plural } from './strings.js'
import {
  LEFT_DOUBLE_CURLY_QUOTE,
  LEFT_SINGLE_CURLY_QUOTE,
  RIGHT_DOUBLE_CURLY_QUOTE,
  RIGHT_SINGLE_CURLY_QUOTE,
  straightenQuotes,
} from './curlyQuotes.js'
import { plainTypography } from './typography.js'
import type { FileState } from '../files/fileStateCache.js'
import { anchorDomainLines, formatLineAnchor } from './lineAnchors.js'

export type FileEdit = {
  old_string: string
  new_string: string
  replace_all: boolean
}


function normalizeQuotes(s: string): string {
  return straightenQuotes(s)
}

export function stripSequentialReadPrefixes(text: string, referenceText: string, read?: FileState, search = false): string {
  if (!/(?:^|\n)\d+(?:#[0-9a-f]{4})?\t/.test(text) || referenceText.includes(text)) return text
  const ambiguous = 'These line numbers cannot be verified against an anchored Read of this file. Send the text without Read prefixes. Nothing was written.'
  if (!read?.lineAnchors || read.isPartialView) throw new Error(ambiguous)
  const source = anchorDomainLines(referenceText)
  const seen = read.content.split('\n')
  const offset = Math.max(1, read.offset ?? 1)
  const rows = text.replace(/\r?\n$/, '').split(/\r?\n/)
  let previous = 0
  const stripped = rows.map(row => {
    const prefix = /^(\d+)#[0-9a-f]{4}\t/.exec(row)
    if (!prefix) throw new Error(ambiguous)
    const n = Number(prefix[1])
    const line = seen[n - offset]
    if ((previous && n !== previous + 1) || line === undefined || source[n - 1] !== line || prefix[0] !== `${formatLineAnchor(n, line)}\t`) throw new Error(ambiguous)
    previous = n
    const body = row.slice(prefix[0].length)
    if (search && body !== line) throw new Error(ambiguous)
    return body
  }).join('\n') + (text.endsWith('\n') ? '\n' : '')
  if (search && stripped === '') throw new Error('An empty old_string after removing Read prefixes cannot name text. Nothing was written.')
  return stripped
}

type ForgivingRoad = 'exact' | 'quotes' | 'characters' | 'whitespace' | 'indentation' | 'escapes'

const CONTROL_SEQUENCES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '\\': '\\' }

function unescapeControlSequences(text: string): string {
  if (!/\\[ntr]/.test(text)) return text
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string
    const next = text[i + 1]
    if (char === '\\' && next !== undefined && next in CONTROL_SEQUENCES) {
      out += CONTROL_SEQUENCES[next]
      i++
      continue
    }
    out += char
  }
  return out
}

type ActualMatch = {
  kind: 'found'
  actual: string
  index: number
  road: ForgivingRoad
  startLine: number
  endLine: number
  feedback: string | null
}

type MatchLines = { start: number; end: number }

export type ActualMatchOutcome =
  | ActualMatch
  | { kind: 'ambiguous'; road: ForgivingRoad; count: number; matches: MatchLines[] }
  | { kind: 'none' }

const LEADING_WHITESPACE = /^\s*/

function leadingWhitespace(line: string): string {
  return (LEADING_WHITESPACE.exec(line) as RegExpExecArray)[0]
}

function describeIndentation(whitespace: string): string {
  if (whitespace === '') return 'no indentation'
  const tabs = whitespace.split('\t').length - 1
  const spaces = whitespace.split(' ').length - 1
  const other = whitespace.length - tabs - spaces
  if (other > 0) return `${whitespace.length} whitespace ${plural(whitespace.length, 'character')}`
  const parts: string[] = []
  if (tabs > 0) parts.push(`${tabs} ${plural(tabs, 'tab')}`)
  if (spaces > 0) parts.push(`${spaces} ${plural(spaces, 'space')}`)
  return parts.join(' and ')
}

function lineSpan(startLine: number, endLine: number): string {
  return startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`
}

function forgivenessFeedback(road: ForgivingRoad, actual: string, search: string, startLine: number, endLine: number): string | null {
  if (road === 'exact' || road === 'quotes') return null
  const span = lineSpan(startLine, endLine)
  if (road === 'characters') return `Matched with the file's dash/space characters at ${span}.`
  if (road === 'escapes') return `Matched at ${span} with the \\n, \\t and \\r sequences of old_string read as the characters they spell (the file carries the characters, not the sequences); new_string was read the same way.`
  const actualLines = actual.split('\n')
  const searchLines = search.split('\n')
  const characters = actualLines.some((line, i) => line.trim() !== (searchLines[i] ?? '').trim())
  const also = characters ? ' and dash/space characters' : ''
  if (road === 'whitespace') return `Matched with the file's trailing whitespace${also} at ${span}.`
  const differing = actualLines.findIndex((line, i) => leadingWhitespace(line) !== leadingWhitespace(searchLines[i] ?? ''))
  const at = Math.max(differing, 0)
  const fileIndent = leadingWhitespace(actualLines[at] ?? '')
  const typedIndent = leadingWhitespace(searchLines[at] ?? '')
  const file = fileIndent === '' ? 'has no indentation' : `indents with ${describeIndentation(fileIndent)}`
  return `Matched with the file's indentation${also} at ${span}: the file ${file} where old_string used ${describeIndentation(typedIndent)}.`
}

function linesAt(fileContent: string, index: number, text: string): MatchLines {
  let start = 1
  for (let at = fileContent.indexOf('\n'); at !== -1 && at < index; at = fileContent.indexOf('\n', at + 1)) start++
  return { start, end: start + text.replace(/\n$/, '').split('\n').length - 1 }
}

function foundAt(fileContent: string, actual: string, index: number, road: ForgivingRoad, search: string): ActualMatch {
  const { start: startLine, end: endLine } = linesAt(fileContent, index, actual)
  return { kind: 'found', actual, index, road, startLine, endLine, feedback: forgivenessFeedback(road, actual, search, startLine, endLine) }
}

function locateByCharacters(fileContent: string, searchString: string, road: 'characters' | 'quotes'): ActualMatchOutcome | null {
  const normalize = road === 'quotes' ? normalizeQuotes : plainTypography
  const plainContent = normalize(fileContent)
  const plainSearch = normalize(searchString)
  const first = plainContent.indexOf(plainSearch)
  if (first === -1) return null
  const actual = fileContent.slice(first, first + searchString.length)
  const positions = [first]
  let differing = false
  for (let at = plainContent.indexOf(plainSearch, first + 1); at !== -1; at = plainContent.indexOf(plainSearch, at + 1)) {
    positions.push(at)
    if (fileContent.slice(at, at + searchString.length) !== actual) differing = true
  }
  if (differing) {
    return { kind: 'ambiguous', road, count: positions.length, matches: positions.map(at => linesAt(fileContent, at, searchString)) }
  }
  return foundAt(fileContent, actual, first, road, searchString)
}

function lineStarts(file: number[], query: number[], maxStart: number): number[] {
  const failure = new Uint32Array(query.length)
  for (let i = 1, k = 0; i < query.length; i++) {
    while (k && query[i] !== query[k]) k = failure[k - 1]!
    if (query[i] === query[k]) k++
    failure[i] = k
  }
  const hits: number[] = []
  for (let i = 0, k = 0; i < maxStart + query.length; i++) {
    while (k && file[i] !== query[k]) k = failure[k - 1]!
    if (file[i] === query[k]) k++
    if (k !== query.length) continue
    hits.push(i - k + 1)
    k = failure[k - 1]!
  }
  return hits
}

function locateByLines(fileContent: string, searchString: string): ActualMatchOutcome {
  if (searchString.trim() === '') return { kind: 'none' }
  const trailingNewline = searchString.endsWith('\n')
  const rawSearchLines = (trailingNewline ? searchString.slice(0, -1) : searchString).split('\n')
  const m = rawSearchLines.length
  if (m === 0) return { kind: 'none' }
  const fileLines = fileContent.split('\n')
  const maxStart = trailingNewline ? fileLines.length - m - 1 : fileLines.length - m
  if (maxStart < 0) return { kind: 'none' }
  const plainFileLines = plainTypography(fileContent).split('\n')
  const plainSearchLines = rawSearchLines.map(plainTypography)
  const ids = new Map<string, number>()
  const idOf = (line: string): number => {
    const known = ids.get(line)
    if (known !== undefined) return known
    const id = ids.size
    ids.set(line, id)
    return id
  }
  const sliceOf = (start: number): string =>
    fileLines.slice(start, start + m).join('\n') + (trailingNewline ? '\n' : '')

  const passes: ReadonlyArray<{
    road: 'whitespace' | 'indentation'
    normalize: (line: string) => string
  }> = [
    { road: 'whitespace', normalize: line => line.trimEnd() },
    { road: 'indentation', normalize: line => line.trim() },
  ]

  for (const { road, normalize } of passes) {
    const starts = lineStarts(plainFileLines.map(line => idOf(normalize(line))), plainSearchLines.map(line => idOf(normalize(line))), maxStart)
    if (starts.length === 0) continue
    const firstSlice = sliceOf(starts[0]!)
    const rawIds = starts.length > 1 ? fileLines.map(idOf) : []
    const differing = starts.length > 1 && lineStarts(rawIds, rawIds.slice(starts[0]!, starts[0]! + m), maxStart).length !== starts.length
    if (differing) {
      return {
        kind: 'ambiguous',
        road,
        count: starts.length,
        matches: starts.map(start => ({ start: start + 1, end: start + m })),
      }
    }
    let offset = 0
    for (let k = 0; k < starts[0]!; k++) offset += fileLines[k]!.length + 1
    return foundAt(fileContent, firstSlice, offset, road, searchString)
  }
  return { kind: 'none' }
}

function locateByEscapes(fileContent: string, searchString: string): ActualMatchOutcome | null {
  const unescaped = unescapeControlSequences(searchString)
  if (unescaped === searchString) return null
  const first = fileContent.indexOf(unescaped)
  if (first === -1) return null
  const positions = [first]
  for (let at = fileContent.indexOf(unescaped, first + unescaped.length); at !== -1; at = fileContent.indexOf(unescaped, at + unescaped.length)) positions.push(at)
  if (positions.length > 1) {
    return { kind: 'ambiguous', road: 'escapes', count: positions.length, matches: positions.map(at => linesAt(fileContent, at, unescaped)) }
  }
  return foundAt(fileContent, unescaped, first, 'escapes', searchString)
}

export function locateActualString(fileContent: string, searchString: string): ActualMatchOutcome {
  const exact = fileContent.indexOf(searchString)
  if (exact !== -1) return foundAt(fileContent, searchString, exact, 'exact', searchString)
  const located = locateByCharacters(fileContent, searchString, 'quotes') ?? locateByCharacters(fileContent, searchString, 'characters') ?? locateByLines(fileContent, searchString)
  if (located.kind !== 'none') return located
  return locateByEscapes(fileContent, searchString) ?? located
}

export function findActualString(fileContent: string, searchString: string): string | null {
  const outcome = locateActualString(fileContent, searchString)
  return outcome.kind === 'found' ? outcome.actual : null
}

function matchRoad(oldString: string, actualOldString: string): ForgivingRoad | null {
  if (actualOldString === oldString) return 'exact'
  if (normalizeQuotes(actualOldString) === normalizeQuotes(oldString)) return 'quotes'
  if (plainTypography(actualOldString) === plainTypography(oldString)) return 'characters'
  if (unescapeControlSequences(oldString) === actualOldString) return 'escapes'
  const actualLines = actualOldString.split('\n')
  const oldLines = oldString.split('\n')
  if (actualLines.length !== oldLines.length) return null
  const plainActual = actualLines.map(line => plainTypography(line))
  const plainOld = oldLines.map(line => plainTypography(line))
  if (plainActual.every((line, i) => line.trimEnd() === (plainOld[i] as string).trimEnd())) return 'whitespace'
  if (plainActual.every((line, i) => line.trim() === (plainOld[i] as string).trim())) return 'indentation'
  return null
}

function reindentLine(line: string, indents: Map<string, string>): string {
  if (line.trim() === '') return line
  const typed = leadingWhitespace(line)
  const rest = line.slice(typed.length)
  const known = indents.get(typed)
  if (known !== undefined) return known + rest
  let best: string | null = null
  for (const key of indents.keys()) {
    if (typed.startsWith(key) && (best === null || key.length > best.length)) best = key
  }
  if (best === null) return line
  return (indents.get(best) as string) + typed.slice(best.length) + rest
}

function respellWhitespace(oldString: string, actualOldString: string, newString: string): string {
  if (newString === '') return ''
  const oldLines = oldString.split('\n')
  const actualLines = actualOldString.split('\n')
  const newLines = newString.split('\n')
  const indents = new Map<string, string>()
  const pairCount = Math.min(oldLines.length, actualLines.length)
  for (let i = 0; i < pairCount; i++) {
    const oldLine = oldLines[i]!
    if (oldLine.trim() === '') continue
    const typed = leadingWhitespace(oldLine)
    if (!indents.has(typed)) {
      indents.set(typed, leadingWhitespace(actualLines[i]!))
    }
  }
  const out: string[] = []
  let oldIndex = 0
  for (const part of diffArrays(oldLines, newLines)) {
    if (part.removed) {
      oldIndex += part.value.length
    } else if (part.added) {
      for (const line of part.value) {
        out.push(reindentLine(line, indents))
      }
    } else {
      for (const line of part.value) {
        out.push(actualLines[oldIndex] ?? line)
        oldIndex++
      }
    }
  }
  return out.join('\n')
}

function isOpeningPosition(text: string, index: number): boolean {
  if (index === 0) return true
  const previous = text[index - 1] as string
  return (
    previous === ' ' ||
    previous === '\t' ||
    previous === '\n' ||
    previous === '\r' ||
    previous === '(' ||
    previous === '[' ||
    previous === '{' ||
    previous === '—' ||
    previous === '–'
  )
}

const LETTER = /\p{L}/u

function isContraction(text: string, index: number): boolean {
  const before = index > 0 ? (text[index - 1] as string) : ''
  const after = index + 1 < text.length ? (text[index + 1] as string) : ''
  return LETTER.test(before) && LETTER.test(after)
}

function preserveQuoteStyle(
  oldString: string,
  actualOldString: string,
  newString: string,
  styleQuotes: () => boolean = () => true,
): string {
  if (actualOldString.length !== oldString.length) return newString
  const limit = Math.min(oldString.length, newString.length)
  let head = 0
  while (head < limit && oldString[head] === newString[head]) head++
  let tail = 0
  while (tail < limit - head && oldString[oldString.length - 1 - tail] === newString[newString.length - 1 - tail]) tail++
  const lineStart = head === 0 ? 0 : actualOldString.lastIndexOf('\n', head - 1) + 1
  const lineEnd = actualOldString.indexOf('\n', actualOldString.length - tail)
  const replaced = actualOldString.slice(lineStart, lineEnd === -1 ? actualOldString.length : lineEnd)
  const styled =
    (replaced.includes(LEFT_DOUBLE_CURLY_QUOTE) ||
      replaced.includes(RIGHT_DOUBLE_CURLY_QUOTE) ||
      replaced.includes(LEFT_SINGLE_CURLY_QUOTE) ||
      replaced.includes(RIGHT_SINGLE_CURLY_QUOTE)) &&
    styleQuotes()
  const end = newString.length - tail
  let result = actualOldString.slice(0, head)
  for (let i = head; i < end; i++) {
    const char = newString[i] as string
    if (char === '"' && styled) {
      result += isOpeningPosition(newString, i) ? LEFT_DOUBLE_CURLY_QUOTE : RIGHT_DOUBLE_CURLY_QUOTE
      continue
    }
    if (char === "'" && styled) {
      if (isContraction(newString, i)) {
        result += RIGHT_SINGLE_CURLY_QUOTE
      } else {
        result += isOpeningPosition(newString, i)
          ? LEFT_SINGLE_CURLY_QUOTE
          : RIGHT_SINGLE_CURLY_QUOTE
      }
      continue
    }
    result += char
  }
  return result + actualOldString.slice(actualOldString.length - tail)
}

export function preserveQuoteStyleCandidates(
  oldString: string,
  actualOldString: string,
  newString: string,
): { exact: string; styled: string } {
  const road = matchRoad(oldString, actualOldString)
  if (road === 'escapes') {
    return preserveQuoteStyleCandidates(actualOldString, actualOldString, unescapeControlSequences(newString))
  }
  if (road === 'whitespace' || road === 'indentation') {
    return preserveQuoteStyleCandidates(actualOldString, actualOldString, respellWhitespace(oldString, actualOldString, newString))
  }
  newString = newString.replaceAll('\r\n', '\n')
  return {
    exact: preserveQuoteStyle(oldString, actualOldString, newString, () => false),
    styled: preserveQuoteStyle(oldString, actualOldString, newString),
  }
}

export async function preserveQuoteStyleForFile(
  filePath: string,
  fileContent: string,
  oldString: string,
  actualOldString: string,
  newString: string,
): Promise<string> {
  const { exact, styled } = preserveQuoteStyleCandidates(oldString, actualOldString, newString)
  if (exact === styled) return exact
  const { fileLanguageKind } = await import('../native/color-diff/index.js')
  return fileLanguageKind(filePath, fileContent.split('\n', 1)[0]) === 'prose' ? styled : exact
}


export function* exactEditHits(text: string, oldString: string, replaceAll = false) {
  if (oldString === '') return
  let at = text.indexOf(oldString)
  while (at !== -1) {
    const end = at + oldString.length
    const next = replaceAll ? text.indexOf(oldString, end) : -1
    yield { at, end, next: next < 0 ? text.length : next }
    at = next
  }
}

export function deletionEnd(text: string, at: number, end: number, next: number): number {
  if (at !== 0 && text[at - 1] !== '\n' && !(at === 1 && text[0] === '\uFEFF')) return end
  const width = text[end] === '\n' ? 1 : text.startsWith('\r\n', end) ? 2 : 0
  if (width === 0 || end + width > next || text[end - 1] === '\n') return end
  return /[^ \t]/.test(text.slice(at, end)) ? end + width : end
}

export function* singleEditPlacements(text: string, match: string, replacement: string, replaceAll = false) {
  for (const { at, end, next } of exactEditHits(text, match, replaceAll)) {
    yield { at, end: replacement === '' ? deletionEnd(text, at, end, next) : end, replacement }
  }
}

export function applyEditToFile(
  originalContent: string,
  oldString: string,
  newString: string,
  replaceAll: boolean = false,
): string {
  if (newString === '') {
    let kept = ''
    let cursor = 0
    for (const { at, end } of singleEditPlacements(originalContent, oldString, newString, replaceAll)) {
      kept += originalContent.slice(cursor, at)
      cursor = end
    }
    return kept + originalContent.slice(cursor)
  }
  return replaceAll
    ? originalContent.replaceAll(oldString, () => newString)
    : originalContent.replace(oldString, () => newString)
}

function stripTrailingNewlines(s: string): string {
  return s.replace(/\n+$/, '')
}

export function getPatchForEdits({
  filePath,
  fileContents,
  edits,
}: {
  filePath: string
  fileContents: string
  edits: Array<{ old_string: string; new_string: string; replace_all?: boolean }>
}): { patch: StructuredPatchHunk[]; updatedFile: string } {
  if (
    edits.length === 1 &&
    edits[0]!.old_string === '' &&
    edits[0]!.new_string === '' &&
    fileContents === ''
  ) {
    return { patch: [], updatedFile: '' }
  }

  let updatedFile = fileContents
  const previousNewStrings: string[] = []

  for (const edit of edits) {
    const { old_string: oldString, new_string: newString, replace_all: replaceAll = false } = edit
    if (oldString !== '') {
      const strippedOld = stripTrailingNewlines(oldString)
      const needle = strippedOld !== '' ? strippedOld : oldString
      if (previousNewStrings.some(prev => prev.includes(needle))) {
        throw new Error(
          'Cannot edit text that was introduced by a previous edit in the same batch. Apply the edits in a single change instead.',
        )
      }
    }
    const nextFile =
      oldString === ''
        ? newString
        : applyEditToFile(updatedFile, oldString, newString, replaceAll)
    if (nextFile === updatedFile) {
      throw new Error('The text to replace does not appear in the file — the edit was not applied.')
    }
    updatedFile = nextFile
    previousNewStrings.push(newString)
  }

  if (updatedFile === fileContents) {
    throw new Error('The edit left the file byte-identical — nothing was applied.')
  }

  const patch = getPatchFromContents({
    filePath,
    oldContent: convertLeadingTabsToSpaces(fileContents),
    newContent: convertLeadingTabsToSpaces(updatedFile),
  })
  return { patch, updatedFile }
}

export function getPatchForEdit({
  filePath,
  fileContents,
  oldString,
  newString,
  replaceAll = false,
}: {
  filePath: string
  fileContents: string
  oldString: string
  newString: string
  replaceAll?: boolean
}): { patch: StructuredPatchHunk[]; updatedFile: string } {
  return getPatchForEdits({
    filePath,
    fileContents,
    edits: [{ old_string: oldString, new_string: newString, replace_all: replaceAll }],
  })
}


const TWO_FILE_SNIPPET_CONTEXT_LINES = 8
const TWO_FILE_SNIPPET_MAX_BYTES = 8192
const HUNK_SEPARATOR = '...'

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString('utf8')
}

export function getSnippetForTwoFileDiff(a: string, b: string, startLine?: number): string {
  const options = {
    context: TWO_FILE_SNIPPET_CONTEXT_LINES,
    timeout: DIFF_TIMEOUT_MS,
  } as Parameters<typeof structuredPatch>[6]
  const patch = structuredPatch('a', 'b', a, b, undefined, undefined, options)
  if (!patch || patch.hunks.length === 0) return ''

  const lineOffset = (startLine ?? 1) - 1
  const sections: string[] = []
  for (const hunk of patch.hunks) {
    const kept = hunk.lines
      .filter(line => !line.startsWith('-') && !line.startsWith('\\'))
      .map(line => line.slice(1))
    if (kept.length === 0) continue
    const numbered = addLineNumbers({
      content: kept.join('\n'),
      startLine: hunk.oldStart + lineOffset,
    })
    if (numbered !== '') sections.push(numbered)
  }
  if (sections.length === 0) return ''

  const full = sections.join(`\n${HUNK_SEPARATOR}\n`)
  if (Buffer.byteLength(full, 'utf8') <= TWO_FILE_SNIPPET_MAX_BYTES) return full

  const lines = full.split('\n')
  const keptLines: string[] = []
  let bytes = 0
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + (keptLines.length > 0 ? 1 : 0)
    if (bytes + lineBytes > TWO_FILE_SNIPPET_MAX_BYTES) break
    keptLines.push(line)
    bytes += lineBytes
  }
  if (keptLines.length === 0) {
    const prefix = truncateUtf8(lines[0]!, TWO_FILE_SNIPPET_MAX_BYTES)
    const omitted = lines.length
    return `${prefix}\n\n[${omitted} ${plural(omitted, 'line')} truncated]`
  }
  const omitted = lines.length - keptLines.length
  return `${keptLines.join('\n')}\n\n[${omitted} ${plural(omitted, 'line')} truncated]`
}


const DESANITIZATION_TABLE: Array<[sanitized: string, original: string]> = [
  ['<fnr>', '<function_results>'],
  ['<n>', '<name>'],
  ['</n>', '</name>'],
  ['<o>', '<output>'],
  ['</o>', '</output>'],
  ['<e>', '<error>'],
  ['</e>', '</error>'],
  ['<s>', '<system>'],
  ['</s>', '</system>'],
  ['<r>', '<result>'],
  ['</r>', '</result>'],
  ['< META_START >', '<META_START>'],
  ['< META_END >', '<META_END>'],
  ['< EOT >', '<EOT>'],
  ['< META >', '<META>'],
  ['< SOS >', '<SOS>'],
  ['\n\nH:', '\n\nHuman:'],
  ['\n\nA:', '\n\nAssistant:'],
]

function applyDesanitization(s: string): string {
  let result = s
  for (const [sanitized, original] of DESANITIZATION_TABLE) {
    result = result.replaceAll(sanitized, original)
  }
  return result
}


type FileEditsInput = {
  file_path: string
  edits: Array<{ old_string?: string; new_string?: string; replace_all?: boolean }>
}

export function normalizeFileEditInput<T extends FileEditsInput>(input: T): T {
  const { file_path, edits } = input
  if (edits.length === 0) return input

  let fileContent: string
  try {
    fileContent = readFileSyncCached(expandPath(file_path))
  } catch (err) {
    if (!isENOENT(err)) logError(err)
    return input
  }

  const normalizedEdits = edits.map(edit => {
    if (edit.old_string === undefined || edit.new_string === undefined) return edit
    if (fileContent.includes(edit.old_string)) return edit
    const desanitizedOld = applyDesanitization(edit.old_string)
    if (fileContent.includes(desanitizedOld)) {
      return {
        ...edit,
        old_string: desanitizedOld,
        new_string: applyDesanitization(edit.new_string),
      }
    }
    return edit
  })
  return { ...input, edits: normalizedEdits }
}


function editsLiterallyEqual(edits1: FileEdit[], edits2: FileEdit[]): boolean {
  if (edits1.length !== edits2.length) return false
  for (let i = 0; i < edits1.length; i++) {
    const first = edits1[i]!
    const second = edits2[i]!
    if (
      first.old_string !== second.old_string ||
      first.new_string !== second.new_string ||
      first.replace_all !== second.replace_all
    ) {
      return false
    }
  }
  return true
}

function applyEditsOutcome(
  edits: FileEdit[],
  originalContent: string,
): { ok: true; content: string } | { ok: false; error: string } {
  try {
    const { updatedFile } = getPatchForEdits({
      filePath: '',
      fileContents: originalContent,
      edits,
    })
    return { ok: true, content: updatedFile }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function areFileEditsEquivalent(
  edits1: FileEdit[],
  edits2: FileEdit[],
  originalContent: string,
): boolean {
  const first = applyEditsOutcome(edits1, originalContent)
  const second = applyEditsOutcome(edits2, originalContent)
  if (first.ok && second.ok) return first.content === second.content
  if (!first.ok && !second.ok) return first.error === second.error
  return false
}

type FileEditsComparable = { file_path: string; edits: FileEdit[] }

export function areFileEditsInputsEquivalent(
  input1: FileEditsComparable,
  input2: FileEditsComparable,
): boolean {
  if (input1.file_path !== input2.file_path) return false
  if (editsLiterallyEqual(input1.edits, input2.edits)) return true
  let originalContent: string
  try {
    originalContent = readFileSyncCached(input1.file_path)
  } catch (err) {
    if (!isENOENT(err)) throw err
    originalContent = ''
  }
  return areFileEditsEquivalent(input1.edits, input2.edits, originalContent)
}
