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
const CARD_FIX = 'the success mark of a tool card is decided in cardTone and cardToneOf in src/screen/widgets/toolCardGrammar.ts (glyph, tone, marker); src/tools/kit/InlineChangeView.tsx draws ToolCardMarker only when the tone asks for it'
const NOTICE_FIX = 'the notice row is drawn by src/screen/messages/UserNoticeMessage.tsx from taskNoticeBlock in src/engine/message-shapes/noticeRows.ts (plate and outcome), with the outcome colour chosen in src/screen/messages/UserCrewmateNotificationMessage.tsx'
const WRITE_FIX = 'the Write result row is CreateResult in src/tools/write/rows.tsx'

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

section('§3 a state that is not success draws what it drew before: the transcript mark beside its own glyph and colour')
const INLINE_KEYS: Record<string, string> = { proposed: 'queued', prepared: 'queued', stale: 'expired', failed: 'failed', indeterminate: 'indeterminate', discarded: 'cancelled', expired: 'expired' }
for (const [state, key] of Object.entries(INLINE_KEYS)) {
  const [glyph, role] = BASE_TONE[key]!
  const row = rowWith(await paint(inlineRow(state, false), 120), `changeset ${state}`)
  const marks = row ? marksBefore(row, `changeset ${state}`) : []
  check(`InlineChangeView "${state}": ● in the success colour, then ${glyph} in ${role}`, marks.length === 2 && marks[0]!.ch === '●' && marks[0]!.fg === colour['key:success'] && marks[1]!.ch === glyph && marks[1]!.fg === colour[role], row ? say(marks) : 'no row', CARD_FIX)
}
for (const [state, [glyph, role]] of Object.entries(BASE_TONE)) {
  const row = rowWith(await paint(cardRow(state), 120), 'changeset apply')
  const marks = row ? marksBefore(row, 'changeset apply') : []
  check(`WithCardTone "${state}": ${glyph} in ${role}`, marks.length === 1 && marks[0]!.ch === glyph && marks[0]!.fg === colour[role], row ? say(marks) : 'no row', CARD_FIX)
}

section('§4 a crewmate or background finish notice: no mark before the bracket, the status word in the colour the dot had')
const taskNotice = (status: string, summary: string, result: string | null): string =>
  `<task-notification>\n<task-id>t1</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n${result === null ? '' : `<result>${result}</result>\n`}</task-notification>`
const notice = async (text: string): Promise<Cell[] | undefined> =>
  rowWith(await paint(h(UserTextMessage as never, { addMargin: false, param: { type: 'text', text }, verbose: false }), 100), clock)
const NOTICES: [string, string, string, string, string | null][] = [
  ['completed', 'Crewmate "Lane t1: TensorFold bump" completed', '[Crewmate] Lane t1: TensorFold bump · completed · 1 line ›', 'completed', 'key:success'],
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
  const other = await notice(taskNotice('completed', 'Rented GLM-5.3-Flash · setting up', 'ready'))
  check('a task notice whose plate is its summary keeps its dot', other !== undefined && textOf(other).includes(`${clock} ● Rented GLM-5.3-Flash · setting up`), other ? textOf(other).trim() : 'no row', NOTICE_FIX)
}

section('§5 the Write result row: no dot, "Wrote" in failureText; Edit keeps its row')
const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
for (const style of ['default', 'condensed'] as const) {
  const output = { type: 'create', filePath: join(process.cwd(), 'notes', 'plan.md'), content: body, structuredPatch: [], originalFile: null }
  const row = rowWith(await paint(writeRows.renderToolResultMessage(output, [], { verbose: false, style }) as React.ReactElement, 120), 'Wrote')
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
  check("Edit's result row keeps its one ● in the success colour", marks.length === 1 && marks[0]!.ch === '●' && marks[0]!.fg === colour['key:success'], row ? say(marks) : 'no row', 'src/tools/edit/EditUpdatedMessage.tsx is not changed by this law')
}

if (!FALLBACK) {
  section('§6 the same card rows under the door\'s fallback set')
  const child = spawnSync(process.execPath, [import.meta.path, '--fallback'], { encoding: 'utf8' })
  process.stdout.write((child.stdout ?? '').split('\n').map(line => `  ${line}`).join('\n'))
  check('the fallback half is green', child.status === 0, `exit ${child.status}${child.stderr ? ` · ${child.stderr.slice(-400)}` : ''}`, CARD_FIX)
}

console.log(failures === 0 ? `\nprove-row-marks${FALLBACK ? ' (fallback)' : ''}: GREEN` : `\nprove-row-marks${FALLBACK ? ' (fallback)' : ''}: RED — ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
