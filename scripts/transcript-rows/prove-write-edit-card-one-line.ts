#!/usr/bin/env bun
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { KEY, mountOffscreen, painted, pinScratchHome, pinSourceRef, releaseScratchHome, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'

pinSourceRef()
const ROOT = resolve(import.meta.dir, '..', '..')
const SCRATCH = pinScratchHome('write-edit-card')
const HOME = realpathSync(SCRATCH)
seedFirstRun(HOME, [])
const PROJECT = join(HOME, 'project')
mkdirSync(join(PROJECT, 'notes'), { recursive: true })
process.chdir(PROJECT)
process.env.NODE_ENV = 'test'
process.env.MERCURY_DAEMON_DIR = join(HOME, 'daemon')
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1'
delete process.env.MERCURY_HOME

const src = (rel: string): string => join(ROOT, 'src', rel)
const React = (await import(Bun.resolveSync('react', join(ROOT, 'src')))).default as typeof import('react')
const { App } = await import(src('boot/App.tsx'))
const { getDefaultAppState } = await import(src('screen/app-state/AppStateStore.ts'))
const { AppStateProvider } = await import(src('screen/app-state/AppState.tsx'))
const { ThemeProvider } = await import(src('screen/theme/ThemeProvider.tsx'))
const { Box } = await import(src('screen/themedRenderer.ts'))
const { KeybindingSetup } = await import(src('screen/keys/KeybindingProviderSetup.tsx'))
const { initializeSurfaceRoute, ROOT_CHAT_ROUTE } = await import(src('screen/routes/surfaceRoute.ts'))
const { enableConfigs, saveCurrentProjectConfig, saveGlobalConfig } = await import(src('platform/settings/config.ts'))
const { Messages } = await import(src('screen/messages/Messages.tsx'))
const { getTools } = await import(src('tools/kit/toolList.ts'))
const { WriteTool } = await import(src('tools/write/WriteTool.ts'))
const { EditTool } = await import(src('tools/edit/EditTool.ts'))
const { ReadTool } = await import(src('tools/read/ReadTool.ts'))
const skillRows = await import(src('tools/skill/rows.tsx'))
const { normalizeMessages } = await import(src('engine/message-shapes/normalize.ts'))
const { REJECT_MESSAGE, DONT_ASK_REJECT_MESSAGE } = await import(src('engine/message-shapes/rejectionText.ts'))
const { INTERRUPT_MESSAGE_FOR_TOOL_USE } = await import(src('engine/message-shapes/turnCut.ts'))
const crewFacts = await import(src('engine/connector/crewFacts.ts'))
const { CrewmateStatusRow } = await import(src('screen/spinner/CrewmateStatusRow.tsx'))
const { WorkRowLine } = await import(src('screen/tasks/background-tasks/rows.tsx'))
const { LiveNowCell } = await import(src('screen/concourse/LiveNowCell.tsx'))
const { ConcourseScreen, _resetConcourseCapsuleForTesting } = await import(src('screen/concourse/ConcourseScreen.tsx'))
const { referenceFixtureSnapshot } = await import('../notifications/concourseReferenceSeed.ts')

enableConfigs()
saveCurrentProjectConfig((config: Record<string, unknown>) => ({ ...config, hasCompletedProjectOnboarding: true }))
saveGlobalConfig((config: Record<string, unknown>) => ({ ...config, switchboardCapacity: { askedAt: 1754000000000, allowed: true, recommendedSeats: 5 } }))
initializeSurfaceRoute(ROOT_CHAT_ROUTE)
const h = React.createElement

let checks = 0
let failures = 0
const CARD_FIX = "the settled first line is settledToolUseHead in src/tools/write/rows.tsx and src/tools/edit/rows.tsx, drawn by AssistantToolUseMessage in src/screen/messages/AssistantToolUseMessage.tsx; the line under it is CreateResult in src/tools/write/rows.tsx and EditUpdatedMessage in src/tools/edit/EditUpdatedMessage.tsx, which drop their summary only where the first line says it"
const WORDS_FIX = 'the words are CREW_ASK_WAIT_WORDS in src/engine/connector/crewFacts.ts'
const BOARD_FIX = "the board's words are ASK_TILE_WAIT_WORDS in src/screen/concourse/liveTiles.ts: the operator answers a session under NEEDS YOU"
function check(label: string, good: boolean, detail: string, fix = CARD_FIX): void {
  checks++
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${label}${good ? '' : ` — ${detail} — ${fix}`}`)
}
function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}
const j = (v: unknown): string => JSON.stringify(v)

type Rec = Record<string, unknown>
type Call = { input: Rec; output: Rec }
const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
let serial = 0
const uuidAt = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const useRec = (id: string, name: string, input: Rec): Rec => ({
  type: 'assistant',
  uuid: uuidAt(++serial),
  timestamp: new Date().toISOString(),
  requestId: `req_${serial}`,
  message: { id: `msg_${serial}`, type: 'message', role: 'assistant', model: 'fixture-model', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', stop_sequence: null, usage },
})
const resultRec = (id: string, content: string, extra: Rec = {}, isError = false): Rec => ({
  type: 'user',
  uuid: uuidAt(++serial),
  timestamp: new Date().toISOString(),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] },
  ...extra,
})
const settled = (id: string, name: string, call: Call): Rec[] => [useRec(id, name, call.input), resultRec(id, 'ok', { toolUseResult: call.output })]
const ended = (id: string, name: string, input: Rec, content: string): Rec[] => [useRec(id, name, input), resultRec(id, content, {}, true)]

const tools = [...getTools(getDefaultAppState().toolPermissionContext).filter((t: { name: string }) => !['Write', 'Edit', 'Read'].includes(t.name)), WriteTool, EditTool, ReadTool]

type View = { columns?: number; rows?: number; verbose?: boolean; screen?: 'prompt' | 'transcript'; running?: string[] }
const inApp = (node: React.ReactNode): React.ReactNode =>
  h(App, { initialState: { ...getDefaultAppState(), expandedView: 'none' }, getFpsMetrics: () => undefined }, h(KeybindingSetup, null, node))
const transcript = (records: Rec[], view: View): React.ReactNode =>
  inApp(
    h(Messages as never, {
      messages: records,
      tools,
      commands: [],
      verbose: view.verbose ?? false,
      toolJSX: null,
      toolUseConfirmQueue: [],
      inProgressToolUseIDs: new Set(view.running ?? []),
      isRewindPickerVisible: false,
      conversationId: 'card',
      screen: view.screen ?? 'prompt',
      streamingToolUses: [],
      isLoading: (view.running ?? []).length > 0,
      suppressLogo: true,
    } as never),
  )
const CLOCK = /\d\d:\d\d:\d\d/g
const cardOf = (mounted: Mounted): string[] => {
  const lines = mounted.lines().map(line => line.replace(CLOCK, 'HH:MM:SS').replaceAll(PROJECT, '<project>'))
  const from = lines.findIndex(line => line !== '')
  if (from === -1) return []
  const to = lines.findIndex((line, at) => at > from && line === '')
  return lines.slice(from, to === -1 ? undefined : to)
}
async function mountCard(records: Rec[], view: View, until: string): Promise<Mounted> {
  const mounted = await mountOffscreen(transcript(records, view), view.columns ?? 120, view.rows ?? 40)
  await waitFor(() => mounted.screen().includes(until), 6_000)
  await painted(400)
  return mounted
}
async function card(records: Rec[], view: View, until: string): Promise<string[]> {
  const mounted = await mountCard(records, view, until)
  try {
    return cardOf(mounted)
  } finally {
    mounted.unmount()
  }
}
const show = (lines: string[]): string => lines.map(line => `\n      │${line}`).join('')
function same(label: string, got: string[], want: string[], fix = CARD_FIX): void {
  console.log(`  ${label}:${show(got)}`)
  check(label, got.length === want.length && got.every((line, at) => line === want[at]), `wanted:${show(want)}`, fix)
}

const plan = join(PROJECT, 'notes', 'plan.md')
const body = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1} of the plan`).join('\n') + (n > 0 ? '\n' : '')
const writeCreate = (n: number, path = plan): Call => ({
  input: { file_path: path, content: body(n) },
  output: { type: 'create', filePath: path, content: body(n), structuredPatch: [], originalFile: null },
})
const OLD = 'line 1 of the plan\nline 2 of the plan\n'
const NEW = 'line 1 of the plan\nline 2, rewritten\nline 3, added\n'
const hunk = { oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' line 1 of the plan', '-line 2 of the plan', '+line 2, rewritten', '+line 3, added'] }
const writeUpdate = (path = plan): Call => ({
  input: { file_path: path, content: NEW },
  output: { type: 'update', filePath: path, content: NEW, structuredPatch: [hunk], originalFile: OLD },
})
const editUpdate = (path = plan): Call => ({
  input: { file_path: path, old_string: 'line 2 of the plan', new_string: 'line 2, rewritten\nline 3, added' },
  output: { filePath: path, oldString: 'line 2 of the plan', newString: 'line 2, rewritten\nline 3, added', originalFile: OLD, structuredPatch: [hunk], userModified: false, replaceAll: false },
})
const fresh = join(PROJECT, 'notes', 'new.md')
const editCreate: Call = {
  input: { file_path: fresh, old_string: '', new_string: 'alpha\nbeta\ngamma\n' },
  output: { filePath: fresh, oldString: '', newString: 'alpha\nbeta\ngamma\n', originalFile: '', structuredPatch: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines: ['+alpha', '+beta', '+gamma'] }], userModified: false, replaceAll: false },
}
const noChange = { streak: 1, stop: false, guidance: '' }
const writeNoChange: Call = { input: { file_path: plan, content: body(3) }, output: { type: 'no-change', filePath: plan, content: body(3), structuredPatch: [], originalFile: body(3), noChange } }
const editNoChange: Call = { input: editUpdate().input, output: { ...editUpdate().output, structuredPatch: [], noChange } }
const writeEmptyPatch: Call = { input: writeUpdate().input, output: { ...writeUpdate().output, structuredPatch: [] } }
const editEmptyPatch: Call = { input: editUpdate().input, output: { ...editUpdate().output, structuredPatch: [] } }
const row = `${join(PROJECT, 'data.sqlite')}:items/1`
const rowHunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-{"value":"first"}', '+{"value":"changed"}'] }
const sqliteCreate: Call = { input: { file_path: row, content: '{"value":"first"}\n' }, output: { type: 'create', filePath: row, content: '{"value":"first"}\n', structuredPatch: [], originalFile: null } }
const sqliteUpdate: Call = { input: { file_path: row, content: '{"value":"changed"}\n' }, output: { type: 'update', filePath: row, content: '{"value":"changed"}\n', structuredPatch: [rowHunk], originalFile: '{"value":"first"}\n' } }
const sqliteDelete: Call = { input: { file_path: `${row}#delete`, content: '' }, output: { type: 'delete', filePath: `${row}#delete`, content: '2 rows cascaded', structuredPatch: [], originalFile: '{"id":1}' } }
const sqliteMissing: Call = { input: { file_path: `${row}#delete`, content: '' }, output: { type: 'not-found', filePath: `${row}#delete`, content: '', structuredPatch: [], originalFile: null } }
writeFileSync(plan, OLD)

const HEAD = '  HH:MM:SS [Mercury] '
const FAILED = '✕ HH:MM:SS [Mercury] '
const preview = (shown: number, gutter: number): string[] =>
  Array.from({ length: shown }, (_, i) => `${i === 0 ? '    └ ' : '      '}${String(i + 1).padStart(gutter)}  line ${i + 1} of the plan`)
const boxed = (lead: string, title: string, rowsIn: string[], inner: number): string[] => [
  `${lead}┌ diff · ${title} ${'─'.repeat(inner - title.length - 9)}┐`,
  ...rowsIn.map(line => `      │ ${line.padEnd(inner - 1)}│`),
  `      └${'─'.repeat(inner)}┘`,
]
const DIFF_ROWS = ['1  line 1 of the plan', '2 -line 2 of the plan', '2 +line 2, rewritten', '3 +line 3, added']
const cellsAt = (mounted: Mounted, y: number, from: number, length: number): Array<{ bold: boolean; fg: string }> =>
  Array.from({ length }, (_, i) => mounted.styleAt(from + i, y) ?? { bold: false, fg: '' })

section('§1 Write, a new file: the first line reads Write <path> while the call runs and Wrote N lines to <path> once it has ended well')
{
  const call = writeCreate(12)
  const use = useRec('w_live', 'Write', call.input)
  const mounted = await mountCard([use], { running: ['w_live'] }, 'plan.md')
  const running = cardOf(mounted)
  const nameRow = mounted.lines().findIndex(line => line.includes('Write notes/plan.md'))
  const nameAt = (mounted.lines()[nameRow] ?? '').indexOf('Write')
  const nameCells = cellsAt(mounted, nameRow, nameAt, 5)
  same('running', running, [`${HEAD}Write notes/plan.md`])
  mounted.resize(transcript([use, resultRec('w_live', 'ok', { toolUseResult: call.output })], {}), 120, 40)
  await waitFor(() => mounted.screen().includes('more lines'), 6_000)
  await painted(400)
  same('the same row once the result landed, 12 lines', cardOf(mounted), [`${HEAD}Wrote 12 lines to notes/plan.md`, ...preview(10, 2), '      +2 more lines (ctrl+o to expand)'])
  const lines = mounted.lines()
  const y = lines.findIndex(line => line.includes('Wrote 12 lines to'))
  const line = lines[y] ?? ''
  const verb = cellsAt(mounted, y, line.indexOf('Wrote'), 5)
  const count = cellsAt(mounted, y, line.indexOf('12 lines'), 2)
  const words = cellsAt(mounted, y, line.indexOf('lines to'), 8)
  const path = cellsAt(mounted, y, line.indexOf('notes/plan.md'), 13)
  check('the verb alone carries the name weight: Wrote is bold, in the colour the running name had', y >= 0 && verb.every(c => c.bold) && nameCells.every(c => c.bold) && verb.every(c => c.fg === nameCells[0]!.fg), j({ verb, nameCells }))
  check('the count is bold, lines to is plain, and the path keeps its own colour without bold', count.every(c => c.bold) && words.every(c => !c.bold) && path.every(c => !c.bold) && path.every(c => c.fg !== verb[0]!.fg), j({ count, words, path }))
  mounted.unmount()

  same('0 lines', await card(settled('w0', 'Write', writeCreate(0)), {}, 'empty file'), [`${HEAD}Wrote 0 lines to notes/plan.md`, '    └ (empty file)'])
  same('1 line', await card(settled('w1', 'Write', writeCreate(1)), {}, 'line 1 of'), [`${HEAD}Wrote 1 line to notes/plan.md`, ...preview(1, 1), '      2'])
  same('3 lines', await card(settled('w3', 'Write', writeCreate(3)), {}, 'line 3 of'), [`${HEAD}Wrote 3 lines to notes/plan.md`, ...preview(3, 1), '      4'])
  same('a SQLite row, new', await card(settled('ws', 'Write', sqliteCreate), {}, 'first'), [`${HEAD}Wrote 1 line to data.sqlite:items/1 · not checkpointed`, '    └ 1  {"value":"first"}', '      2'])
}

section('§2 Write over an existing file, and Edit: Updated <path> · +N/-M with the diff under it; Edit that creates: Created <path> · +N/-0')
{
  const updated = [`${HEAD}Updated notes/plan.md · +2/-1`, ...boxed('    └ ', 'plan.md', DIFF_ROWS, 106)]
  same('Write over an existing file', await card(settled('wu', 'Write', writeUpdate()), {}, 'rewritten'), updated)
  same('Edit', await card(settled('eu', 'Edit', editUpdate()), {}, 'rewritten'), updated)
  same('Edit that creates', await card(settled('ec', 'Edit', editCreate), {}, 'gamma'), [`${HEAD}Created notes/new.md · +3/-0`, ...boxed('    └ ', 'new.md', ['1 +alpha', '2 +beta', '3 +gamma'], 106)])
  same('a SQLite row, changed', await card(settled('su', 'Write', sqliteUpdate), {}, 'changed'), [`${HEAD}Updated data.sqlite:items/1 · +1/-1 · not checkpointed`, ...boxed('    └ ', '1', ['1 -{"value":"first"}', '1 +{"value":"changed"}'], 106)])
}

section('§3 every other outcome is the frame it was before the settled line: byte for byte')
{
  const rejectedEdit = [
    `${FAILED}Update notes/plan.md`,
    `  ╭${'─'.repeat(116)}╮`,
    ...['plan.md', ' 1  line 1 of the plan', ' 2 -line 2 of the plan', ' 2 +line 2, rewritten', ' 3 +line 3, added'].map(line => `  │ ${line.padEnd(115)}│`),
    `  ╰${'─'.repeat(116)}╯`,
  ]
  const scenes: Array<[string, Rec[], View, string, string[]]> = [
    ['Edit, running', [useRec('e_run', 'Edit', editUpdate().input)], { running: ['e_run'] }, 'plan.md', [`${HEAD}Update notes/plan.md`]],
    ['Write, queued', [useRec('w_q', 'Write', writeCreate(3).input)], {}, 'plan.md', [`${HEAD}Write notes/plan.md`]],
    ['Edit, queued', [useRec('e_q', 'Edit', editUpdate().input)], {}, 'plan.md', [`${HEAD}Update notes/plan.md`]],
    ['Write, no change', settled('wn', 'Write', writeNoChange), {}, 'No changes', [`${HEAD}Write notes/plan.md`, '    └ No changes — notes/plan.md already matches the provided content']],
    ['Edit, no change', settled('en', 'Edit', editNoChange), {}, 'No changes', [`${HEAD}Update notes/plan.md`, '    └ No changes — notes/plan.md already matches the requested content']],
    ['Write over an existing file, a patch with no changed line', settled('wep', 'Write', writeEmptyPatch), {}, 'No changes', [`${HEAD}Write notes/plan.md`, '    └ No changes']],
    ['Edit, a patch with no changed line', settled('eep', 'Edit', editEmptyPatch), {}, 'No changes', [`${HEAD}Update notes/plan.md`, '    └ No changes']],
    ['Write, rejected', ended('wr', 'Write', writeUpdate().input, REJECT_MESSAGE), {}, 'rejected update', [`${FAILED}Write notes/plan.md`, '    └ Operator rejected update to notes/plan.md']],
    ['Edit, rejected', ended('er', 'Edit', editUpdate().input, REJECT_MESSAGE), {}, 'rewritten', rejectedEdit],
    ['Write, denied', ended('wd', 'Write', writeCreate(3).input, DONT_ASK_REJECT_MESSAGE('Write')), {}, 'denied', [`${FAILED}Write notes/plan.md`, "    └ ✕ Permission to use Write has been denied because Mercury is running in don't ask mode: nothing that needs", '      approval runs in this mode.']],
    ['Edit, denied', ended('ed', 'Edit', editUpdate().input, DONT_ASK_REJECT_MESSAGE('Edit')), {}, 'denied', [`${FAILED}Update notes/plan.md`, "    └ ✕ Permission to use Edit has been denied because Mercury is running in don't ask mode: nothing that needs approval", '      runs in this mode.']],
    ['Write, failed', ended('wf', 'Write', writeCreate(3).input, 'File has not been read yet. Read it first before writing to it.'), {}, 'not been read', [`${FAILED}Write notes/plan.md`, '    └ File has not been read yet.']],
    ['Edit, failed', ended('ef', 'Edit', editUpdate().input, 'String to replace not found in file.'), {}, 'not found', [`${FAILED}Update notes/plan.md`, '    └ ▲ String to replace not found in file.']],
    ['Write, interrupted', ended('wi', 'Write', writeUpdate().input, INTERRUPT_MESSAGE_FOR_TOOL_USE), {}, 'rejected update', [`${FAILED}Write notes/plan.md`, '    └ Operator rejected update to notes/plan.md']],
    ['Edit, interrupted', ended('ei', 'Edit', editUpdate().input, INTERRUPT_MESSAGE_FOR_TOOL_USE), {}, 'rewritten', rejectedEdit],
    ['a SQLite row, deleted', settled('sd', 'Write', sqliteDelete), {}, 'Deleted', [`${HEAD}Write data.sqlite:items/1#delete`, '    └ Deleted one SQLite row — data.sqlite:items/1#delete · 2 rows cascaded · not checkpointed']],
    ['a SQLite row, not found', settled('sm', 'Write', sqliteMissing), {}, 'Row not found', [`${HEAD}Write data.sqlite:items/1#delete`, '    └ Row not found — data.sqlite:items/1#delete']],
  ]
  for (const [name, records, view, until, want] of scenes) same(name, await card(records, view, until), want)
}

section('§4 verbose and the transcript view keep the full record, both lines; the Skill tail (condensed) settles its one row')
{
  const whole = [...preview(12, 2), '      13']
  whole[0] = '       1  line 1 of the plan'
  const record = (lead: string): string[] => [`${lead}Write notes/plan.md`, '    └ Wrote 12 lines to notes/plan.md', ...whole]
  same('Write, a new file, verbose', await card(settled('w12v', 'Write', writeCreate(12)), { verbose: true }, 'line 12 of'), record(HEAD))
  same('Write, a new file, the transcript view', await card(settled('w12t', 'Write', writeCreate(12)), { screen: 'transcript' }, 'line 12 of'), record('  '))
  const diff = boxed('      ', 'plan.md', DIFF_ROWS, 106)
  same('Write over an existing file, verbose', await card(settled('wuv', 'Write', writeUpdate()), { verbose: true }, 'rewritten'), [`${HEAD}Write notes/plan.md`, '    └ Added 2 lines, removed 1 line', ...diff])
  same('Write over an existing file, the transcript view', await card(settled('wut', 'Write', writeUpdate()), { screen: 'transcript' }, 'rewritten'), ['  Write notes/plan.md', '    └ Added 2 lines, removed 1 line', ...diff])
  const wide = boxed('      ', 'plan.md', DIFF_ROWS, 186)
  same('Edit, verbose', await card(settled('euv', 'Edit', editUpdate()), { verbose: true, columns: 200 }, 'rewritten'), [`${HEAD}Update <project>/notes/plan.md`, '    └ Added 2 lines, removed 1 line', ...wide])
  same('Edit, the transcript view', await card(settled('eut', 'Edit', editUpdate()), { screen: 'transcript' }, 'rewritten'), ['  Update notes/plan.md', '    └ Added 2 lines, removed 1 line', ...diff])

  const tail = async (records: Rec[], until: string): Promise<string[]> => {
    const progress = (normalizeMessages(records as never) as unknown[]).map((message, at) => ({ uuid: `p${at}`, data: { type: 'skill_progress', message } }))
    const mounted = await mountOffscreen(inApp(h(Box, { flexDirection: 'column', width: 100 }, skillRows.renderToolUseProgressMessage(progress as never, { tools, verbose: false } as never))), 100, 12)
    try {
      await waitFor(() => mounted.screen().includes(until), 6_000)
      await painted(400)
      const lines = mounted.lines()
      return lines.slice(0, lines.findLastIndex(line => line !== '') + 2)
    } finally {
      mounted.unmount()
    }
  }
  const read = { input: { file_path: plan }, output: { type: 'text', file: { filePath: plan, content: OLD, numLines: 2, startLine: 1, totalLines: 2 } } }
  same('the Skill tail, a Read (unchanged: its result row is blank)', await tail(settled('sr', 'Read', read), 'Read 2 lines'), ['  └   Read notes/plan.md Read 2 lines', ''])
  same('the Skill tail, a Write of a new file', await tail(settled('sw', 'Write', writeCreate(3)), 'plan.md'), ['  └   Wrote 3 lines to notes/plan.md', ''])
  same('the Skill tail, an Edit', await tail(settled('se', 'Edit', editUpdate()), 'plan.md'), ['  └   Updated notes/plan.md · +2/-1', ''])
}

section('§5 the settled line is one row at 80 columns, at 64 (the narrowest size the layout ladder names) and at 40, the path giving way')
{
  const deep = join(PROJECT, 'packages', 'the-transcript', 'src', 'screen', 'messages', 'rows', 'a-load-bearing-file-name.md')
  for (const columns of [80, 64, 40]) {
    const wrote = await card(settled(`w${columns}`, 'Write', writeCreate(3, deep)), { columns, rows: 24 }, 'line 3 of')
    console.log(`  ${columns} columns, Write:${show(wrote)}`)
    const head = wrote[0] ?? ''
    const words = columns === 40 ? 'Wrote 3 l…' : 'Wrote 3 lines to '
    check(`${columns} columns: ${words.trim()} is one row, the end of the file's name kept and the cut marked`, wrote.length === 5 && (wrote[1] ?? '').startsWith('    └ 1  line 1') && head.startsWith(`${HEAD}${words}`) && head.includes('…') && head.endsWith('name.md') && head.length <= columns, j(wrote))
    const updatedRows = await card(settled(`e${columns}`, 'Edit', editUpdate(deep)), { columns, rows: 24 }, 'rewritten')
    console.log(`  ${columns} columns, Edit:${show(updatedRows)}`)
    const updatedHead = updatedRows[0] ?? ''
    check(`${columns} columns: Updated … · +2/-1 is one row, the counts kept whole`, updatedRows.length === 5 && (updatedRows[1] ?? '').startsWith('    └ ') && (updatedRows[1] ?? '').includes('line 1 of the plan') && updatedHead.startsWith(`${HEAD}Updated `) && updatedHead.includes('…') && updatedHead.endsWith(' · +2/-1') && updatedHead.length <= columns && !updatedRows.some(line => line.includes('Added')), j(updatedRows))
  }
  same('80 columns, a short path: the whole card', await card(settled('e80', 'Edit', editUpdate()), { columns: 80, rows: 24 }, 'rewritten'), [`${HEAD}Updated notes/plan.md · +2/-1`, '    └  1  line 1 of the plan', '       2 -line 2 of the plan', '       2 +line 2, rewritten', '       3 +line 3, added'])
}

section('§6 a crewmate with an ask pending reads "waiting for an answer" on its two rows; a session under NEEDS YOU on the board keeps "waiting for your answer"')
{
  const WANT = 'waiting for an answer'
  const NOW = Date.now()
  const work = { id: 'a-ivy', agentId: 'a-ivy', kind: 'agent' as const, name: 'ivy', status: 'running', startTime: NOW - 300_000, model: 'claude-sonnet-5', agentType: 'mercury-crew', inputTokens: 8_000, outputTokens: 700, totalTokens: 8_700, contextTokens: 8_000, pendingAsks: 1 }
  const facts = crewFacts.crewmateFactsOf(work, null)
  check('the words', crewFacts.CREW_ASK_WAIT_WORDS === WANT && facts !== null && crewFacts.crewStatusWords(facts, NOW) === WANT, j(crewFacts.CREW_ASK_WAIT_WORDS), WORDS_FIX)
  const drawn = async (node: React.ReactNode, columns: number, rows: number, until: string): Promise<string[]> => {
    const mounted = await mountOffscreen(inApp(h(Box, { flexDirection: 'column', width: columns }, node)), columns, rows)
    try {
      await waitFor(() => mounted.screen().includes(until), 6_000)
      await painted(300)
      return mounted.lines().filter(line => line !== '')
    } finally {
      mounted.unmount()
    }
  }
  const statusRow = await drawn(h(CrewmateStatusRow, { crewmate: { taskId: 'a-ivy', name: 'ivy', facts, local: undefined, pinned: false, running: 1 }, compact: false, verbose: false }), 100, 6, 'waiting')
  console.log(`  the crewmate's status row:${show(statusRow)}`)
  check("the crewmate's status row (src/screen/spinner/CrewmateStatusRow.tsx)", statusRow.some(line => line.includes(`○ ${WANT}`)) && !statusRow.join(' ').includes('your'), j(statusRow), WORDS_FIX)
  const taskRow = await drawn(h(WorkRowLine, { work }), 120, 4, 'ivy')
  console.log(`  the background tasks list:${show(taskRow)}`)
  check('the background tasks list (src/screen/tasks/background-tasks/rows.tsx)', taskRow.some(line => line.includes(`ivy · ${WANT}`) && line.endsWith(` · ${WANT}`)) && !taskRow.join(' ').includes('your'), j(taskRow), WORDS_FIX)

  const YOURS = 'waiting for your answer'
  _resetConcourseCapsuleForTesting()
  const snapshot = JSON.parse(JSON.stringify(referenceFixtureSnapshot()))
  const working = snapshot.groups.find((g: { id: string }) => g.id === 'working')
  const asking = { ...working.rows[0], sessionId: 's-ask', title: 'Deploy checklist', state: 'needs-you', projectLabel: 'Moodle', ageLabel: '02m', nowLabel: null, workspaceDir: PROJECT }
  snapshot.groups = [{ id: 'needs-you', label: 'NEEDS YOU', rows: [asking] }]
  const QUESTION = '"Deploy checklist" asks to run Read — allow?'
  snapshot.needsYou = [{ obligationId: 'obl-ask', sessionId: 's-ask', title: 'Deploy checklist', question: QUESTION, projectLabel: 'Moodle', agentLabel: 'Mercury', ageLabel: '2m' }]
  snapshot.sectionNotices = []
  snapshot.peek = null
  const nowCell = await drawn(h(LiveNowCell, { row: asking, ask: QUESTION }), 100, 4, 'waiting')
  console.log(`  the board row's NOW cell:${show(nowCell)}`)
  check("the board row's NOW cell is the frame it was (src/screen/concourse/LiveNowCell.tsx)", nowCell.length === 1 && nowCell[0] === `${YOURS} · run Read — allow?`, j(nowCell), BOARD_FIX)
  const callbacks = new Proxy({}, { get: (_target, key) => (key === 'enterBootSettings' ? () => false : () => {}) })
  const board = await mountOffscreen(h(AppStateProvider, { children: h(ThemeProvider, {}, h(ConcourseScreen, { snapshot, callbacks })) }), 160, 44)
  try {
    await waitFor(() => board.screen().includes('status & title') && board.screen().includes('Deploy'), 6_000)
    board.push(KEY.right)
    await waitFor(() => board.screen().includes(' · run Read — allow?'), 6_000)
    await painted(300)
    const peek = board.lines().filter(line => line.includes(' · run Read — allow?')).map(line => line.replace(/^[\s│]+|[\s│]+$/g, ''))
    console.log(`  the board's peek pane:${show(peek)}`)
    check("the board's peek pane is the frame it was (src/screen/concourse/screen/fullTree.tsx)", peek.length === 1 && peek[0] === `${YOURS} · run Read — allow?`, j(peek), BOARD_FIX)
  } finally {
    board.unmount()
  }
}

await releaseScratchHome(SCRATCH)
console.log(`\nprove-write-edit-card-one-line: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
