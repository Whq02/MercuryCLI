
import * as path from 'node:path'
import {
  isSupportedSourceFile,
  loadTs,
  parseSource,
  resolveStructureTypescript,
  type TsModule,
} from '../structure/tsFacility.js'

type BlockResolution =
  | { ok: true; startLine: number; endLine: number; kindLabel: string }
  | {
      ok: false
      code: 'unsupported-language' | 'parse-error' | 'no-block' | 'single-line'
      reason: string
    }

export function resolveBlockAt(filePath: string, content: string, line: number): BlockResolution {
  if (!isSupportedSourceFile(filePath)) {
    return {
      ok: false,
      code: 'unsupported-language',
      reason: `block ops resolve TS-family files only (${path.extname(filePath) || 'no extension'} is not parsed) — use explicit line ranges`,
    }
  }
  const resolution = resolveStructureTypescript(path.dirname(filePath))
  if (resolution.state !== 'ok') {
    return {
      ok: false,
      code: 'unsupported-language',
      reason: `no typescript parser facility: ${resolution.note} — use explicit line ranges`,
    }
  }
  let ts: TsModule
  try {
    ts = loadTs(resolution.modulePath)
  } catch (e) {
    return { ok: false, code: 'unsupported-language', reason: (e as Error).message }
  }
  const { sourceFile, parseErrors } = parseSource(ts, filePath, content)
  if (parseErrors.length > 0) {
    return {
      ok: false,
      code: 'parse-error',
      reason: `the file does not parse (${parseErrors[0]}) — block anchors never guess over a broken tree; use explicit line ranges`,
    }
  }

  let row = 1
  const rows = sourceFile.getLineStarts().map(start => {
    if (start > 0 && content[start - 1] === '\n') row++
    return row
  })
  const lineOf = (pos: number): number => rows[sourceFile.getLineAndCharacterOfPosition(pos).line]!

  let found: { start: number; end: number; kind: string } | null = null
  const visit = (node: import('typescript').Node): void => {
    if (found) return
    const start = node.getStart(sourceFile)
    const startLine = lineOf(start)
    if (startLine === line && node !== sourceFile) {
      found = { start, end: node.getEnd(), kind: ts.SyntaxKind[node.kind] ?? String(node.kind) }
      return
    }
    if (startLine > line) return
    node.forEachChild(visit)
  }
  sourceFile.forEachChild(visit)

  if (!found) {
    return {
      ok: false,
      code: 'no-block',
      reason: `no syntactic node OPENS at line ${line} (a closing line, a blank, or mid-node) — block anchors take the block's first line; use explicit line ranges otherwise`,
    }
  }
  const hit = found as { start: number; end: number; kind: string }
  const startLine = lineOf(hit.start)
  const endLine = lineOf(hit.end)
  if (startLine === endLine) {
    return {
      ok: false,
      code: 'single-line',
      reason: `the node at line ${line} (${hit.kind}) is single-line — use the explicit-line ops (replace ${line})`,
    }
  }
  const before = content.slice(content.lastIndexOf('\n', hit.start - 1) + 1, hit.start)
  const next = content.indexOf('\n', hit.end)
  const after = content.slice(hit.end, next === -1 ? undefined : next)
  if (before.trim() !== '' || after.trim() !== '') {
    return {
      ok: false,
      code: 'no-block',
      reason: `the node at line ${line} (${hit.kind}) shares a line with other text — use an exact edit instead`,
    }
  }
  return { ok: true, startLine, endLine, kindLabel: hit.kind }
}
