import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

process.env.TZ = 'UTC'
const R = process.argv[2] ?? join(import.meta.dir, '..', '..')
const RU = pathToFileURL(R).href
const OUT = process.argv[3]
const SAVED_ONLY = process.argv[4] === 'saved'
const home = process.env.MERCURY_CONFIG_DIR
if (OUT === undefined || home === undefined) {
  console.error('usage: MERCURY_CONFIG_DIR=<scratch home> bun close-note-drawings.ts <tree root> <out.json> [saved]')
  process.exit(2)
}
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
Object.assign(process.env, { MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', MERCURY_REDUCED_MOTION: '1', FORCE_COLOR: '3', MERCURY_CRITTER_IDLE: '0', MERCURY_CRITTER_GAZE: '0', MERCURY_CRITTER_SLEEP: '0', MERCURY_RECESS: '0' })

const { mountOffscreen, settle, waitFor } = await import(`${RU}/scripts/lib/settingsPopupHarness.ts`)
const { encodeSeedTranscript } = await import(`${RU}/scripts/lib/seedTranscript.ts`)
const { AnsiEmulator } = await import(`${RU}/scripts/ink-runtime/ansiEmulator.ts`)
const React = (await import(`${RU}/node_modules/react/index.js`)).default
;(await import(`${RU}/src/platform/config/globalConfig.js`)).enableConfigs()
;(await import(`${RU}/src/boot/doors/registerDoors.js`)).registerBootDoors()
await import(`${RU}/src/tools/crewmate/CrewmateTool.js`)
const { default: instances } = await import(`${RU}/src/screen/renderer/instances.js`)
const { renderToString } = await import(`${RU}/src/screen/renderer/staticRender.js`)
const { Box, Text } = await import(`${RU}/src/screen/themedRenderer.js`)
const { AppStateProvider, getDefaultAppState, useSetAppState } = await import(`${RU}/src/screen/app-state/AppState.js`)
const { ThemeProvider } = await import(`${RU}/src/screen/theme/ThemeProvider.js`)
const { KeybindingSetup } = await import(`${RU}/src/screen/keys/KeybindingProviderSetup.js`)
const { TerminalSizeContext } = await import(`${RU}/src/screen/renderer/elements/TerminalSizeContext.js`)
const { TranscriptSwap } = await import(`${RU}/src/screen/chat/CrewmateTranscript.js`)
const { CrewmateDetailDialog } = await import(`${RU}/src/screen/tasks/CrewmateDetailDialog.js`)
const { crewmateTranscriptFile, useCrewmateTranscript } = await import(`${RU}/src/screen/tasks/useCrewmateTranscript.js`)
const { useViewedCrewmate } = await import(`${RU}/src/screen/tasks/useCrewmateView.js`)
const { outcomeDrawingOf } = (await import(`${RU}/src/crew/crewmates/crewmateTranscriptReader.js`)) as { outcomeDrawingOf?: (source: Source | undefined, agentType: string) => string | undefined }
const { createProgressTracker, updateProgressFromMessage, getProgressUpdate } = await import(`${RU}/src/engine/tasks/local-agent/crewmateTask.js`)
const { countToolUses } = await import(`${RU}/src/tools/crewmate/crewmateLifecycle.js`)
const rows = await import(`${RU}/src/tools/crewmate/rows.js`)
const { getAllBaseTools } = await import(`${RU}/src/tools/kit/toolList.js`)
const { noSessionConnector } = await import(`${RU}/src/engine/connector/noSessionConnector.js`)
const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import(`${RU}/src/engine/connector/focusedConnector.js`)

const h = React.createElement
const W = 100
const hosted = { sessionId: 'close-note-session', originalCwd: home }
const resting = noSessionConnector()
setFocusedSessionConnector(new Proxy(resting, {
  get(target, prop, receiver) {
    if (prop === 'sessionId') return () => hosted.sessionId
    if (prop === 'workspace') return () => ({ cwd: home, originalCwd: home })
    const value = Reflect.get(target, prop, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  },
}))
const tools = getAllBaseTools()

type Row = Record<string, unknown>
type Source = 'built-in' | 'dispatch'
type Note = { summary: string; findings: string[]; unresolved: string[]; recommendedNextAction: string; checks: string[] }
type Variant = { rows: Row[]; source?: Source; places: readonly string[]; height?: number; given?: Note; agentType?: string; receiptsOff?: true; draws?: 'note' | 'nothing' }
const GONE = 'crew view, task row gone'
const WATCHED = 'crew view, the call lands while it is watched'
const REENTERED = 'crew view, entered again with the run still on its task row'
const FIVE = [GONE, 'crew view, task row standing', 'task view', 'caller\'s rows, running', 'caller\'s rows, transcript mode'] as const

const BRIEF = 'Read README.md and report its first heading.'
const PROSE = 'The README opens with the heading Fixture.'
const NOTE: Note = { summary: 'The heading is Fixture.', findings: ['README.md:1 is the heading'], unresolved: [], recommendedNextAction: '', checks: [] }
const words = (count: number, mark: string): string => Array.from({ length: count }, (_, n) => `${mark}${String(n + 1).padStart(4, '0')}`).join(' ')
const MANY: Note = { ...NOTE, findings: Array.from({ length: 25 }, (_, n) => `finding ${n + 1}`) }
const TWENTY_ONE: Note = { ...NOTE, findings: Array.from({ length: 21 }, (_, n) => `finding ${n + 1}`) }
const LONG: Note = { summary: words(400, 's'), findings: ['README.md:1 is the heading'], unresolved: [words(100, 'u')], recommendedNextAction: words(100, 'n'), checks: [words(42, 'c')] }
const REFUSAL = '<tool_use_error>Output does not match the required schema: /outcome: must be equal to one of the allowed values</tool_use_error>'
const ACCEPTED = 'Structured output provided successfully'
const saved = (note: Note, opening = '<mercury-envelope>'): string => `${opening}${JSON.stringify(note)}</mercury-envelope>`
const assistant = (id: string, block: Row, stop: string): Row => ({ type: 'assistant', message: { id, role: 'assistant', type: 'message', model: 'claude-sonnet-5', content: [block], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } })
const said = (id: string, text: string, stop = 'tool_use'): Row => assistant(id, { type: 'text', text }, stop)
const called = (id: string, callId: string, input: Row): Row => assistant(id, { type: 'tool_use', id: callId, name: 'StructuredOutput', input }, 'tool_use')
const result = (id: string, content: string, refused = false): Row => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(refused ? { is_error: true } : {}) }] } })
const HEAD: Row[] = [
  { type: 'user', message: { role: 'user', content: BRIEF } },
  assistant('resp-1', { type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: 'cat README.md' } }, 'tool_use'),
  result('bash-1', '# Fixture'),
]
const yielded = (input: Row, id = 'resp-2', callId = 'yield-1'): Row[] => [called(id, callId, input), result(callId, ACCEPTED)]

const SAVED: Record<string, Variant> = {
  envelope: { rows: [...HEAD, said('resp-2', `${PROSE}\n\n${saved(NOTE)}`, 'end_turn')], places: FIVE },
  'envelope-alone': { rows: [...HEAD, said('resp-2', saved(NOTE), 'end_turn')], places: FIVE },
  schema: { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ answer: 'The heading is Fixture.' })], source: 'dispatch', places: FIVE },
  'envelope-21': { rows: [...HEAD, said('resp-2', `${PROSE}\n\n${saved(TWENTY_ONE)}`, 'end_turn')], places: [GONE] },
  plain: { rows: [...HEAD, said('resp-2', PROSE, 'end_turn')], places: FIVE },
  scout: { rows: [...HEAD, said('resp-2', PROSE, 'end_turn')], places: FIVE, agentType: 'mercury-scout' },
}
const YIELDED: Record<string, Variant> = {
  outcome: { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...NOTE })], source: 'built-in', places: [...FIVE, WATCHED, REENTERED] },
  'outcome-alone': { rows: [...HEAD, ...yielded({ outcome: 'done', ...NOTE })], source: 'built-in', places: FIVE },
  repaired: { rows: [...HEAD, said('resp-2', PROSE), called('resp-2', 'yield-1', { outcome: 'finished', ...NOTE }), result('yield-1', REFUSAL, true), ...yielded({ outcome: 'done', ...NOTE }, 'resp-3', 'yield-2')], source: 'built-in', places: [GONE, 'task view', 'caller\'s rows, running', 'caller\'s rows, transcript mode'] },
  'outcome-25': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...MANY })], source: 'built-in', places: [GONE], given: MANY },
  'outcome-long': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...LONG })], source: 'built-in', places: [GONE], height: 70, given: LONG },
  'six-keys-of-a-caller': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...NOTE })], source: 'dispatch', places: [GONE] },
  'scout-outcome': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...NOTE })], source: 'built-in', places: FIVE, agentType: 'mercury-scout' },
  'outcome-receipts-off': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...NOTE })], source: 'built-in', places: FIVE, receiptsOff: true },
  'typed-mark': { rows: [...HEAD, said('resp-2', `${PROSE}\n\n${saved(MANY, '<mercury-envelope drawn>')}`, 'end_turn')], places: [GONE] },
  'scout-silent': { rows: [...HEAD, ...yielded({ outcome: 'done', ...NOTE, summary: PROSE })], source: 'built-in', places: FIVE, agentType: 'mercury-scout' },
  'silent-receipts-off': { rows: [...HEAD, ...yielded({ outcome: 'done', ...NOTE, summary: PROSE })], source: 'built-in', places: FIVE, receiptsOff: true },
  'launched-with-receipts': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...NOTE })], source: 'built-in', places: FIVE, draws: 'note', receiptsOff: true },
  'launched-without-receipts': { rows: [...HEAD, said('resp-2', PROSE), ...yielded({ outcome: 'done', ...NOTE })], source: 'built-in', places: FIVE, draws: 'nothing' },
}
const VARIANTS: Record<string, Variant> = SAVED_ONLY ? SAVED : { ...SAVED, ...YIELDED }

const PROBE_CSI = /\x1b\[(?:[<>=][0-9;]*[a-zA-Z]|\?[0-9;]*\$p|\?[0-9;]*u|[0-9;]*c|6n)/g
const WIDTH_PROBE_WRITE = /\x1b7.*\x1b\[6n/s
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
type Drawing = { lines: string[]; ink: string[]; inks: string[]; rawCallPainted?: boolean; rawCallHanded?: boolean[]; noteLanded?: boolean }
function drawn(height: number, ansi?: string, from?: string): Drawing {
  const emu = new AnsiEmulator(W, height, true)
  if (ansi !== undefined) emu.feed(ansi.replace(/\n/g, '\r\n'))
  else {
    const stdout = [...(instances as Map<{ writes?: string[] }, unknown>).keys()].find(key => Array.isArray(key.writes))!
    for (const write of stdout.writes!) {
      if (WIDTH_PROBE_WRITE.test(write)) continue
      emu.feed(write.replace(PROBE_CSI, ''))
    }
  }
  const all = (emu.lines() as string[]).map(line => line.replace(/\s+$/, ''))
  const top = from === undefined ? 0 : Math.max(0, all.findIndex(line => line.includes(from)))
  const lines = all.slice(top).map(line => line.replace(/close-note-\d{3}/g, 'close-note-NNN'))
  const inks: string[] = []
  const ink = lines.map((line, y) => Array.from(line).map((glyph, x) => {
    const style = emu.styleAt(x, y + top) as { bold: boolean; dim: boolean; italic: boolean; underline: boolean; inverse: boolean; strike: boolean; fg: string; bg: string } | null
    if (glyph === ' ' || style === null) return ' '
    const key = `${style.fg}${style.bg === 'default' ? '' : ` on ${style.bg}`}${style.bold ? ' bold' : ''}${style.dim ? ' dim' : ''}${style.italic ? ' italic' : ''}${style.underline ? ' underline' : ''}${style.inverse ? ' inverse' : ''}${style.strike ? ' strike' : ''}`
    if (!inks.includes(key)) inks.push(key)
    return LETTERS[inks.indexOf(key)] ?? '?'
  }).join(''))
  let last = lines.length
  while (last > 0 && lines[last - 1] === '') last--
  return { lines: lines.slice(0, last), ink: ink.slice(0, last), inks }
}

const wrap = (node: unknown, state: unknown, height: number): unknown => h(AppStateProvider, { initialState: state, children: h(ThemeProvider, null, h(KeybindingSetup, null, h(TerminalSizeContext.Provider, { value: { columns: W, rows: height } }, h(Box, { width: W, height, flexDirection: 'column' }, node)))) })

let serial = 0
const nextId = (): string => `close-note-${String(++serial).padStart(3, '0')}`
const stamped = (agentId: string, entries: Row[]): Row[] => entries.map((entry, n) => ({ uuid: `00000000-0000-4000-8000-${String(serial * 100 + n).padStart(12, '0')}`, parentUuid: n === 0 ? null : `00000000-0000-4000-8000-${String(serial * 100 + n - 1).padStart(12, '0')}`, timestamp: '2026-06-19T12:00:00.000Z', agentId, isSidechain: true, sessionId: hosted.sessionId, cwd: home, version: '1.0.0', ...entry }))

async function crewView(variant: Variant, taskRow: boolean): Promise<Drawing> {
  const agentId = nextId()
  const height = variant.height ?? 30
  const file = crewmateTranscriptFile({ taskId: agentId, local: undefined }, hosted)!
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: variant.agentType ?? 'mercury-crew', description: 'reader', ...(variant.source !== undefined ? { structuredOutputSpec: { schema: { type: 'object' }, mode: 'permissive', source: variant.source, ...(variant.draws !== undefined ? { draws: variant.draws } : {}) } } : {}) }))
  writeFileSync(file, encodeSeedTranscript(stamped(agentId, variant.rows), hosted.sessionId))
  const row = { id: agentId, type: 'local_agent', status: 'completed', description: 'reader', agentId, agentType: variant.agentType ?? 'mercury-crew', prompt: BRIEF, startTime: 1, endTime: 100, isBackgrounded: true }
  const state = { ...getDefaultAppState(), viewingCrewmateTaskId: agentId, tasks: taskRow ? { [agentId]: row } : {} }
  const view = await mountOffscreen(wrap(h(TranscriptSwap, { lead: h(Text, null, 'LEAD-FALLBACK'), tools, commands: [], screen: 'prompt' }), state, height), W, height)
  try {
    await waitFor(() => view.screen().includes('cat README.md'), 4000)
    await settle(200)
    return drawn(height, undefined, '[you')
  } finally {
    view.unmount()
  }
}

async function crewViewWatched(variant: Variant, reentered: boolean): Promise<Drawing> {
  const agentId = nextId()
  const all = stamped(agentId, variant.rows)
  const call = all.findIndex(row => row.type === 'assistant' && ((row.message as { content: Row[] }).content[0]!.name === 'StructuredOutput'))
  const file = crewmateTranscriptFile({ taskId: agentId, local: undefined }, hosted)!
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'mercury-crew', description: 'reader', structuredOutputSpec: { schema: { type: 'object' }, mode: 'permissive', source: variant.source } }))
  writeFileSync(file, encodeSeedTranscript(reentered ? all : all.slice(0, call), hosted.sessionId))
  const row = { id: agentId, type: 'local_agent', status: 'completed', description: 'reader', agentId, agentType: 'mercury-crew', prompt: BRIEF, startTime: 1, endTime: 100, isBackgrounded: true, retain: true, messages: reentered ? all : ([] as Row[]) }
  let setState: ((update: (prev: Row) => Row) => void) | undefined
  const handed: boolean[] = []
  const Grab = (): null => {
    setState = useSetAppState()
    const transcript = useCrewmateTranscript(useViewedCrewmate(), 0) as { messages: Row[] } | null
    if (transcript !== null) handed.push(transcript.messages.some(entry => entry.type === 'assistant' && (entry.message as { content: Row[] }).content.some(block => block.type === 'tool_use' && block.name === 'StructuredOutput')))
    return null
  }
  const state = { ...getDefaultAppState(), viewingCrewmateTaskId: agentId, tasks: { [agentId]: row } }
  const view = await mountOffscreen(wrap(h(React.Fragment, null, h(Grab), h(TranscriptSwap, { lead: h(Text, null, 'LEAD-FALLBACK'), tools, commands: [], screen: 'prompt' })), state, 30), W, 30)
  try {
    await waitFor(() => view.screen().includes(PROSE), 4000)
    await settle(200)
    if (!reentered) setState!(prev => ({ ...prev, tasks: { ...(prev.tasks as Row), [agentId]: { ...row, messages: all.slice(call) } } }))
    const noteLanded = await waitFor(() => view.screen().includes('close note'), 3000).then(() => true, () => false)
    await settle(200)
    const stdout = [...(instances as Map<{ writes?: string[] }, unknown>).keys()].find(key => Array.isArray(key.writes))!
    return { ...drawn(30, undefined, '[you'), rawCallPainted: stdout.writes!.join('').includes('StructuredOutput'), rawCallHanded: handed, noteLanded }
  } finally {
    view.unmount()
  }
}

function trackerOf(agentId: string, variant: Variant): unknown {
  const tracker = createProgressTracker(variant.source === 'built-in')
  for (const message of stamped(agentId, variant.rows)) updateProgressFromMessage(tracker, message.type === 'assistant' ? { ...message, message: { ...(message.message as Row), usage: undefined } } : message, undefined, tools)
  return tracker
}

async function taskView(variant: Variant): Promise<Drawing> {
  const agentId = nextId()
  const agent = { id: agentId, type: 'local_agent', status: 'running', startTime: Date.now() - 12_000, agentId, agentType: variant.agentType ?? 'mercury-crew', description: 'reader', prompt: BRIEF, isBackgrounded: true, outputFile: '/n', outputOffset: 0, notified: false, progress: getProgressUpdate(trackerOf(agentId, variant)) }
  const view = await mountOffscreen(wrap(h(CrewmateDetailDialog, { agent, onDone: () => {} }), getDefaultAppState(), 30), W, 30)
  try {
    await waitFor(() => view.screen().includes(BRIEF), 4000)
    await settle(200)
    const drawing = drawn(30)
    return { ...drawing, lines: drawing.lines.map(line => line.replace(/\b\d+(\.\d+)?s\b/g, '<t>')) }
  } finally {
    view.unmount()
  }
}

async function nested(variant: Variant, transcript: boolean): Promise<Drawing> {
  const agentId = nextId()
  const messages = stamped(agentId, variant.rows)
  const drawing = variant.draws ?? outcomeDrawingOf?.(variant.source, variant.agentType ?? 'mercury-crew')
  const progress = messages.slice(1).map((message, n) => ({ type: 'progress', uuid: `10000000-0000-4000-8000-${String(serial * 100 + n).padStart(12, '0')}`, timestamp: '2026-06-19T12:00:00.000Z', toolUseID: 'launch-1', parentToolUseID: 'launch-1', data: { type: 'agent_progress', message, prompt: BRIEF, agentId, ...(drawing !== undefined ? { outcomeDrawing: drawing } : {}) } }))
  const node = transcript
    ? rows.renderToolResultMessage({ status: 'completed', prompt: BRIEF, agentId, content: [{ type: 'text', text: PROSE }], totalToolUseCount: countToolUses(messages, variant.source), totalDurationMs: 1200, totalTokens: 0 }, progress, { tools, verbose: false, isTranscriptMode: true })
    : rows.renderToolUseProgressMessage(progress, { tools, verbose: false, terminalSize: { columns: W, rows: 30 }, inProgressToolCallCount: 1, isTranscriptMode: false, toolUseID: 'launch-1' })
  return drawn(30, await renderToString(h(AppStateProvider, { initialState: getDefaultAppState(), children: h(ThemeProvider, null, node) }), W))
}

function walked(place: 'running' | 'transcript' | 'settled'): number {
  const agentId = nextId()
  let reads = 0
  const progress = stamped(agentId, YIELDED.outcome!.rows).slice(1).map((message, n) => {
    const data = { type: 'agent_progress', message, prompt: BRIEF, agentId, outcomeDrawing: 'note' }
    const row = { type: 'progress', uuid: `10000000-0000-4000-8000-${String(serial * 100 + n).padStart(12, '0')}`, timestamp: '2026-06-19T12:00:00.000Z', toolUseID: 'launch-1', parentToolUseID: 'launch-1' }
    if (n !== 1) return { ...row, data }
    return Object.defineProperty(row, 'data', {
      enumerable: true,
      get: () => {
        reads++
        return data
      },
    })
  })
  if (place === 'running') rows.renderToolUseProgressMessage(progress, { tools, verbose: false, terminalSize: { columns: W, rows: 30 }, inProgressToolCallCount: 1, isTranscriptMode: false, toolUseID: 'launch-1' })
  else rows.renderToolResultMessage({ status: 'completed', prompt: BRIEF, agentId, content: [{ type: 'text', text: PROSE }], totalToolUseCount: 1, totalDurationMs: 1200, totalTokens: 0 }, progress, { tools, verbose: false, isTranscriptMode: place === 'transcript' })
  return reads
}

const places: Record<string, Drawing> = {}
const tallies: Record<string, { tracker: number; launch: number }> = {}
const given: Record<string, Note> = {}
try {
  for (const [name, variant] of Object.entries(VARIANTS)) {
    if (variant.receiptsOff) process.env.MERCURY_CHANGE_RECEIPTS = '0'
    else delete process.env.MERCURY_CHANGE_RECEIPTS
    for (const place of variant.places) {
      places[`${name} · ${place}`] =
        place === GONE ? await crewView(variant, false)
        : place === FIVE[1] ? await crewView(variant, true)
        : place === WATCHED ? await crewViewWatched(variant, false)
        : place === REENTERED ? await crewViewWatched(variant, true)
        : place === FIVE[2] ? await taskView(variant)
        : await nested(variant, place === FIVE[4])
    }
    const agentId = nextId()
    tallies[name] = { tracker: (getProgressUpdate(trackerOf(agentId, variant)) as { totalToolUseCount: number }).totalToolUseCount, launch: countToolUses(stamped(agentId, variant.rows), variant.source) }
    if (variant.given !== undefined) given[name] = variant.given
  }
} finally {
  releaseFocusedSessionConnector()
}
const walks = { running: walked('running'), transcript: walked('transcript'), settled: walked('settled') }
writeFileSync(OUT, JSON.stringify({ places, tallies, given, walks }, null, 1) + '\n')
for (const [name, drawing] of Object.entries(places)) {
  console.log(`\n── ${name}`)
  drawing.lines.forEach((line, y) => {
    console.log(`  |${line}`)
    if (drawing.ink[y]!.trim() !== '') console.log(`  :${drawing.ink[y]}`)
  })
  console.log(`  inks: ${drawing.inks.map((key, n) => `${LETTERS[n]}=${key}`).join(' · ')}`)
}
console.log(`\ntallies: ${JSON.stringify(tallies)}`)
console.log(`walks: ${JSON.stringify(walks)}`)
process.exit(0)
