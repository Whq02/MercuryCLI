#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withoutTrailingReminders } from '../lib/scriptedTurn.ts'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'read-outline-home-'))
process.env.MERCURY_BARE = '1'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'
process.env.BROWSER = '/usr/bin/true'
delete process.env.NODE_ENV

const { ReadTool } = await import('../../src/tools/read/ReadTool.ts')
const { EditTool } = await import('../../src/tools/edit/EditTool.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (!cond) failures++
  console.log(
    `  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? `${detail ? ` — ${detail.length > 600 ? `${detail.slice(0, 600)}…` : detail}` : ''} | fix the outline mode of the Read tool in src/tools/read/outline.ts (and its outline option in src/tools/read/ReadTool.ts); a failure on a Read or Edit step after an outline Read points at the read-state entry the outline path writes` : ''}`,
  )
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}

const fixtures = mkdtempSync(join(tmpdir(), 'read-outline-fixtures-'))

function makeContext() {
  return {
    readFileState: createFileStateCacheWithSizeLimit(100),
    userModified: false,
    updateFileHistoryState: () => {},
    dynamicSkillDirTriggers: new Set<string>(),
    nestedMemoryAttachmentTriggers: new Set<string>(),
    abortController: new AbortController(),
    messages: [],
    options: { tools: [] },
    getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext() }),
  } as never
}

let seq = 0
async function runRead(
  input: Record<string, unknown>,
  ctx = makeContext(),
): Promise<{ ok: true; text: string; data: Record<string, unknown> } | { ok: false; error: string }> {
  const schema = (ReadTool as { inputSchema: { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: unknown } } }).inputSchema
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: `schema rejected: ${JSON.stringify(parsed.error)}` }
  }
  const t = ReadTool as { validateInput?: Function; call: Function; mapToolResultToToolResultBlockParam: Function }
  if (t.validateInput) {
    const valid = await t.validateInput(parsed.data, ctx)
    if (valid && !valid.result) return { ok: false, error: String(valid.message) }
  }
  seq++
  try {
    const out = await t.call(
      parsed.data,
      ctx,
      null,
      { uuid: `00000000-0000-0000-0000-${String(seq).padStart(12, '0')}`, message: { id: `msg_ol_${seq}` } },
    )
    const block = t.mapToolResultToToolResultBlockParam(out.data, `toolu_ol_${seq}`)
    return { ok: true, text: typeof block.content === 'string' ? block.content : '', data: out.data }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function runEdit(
  input: Record<string, unknown>,
  ctx = makeContext(),
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const t = EditTool as { validateInput?: Function; call: Function; mapToolResultToToolResultBlockParam: Function }
  if (t.validateInput) {
    const valid = await t.validateInput(input, ctx)
    if (valid && !valid.result) return { ok: false, error: String(valid.message) }
  }
  seq++
  try {
    const out = await t.call(
      input,
      ctx,
      null,
      { uuid: `00000000-0000-0000-0000-${String(seq).padStart(12, '0')}`, message: { id: `msg_ed_${seq}` } },
    )
    const block = t.mapToolResultToToolResultBlockParam(out.data, `toolu_ed_${seq}`)
    return { ok: true, text: typeof block.content === 'string' ? block.content : '' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

const tsSource = [
  'import { EventEmitter } from "node:events"',
  '',
  'export interface TaskConfig {',
  '  retries: number',
  '  timeoutMs: number',
  '}',
  '',
  'export class TaskRunner extends EventEmitter {',
  '  private count = 0',
  '',
  '  async execute(cfg: TaskConfig): Promise<number> {',
  '    this.count += 1',
  '    const delay = cfg.timeoutMs * cfg.retries',
  '    return this.count + delay',
  '  }',
  '}',
  '',
  'export function computeTotal(a: number, b: number): number {',
  '  const sum = a + b',
  '  const scaled = sum * 10',
  '  return scaled',
  '}',
  '',
].join('\n')

const pySource = [
  'import os',
  '',
  'class Processor:',
  '    def __init__(self, prefix: str) -> None:',
  '        self.prefix = prefix',
  '        self.ready = True',
  '',
  '    def run(self, items: list[str]) -> int:',
  '        count = 0',
  '        for item in items:',
  '            count += len(item)',
  '        return count',
  '',
  'def summarize(values: list[int]) -> int:',
  '    total = sum(values)',
  '    return total',
  '',
].join('\n')

const goSource = [
  'package worker',
  '',
  'import "fmt"',
  '',
  'type Pool struct {',
  '\tSize int',
  '\tName string',
  '}',
  '',
  'func (p *Pool) Run(job string) error {',
  '\tmsg := fmt.Sprintf("%s:%d:%s", p.Name, p.Size, job)',
  '\tfmt.Println(msg)',
  '\treturn nil',
  '}',
  '',
  'func Helper(x int, y int) int {',
  '\tz := x + y',
  '\treturn z * 2',
  '}',
  '',
].join('\n')

section('O1. TypeScript, Python and Go outline mode through vendored tree-sitter grammars')
{
  const tsPath = join(fixtures, 'runner.ts')
  writeFileSync(tsPath, tsSource)
  const tsOutline = await runRead({ file_path: tsPath, outline: true })
  check('O1a TypeScript outline: schema accepts outline: true and call succeeds', tsOutline.ok, tsOutline.ok ? '' : tsOutline.error)
  check(
    'O1b TypeScript outline: keeps interface, class, method and function signatures with original line numbers while eliding bodies',
    tsOutline.ok &&
      tsOutline.text.includes('3\texport interface TaskConfig {') &&
      tsOutline.text.includes('8\texport class TaskRunner extends EventEmitter {') &&
      tsOutline.text.includes('11\t  async execute(cfg: TaskConfig): Promise<number> {') &&
      tsOutline.text.includes('18\texport function computeTotal(a: number, b: number): number {') &&
      tsOutline.text.includes('[elided body lines 12-14]') &&
      tsOutline.text.includes('[elided body lines 19-21]') &&
      !tsOutline.text.includes('const delay = cfg.timeoutMs') &&
      !tsOutline.text.includes('const scaled = sum * 10'),
    tsOutline.ok ? tsOutline.text : tsOutline.error,
  )

  const pyPath = join(fixtures, 'processor.py')
  writeFileSync(pyPath, pySource)
  const pyOutline = await runRead({ file_path: pyPath, outline: true })
  check('O1c Python outline: call succeeds', pyOutline.ok, pyOutline.ok ? '' : pyOutline.error)
  check(
    'O1d Python outline: keeps class and def signatures with original line numbers while eliding method and function bodies',
    pyOutline.ok &&
      pyOutline.text.includes('3\tclass Processor:') &&
      pyOutline.text.includes('4\t    def __init__(self, prefix: str) -> None:') &&
      pyOutline.text.includes('8\t    def run(self, items: list[str]) -> int:') &&
      pyOutline.text.includes('14\tdef summarize(values: list[int]) -> int:') &&
      pyOutline.text.includes('[elided body lines 5-6]') &&
      pyOutline.text.includes('[elided body lines 9-12]') &&
      pyOutline.text.includes('[elided body lines 15-16]') &&
      !pyOutline.text.includes('count += len(item)') &&
      !pyOutline.text.includes('total = sum(values)'),
    pyOutline.ok ? pyOutline.text : pyOutline.error,
  )

  const goPath = join(fixtures, 'pool.go')
  writeFileSync(goPath, goSource)
  const goOutline = await runRead({ file_path: goPath, outline: true })
  check('O1e Go outline: call succeeds', goOutline.ok, goOutline.ok ? '' : goOutline.error)
  check(
    'O1f Go outline: keeps struct, method and function signatures with original line numbers while eliding bodies',
    goOutline.ok &&
      goOutline.text.includes('5\ttype Pool struct {') &&
      goOutline.text.includes('10\tfunc (p *Pool) Run(job string) error {') &&
      goOutline.text.includes('16\tfunc Helper(x int, y int) int {') &&
      goOutline.text.includes('[elided body lines 11-13]') &&
      goOutline.text.includes('[elided body lines 17-18]') &&
      !goOutline.text.includes('fmt.Sprintf') &&
      !goOutline.text.includes('z := x + y'),
    goOutline.ok ? goOutline.text : goOutline.error,
  )
}

section('O2. Control: plain Read without outline is byte-identical, and plain Read after outline is not stubbed as file_unchanged')
{
  const tsPath = join(fixtures, 'control.ts')
  writeFileSync(tsPath, tsSource)
  const plain = await runRead({ file_path: tsPath })
  const explicitFalse = await runRead({ file_path: tsPath, outline: false })
  check(
    'O2a plain Read returns all lines verbatim with no elision',
    plain.ok &&
      plain.text.includes('12\t    this.count += 1') &&
      plain.text.includes('20\t  const scaled = sum * 10') &&
      !plain.text.includes('[elided body'),
    plain.ok ? plain.text : plain.error,
  )
  check(
    'O2b Read with outline: false is byte-identical to plain Read with outline omitted',
    plain.ok && explicitFalse.ok && plain.text === explicitFalse.text,
    plain.ok && explicitFalse.ok ? `${plain.text.length} vs ${explicitFalse.text.length}` : 'call failed',
  )

  const sharedCtx = makeContext()
  const firstOutline = await runRead({ file_path: tsPath, outline: true }, sharedCtx)
  const secondPlain = await runRead({ file_path: tsPath }, sharedCtx)
  check(
    'O2c a full plain Read after an outline Read on the same context returns the full file (not file_unchanged)',
    firstOutline.ok &&
      secondPlain.ok &&
      secondPlain.data.type === 'text' &&
      secondPlain.text.includes('12\t    this.count += 1'),
    secondPlain.ok ? secondPlain.text : secondPlain.error,
  )

  const mdPath = join(fixtures, 'notes.md')
  writeFileSync(mdPath, '# Notes\n\nalpha line\nbeta line\n')
  const mdCtx = makeContext()
  const mdOutline = await runRead({ file_path: mdPath, outline: true }, mdCtx)
  const mdEdit = await runEdit({ file_path: mdPath, old_string: 'alpha line', new_string: 'alpha updated' }, mdCtx)
  check(
    'O2d an outline Read on a .md file (no grammar) falls back to a full plain read with full read evidence, so a subsequent Edit succeeds',
    mdOutline.ok && mdOutline.text.includes('(anchor: fa:') && mdEdit.ok,
    !mdOutline.ok ? mdOutline.error : !mdEdit.ok ? mdEdit.error : mdOutline.text,
  )

  const preserveCtx = makeContext()
  const tsPreservePath = join(fixtures, 'preserve.ts')
  writeFileSync(tsPreservePath, tsSource)
  process.env.MERCURY_CHANGE_RECEIPTS = '0'
  let fullFirst: Awaited<ReturnType<typeof runRead>>
  let outlineSecond: Awaited<ReturnType<typeof runRead>>
  let editThird: Awaited<ReturnType<typeof runEdit>>
  try {
    fullFirst = await runRead({ file_path: tsPreservePath }, preserveCtx)
    outlineSecond = await runRead({ file_path: tsPreservePath, outline: true }, preserveCtx)
    editThird = await runEdit(
      { file_path: tsPreservePath, old_string: '  const sum = a + b', new_string: '  const sum = a + b + 1' },
      preserveCtx,
    )
  } finally {
    delete process.env.MERCURY_CHANGE_RECEIPTS
  }
  check(
    'O2e a full plain Read followed by an outline Read preserves the non-partial readFileState entry so a subsequent Edit succeeds',
    fullFirst.ok &&
      outlineSecond.ok &&
      editThird.ok &&
      (preserveCtx as unknown as { readFileState: Map<string, { isPartialView?: boolean }> }).readFileState.get(tsPreservePath)?.isPartialView !== true,
    !editThird.ok ? editThird.error : 'readFileState was clobbered with isPartialView: true',
  )

  const oneLinePath = join(fixtures, 'one-liner.ts')
  writeFileSync(
    oneLinePath,
    [
      'export function identity(x: number): number {',
      '  return x',
      '}',
      '',
      'export function multiLine(a: number, b: number): number {',
      '  const sum = a + b',
      '  return sum',
      '}',
      '',
    ].join('\n'),
  )
  const oneLineOutline = await runRead({ file_path: oneLinePath, outline: true })
  check(
    'O2f a one-line function body is kept verbatim while a multi-line body (two or more interior lines) is elided',
    oneLineOutline.ok &&
      oneLineOutline.text.includes('2\t  return x') &&
      !oneLineOutline.text.includes('[elided body line 2]') &&
      oneLineOutline.text.includes('[elided body lines 6-7]'),
    oneLineOutline.ok ? oneLineOutline.text : oneLineOutline.error,
  )
}

section('O3. A large source file: the outline reaches the whole file, and an outline over the token cap is a first window of the outline')
{
  const tail = (text: string, n: number): string => withoutTrailingReminders(text).split('\n').slice(-n).join('\n')
  const steps = (count: number, bodyLines: number): string[] =>
    Array.from({ length: count }, (_, i) => [`def step_${String(i + 1).padStart(4, '0')}(value):`, ...Array.from({ length: bodyLines }, (_, k) => `    value = value + ${i + 1} * ${k + 1}`), '    return value', '']).flat()

  const midPath = join(fixtures, 'mid.py')
  writeFileSync(midPath, steps(500, 2).join('\n') + '\n')
  const midOutline = await runRead({ file_path: midPath, outline: true })
  check(
    'O3a the outline of a 2,500-line Python file holds its last function at its own line, and no cut mark',
    midOutline.ok && midOutline.text.includes('2496\tdef step_0500(value):') && midOutline.text.includes('[elided body lines 2497-2499]') && !midOutline.text.includes('[lines 1-') && (midOutline.data.file as { numLines: number }).numLines === 2500,
    midOutline.ok ? tail(midOutline.text, 4) : midOutline.error,
  )
  const midBare = await runRead({ file_path: midPath })
  const midLimit = await runRead({ file_path: midPath, limit: 2000 })
  const midWindow = await runRead({ file_path: midPath, offset: 1, limit: 100 })
  const midOutlineWindow = await runRead({ file_path: midPath, outline: true, limit: 2000 })
  check(
    'O3b a Read with no outline and a window the model chose keep their plain marks, while an outline of a window it chose names outline: true in its mark',
    midBare.ok && tail(midBare.text, 2).split('\n')[0] === '[lines 1-2000 of 2500 — Read(offset: 2001, limit: 500) continues from there]' &&
      midLimit.ok && tail(midLimit.text, 2).split('\n')[0] === '[lines 1-2000 of 2500 — Read(offset: 2001, limit: 500) continues from there]' &&
      midWindow.ok && tail(midWindow.text, 2).split('\n')[0] === '[lines 1-100 of 2500 — Read(offset: 101, limit: 100) continues from there]' &&
      midOutlineWindow.ok && midOutlineWindow.text.includes('1996\tdef step_0400(value):') && !midOutlineWindow.text.includes('def step_0401(') && tail(midOutlineWindow.text, 1) === '[lines 1-2000 of 2500 — Read(outline: true, offset: 2001, limit: 500) continues from there]',
    [midBare, midLimit, midWindow, midOutlineWindow].map(read => (read.ok ? tail(read.text, 2) : read.error)).join(' ¦ '),
  )

  const bigPath = join(fixtures, 'big.py')
  writeFileSync(bigPath, steps(450, 40).join('\n') + '\n')
  const bigOutline = await runRead({ file_path: bigPath, outline: true })
  check(
    'O3c the outline of a Python file over 256 KB (19,350 lines) is returned whole: its last function at its own line, bodies elided',
    bigOutline.ok && bigOutline.text.includes('19308\tdef step_0450(value):') && bigOutline.text.includes('[elided body lines 19309-19349]') && !bigOutline.text.includes('value = value + ') && !bigOutline.text.includes('[lines 1-'),
    bigOutline.ok ? `${bigOutline.text.length} characters; ${tail(bigOutline.text, 3)}` : bigOutline.error,
  )
  const bigBare = await runRead({ file_path: bigPath })
  check(
    'O3d a Read of it with no outline is refused for its size in the words it had',
    !bigBare.ok && bigBare.error === 'File content (519.2KB, 19350 lines) exceeds the maximum allowed size (256KB) for a Read without a limit. Pass offset and limit to read a slice — Read(offset: 1, limit: 100) reads the first 100 lines, Read(offset: 19251, limit: 100) the last 100 — or search for content instead of reading the whole file.',
    bigBare.ok ? tail(bigBare.text, 2) : bigBare.error,
  )

  const widePath = join(fixtures, 'wide.py')
  const wideArguments = Array.from({ length: 12 }, (_, k) => `argument_number_${k}: int = ${k}`).join(', ')
  writeFileSync(widePath, Array.from({ length: 480 }, (_, i) => [`def handler_${String(i + 1).padStart(4, '0')}(${wideArguments}):`, `    total = ${i + 1}`, '    return total', '']).flat().join('\n') + '\n')
  const wideOutline = await runRead({ file_path: widePath, outline: true })
  const wideRows = wideOutline.ok ? withoutTrailingReminders(wideOutline.text).split('\n') : []
  const capNote = /^Outline \((\d+) tokens\) exceeds maximum allowed tokens \(25000\): lines 1-(\d+) of 1920 are outlined below; Read\(outline: true, offset: (\d+), limit: (\d+)\) continues from there, or search for specific content instead of reading the whole file\.$/.exec(wideRows[0] ?? '')
  const through = capNote === null ? 0 : Number(capNote[2])
  const outlineRows = wideRows.slice(1, -1)
  check(
    'O3e an outline over the token cap comes back as the outline of a first window: the note names the lines outlined and the outline Read that continues',
    capNote !== null && through > 0 && through < 1920 && Number(capNote[3]) === through + 1 && Number(capNote[4]) === Math.min(through, 1920 - through),
    wideRows[0] ?? (wideOutline.ok ? '' : wideOutline.error),
  )
  check(
    'O3f that window holds outline rows of those lines alone, no function body, and stays inside the cap',
    capNote !== null && outlineRows.length > 0 && outlineRows.every(row => Number.parseInt(row, 10) >= 1 && Number.parseInt(row, 10) <= through) && outlineRows.some(row => row.includes('[elided body lines ')) && !outlineRows.some(row => row.includes('total = ')) && outlineRows.join('\n').length < 110_000,
    `${outlineRows.length} rows, ${outlineRows.join('\n').length} characters, the last ${outlineRows.at(-1)?.slice(0, 80) ?? 'none'}`,
  )
  check(
    'O3g its mark names the same outline Read',
    capNote !== null && wideRows.at(-1) === `[lines 1-${through} of 1920 — Read(outline: true, offset: ${capNote[3]}, limit: ${capNote[4]}) continues from there]`,
    wideRows.at(-1) ?? '',
  )
  const wideNext = capNote === null ? null : await runRead({ file_path: widePath, outline: true, offset: Number(capNote[3]), limit: Number(capNote[4]) })
  check(
    'O3h that Read continues the outline at the next line, a function header',
    wideNext !== null && wideNext.ok && new RegExp(`^(?:Outline [^\\n]*\\n)?${through + 1}\\tdef handler_\\d{4}\\(`).test(wideNext.text) && wideNext.text.includes('[elided body lines '),
    wideNext === null ? 'no continuation to follow' : wideNext.ok ? wideNext.text.slice(0, 300) : wideNext.error,
  )

  const longPath = join(fixtures, 'long.py')
  writeFileSync(longPath, ['import os', ...steps(1800, 1)].join('\n') + '\n')
  const longOutline = await runRead({ file_path: longPath, outline: true })
  const longRows = longOutline.ok ? withoutTrailingReminders(longOutline.text).split('\n') : []
  const longNote = /^Outline \(\d+ tokens\) exceeds maximum allowed tokens \(25000\): lines 1-(\d+) of 7201 are outlined below; Read\(outline: true, offset: (\d+), limit: (\d+)\) continues from there/.exec(longRows[0] ?? '')
  const longNext = longNote === null ? null : await runRead({ file_path: longPath, outline: true, offset: Number(longNote[2]), limit: Number(longNote[3]) })
  const longNextRows = longNext !== null && longNext.ok ? withoutTrailingReminders(longNext.text).split('\n').filter(row => /^\d+\t/.test(row)) : []
  check(
    'O3i a window of an outline never ends inside a declaration it elided: where the first row that did not fit is an elided body, the window ends before that declaration\'s header',
    longNote !== null && !/^\d+\tdef /.test(longRows.at(-2) ?? '') && longNext !== null && longNext.ok && new RegExp(`^${Number(longNote[1]) + 1}\\tdef step_\\d{4}\\(value\\):$`).test(longNextRows[0] ?? '') && /\[elided body lines /.test(longNextRows[1] ?? '') && !longNextRows.some(row => row.includes('value = value + ')),
    `the window's last row: ${longRows.at(-2) ?? 'none'} ¦ the continuing Read's first rows: ${longNextRows.slice(0, 3).join(' · ') || (longNext !== null && !longNext.ok ? longNext.error : 'none')}`,
  )

  const farPath = join(fixtures, 'far.py')
  writeFileSync(farPath, Array.from({ length: 21_000 }, (_, i) => `n${i} = 0`).join('\n') + '\n')
  const farOutline = await runRead({ file_path: farPath, outline: true })
  const farBare = await runRead({ file_path: farPath })
  check(
    'O3j past the outline\'s reach (21,000 lines) nothing moves: outline: true reads the first 2,000 lines plain, as a Read with no outline does',
    farOutline.ok && farOutline.text.includes('2000\tn1999 = 0') && farBare.ok &&
      [farOutline, farBare].every(read => read.ok && tail(read.text, 2).split('\n')[0] === '[lines 1-2000 of 21000 — Read(offset: 2001, limit: 2000) continues from there]'),
    [farOutline, farBare].map(read => (read.ok ? tail(read.text, 2) : read.error)).join(' ¦ '),
  )
  const hugePath = join(fixtures, 'huge.py')
  writeFileSync(hugePath, Array.from({ length: 15_000 }, (_, i) => `value_${String(i).padStart(5, '0')} = "${'x'.repeat(130)}"`).join('\n') + '\n')
  const hugeOutline = await runRead({ file_path: hugePath, outline: true })
  const hugeBare = await runRead({ file_path: hugePath })
  check(
    'O3k past the outline\'s 2 MB both are refused for size, the outline Read naming its own bound',
    !hugeOutline.ok && hugeOutline.error.includes('exceeds the maximum allowed size (2MB) for a Read without a limit.') && !hugeBare.ok && hugeBare.error.includes('exceeds the maximum allowed size (256KB) for a Read without a limit.'),
    [hugeOutline, hugeBare].map(read => (read.ok ? tail(read.text, 2) : read.error.slice(0, 160))).join(' ¦ '),
  )
}

section('O4. Blank-line cuts, outline continuation marks across windows, and a sweep of generated file shapes')
{
  const pad = (n: number): string => String(n).padStart(4, '0')
  const EMPTY_WARNING = 'Warning: the file exists but has empty contents.'

  type ChainResult = {
    ok: boolean
    calls: number
    ended: boolean
    sawEmptyWarning: boolean
    plainContinuationMark: string | null
    firstCallLastOutlineRow: string
    firstCallNumLines: number
    elidedRows: number
    sawForbiddenBody: boolean
    missing: string[]
    duplicates: string[]
    error: string
  }

  async function walkOutlineChain(
    filePath: string,
    headerPattern: RegExp | null,
    expectedHeaders: string[],
    forbiddenBody?: string,
    maxCalls = 32,
  ): Promise<ChainResult> {
    const ctx = makeContext()
    let input: Record<string, unknown> = { file_path: filePath, outline: true }
    const seen = new Map<string, number>()
    let calls = 0
    let ended = false
    let sawEmptyWarning = false
    let plainContinuationMark: string | null = null
    let firstCallLastOutlineRow = ''
    let firstCallNumLines = -1
    let elidedRows = 0
    let sawForbiddenBody = false
    let error = ''

    for (let step = 1; step <= maxCalls; step++) {
      calls = step
      const answer = await runRead(input, ctx)
      if (!answer.ok) {
        error = `call ${step} refused: ${answer.error}`
        break
      }
      if (answer.text.includes(EMPTY_WARNING)) {
        sawEmptyWarning = true
        error = `call ${step} returned empty-contents warning`
        break
      }
      const body = withoutTrailingReminders(answer.text)
      const rows = body.split('\n')
      const numbered = rows.filter(row => /^\d+\t/.test(row))
      elidedRows += numbered.filter(row => row.includes('[elided body')).length
      if (step === 1) {
        const file = answer.data.file as { numLines?: number } | undefined
        firstCallNumLines = typeof file?.numLines === 'number' ? file.numLines : -1
        const withoutMark = rows.at(-1)?.startsWith('[') ? rows.slice(0, -1) : rows
        firstCallLastOutlineRow = withoutMark.at(-1) ?? ''
      }
      if (forbiddenBody !== undefined && numbered.some(row => row.includes(forbiddenBody))) {
        sawForbiddenBody = true
      }
      if (headerPattern !== null) {
        for (const row of numbered) {
          const match = headerPattern.exec(row)
          if (match?.[1] !== undefined) {
            seen.set(match[1], (seen.get(match[1]) ?? 0) + 1)
          }
        }
      }
      const mark = [...rows].reverse().find(row => /continues from there\]$/.test(row))
      if (mark === undefined) {
        ended = true
        break
      }
      const next = /Read\(([^)]*)\) continues from there\]$/.exec(mark)
      if (next === null) {
        error = `call ${step} had unparseable mark: ${mark}`
        break
      }
      const parsed: Record<string, unknown> = { file_path: filePath }
      for (const part of next[1]!.split(',').map(piece => piece.trim())) {
        const [key, value] = part.split(':').map(piece => piece.trim())
        if (key === 'outline') parsed.outline = value === 'true'
        else if (key === 'offset' || key === 'limit') parsed[key] = Number(value)
      }
      if (parsed.outline !== true && plainContinuationMark === null) {
        plainContinuationMark = `call ${step}: ${mark}`
      }
      input = parsed
    }

    const missing = expectedHeaders.filter(name => !seen.has(name))
    const duplicates = [...seen.entries()].filter(([, count]) => count > 1).map(([name]) => name)
    return {
      ok: error === '' && ended && !sawEmptyWarning && plainContinuationMark === null && !sawForbiddenBody && missing.length === 0 && duplicates.length === 0,
      calls,
      ended,
      sawEmptyWarning,
      plainContinuationMark,
      firstCallLastOutlineRow,
      firstCallNumLines,
      elidedRows,
      sawForbiddenBody,
      missing,
      duplicates,
      error,
    }
  }

  for (const count of [2100, 2400]) {
    const blankPath = join(fixtures, `blank-two-line-${count}.py`)
    writeFileSync(blankPath, Array.from({ length: count }, (_, n) => `def ok_${pad(n + 1)}(value):\n    return value\n`).join('\n'))
    const expected = Array.from({ length: count }, (_, n) => `ok_${pad(n + 1)}`)
    const res = await walkOutlineChain(blankPath, /^\d+\tdef (ok_\d+)\(/, expected)
    check(
      `O4a ${count} two-line Python functions with blank lines between them: never empty, first window ends on a numbered row, outline chain ends with every header once`,
      res.ok && Number.isFinite(res.firstCallNumLines) && res.firstCallNumLines > 0 && /^\d+\t/.test(res.firstCallLastOutlineRow),
      JSON.stringify({ calls: res.calls, ended: res.ended, sawEmptyWarning: res.sawEmptyWarning, plainMark: res.plainContinuationMark, numLines: res.firstCallNumLines, lastRow: res.firstCallLastOutlineRow, missing: res.missing.length, duplicates: res.duplicates.length, error: res.error }),
    )
  }

  const wideParams = Array.from({ length: 12 }, (_, n) => `parameter_number_${String(n).padStart(2, '0')}=None`).join(', ')
  const chainLines = ['import os']
  for (let n = 1; n <= 3000; n++) {
    chainLines.push(`def step_${pad(n)}(value, ${wideParams}):`, `    value = value + ${n} * 7`, `    value = value - ${n}`, '    return value', '')
  }
  const chainPath = join(fixtures, 'chain-3000.py')
  writeFileSync(chainPath, chainLines.join('\n'))
  const chainExpected = Array.from({ length: 3000 }, (_, n) => `step_${pad(n + 1)}`)
  const chainRes = await walkOutlineChain(chainPath, /^\d+\tdef (step_\d+)\(/, chainExpected, 'value = value + ')
  check(
    'O4b 3,000-function chain: tool-named outline windows that fit keep outline: true in their closing mark, zero body lines leak, and all 3,000 headers appear once',
    chainRes.ok && chainRes.calls >= 4,
    JSON.stringify({ calls: chainRes.calls, ended: chainRes.ended, plainMark: chainRes.plainContinuationMark, sawForbiddenBody: chainRes.sawForbiddenBody, missing: chainRes.missing.length, duplicates: chainRes.duplicates.length, error: chainRes.error }),
  )

  const editTargetPath = join(fixtures, 'outline-edit-guard.py')
  writeFileSync(editTargetPath, Array.from({ length: 600 }, (_, n) => `def small_${pad(n + 1)}(value):\n    value = value + ${n + 1} * 11\n    return value\n`).join('\n'))
  const editCtx = makeContext()
  const editOutline = await runRead({ file_path: editTargetPath, outline: true }, editCtx)
  const editBody = await runEdit({ file_path: editTargetPath, old_string: '    value = value + 550 * 11', new_string: '    value = value + 550 * 12' }, editCtx)
  const editHeader = await runEdit({ file_path: editTargetPath, old_string: 'def small_0590(value):', new_string: 'def small_0590(value, more=None):' }, editCtx)
  check(
    'O4c an exact-string Edit after a large-file outline is refused for both an elided body line and a printed header',
    editOutline.ok && !editBody.ok && editBody.error.includes('Read the file before editing it') && !editHeader.ok && editHeader.error.includes('Read the file before editing it'),
    JSON.stringify({ outlineOk: editOutline.ok, body: editBody, header: editHeader }),
  )

  const multiBlankPath = join(fixtures, 'sweep-blank-lines.py')
  const multiBlankBlocks = Array.from({ length: 2400 }, (_, n) => `def blk_${pad(n + 1)}(value):\n    step = value + ${n + 1}\n    step = step * 2\n    return step\n\n`)
  multiBlankBlocks.splice(666, 0, 'def blk_gap(value):\n\n    step = value + 9999\n    return step\n\n')
  writeFileSync(multiBlankPath, multiBlankBlocks.join('\n'))
  const multiBlankRes = await walkOutlineChain(
    multiBlankPath,
    /^\d+\tdef (blk_(?:\d+|gap))\(/,
    [...Array.from({ length: 2400 }, (_, n) => `blk_${pad(n + 1)}`), 'blk_gap'],
    'step = value + ',
  )
  check(
    'O4d sweep (blank lines between declarations and between header and body): never empty, no body lines, every header once, chain ends',
    multiBlankRes.ok,
    JSON.stringify({ calls: multiBlankRes.calls, ended: multiBlankRes.ended, sawEmptyWarning: multiBlankRes.sawEmptyWarning, plainMark: multiBlankRes.plainContinuationMark, sawForbiddenBody: multiBlankRes.sawForbiddenBody, missing: multiBlankRes.missing.slice(0, 5), duplicates: multiBlankRes.duplicates.slice(0, 5), error: multiBlankRes.error }),
  )

  const crlfPath = join(fixtures, 'sweep-crlf.py')
  writeFileSync(crlfPath, Array.from({ length: 2400 }, (_, n) => `def crlf_${pad(n + 1)}(value):\r\n    step = value + ${n + 1}\r\n    return step\r\n`).join('\r\n'))
  const crlfRes = await walkOutlineChain(
    crlfPath,
    /^\d+\tdef (crlf_\d+)\(/,
    Array.from({ length: 2400 }, (_, n) => `crlf_${pad(n + 1)}`),
    'step = value + ',
  )
  check(
    'O4e sweep (CRLF line ends with blank lines): never empty, no body lines, every header once, chain ends',
    crlfRes.ok,
    JSON.stringify({ calls: crlfRes.calls, ended: crlfRes.ended, sawEmptyWarning: crlfRes.sawEmptyWarning, plainMark: crlfRes.plainContinuationMark, sawForbiddenBody: crlfRes.sawForbiddenBody, missing: crlfRes.missing.length, duplicates: crlfRes.duplicates.length, error: crlfRes.error }),
  )

  const longLinePath = join(fixtures, 'sweep-very-long-line.py')
  const longLineParts = Array.from({ length: 2200 }, (_, n) => `def lng_${pad(n + 1)}(value):\n    step = value + ${n + 1}\n    return step\n`)
  longLineParts.splice(500, 0, `HUGE_BLOB = "${'z'.repeat(60_000)}"\n`)
  writeFileSync(longLinePath, longLineParts.join('\n'))
  const longLineRes = await walkOutlineChain(
    longLinePath,
    /^\d+\tdef (lng_\d+)\(/,
    Array.from({ length: 2200 }, (_, n) => `lng_${pad(n + 1)}`),
  )
  check(
    'O4f sweep (a very long line in an outlined file over the cap): never empty, bodies elided across windows, every header once, chain ends',
    longLineRes.ok && longLineRes.elidedRows >= 2190,
    JSON.stringify({ calls: longLineRes.calls, ended: longLineRes.ended, sawEmptyWarning: longLineRes.sawEmptyWarning, plainMark: longLineRes.plainContinuationMark, elidedRows: longLineRes.elidedRows, missing: longLineRes.missing.length, duplicates: longLineRes.duplicates.length, error: longLineRes.error }),
  )

  const noDeclPath = join(fixtures, 'sweep-no-declarations.py')
  writeFileSync(noDeclPath, Array.from({ length: 2200 }, (_, n) => `SETTING_${pad(n + 1)} = ${n + 1}\nVALUE_${pad(n + 1)} = ${n + 1}\n`).join('\n'))
  const noDeclRes = await walkOutlineChain(
    noDeclPath,
    /^\d+\t(SETTING_\d+) =/,
    Array.from({ length: 2200 }, (_, n) => `SETTING_${pad(n + 1)}`),
  )
  check(
    'O4g sweep (a file with no declaration and blank lines over the cap): never empty, every row once, chain ends',
    noDeclRes.ok,
    JSON.stringify({ calls: noDeclRes.calls, ended: noDeclRes.ended, sawEmptyWarning: noDeclRes.sawEmptyWarning, plainMark: noDeclRes.plainContinuationMark, missing: noDeclRes.missing.length, duplicates: noDeclRes.duplicates.length, error: noDeclRes.error }),
  )

  const giantStartPath = join(fixtures, 'sweep-giant-decl-start.py')
  const giantSig = Array.from({ length: 3500 }, (_, n) => `    parameter_number_${pad(n + 1)}: int = ${n + 1},`).join('\n')
  writeFileSync(giantStartPath, `def giant_start(\n${giantSig}\n):\n    total = 1\n    return total\n\ndef tail_after_giant(x):\n    total = x + 1\n    return total\n`)
  const giantStartRes = await walkOutlineChain(giantStartPath, /^\d+\tdef (giant_start|tail_after_giant)\(/, ['giant_start', 'tail_after_giant'])
  const giantAfterImportPath = join(fixtures, 'sweep-giant-decl-after-import.py')
  writeFileSync(giantAfterImportPath, `import os\ndef giant_second(\n${giantSig}\n):\n    total = 1\n    return total\n\ndef tail_after_second(x):\n    total = x + 1\n    return total\n`)
  const giantSecondRes = await walkOutlineChain(giantAfterImportPath, /^\d+\tdef (giant_second|tail_after_second)\(/, ['giant_second', 'tail_after_second'])
  check(
    'O4h sweep (one declaration longer than the cap, at line 1 and after an import): never empty, every header once, chain ends cleanly',
    giantStartRes.ok && giantSecondRes.ok && giantStartRes.calls >= 2 && giantStartRes.calls <= 6 && giantSecondRes.calls >= 2 && giantSecondRes.calls <= 6,
    JSON.stringify({ start: { calls: giantStartRes.calls, ended: giantStartRes.ended, sawEmptyWarning: giantStartRes.sawEmptyWarning, missing: giantStartRes.missing, error: giantStartRes.error }, second: { calls: giantSecondRes.calls, ended: giantSecondRes.ended, sawEmptyWarning: giantSecondRes.sawEmptyWarning, missing: giantSecondRes.missing, error: giantSecondRes.error } }),
  )

  const tabsPath = join(fixtures, 'sweep-tabs.go')
  const tabFuncs = Array.from({ length: 2400 }, (_, n) => `func Handle${pad(n + 1)}(value int) int {\n\tstep := value + ${n + 1}\n\treturn step\n}\n`).join('\n')
  writeFileSync(tabsPath, `package sweep\n\n${tabFuncs}`)
  const tabsRes = await walkOutlineChain(
    tabsPath,
    /^\d+\tfunc (Handle\d+)\(/,
    Array.from({ length: 2400 }, (_, n) => `Handle${pad(n + 1)}`),
  )
  check(
    'O4i sweep (tab-indented Go file with blank lines over the cap): never empty, bodies elided across windows, every header once, chain ends',
    tabsRes.ok && tabsRes.elidedRows >= 2390,
    JSON.stringify({ calls: tabsRes.calls, ended: tabsRes.ended, sawEmptyWarning: tabsRes.sawEmptyWarning, plainMark: tabsRes.plainContinuationMark, elidedRows: tabsRes.elidedRows, missing: tabsRes.missing.length, duplicates: tabsRes.duplicates.length, error: tabsRes.error }),
  )

  const noNewlinePath = join(fixtures, 'sweep-no-trailing-newline.py')
  const noNewlineBody = Array.from({ length: 2400 }, (_, n) => `def nonl_${pad(n + 1)}(value):\n    step = value + ${n + 1}\n    return step\n`).join('\n').trimEnd()
  writeFileSync(noNewlinePath, noNewlineBody)
  const noNewlineRes = await walkOutlineChain(
    noNewlinePath,
    /^\d+\tdef (nonl_\d+)\(/,
    Array.from({ length: 2400 }, (_, n) => `nonl_${pad(n + 1)}`),
    'step = value + ',
  )
  check(
    'O4j sweep (a last line with no trailing newline and blank lines over the cap): never empty, no body lines, every header once, chain ends',
    noNewlineRes.ok,
    JSON.stringify({ calls: noNewlineRes.calls, ended: noNewlineRes.ended, sawEmptyWarning: noNewlineRes.sawEmptyWarning, plainMark: noNewlineRes.plainContinuationMark, sawForbiddenBody: noNewlineRes.sawForbiddenBody, missing: noNewlineRes.missing.length, duplicates: noNewlineRes.duplicates.length, error: noNewlineRes.error }),
  )

  const trailingBlankPath = join(fixtures, 'sweep-trailing-blank.py')
  writeFileSync(trailingBlankPath, 'def only(x):\n    return x\n\n')
  const singleBlankLine = await runRead({ file_path: trailingBlankPath, offset: 3, limit: 1 })
  check(
    'O4k a one-line Read of a blank line inside a non-empty file never answers with the empty-contents warning',
    singleBlankLine.ok && !singleBlankLine.text.includes(EMPTY_WARNING) && singleBlankLine.text.includes('3\t') && singleBlankLine.text.includes('[line 3 of 3 — the end of the file]'),
    singleBlankLine.ok ? singleBlankLine.text : singleBlankLine.error,
  )
}

console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
