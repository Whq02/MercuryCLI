#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

process.env.FORCE_COLOR = '3'
delete process.env.NO_COLOR
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(process.env.SCRATCHPAD ?? tmpdir(), 'row-marks-home-'))
process.env.MERCURY_OPERATOR = 'sam'
const HOME = process.env.MERCURY_CONFIG_DIR
process.on('exit', () => rmSync(HOME, { recursive: true, force: true }))

const ROOT = resolve(import.meta.dir, '..', '..')
const FALLBACK = process.argv.includes('--fallback')
for (const name of ['WT_SESSION', 'TERMINUS_SUBLIME', 'ConEmuTask', 'TERM_PROGRAM', 'TERMINAL_EMULATOR']) delete process.env[name]
process.env.TERM = FALLBACK ? 'linux' : 'xterm-256color'
const CHECK = FALLBACK ? '√' : '✓'
const CARD_FIX = 'a tool card leads with the one mark cardTone and cardToneOf in src/screen/widgets/toolCardGrammar.ts give its state, drawn by src/tools/kit/InlineChangeView.tsx or the row under WithCardTone, and nothing before it'
const NOTICE_FIX = 'the notice row is drawn by src/screen/messages/UserNoticeMessage.tsx with no dot, its plate runs coloured in src/screen/messages/UserCrewmateNotificationMessage.tsx from taskNoticeBlock in src/engine/message-shapes/noticeRows.ts and foldedSummaryRuns in src/screen/messages-list/foldShellNotices.ts'
const WRITE_FIX = 'the Write result row is CreateResult in src/tools/write/rows.tsx'
const ROW_FIX = 'a tool result row starts with its words: no ToolCardMarker or other dot before them in the tool\'s rows file under src/tools'
const SYSTEM_FIX = 'the system notice rows are drawn in src/screen/messages/SystemTextMessage.tsx, the compaction rows in src/screen/messages/MercuryFoldSummary.tsx and FoldSummary.tsx: no dot before their words'

let failures = 0
const check = (label: string, ok: boolean, detail: string, fix: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${fix}`}`)
}
const section = (t: string): void => console.log(`\n${'─'.repeat(76)}\n${t}`)

type Cell = { ch: string; fg: string | null; dim: boolean }
function cellsOf(ansi: string): Cell[][] {
  const rows: Cell[][] = [[]]
  let fg: string | null = null
  let dim = false
  let i = 0
  while (i < ansi.length) {
    const c = ansi[i]!
    if (c === '\x1b') {
      const csi = /^\x1b\[([0-9;?]*)([a-zA-Z])/.exec(ansi.slice(i, i + 64))
      if (csi) {
        if (csi[2] === 'm') {
          const p = csi[1] === '' ? ['0'] : csi[1]!.split(';')
          for (let k = 0; k < p.length; k++) {
            const n = Number(p[k])
            if (n === 0) {
              fg = null
              dim = false
            } else if (n === 2) dim = true
            else if (n === 22) dim = false
            else if (n === 39) fg = null
            else if (n === 38 || n === 48) {
              const width = p[k + 1] === '2' ? 4 : 2
              if (n === 38) fg = p.slice(k, k + 1 + width).join(';')
              k += width
            } else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) fg = String(n)
          }
        }
        i += csi[0].length
        continue
      }
      const osc = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(ansi.slice(i))
      i += osc ? osc[0].length : 1
      continue
    }
    if (c === '\n') {
      rows.push([])
      i++
      continue
    }
    if (c === '\r') {
      i++
      continue
    }
    const ch = String.fromCodePoint(ansi.codePointAt(i)!)
    rows[rows.length - 1]!.push({ ch, fg, dim })
    i += ch.length
  }
  return rows
}
const textOf = (row: Cell[]): string => row.map(c => c.ch).join('')

const React = (await import('react')).default
const h = React.createElement as (...a: unknown[]) => React.ReactElement
const { enableConfigs } = await import(join(ROOT, 'src/platform/config/globalConfig.ts'))
enableConfigs()
const { default: figures } = await import('figures')
const { renderToAnsiString } = await import(join(ROOT, 'src/screen/renderer/staticRender.tsx'))
const { ThemeProvider } = await import(join(ROOT, 'src/screen/theme/ThemeProvider.tsx'))
const { Text } = await import(join(ROOT, 'src/screen/themedRenderer.ts'))
const { AppStateProvider } = await import(join(ROOT, 'src/screen/app-state/AppState.tsx'))
const { getDefaultAppState } = await import(join(ROOT, 'src/screen/app-state/AppStateStore.ts'))
const { MessageMetaProvider } = await import(join(ROOT, 'src/screen/messages/TranscriptNameplate.tsx'))
const { useMercuryTokens } = await import(join(ROOT, 'src/screen/widgets/useMercuryTokens.ts'))
const changeSetRows = await import(join(ROOT, 'src/tools/change-set/rows.tsx'))
const writeRows = await import(join(ROOT, 'src/tools/write/rows.tsx'))
const { EditUpdatedMessage } = await import(join(ROOT, 'src/tools/edit/EditUpdatedMessage.tsx'))
const { UserTextMessage } = await import(join(ROOT, 'src/screen/messages/UserTextMessage.tsx'))
const { UserNoticeMessage } = await import(join(ROOT, 'src/screen/messages/UserNoticeMessage.tsx'))
const { SystemTextMessage } = await import(join(ROOT, 'src/screen/messages/SystemTextMessage.tsx'))
const { MercuryFoldSummary } = await import(join(ROOT, 'src/screen/messages/MercuryFoldSummary.tsx'))
const { FoldSummary } = await import(join(ROOT, 'src/screen/messages/FoldSummary.tsx'))
const { default: BashToolResultMessage } = await import(join(ROOT, 'src/tools/shell/BashToolResultMessage.tsx'))
const powershellRows = await import(join(ROOT, 'src/tools/powershell/rows.tsx'))
const { SearchResultSummary } = await import(join(ROOT, 'src/tools/grep/rows.tsx'))
const webSearchRows = await import(join(ROOT, 'src/tools/web-search/rows.tsx'))
const webFetchRows = await import(join(ROOT, 'src/tools/web-fetch/rows.tsx'))
const readMcpRows = await import(join(ROOT, 'src/tools/read-mcp-resource/rows.tsx'))
const listMcpRows = await import(join(ROOT, 'src/tools/list-mcp-resources/rows.tsx'))
const exitWorktreeRows = await import(join(ROOT, 'src/tools/exit-worktree/rows.tsx'))
const { AskUserQuestionTool } = await import(join(ROOT, 'src/tools/ask-question/AskUserQuestionTool.tsx'))
const { FEED } = await import(join(ROOT, 'src/commands/model/engine/facts.ts'))

const STAMP = '2026-06-19T12:00:07.000Z'
const clock = ((): string => {
  const d = new Date(STAMP)
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
})()

async function paint(node: React.ReactElement, columns: number): Promise<Cell[][]> {
  const tree = h(ThemeProvider as never, null, h(AppStateProvider as never, { initialState: getDefaultAppState() }, h(MessageMetaProvider as never, { message: { type: 'user', timestamp: STAMP } }, node)))
  return cellsOf(await renderToAnsiString(tree as never, columns))
}

const ROLES = ['success', 'failure', 'failureText', 'warning', 'textMuted', 'textSecondary'] as const
const KEYS = ['success', 'error', 'warning'] as const
function Swatches(): React.ReactNode {
  const t = useMercuryTokens() as Record<string, string>
  return h(Text, null, ...ROLES.map(role => h(Text, { key: role, color: t[role] }, 'x')), ...KEYS.map(key => h(Text, { key: `key:${key}`, color: key }, 'x')), h(Text, { key: 'dim', dimColor: true }, 'x'))
}
const swatchRow = (await paint(h(Swatches), 80)).find(row => row.length > 0) ?? []
const colour: Record<string, string | null> = {}
;[...ROLES, ...KEYS.map(k => `key:${k}`), 'dim'].forEach((name, at) => { colour[name] = swatchRow[at]?.fg ?? null })

const rowWith = (rows: Cell[][], words: string): Cell[] | undefined => rows.find(row => textOf(row).includes(words))
const marksBefore = (row: Cell[], words: string): Cell[] => row.slice(0, textOf(row).indexOf(words)).filter(c => c.ch.trim() !== '' && c.ch !== '└')
const say = (cells: Cell[]): string => JSON.stringify(cells.map(c => `${c.ch}@${c.fg ?? 'none'}${c.dim ? '/dim' : ''}`))

const BASE_TONE: Record<string, [string, string]> = {
  failed: ['✕', 'failure'],
  error: ['✕', 'failure'],
  absent: ['✕', 'failure'],
  'timed-out': ['✕', 'failure'],
  queued: ['◐', 'warning'],
  starting: ['◐', 'warning'],
  running: ['◐', 'warning'],
  waiting: ['◐', 'warning'],
  stopping: ['◐', 'warning'],
  stopped: ['○', 'textMuted'],
  cancelled: ['⦿', 'warning'],
  busy: ['⦿', 'warning'],
  expired: ['↻', 'warning'],
  unavailable: ['—', 'textMuted'],
  indeterminate: ['?', 'textSecondary'],
  'never-heard-of': ['·', 'textMuted'],
}
const SUCCESS_STATES = ['succeeded', 'ok', 'ready', 'completed']

const changeView = (state: string): Record<string, unknown> => ({
  state,
  action: 'changeset',
  hunkCount: 3,
  files: [{ file: 'src/api.ts', changedLines: 2, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] }],
  refs: [],
})
const inlineRow = (state: string, verbose: boolean): React.ReactElement =>
  changeSetRows.renderToolResultMessage({ op: 'apply', outcome: 'succeeded', result: '', changeView: changeView(state) }, [], { verbose }) as React.ReactElement
const cardRow = (outcome: string): React.ReactElement =>
  changeSetRows.renderToolResultMessage({ op: 'apply', outcome, result: 'one line' }, [], { verbose: false }) as React.ReactElement

section(`§0 the door: ${FALLBACK ? 'the fallback set (a console that cannot draw the check)' : 'the main set'}`)
check(FALLBACK ? 'the door is on its fallback set here (its pointer is >)' : 'the door is on its main set here (its pointer is ❯)', figures.pointer === (FALLBACK ? '>' : '❯'), `figures.pointer is ${figures.pointer}`, 'the door reads TERM=linux, with no terminal marks of its own, as a console without the main set')
check('the swatches resolved every colour the rows are held to', Object.values(colour).every(c => c !== null), JSON.stringify(colour), 'FORCE_COLOR=3 must reach the renderer before it is imported')

section('§1 an applied ChangeSet row: one mark before "changeset applied", the check, in the success colour, at 80 and 120 columns')
for (const columns of [80, 120]) {
  for (const verbose of [false, true]) {
    const row = rowWith(await paint(inlineRow('applied', verbose), columns), 'changeset applied')
    const marks = row ? marksBefore(row, 'changeset applied') : []
    const tag = `${columns} columns, ${verbose ? 'expanded' : 'collapsed'}`
    check(`${tag}: exactly one mark, ${CHECK}, in the success colour`, marks.length === 1 && marks[0]!.ch === CHECK && marks[0]!.fg === colour.success && !marks[0]!.dim, row ? `${textOf(row).trimEnd()} ${say(marks)}` : 'no row', CARD_FIX)
  }
}

section('§2 every success state draws the check through the one place, alone')
for (const state of ['applied', 'no-change', 'recovered']) {
  const row = rowWith(await paint(inlineRow(state, false), 120), `changeset ${state}`)
  const marks = row ? marksBefore(row, `changeset ${state}`) : []
  check(`InlineChangeView "${state}": one mark, ${CHECK}, success colour`, marks.length === 1 && marks[0]!.ch === CHECK && marks[0]!.fg === colour.success, row ? say(marks) : 'no row', CARD_FIX)
}
for (const state of SUCCESS_STATES) {
  const row = rowWith(await paint(cardRow(state), 120), `changeset apply`)
  const marks = row ? marksBefore(row, 'changeset apply') : []
  check(`WithCardTone "${state}": one mark, ${CHECK}, success colour`, marks.length === 1 && marks[0]!.ch === CHECK && marks[0]!.fg === colour.success, row ? say(marks) : 'no row', CARD_FIX)
}

section('§3 a state that is not success leads with its own one glyph in its own colour, nothing before it')
const INLINE_KEYS: Record<string, string> = { proposed: 'queued', prepared: 'queued', stale: 'expired', failed: 'failed', indeterminate: 'indeterminate', discarded: 'cancelled', expired: 'expired' }
for (const [state, key] of Object.entries(INLINE_KEYS)) {
  const [glyph, role] = BASE_TONE[key]!
  for (const verbose of [false, true]) {
    const row = rowWith(await paint(inlineRow(state, verbose), 120), `changeset ${state}`)
    const marks = row ? marksBefore(row, `changeset ${state}`) : []
    check(`InlineChangeView "${state}"${verbose ? ' expanded' : ''}: one mark, ${glyph} in ${role}`, marks.length === 1 && marks[0]!.ch === glyph && marks[0]!.fg === colour[role], row ? say(marks) : 'no row', CARD_FIX)
  }
}
for (const [state, [glyph, role]] of Object.entries(BASE_TONE)) {
  const row = rowWith(await paint(cardRow(state), 120), 'changeset apply')
  const marks = row ? marksBefore(row, 'changeset apply') : []
  check(`WithCardTone "${state}": ${glyph} in ${role}`, marks.length === 1 && marks[0]!.ch === glyph && marks[0]!.fg === colour[role], row ? say(marks) : 'no row', CARD_FIX)
}

section('§4 a crewmate or background finish notice: no mark before the bracket, the status word in the colour the dot had')
const taskNotice = (status: string, summary: string, result: string | null): string =>
  `<task-notification>\n<task-id>t1</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n${result === null ? '' : `<result>${result}</result>\n`}</task-notification>`
const notice = async (text: string, columns = 100): Promise<Cell[] | undefined> =>
  rowWith(await paint(h(UserTextMessage as never, { addMargin: false, param: { type: 'text', text }, verbose: false }), columns), clock)
const NOTICES: [string, string, string, string, string | null][] = [
  ['completed', 'Crewmate "Lane t1: engine bump" completed', '[Crewmate] Lane t1: engine bump · completed · 1 line ›', 'completed', 'key:success'],
  ['failed', 'Crewmate "Lane t2: the parser" failed', '[Crewmate] Lane t2: the parser · failed', 'failed', 'key:error'],
  ['killed', 'Crewmate "Lane t3: the scout" was stopped', '[Crewmate] Lane t3: the scout · stopped', 'stopped', 'key:warning'],
  ['completed', 'Background command "the build" completed (exit code 0)', '[Background] the build · done ›', 'done', 'key:success'],
  ['failed', 'Background command "Check the folded tip" ended (exit code 1)', '[Background] Check the folded tip · failed ›', 'failed', 'key:error'],
  ['stopped', 'Background command "the watch" was stopped', '[Background] the watch · stopped ›', 'stopped', null],
]
for (const [status, summary, words, word, tone] of NOTICES) {
  const result = summary.startsWith('Crewmate') ? 'line one' : null
  const row = await notice(taskNotice(status, summary, result))
  const text = row ? textOf(row).trim() : ''
  check(`"${words}": the row reads <time> ${words}, no mark between`, text.startsWith(`${clock} ${words}`), JSON.stringify(text), NOTICE_FIX)
  const at = row ? textOf(row).indexOf(` · ${word}`) + 3 : -1
  const cells = row && at >= 3 ? row.slice(at, at + word.length) : []
  const painted = cells.every(c => c.fg === colour[tone ?? 'dim'])
  check(`…"${word}" is ${tone === null ? 'dim, as the words beside it' : `in ${tone.slice(4)}`}`, cells.length === word.length && painted, say(cells), NOTICE_FIX)
  const plate = row ? row.slice(textOf(row).indexOf('['), textOf(row).indexOf(` · ${word}`)) : []
  check('…and the words before it stay dim', plate.length > 0 && plate.every(c => c.fg === colour.dim), say(plate.slice(0, 4)), NOTICE_FIX)
}
{
  const plain = rowWith(await paint(h(UserTextMessage as never, { addMargin: false, param: { type: 'text', text: '<monitor task="bk1" name="wave comms">\nevent-1\n</monitor>' }, verbose: false }), 100), clock)
  check('a monitor notice keeps its row: no dot, as before', plain !== undefined && textOf(plain).includes(`${clock} [Monitor] wave comms · 1 line ›`), plain ? textOf(plain).trim() : 'no row', NOTICE_FIX)
}
const runsOf = (row: Cell[] | undefined, words: string): Cell[] => {
  if (row === undefined) return []
  const at = textOf(row).indexOf(words)
  return at < 0 ? [] : row.slice(at, at + words.length)
}
const paintedIn = (cells: Cell[], tone: string): boolean => cells.length > 0 && cells.every(c => c.ch === ' ' || c.fg === colour[tone])
{
  const plain = rowWith(await paint(h(UserNoticeMessage as never, { blocks: [{ kind: 'notice', lines: ['Stop hook blocking error from command "lint": 3 errors'] }], fold: true }), 100), clock)
  check('a plain notice reads <time> notice · 1 line ›, no dot, dim', plain !== undefined && textOf(plain).trim() === `${clock} notice · 1 line ›` && paintedIn(runsOf(plain, 'notice'), 'dim'), plain ? `${textOf(plain).trim()} ${say(runsOf(plain, 'notice'))}` : 'no row', NOTICE_FIX)
  const folded = (status: string, summary: string): string => `<task-notification><status>${status}</status><summary>${summary}</summary><folded>3</folded><result>a\nb\nc</result></task-notification>`
  const mixed = await notice(folded('failed', '3 background commands · 1 done · 1 failed · 1 stopped — "lint" (exit code 1)'))
  check('the folded background row reads <time> 3 background commands…, no dot', mixed !== undefined && textOf(mixed).trim().startsWith(`${clock} 3 background commands · 1 done · 1 failed · 1 stopped — "lint" (exit code 1) · 3 lines ›`), mixed ? textOf(mixed).trim() : 'no row', NOTICE_FIX)
  check('…"1 done" in success, "1 failed" in error, "1 stopped" dim, the count and the names dim', paintedIn(runsOf(mixed, '1 done'), 'key:success') && paintedIn(runsOf(mixed, '1 failed'), 'key:error') && paintedIn(runsOf(mixed, '1 stopped'), 'dim') && paintedIn(runsOf(mixed, '3 background commands'), 'dim') && paintedIn(runsOf(mixed, '"lint" (exit code 1)'), 'dim'), [say(runsOf(mixed, '1 done')), say(runsOf(mixed, '1 failed')), say(runsOf(mixed, '1 stopped'))].join(' '), NOTICE_FIX)
  const done = await notice(folded('completed', '3 background commands completed'))
  check('a folded row of passes reads its count dim and "completed" in success, no dot', done !== undefined && textOf(done).trim().startsWith(`${clock} 3 background commands completed`) && paintedIn(runsOf(done, 'completed'), 'key:success') && paintedIn(runsOf(done, '3 background commands'), 'dim'), done ? `${textOf(done).trim()} ${say(runsOf(done, 'completed'))}` : 'no row', NOTICE_FIX)
  const failedSummary = await notice(taskNotice('failed', 'GLM-5.3-Flash · setup could not finish · no stock left', 'no stock left'))
  check('a task notice whose plate is its summary and whose status is failed: no dot, the summary in error', failedSummary !== undefined && textOf(failedSummary).trim().startsWith(`${clock} GLM-5.3-Flash · setup could not finish · no stock left`) && paintedIn(runsOf(failedSummary, 'GLM-5.3-Flash · setup could not finish · no stock left'), 'key:error'), failedSummary ? `${textOf(failedSummary).trim()} ${say(runsOf(failedSummary, 'GLM'))}` : 'no row', NOTICE_FIX)
  const readySummary = await notice(taskNotice('completed', 'Rented GLM-5.3-Flash · setting up', 'ready'))
  check('a task notice whose plate is its summary and whose status is not failed: no dot, the summary dim', readySummary !== undefined && textOf(readySummary).trim().startsWith(`${clock} Rented GLM-5.3-Flash · setting up`) && paintedIn(runsOf(readySummary, 'Rented GLM-5.3-Flash · setting up'), 'dim'), readySummary ? textOf(readySummary).trim() : 'no row', NOTICE_FIX)
}

section('§4b a narrow row cuts the description, never the outcome word: whole, in its colour, after the …')
const NARROW: [string, string, string | null, string, string][] = [
  ['completed', 'Background command "TIP 39fw a background task that completes" completed (exit code 0)', null, 'done', 'key:success'],
  ['failed', 'Background command "TIP 39fw a background task that fails" ended (exit code 1)', null, 'failed', 'key:error'],
  ['failed', 'Crewmate "Lane t9: a crewmate with a long description of its errand" failed', 'it broke', 'failed', 'key:error'],
]
for (const columns of [64, 40]) {
  for (const [status, summary, result, word, tone] of NARROW) {
    const row = await notice(taskNotice(status, summary, result), columns)
    const text = row ? textOf(row).trimEnd() : ''
    const at = text.indexOf(` · ${word}`)
    const tag = `${columns} columns, ${summary.startsWith('Crewmate') ? 'crewmate' : 'background'} ${word}`
    check(`${tag}: the row reads <time> [… then … · ${word} … ›, the description cut before the word`, row !== undefined && text.length <= columns && at > 0 && text[at - 1] === '…' && /^\d\d:\d\d:\d\d \[(Background|Crewmate)/.test(text) && text.endsWith('›'), JSON.stringify(text), NOTICE_FIX)
    const cells = row && at > 0 ? row.slice(at + 3, at + 3 + word.length) : []
    check(`${tag}: "${word}" is whole and in ${tone.slice(4)}`, cells.length === word.length && textOf(cells) === word && paintedIn(cells, tone), say(cells), NOTICE_FIX)
  }
}

section('§5 the Write result row of the full record (verbose): no dot, "Wrote" in failureText; the Edit row starts with its words')
const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
for (const style of ['default', 'condensed'] as const) {
  const output = { type: 'create', filePath: join(process.cwd(), 'notes', 'plan.md'), content: body, structuredPatch: [], originalFile: null }
  const row = rowWith(await paint(writeRows.renderToolResultMessage(output, [], { verbose: true, style }) as React.ReactElement, 120), 'Wrote')
  const text = row ? textOf(row).trim() : ''
  const marks = row ? marksBefore(row, 'Wrote') : []
  check(`${style}: the row reads Wrote 12 lines to notes/plan.md with no mark before it`, marks.length === 0 && /^└\s+Wrote 12 lines to notes\/plan\.md$/.test(text), `${JSON.stringify(text)} ${say(marks)}`, WRITE_FIX)
  const at = row ? textOf(row).indexOf('Wrote') : -1
  const word = row && at >= 0 ? row.slice(at, at + 5) : []
  check(`${style}: "Wrote" is in failureText`, word.length === 5 && word.every(c => c.fg === colour.failureText), say(word), WRITE_FIX)
}
{
  const row = rowWith(await paint(h(EditUpdatedMessage as never, { filePath: join(process.cwd(), 'a.ts'), structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }], firstLine: null, verbose: false }), 120), 'Added')
  const marks = row ? marksBefore(row, 'Added') : []
  check("Edit's result row reads └ Added 1 line, removed 1 line with no mark", marks.length === 0 && row !== undefined && /^└\s+Added 1 line, removed 1 line$/.test(textOf(row).trim()), row ? `${JSON.stringify(textOf(row).trim())} ${say(marks)}` : 'no row', ROW_FIX)
}

section('§6 every other tool result row starts with its words')
const toolRows: [string, React.ReactElement, string][] = [
  ['Bash with no output', h(BashToolResultMessage as never, { content: { stdout: '', stderr: '', noOutputExpected: true }, verbose: false }), 'Done'],
  ['PowerShell with no output', powershellRows.renderToolResultMessage({ stdout: '', stderr: '' }, [], { verbose: false }) as React.ReactElement, '(No output)'],
  ['Grep', h(SearchResultSummary as never, { count: 3, label: 'lines', verbose: false }), 'Found 3 lines'],
  ['WebSearch', webSearchRows.renderToolResultMessage({ query: 'q', results: [{ tool_use_id: 's1', content: [{ title: 't', url: 'https://example.com' }] }], durationSeconds: 1.2 }) as React.ReactElement, 'Did 1 search'],
  ['WebFetch', webFetchRows.renderToolResultMessage({ bytes: 2048, code: 200, codeText: 'OK', result: 'body', durationMs: 300, url: 'https://example.com' }, [], { verbose: false }) as React.ReactElement, 'Received'],
  ['ReadMcpResource', readMcpRows.renderToolResultMessage({ contents: [{ uri: 'x://a', text: 'a' }] }, [], { verbose: false }) as React.ReactElement, 'Read 1'],
  ['ListMcpResources', listMcpRows.renderToolResultMessage([{ uri: 'x://a', name: 'a', server: 's' }], [], { verbose: false }) as React.ReactElement, 'Found 1 resource'],
  ['ExitWorktree', exitWorktreeRows.renderToolResultMessage({ action: 'keep', originalCwd: '/w', worktreePath: '/w/t', worktreeBranch: 'b1' }, [], {}) as React.ReactElement, 'Kept worktree'],
  ['AskUserQuestion answered', AskUserQuestionTool.renderToolResultMessage({ questions: [{ question: 'Which road?', header: 'Road', options: [], multiSelect: false }], answers: { 'Which road?': 'the short one' } }) as React.ReactElement, "User answered Mercury's questions:"],
]
for (const [name, node, words] of toolRows) {
  const row = rowWith(await paint(node, 120), words)
  const marks = row ? marksBefore(row, words) : []
  check(`${name}: the row starts with "${words}", no mark before it`, row !== undefined && marks.length === 0, row ? `${JSON.stringify(textOf(row).trim())} ${say(marks)}` : 'no row', ROW_FIX)
}

section('§7 the system notice rows and the compaction rows start with their words')
const sys = (message: Record<string, unknown>): React.ReactElement => h(SystemTextMessage as never, { message: { type: 'system', timestamp: STAMP, uuid: '00000000-0000-4000-8000-000000000001', ...message }, addMargin: false })
const systemRows: [string, React.ReactElement, string, string | null][] = [
  ['memories saved', sys({ subtype: 'memory_saved', writtenPaths: [join(process.cwd(), 'a.md'), join(process.cwd(), 'b.md')] }), 'Saved 2 memories', 'dim'],
  ['crewmates stopped', sys({ subtype: 'agents_killed' }), 'All background crewmates stopped.', 'dim'],
  ['an error note', sys({ subtype: 'informational', content: 'the stop hook could not run', level: 'error' }), 'the stop hook could not run', 'failureText'],
  ['compacted', h(MercuryFoldSummary as never, { summary: 'the summary', pct: 45, messagesSummarized: 12 }), 'Compacted', null],
  ['compacted, transcript', h(MercuryFoldSummary as never, { summary: 'the summary', transcript: true }), 'Compacted', null],
  ['compact summary', h(FoldSummary as never, { message: { type: 'user', uuid: '00000000-0000-4000-8000-000000000002', timestamp: STAMP, message: { role: 'user', content: 'the summary' } }, screen: 'prompt' }), 'Compact summary', null],
]
for (const [name, node, words, tone] of systemRows) {
  const row = rowWith(await paint(node, 120), words)
  const marks = row ? marksBefore(row, words) : []
  check(`${name}: the row starts with "${words}", no mark before it${tone === null ? '' : `, in ${tone}`}`, row !== undefined && marks.length === 0 && (tone === null || paintedIn(runsOf(row, words), tone)), row ? `${JSON.stringify(textOf(row).trim())} ${say(marks)}` : 'no row', SYSTEM_FIX)
}

for (const [name, line, words] of [
  ['serves', FEED.serves('qwen3.5-2b', 262_144, 8080), "Mercury's engine serves qwen3.5-2b"],
  ['serves elsewhere', FEED.servesElsewhere('qwen3.5-2b', 8081, 8080, 262_144), "Mercury's engine serves qwen3.5-2b on 127.0.0.1:8081"],
  ['pulled', FEED.pulled('Qwen3.5 4B', 2_740_937_888), "Mercury's engine pulled Qwen3.5 4B"],
] as const) {
  check(`the engine's feed receipt "${name}" starts with its words`, line.startsWith(words), JSON.stringify(line), 'the feed receipts are FEED in src/commands/model/engine/facts.ts: no dot before their words')
}

if (!FALLBACK) {
  section('§8 the same rows under the door\'s fallback set')
  const child = spawnSync(process.execPath, [import.meta.path, '--fallback'], { encoding: 'utf8' })
  process.stdout.write((child.stdout ?? '').split('\n').map(line => `  ${line}`).join('\n'))
  check('the fallback half is green', child.status === 0, `exit ${child.status}${child.stderr ? ` · ${child.stderr.slice(-400)}` : ''}`, CARD_FIX)
}

console.log(failures === 0 ? `\nprove-row-marks${FALLBACK ? ' (fallback)' : ''}: GREEN` : `\nprove-row-marks${FALLBACK ? ' (fallback)' : ''}: RED — ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
