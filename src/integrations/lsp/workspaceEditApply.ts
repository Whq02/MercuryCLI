import { pathToFileURL } from 'node:url'
import { documentPath } from '../../platform/host-os/paths.js'

interface LspPositionLike {
  line: number
  character: number
}
export interface LspRangeLike {
  start: LspPositionLike
  end: LspPositionLike
}
export interface LspTextEditLike {
  range: LspRangeLike
  newText: string
}

export interface WorkspaceEditLike {
  changes?: Record<string, LspTextEditLike[]>
  documentChanges?: unknown[]
}

export interface NormalizedFileEdits {
  uri: string
  edits: LspTextEditLike[]
  create?: boolean
}

interface NormalizeOptions {
  allowCreate?: boolean
}

type NormalizeResult =
  | { ok: true; files: NormalizedFileEdits[] }
  | { ok: false; reason: string }

function canonicalFileUri(uri: string): string | undefined {
  const url = URL.parse(uri)
  if (url?.protocol !== 'file:' || url.host !== '' || !/^\/[a-z](?::|%3a)\//i.test(url.pathname)) return uri
  const path = documentPath(uri)
  return path === uri ? undefined : pathToFileURL(path).href
}

function malformedUri(uri: string): NormalizeResult {
  return { ok: false, reason: `malformed file URI ${JSON.stringify(uri)}: apply refused` }
}

export function normalizeWorkspaceEdit(
  edit: WorkspaceEditLike | null | undefined,
  options: NormalizeOptions = {},
): NormalizeResult {
  if (!edit) return { ok: false, reason: 'server returned no edit' }
  const byUri = new Map<string, LspTextEditLike[]>()
  const created = new Set<string>()

  const add = (own: string, edits: LspTextEditLike[]) => {
    const list = byUri.get(own) ?? []
    list.push(...edits)
    byUri.set(own, list)
  }

  for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
    if (!Array.isArray(edits)) continue
    const own = canonicalFileUri(uri)
    if (own === undefined) return malformedUri(uri)
    add(own, edits)
  }

  for (const change of edit.documentChanges ?? []) {
    if (!change || typeof change !== 'object') {
      return { ok: false, reason: 'malformed documentChanges entry' }
    }
    const c = change as {
      kind?: string
      uri?: string
      textDocument?: { uri?: string }
      edits?: LspTextEditLike[]
    }
    if (typeof c.kind === 'string') {
      if (c.kind === 'create' && options.allowCreate === true && typeof c.uri === 'string') {
        const own = canonicalFileUri(c.uri)
        if (own === undefined) return malformedUri(c.uri)
        created.add(own)
        if (!byUri.has(own)) byUri.set(own, [])
        continue
      }
      return {
        ok: false,
        reason: `resource operation '${c.kind}' not supported: apply refused (only moveSymbol creates files and only pathRename moves them)`,
      }
    }
    if (!c.textDocument?.uri || !Array.isArray(c.edits)) {
      return { ok: false, reason: 'malformed TextDocumentEdit entry' }
    }
    const own = canonicalFileUri(c.textDocument.uri)
    if (own === undefined) return malformedUri(c.textDocument.uri)
    add(own, c.edits)
  }

  const files = [...byUri.entries()]
    .map(([uri, edits]) => ({ uri, edits: collapseRepeatedEdits(edits), ...(created.has(uri) ? { create: true } : {}) }))
    .filter(f => f.edits.length > 0 || f.create === true)
  if (files.length === 0) {
    return { ok: false, reason: 'edit set is empty — nothing to apply' }
  }
  return { ok: true, files }
}

function collapseRepeatedEdits(edits: LspTextEditLike[]): LspTextEditLike[] {
  const seen = new Set<string>()
  const kept: LspTextEditLike[] = []
  for (const edit of edits) {
    const { start, end } = edit.range
    if (start.line !== end.line || start.character !== end.character) {
      const key = `${start.line}:${start.character}-${end.line}:${end.character}\u0000${edit.newText}`
      if (seen.has(key)) continue
      seen.add(key)
    }
    kept.push(edit)
  }
  return kept
}

function lineStartsOf(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch === 10) starts.push(i + 1)
    else if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i++
      starts.push(i + 1)
    }
  }
  return starts
}

function offsetAtPosition(text: string, pos: LspPositionLike): number {
  const starts = lineStartsOf(text)
  if (pos.line < 0) return 0
  if (pos.line >= starts.length) return text.length
  const lineStart = starts[pos.line] ?? text.length
  let lineEnd = pos.line + 1 < starts.length ? (starts[pos.line + 1] ?? text.length) : text.length
  while (lineEnd > lineStart && (text[lineEnd - 1] === '\n' || text[lineEnd - 1] === '\r')) lineEnd--
  return Math.min(lineStart + Math.max(0, pos.character), lineEnd)
}

type ApplyResult =
  | { ok: true; text: string; editCount: number }
  | { ok: false; reason: string }

export function applyEditsToText(
  text: string,
  edits: LspTextEditLike[],
): ApplyResult {
  const resolved = edits.map(e => ({
    start: offsetAtPosition(text, e.range.start),
    end: offsetAtPosition(text, e.range.end),
    newText: e.newText,
  }))
  for (const r of resolved) {
    if (r.end < r.start) {
      return { ok: false, reason: 'edit has end before start' }
    }
  }
  const ordered = [...resolved].sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]!
    const cur = ordered[i]!
    if (cur.start < prev.end) {
      return {
        ok: false,
        reason: `overlapping edits at offsets ${prev.start}-${prev.end} and ${cur.start}-${cur.end} — apply refused`,
      }
    }
  }
  let out = text
  for (let i = ordered.length - 1; i >= 0; i--) {
    const e = ordered[i]!
    out = out.slice(0, e.start) + e.newText + out.slice(e.end)
  }
  return { ok: true, text: out, editCount: ordered.length }
}

const PREVIEW_MAX_LINES_PER_FILE = 40
const PREVIEW_MAX_TOTAL_LINES = 200
const EDIT_ROWS_CAP = 500

export interface EditRow {
  file: string
  range: LspRangeLike
  before: string
  after: string
}

export function editRowsOf(
  files: NormalizedFileEdits[],
  textForUri: (uri: string) => string | undefined,
  displayPath: (uri: string) => string,
): { rows: EditRow[]; omitted: number } {
  const rows: EditRow[] = []
  let omitted = 0
  for (const file of files) {
    const text = textForUri(file.uri) ?? ''
    for (const edit of file.edits) {
      if (rows.length >= EDIT_ROWS_CAP) {
        omitted++
        continue
      }
      const start = offsetAtPosition(text, edit.range.start)
      const end = offsetAtPosition(text, edit.range.end)
      rows.push({
        file: displayPath(file.uri),
        range: {
          start: { line: edit.range.start.line + 1, character: edit.range.start.character + 1 },
          end: { line: edit.range.end.line + 1, character: edit.range.end.character + 1 },
        },
        before: text.slice(start, end),
        after: edit.newText,
      })
    }
  }
  return { rows, omitted }
}

export function formatEditPreview(
  files: NormalizedFileEdits[],
  textForUri: (uri: string) => string | undefined,
  displayPath: (uri: string) => string,
): string {
  const lines: string[] = []
  let totalEdits = 0
  let shownLines = 0
  for (const file of files) {
    totalEdits += file.edits.length
    const text = textForUri(file.uri)
    const header = `${displayPath(file.uri)} — ${file.edits.length} edit${file.edits.length === 1 ? '' : 's'}${file.create === true ? ' (new file)' : ''}`
    lines.push(header)
    shownLines++
    if (text === undefined) {
      lines.push('  (unreadable — will be re-verified at apply)')
      shownLines++
      continue
    }
    let shownForFile = 0
    for (const edit of file.edits) {
      if (
        shownForFile >= PREVIEW_MAX_LINES_PER_FILE ||
        shownLines >= PREVIEW_MAX_TOTAL_LINES
      ) {
        const remaining = file.edits.length - shownForFile
        if (remaining > 0) lines.push(`  … ${remaining} more in this file`)
        shownLines++
        break
      }
      const start = offsetAtPosition(text, edit.range.start)
      const end = offsetAtPosition(text, edit.range.end)
      const before = text.slice(start, end).replace(/\n/g, '\\n')
      const after = edit.newText.replace(/\n/g, '\\n')
      lines.push(
        `  :${edit.range.start.line + 1}:${edit.range.start.character + 1}-${edit.range.end.line + 1}:${edit.range.end.character + 1}  ${truncate(before, 72)} → ${truncate(after, 72)}`,
      )
      shownForFile++
      shownLines++
    }
  }
  lines.unshift(
    `${totalEdits} edit${totalEdits === 1 ? '' : 's'} across ${files.length} file${files.length === 1 ? '' : 's'}:`,
  )
  return lines.join('\n')
}

function truncate(s: string, max: number): string {
  if (s === '') return '∅'
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}
