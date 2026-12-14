
import { isEnvTruthy } from '../../../platform/environment/envUtils.js'
import { changeSetEnabled } from './changeSetContracts.js'
import { parseAnchor } from './snapshotAnchor.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'

export function anchorPatchEnabled(): boolean {
  return changeSetEnabled() && isEnvTruthy(flagEnv('MERCURY_ANCHOR_PATCH'))
}


export const ANCHOR_PATCH_BOUNDS = {
  maxPatchLines: 20_000,
  maxBodyLinesPerOp: 5_000,
  maxBodyLinesTotal: 10_000,
  maxOpsTotal: 256,
  maxRegisterName: 24,
} as const


type AnchorPatchRange = { start: number; end: number }

export type AnchorPatchOp =
  | { kind: 'replace'; range: AnchorPatchRange; body: string[]; line: number }
  | { kind: 'replace-block'; at: number; body: string[]; line: number }
  | { kind: 'insert'; after: number | 'end'; body: string[]; line: number }
  | { kind: 'insert-after-block'; at: number; body: string[]; line: number }
  | { kind: 'prepend'; before: number | 'start'; body: string[]; line: number }
  | { kind: 'delete'; range: AnchorPatchRange; line: number }
  | { kind: 'cut'; range: AnchorPatchRange; register: string | null; line: number }
  | {
      kind: 'paste'
      register: string | null
      placement: { at: 'after'; line: number } | { at: 'over'; range: AnchorPatchRange }
      line: number
    }
  | { kind: 'move-to'; newPath: string; line: number }
  | { kind: 'delete-file'; line: number }

export interface AnchorPatchSection {
  path: string
  anchor: string
  create?: string[]
  ops: AnchorPatchOp[]
  line: number
}

interface AnchorPatchWarning {
  code:
    | 'fence-stripped'
    | 'header-extra-ignored'
    | 'range-spelling'
    | 'trailing-space'
  line: number
  message: string
}

type AnchorPatchErrorCode =
  | 'empty'
  | 'too-large'
  | 'no-section'
  | 'bad-header'
  | 'unknown-op'
  | 'bad-range'
  | 'body-missing'
  | 'body-not-allowed'
  | 'unified-diff'
  | 'bad-register'
  | 'register-collision'
  | 'register-empty'
  | 'ops-after-file-op'
  | 'file-op-conflict'
  | 'anchor-conflict'
  | 'amplification'

interface AnchorPatchError {
  ok: false
  code: AnchorPatchErrorCode
  line: number
  message: string
}

export interface AnchorPatchParse {
  ok: true
  sections: AnchorPatchSection[]
  warnings: AnchorPatchWarning[]
  cutRegisters: Map<string, number>
  storeReads: Set<string>
}

type AnchorPatchParseResult = AnchorPatchParse | AnchorPatchError

const REGISTER_RE = /^[a-z][a-z0-9_-]{0,23}$/
const RESERVED_REGISTERS = new Set(['after', 'over', 'into', 'start', 'end'])

const UNIFIED_DIFF_TEACHING =
  'this looks like a unified diff — the patch dialect never carries before/after diff rows. ' +
  'Spell edits as ops (replace/insert/delete/cut/paste) with body rows of FINAL content, each prefixed "| ".'

function err(code: AnchorPatchErrorCode, line: number, message: string): AnchorPatchError {
  return { ok: false, code, line, message }
}

function parseRange(
  token: string,
  patchLine: number,
  warnings: AnchorPatchWarning[],
): AnchorPatchRange | AnchorPatchError {
  let t = token
  for (const [alt, spelling] of [
    ['–', 'en dash'],
    ['..', 'double dot'],
  ] as const) {
    if (t.includes(alt)) {
      t = t.split(alt).join('-')
      warnings.push({
        code: 'range-spelling',
        line: patchLine,
        message: `range '${token}' used a ${spelling} — canonical is 'N-M'`,
      })
    }
  }
  const m = /^(\d+)(?:-(\d+))?$/.exec(t)
  if (!m) {
    return err('bad-range', patchLine, `'${token}' is not a line or range — use "N" or "N-M" (1-based, inclusive)`)
  }
  const start = Number(m[1])
  const end = m[2] !== undefined ? Number(m[2]) : start
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1) {
    return err('bad-range', patchLine, `'${token}': lines are 1-based positive integers`)
  }
  if (end < start) {
    return err('bad-range', patchLine, `range '${token}' ends before it starts`)
  }
  return { start, end }
}

function looksLikeUnifiedDiff(line: string): boolean {
  return (
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('@@ ') ||
    /^[+-](?![0-9])/.test(line)
  )
}

function parseRegisterName(token: string, patchLine: number): string | AnchorPatchError {
  if (!REGISTER_RE.test(token) || RESERVED_REGISTERS.has(token)) {
    return err(
      'bad-register',
      patchLine,
      `'${token}' is not a register name — lowercase [a-z][a-z0-9_-]{0,${ANCHOR_PATCH_BOUNDS.maxRegisterName - 1}}, not a keyword`,
    )
  }
  return token
}

function patchBounds(rawLines: string[], warnings: AnchorPatchWarning[]): { startIdx: number; endIdx: number } | AnchorPatchError {
  if (rawLines.length > ANCHOR_PATCH_BOUNDS.maxPatchLines) {
    return err(
      'too-large',
      0,
      `the patch has ${rawLines.length} lines — the cap is ${ANCHOR_PATCH_BOUNDS.maxPatchLines}; split it`,
    )
  }

  let startIdx = 0
  let endIdx = rawLines.length - 1
  while (startIdx <= endIdx && rawLines[startIdx]!.trim() === '') startIdx++
  while (endIdx >= startIdx && rawLines[endIdx]!.trim() === '') endIdx--
  if (startIdx <= endIdx && /^```[a-zA-Z-]*\s*$/.test(rawLines[startIdx]!.trim())) {
    if (endIdx === startIdx || rawLines[endIdx]!.trim() !== '```') {
      return err('bad-header', endIdx + 1, 'a code fence must enclose the entire patch — send all operations as one bare patch')
    }
    warnings.push({
      code: 'fence-stripped',
      line: startIdx + 1,
      message: 'code fence stripped — emit the bare patch, no ``` wrapper',
    })
    startIdx++
    endIdx--
  }
  if (startIdx > endIdx) return err('empty', 0, 'the patch is empty — nothing to parse')
  return { startIdx, endIdx }
}

export function parseAnchorPatch(patchText: string): AnchorPatchParseResult {
  const warnings: AnchorPatchWarning[] = []
  const rawLines = patchText.split(/\r?\n/)
  const bounds = patchBounds(rawLines, warnings)
  if ('ok' in bounds) return bounds
  const { startIdx, endIdx } = bounds

  const sections: AnchorPatchSection[] = []
  const cutRegisters = new Map<string, number>()
  const storeReads = new Set<string>()
  let current: AnchorPatchSection | null = null
  let bodyTarget: { body: string[]; opLine: number; kind: string } | null = null
  let totalOps = 0
  let totalBodyLines = 0

  const flushBody = (): AnchorPatchError | null => {
    if (bodyTarget && bodyTarget.body.length === 0) {
      return err(
        'body-missing',
        bodyTarget.opLine,
        `${bodyTarget.kind} needs at least one "| " body row — to remove lines use delete/cut instead`,
      )
    }
    bodyTarget = null
    return null
  }

  for (let i = startIdx; i <= endIdx; i++) {
    const lineNo = i + 1
    const raw = rawLines[i]!

    if (raw === '|') {
      if (!bodyTarget) return err('unknown-op', lineNo, 'body row with no preceding body-taking op')
      bodyTarget.body.push('')
      totalBodyLines++
      if (bodyTarget.body.length > ANCHOR_PATCH_BOUNDS.maxBodyLinesPerOp) {
        return err('amplification', lineNo, `one op's body exceeds ${ANCHOR_PATCH_BOUNDS.maxBodyLinesPerOp} rows`)
      }
      if (totalBodyLines > ANCHOR_PATCH_BOUNDS.maxBodyLinesTotal) {
        return err('amplification', lineNo, `the patch carries more than ${ANCHOR_PATCH_BOUNDS.maxBodyLinesTotal} body rows — split it`)
      }
      continue
    }
    if (raw.startsWith('| ') || raw === '| ') {
      if (!bodyTarget) return err('unknown-op', lineNo, 'body row with no preceding body-taking op')
      bodyTarget.body.push(raw.slice(2))
      totalBodyLines++
      if (bodyTarget.body.length > ANCHOR_PATCH_BOUNDS.maxBodyLinesPerOp) {
        return err('amplification', lineNo, `one op's body exceeds ${ANCHOR_PATCH_BOUNDS.maxBodyLinesPerOp} rows`)
      }
      if (totalBodyLines > ANCHOR_PATCH_BOUNDS.maxBodyLinesTotal) {
        return err('amplification', lineNo, `the patch carries more than ${ANCHOR_PATCH_BOUNDS.maxBodyLinesTotal} body rows — split it`)
      }
      continue
    }
    if (raw.startsWith('|')) {
      return err(
        'unknown-op',
        lineNo,
        `body rows are '| <content>' (marker + ONE space) — '${raw.slice(0, 20)}' is missing the space`,
      )
    }

    const trimmedEnd = raw.replace(/\s+$/, '')
    if (trimmedEnd !== raw) {
      warnings.push({ code: 'trailing-space', line: lineNo, message: 'trailing whitespace on an op line ignored' })
    }
    const line = trimmedEnd.trim()
    if (line === '') {
      continue
    }

    if (looksLikeUnifiedDiff(line)) {
      return err('unified-diff', lineNo, UNIFIED_DIFF_TEACHING)
    }

    const tokens = line.split(/\s+/)
    const op = tokens[0]!

    if (op === 'create') {
      const flushErr = flushBody()
      if (flushErr) return flushErr
      if (tokens.length !== 2) return err('bad-header', lineNo, 'create takes one space-free path and no anchor')
      const body: string[] = []
      current = { path: tokens[1]!, anchor: '', create: body, ops: [], line: lineNo }
      sections.push(current)
      bodyTarget = { body, opLine: lineNo, kind: op }
      continue
    }
    if (op === 'file') {
      const flushErr = flushBody()
      if (flushErr) return flushErr
      if (tokens.length < 3) {
        return err(
          'bad-header',
          lineNo,
          `a section header is 'file <path> <anchor>' — got '${line.slice(0, 60)}'`,
        )
      }
      const anchor = tokens[tokens.length - 1]!
      if (!parseAnchor(anchor)) {
        return err(
          'bad-header',
          lineNo,
          `'${anchor}' is not an anchor — use the exact "(anchor: …)" value from your Read of the file`,
        )
      }
      if (tokens.length > 3) {
        return err(
          'bad-header',
          lineNo,
          `a section header is 'file <path> <anchor>' with a space-free path — paths with spaces are not supported by the dialect; use the JSON changes form`,
        )
      }
      const path = tokens[1]!
      current = { path, anchor, ops: [], line: lineNo }
      sections.push(current)
      continue
    }

    if (!current) {
      return err(
        'no-section',
        lineNo,
        `content before the first 'file' header: '${line.slice(0, 40)}' — every patch starts with 'file <path> <anchor>'`,
      )
    }

    if (current.create) return err('file-op-conflict', lineNo, 'create takes only body rows')
    const lastOp = current.ops[current.ops.length - 1]
    if (lastOp && (lastOp.kind === 'delete-file' || lastOp.kind === 'move-to')) {
      return err(
        'ops-after-file-op',
        lineNo,
        `'${op}' after ${lastOp.kind} — a file op ends its section; start the next 'file' section`,
      )
    }

    const flushErr = flushBody()
    if (flushErr) return flushErr

    totalOps++
    if (totalOps > ANCHOR_PATCH_BOUNDS.maxOpsTotal) {
      return err('amplification', lineNo, `the patch carries more than ${ANCHOR_PATCH_BOUNDS.maxOpsTotal} ops — split it`)
    }

    switch (op) {
      case 'replace': {
        if (tokens.length !== 2) return err('bad-range', lineNo, `replace takes one line/range — 'replace <N|N-M>'`)
        const range = parseRange(tokens[1]!, lineNo, warnings)
        if ('ok' in range) return range
        const parsed: AnchorPatchOp = { kind: 'replace', range, body: [], line: lineNo }
        current.ops.push(parsed)
        bodyTarget = { body: parsed.body, opLine: lineNo, kind: 'replace' }
        break
      }
      case 'replace-block': {
        if (tokens.length !== 2 || !/^\d+$/.test(tokens[1]!)) {
          return err('bad-range', lineNo, `replace-block takes one line — 'replace-block <N>' (the block's OPENING line)`)
        }
        const parsed: AnchorPatchOp = { kind: 'replace-block', at: Number(tokens[1]), body: [], line: lineNo }
        current.ops.push(parsed)
        bodyTarget = { body: parsed.body, opLine: lineNo, kind: 'replace-block' }
        break
      }
      case 'insert': {
        if (tokens.length !== 2) return err('bad-range', lineNo, `insert takes one anchor — 'insert <N|end>'`)
        let after: number | 'end'
        if (tokens[1] === 'end') after = 'end'
        else {
          const range = parseRange(tokens[1]!, lineNo, warnings)
          if ('ok' in range) return range
          if (range.end !== range.start) {
            return err('bad-range', lineNo, `insert takes a single anchor line, not a range — 'replace ${range.start}-${range.end}' rewrites those lines, or 'insert ${range.end}' adds after one line`)
          }
          after = range.start
        }
        const parsed: AnchorPatchOp = { kind: 'insert', after, body: [], line: lineNo }
        current.ops.push(parsed)
        bodyTarget = { body: parsed.body, opLine: lineNo, kind: 'insert' }
        break
      }
      case 'insert-after-block': {
        if (tokens.length !== 2 || !/^\d+$/.test(tokens[1]!)) {
          return err('bad-range', lineNo, `insert-after-block takes one line — 'insert-after-block <N>'`)
        }
        const parsed: AnchorPatchOp = { kind: 'insert-after-block', at: Number(tokens[1]), body: [], line: lineNo }
        current.ops.push(parsed)
        bodyTarget = { body: parsed.body, opLine: lineNo, kind: 'insert-after-block' }
        break
      }
      case 'prepend': {
        if (tokens.length !== 2) return err('bad-range', lineNo, `prepend takes one anchor — 'prepend <N|start>'`)
        let before: number | 'start'
        if (tokens[1] === 'start') before = 'start'
        else {
          const range = parseRange(tokens[1]!, lineNo, warnings)
          if ('ok' in range) return range
          if (range.end !== range.start) {
            return err('bad-range', lineNo, `prepend takes a single anchor line, not a range — 'replace ${range.start}-${range.end}' rewrites those lines, or 'prepend ${range.start}' adds before one line`)
          }
          before = range.start
        }
        const parsed: AnchorPatchOp = { kind: 'prepend', before, body: [], line: lineNo }
        current.ops.push(parsed)
        bodyTarget = { body: parsed.body, opLine: lineNo, kind: 'prepend' }
        break
      }
      case 'delete': {
        if (tokens.length !== 2) return err('bad-range', lineNo, `delete takes one line/range — 'delete <N|N-M>'`)
        const range = parseRange(tokens[1]!, lineNo, warnings)
        if ('ok' in range) return range
        current.ops.push({ kind: 'delete', range, line: lineNo })
        break
      }
      case 'cut': {
        if (tokens.length !== 2 && !(tokens.length === 4 && tokens[2] === 'into')) {
          return err('bad-range', lineNo, `cut is 'cut <N|N-M>' or 'cut <N|N-M> into <register>'`)
        }
        const range = parseRange(tokens[1]!, lineNo, warnings)
        if ('ok' in range) return range
        let register: string | null = null
        if (tokens.length === 4) {
          const name = parseRegisterName(tokens[3]!, lineNo)
          if (typeof name !== 'string') return name
          register = name
        }
        const regKey = register ?? ''
        if (cutRegisters.has(regKey)) {
          return err(
            'register-collision',
            lineNo,
            register
              ? `register '${register}' is cut twice in one patch — one cut per register`
              : `two anonymous cuts in one patch — name the registers ('cut … into <name>')`,
          )
        }
        cutRegisters.set(regKey, sections.length - 1)
        current.ops.push({ kind: 'cut', range, register, line: lineNo })
        break
      }
      case 'paste': {
        let register: string | null = null
        let rest = tokens.slice(1)
        if (rest.length === 3) {
          const name = parseRegisterName(rest[0]!, lineNo)
          if (typeof name !== 'string') return name
          register = name
          rest = rest.slice(1)
        }
        if (rest.length !== 2 || (rest[0] !== 'after' && rest[0] !== 'over')) {
          return err(
            'bad-range',
            lineNo,
            `paste is 'paste [<register>] after <N>' or 'paste [<register>] over <N|N-M>'`,
          )
        }
        const range = parseRange(rest[1]!, lineNo, warnings)
        if ('ok' in range) return range
        if (rest[0] === 'after' && range.end !== range.start) {
          return err('bad-range', lineNo, `paste … after takes a single line, not a range`)
        }
        current.ops.push({
          kind: 'paste',
          register,
          placement:
            rest[0] === 'after' ? { at: 'after', line: range.start } : { at: 'over', range },
          line: lineNo,
        })
        if (register !== null && !cutRegisters.has(register)) storeReads.add(register)
        break
      }
      case 'move-to': {
        if (tokens.length !== 2) {
          return err('file-op-conflict', lineNo, `move-to takes one space-free destination path — 'move-to <path>'`)
        }
        if (current.ops.some(o => o.kind === 'move-to' || o.kind === 'delete-file')) {
          return err('file-op-conflict', lineNo, `this section already carries a file op — one move-to/delete-file per file`)
        }
        current.ops.push({ kind: 'move-to', newPath: tokens[1]!, line: lineNo })
        break
      }
      case 'delete-file': {
        if (tokens.length !== 1) return err('file-op-conflict', lineNo, `delete-file takes no arguments`)
        if (current.ops.length > 0) {
          return err(
            'file-op-conflict',
            lineNo,
            `delete-file must be the ONLY op in its section — deleting a file discards its edits`,
          )
        }
        current.ops.push({ kind: 'delete-file', line: lineNo })
        break
      }
      default:
        return err(
          'unknown-op',
          lineNo,
          `unknown op '${op}' — ops: replace, replace-block, insert, insert-after-block, prepend, delete, cut, paste, move-to, delete-file`,
        )
    }
  }
  const flushErr = flushBody()
  if (flushErr) return flushErr

  return patchAnswer(sections, warnings, cutRegisters, storeReads)
}

function patchAnswer(sections: AnchorPatchSection[], warnings: AnchorPatchWarning[], cutRegisters: Map<string, number>, storeReads: Set<string>): AnchorPatchParseResult {
  if (sections.length === 0) return err('empty', 0, 'the patch names no file sections')
  for (const section of sections) {
    if (!section.create && section.ops.length === 0) {
      return err('bad-header', section.line, `section '${section.path}' carries no ops`)
    }
  }

  for (const section of sections) {
    for (const op of section.ops) {
      if (op.kind === 'paste' && op.register === null && !cutRegisters.has('')) {
        return err(
          'register-empty',
          op.line,
          `anonymous paste with no anonymous cut in this patch — cut first, or name a session register`,
        )
      }
    }
  }

  const anchorsByPath = new Map<string, { anchor: string; line: number }>()
  for (const section of sections) {
    const prior = anchorsByPath.get(section.path)
    if (prior && prior.anchor !== section.anchor) {
      return err(
        'anchor-conflict',
        section.line,
        `'${section.path}' appears with two different anchors — all sections for one file address ONE snapshot`,
      )
    }
    if (!prior) anchorsByPath.set(section.path, { anchor: section.anchor, line: section.line })
  }

  return { ok: true, sections, warnings, cutRegisters, storeReads }
}

export const ANCHOR_PATCH_TEACHING = `Patch dialect (the compact alternative to changes[]): pass patch: "…" instead of changes. One patch edits several files atomically.
  create <path>              new file from | rows (end with a bare | for a final newline)
  file <path> <anchor>       start a file section; <anchor> is the exact "(anchor: …)" value from your Read
  replace <N|N-M>            replace lines (1-based, inclusive) — body rows follow
  insert <N|end>             insert after line N; prepend <N|start> inserts before
  replace-block <N>          replace the whole syntactic block that OPENS at line N (TS-family files)
  insert-after-block <N>     insert after that block
  delete <N|N-M>             delete lines (no body)
  cut <N|N-M> into <reg>     delete lines into a named register
  paste <reg> after <N>      paste a register (also: paste <reg> over <N|N-M>) — cut in one file, paste in another to MOVE code across files
  move-to <path>             rename this file (after its line edits)
  delete-file                delete this file (sole op in its section)
Body rows: "| " + the final content, one row per line ("|" alone = a blank line). Never emit unified-diff (+/-/@@) rows.
All line numbers address the anchored snapshot you read — never the output of earlier ops in the same patch. On success the result returns a fresh anchor of the same reach per touched file (the whole file for fa:, the range for ra:) so the next patch can chain WITHOUT re-reading; a section whose stale anchor had to be relocated returns none.`
