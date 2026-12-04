#!/usr/bin/env bun
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import stripAnsi from 'strip-ansi'

const ROOT = resolve(import.meta.dir, '..', '..')
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const SCRATCH = mkdtempSync(join(process.env.SCRATCHPAD ?? tmpdir(), 'seat-rows-'))
const HOME = join(SCRATCH, 'home')
const PROJECT = join(SCRATCH, 'project')
for (const dir of [HOME, join(SCRATCH, 'daemon'), PROJECT]) mkdirSync(dir, { recursive: true })
process.chdir(PROJECT)
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_DAEMON_DIR = join(SCRATCH, 'daemon')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_FULLSCREEN = '1'
process.env.MERCURY_HELM_HOME = '1'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_LIVE_GLYPHS = '0'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1'
delete process.env.MERCURY_HOME

const src = (rel: string): string => join(ROOT, 'src', rel)
const React = (await import(Bun.resolveSync('react', join(ROOT, 'src')))).default as typeof import('react')
const { default: ScreenInstance } = await import(src('screen/renderer/screenInstance.tsx'))
const { App } = await import(src('boot/App.tsx'))
const { getDefaultAppState } = await import(src('screen/app-state/AppStateStore.ts'))
const { KeybindingSetup } = await import(src('screen/keys/KeybindingProviderSetup.tsx'))
const { initializeSurfaceRoute, ROOT_CHAT_ROUTE } = await import(src('screen/routes/surfaceRoute.ts'))
const { enableConfigs, saveCurrentProjectConfig } = await import(src('platform/settings/config.ts'))
const { default: instances } = await import(src('screen/renderer/instances.ts'))
const { Messages } = await import(src('screen/messages/Messages.tsx'))
const { getTools } = await import(src('tools/kit/toolList.ts'))
const { CrewmateTool } = await import(src('tools/crewmate/CrewmateTool.tsx'))
const { CREWMATE_TOOL_NAME } = await import(src('tools/kit/names/crewmate.ts'))
const { fitSeatSide, seatSideOf } = await import(src('screen/messages/crewSeatSide.ts'))
const { crewmateFactsOf } = await import(src('engine/connector/crewFacts.ts'))
const { hasNoticeFold } = await import(src('engine/message-shapes/noticeRows.ts'))
type WorkRow = import('../../src/engine/connector/types.ts').WorkRowV1
type BoardSeat = import('../../src/crew/board/contracts.ts').BoardSeat

enableConfigs()
saveCurrentProjectConfig(config => ({ ...config, hasCompletedProjectOnboarding: true }))
const h = React.createElement
let checks = 0
let failures = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${label}${good ? '' : ` — ${detail}${detail ? '; ' : ''}the start row's right side is seatSideOf and fitSeatSide in src/screen/messages/crewSeatSide.ts, the rows are painted by src/screen/messages/CrewChatRow.tsx, the launch card by renderGroupedCrewmateToolUse in src/tools/crewmate/rows.tsx from the start rows buildMessageLookups in src/engine/messages/lookups.ts finds`}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
const j = (value: unknown): string => JSON.stringify(value)
const hardLimit = setTimeout(() => {
  console.error('prove-seat-rows exceeded its deadline; a frame never reached the state a section waited for, so read the last frame printed above')
  process.exit(1)
}, 120_000)
hardLimit.unref()

section('§1 the fit: what is dropped first when the row does not fit, and where the phase is cut')
{
  const live = { counts: ['25.2k context', '6 in · 644 out', '17k cached'], words: 'streaming · ~75 tokens so far', after: [] }
  const whole = '25.2k context · 6 in · 644 out · 17k cached · streaming · ~75 tokens so far'
  check('with room for all of it the side is the launch block\'s line, word for word', fitSeatSide(live, whole.length) === whole, j(fitSeatSide(live, whole.length)))
  check('one column short, cached is dropped first', fitSeatSide(live, whole.length - 1) === '25.2k context · 6 in · 644 out · streaming · ~75 tokens so far', j(fitSeatSide(live, whole.length - 1)))
  check('then in · out', fitSeatSide(live, 61) === '25.2k context · streaming · ~75 tokens so far', j(fitSeatSide(live, 61)))
  check('then the context count', fitSeatSide(live, 44) === 'streaming · ~75 tokens so far', j(fitSeatSide(live, 44)))
  check('then the phase is cut at the right edge with an ellipsis', fitSeatSide(live, 20) === 'streaming · ~75 tok…', j(fitSeatSide(live, 20)))
  check('with fewer than 12 columns left the side is not painted at all', fitSeatSide(live, 11) === null && fitSeatSide(live, 12) === 'streaming ·…', `${j(fitSeatSide(live, 11))} / ${j(fitSeatSide(live, 12))}`)
  const landed = { counts: [], words: 'landed in 1h 22m', after: ['310k context'] }
  check('a finished seat\'s side drops its context count before its time is cut', fitSeatSide(landed, 40) === 'landed in 1h 22m · 310k context' && fitSeatSide(landed, 29) === 'landed in 1h 22m' && fitSeatSide(landed, 14) === 'landed in 1h …', [40, 29, 14].map(room => j(fitSeatSide(landed, room))).join(' / '))
}

section('§2 the words: the crew ledger decides first, then the board\'s wait')
{
  const now = Date.parse('2026-12-03T22:20:00.000Z')
  const row = (extra: Partial<WorkRow>): WorkRow => ({ id: 'a-seat', kind: 'agent', name: 'Prompt tiers', status: 'running', startTime: now - 82_000, ...extra }) as WorkRow
  const facts = (extra: Partial<WorkRow>) => crewmateFactsOf(row(extra), 's1')!
  const wide = (extra: Partial<WorkRow>, seat?: BoardSeat): string | null => fitSeatSide(seatSideOf(facts(extra), seat, now), 200)
  const waiting: BoardSeat = { agent: 'a-seat', name: 'a-tiers', team: 'wave-a', state: 'parked', wait: { eventId: 'e1', seq: 4, version: 1, predicate: { kind: 'seat', agent: 'a-cap', name: 'a-cap' }, standing: false } }
  const standing: BoardSeat = { agent: 'a-seat', name: 'a-cap', team: 'wave-a', captain: true, state: 'parked', wait: { eventId: 'e2', seq: 5, version: 1, predicate: { kind: 'team', team: 'wave-a' }, standing: true } }
  check('a seat the ledger holds with no usage and no phase is initialising', wide({}) === 'initialising…', j(wide({})))
  check('a phase before any usage paints alone, and "usage not reported" never stands on the row', wide({ phase: { phase: 'first-byte', sinceMs: now - 3000, budgetMs: 120_000 } }) === 'waiting for the first byte · 3s, limit 2m', j(wide({ phase: { phase: 'first-byte', sinceMs: now - 3000, budgetMs: 120_000 } })))
  const streaming = wide({ inputTokens: 6, outputTokens: 644, cacheReadTokens: 17000, contextTokens: 25200, totalTokens: 650, phase: { phase: 'streaming', sinceMs: now - 2000, streamedChars: 300 } })
  check('a running seat reads as the launch block\'s second line: the counts, then the phase', streaming === '25.2k context · 6 in · 644 out · 17k cached · streaming · ~75 tokens so far', j(streaming))
  check('a tool phase reads as what the seat reads or runs', wide({ contextTokens: 31000, inputTokens: 6, outputTokens: 644, totalTokens: 650, activity: 'Reading …/WAVE-B.md', phase: { phase: 'tool', sinceMs: now } }) === '31k context · 6 in · 644 out · Reading …/WAVE-B.md', j(wide({ contextTokens: 31000, inputTokens: 6, outputTokens: 644, totalTokens: 650, activity: 'Reading …/WAVE-B.md', phase: { phase: 'tool', sinceMs: now } })))
  const done = { status: 'completed', endTime: now, contextTokens: 310_000, inputTokens: 10, outputTokens: 20, totalTokens: 30 } as const
  check('a landed seat whose board seat holds a wait reads parked, in the park row\'s own words', wide(done, waiting) === 'parked · waiting on seat a-cap posts', j(wide(done, waiting)))
  check('a landed seat with no wait reads how long it took, then its context count', wide(done, { ...waiting, wait: undefined }) === 'landed in 1m 22s · 310k context' && wide(done) === 'landed in 1m 22s · 310k context', `${j(wide(done, { ...waiting, wait: undefined }))} / ${j(wide(done))}`)
  check('a failed captain is never parked: the store calls every seat that is not running parked, and its standing wait stays armed', wide({ ...done, status: 'failed' }, standing) === 'failed · 1m 22s · 310k context', j(wide({ ...done, status: 'failed' }, standing)))
  check('a running captain is live: its standing wait is armed while it runs', wide({ phase: { phase: 'request-sent', sinceMs: now } }, { ...standing, state: 'running' }) === 'request sent', j(wide({ phase: { phase: 'request-sent', sinceMs: now } }, { ...standing, state: 'running' })))
}

section('§3 the fold: only a park row that carries a final message may open')
{
  const chat = (lifecycle: Record<string, unknown>) => ({ type: 'system', subtype: 'crew_chat', lifecycle, content: 'x', level: 'info' })
  check('a park row with a final message has a fold', hasNoticeFold(chat({ kind: 'parked', event: 'seat a-cap posts', result: 'One line.\nTwo lines.' }) as never))
  check('a park row with none has no fold, and neither has one whose message is blank', !hasNoticeFold(chat({ kind: 'parked', event: 'seat a-cap posts' }) as never) && !hasNoticeFold(chat({ kind: 'parked', event: 'seat a-cap posts', result: ' \n ' }) as never))
  check('a start row has no fold', !hasNoticeFold(chat({ kind: 'joined' }) as never))
}

type Rec = Record<string, unknown>
const iso = (at: number): string => new Date(at).toISOString()
const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
const uuidAt = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T0 = Date.parse('2026-12-03T22:18:38.000Z')
const SEATS = ['judge', 'writer', 'keeper'] as const
const callId = (seat: string): string => `toolu_seats_${seat}`
const launch = (n: number, seat: string): Rec => ({
  type: 'assistant', uuid: uuidAt(n), timestamp: iso(T0), requestId: 'req_seats',
  message: { id: 'msg_seats', type: 'message', role: 'assistant', model: 'fixture-model', stop_reason: 'tool_use', stop_sequence: null, usage, content: [{ type: 'tool_use', id: callId(seat), name: CREWMATE_TOOL_NAME, input: { name: seat, description: `Seat ${seat}`, prompt: `work as ${seat}`, crewmate_type: 'mercury-crew', run_in_background: true } }] },
})
const launched = (n: number, seat: string): Rec => ({
  type: 'user', uuid: uuidAt(n), timestamp: iso(T0 + 1000),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId(seat), content: [{ type: 'text', text: `Crewmate launched in the background: ${seat}` }] }] },
  toolUseResult: { isAsync: true, status: 'async_launched', agentId: `agent-${seat}`, description: `Seat ${seat}`, prompt: `work as ${seat}`, outputFile: join(PROJECT, `${seat}.output`), canReadOutputFile: true },
})
const chatRow = (n: number, seat: string, content: string, lifecycle: Rec, agent: boolean): Rec => ({
  type: 'system', subtype: 'crew_chat', level: 'info', isMeta: false, uuid: uuidAt(n), timestamp: iso(T0 + 2000), content, seq: n, name: seat, ...(agent ? { agent: `agent-${seat}` } : {}), slot: SEATS.indexOf(seat as never) + 1, team: 'lists', authorRole: 'system', kind: 'notice', mentions: [], addresses: [], lifecycle,
})
const started = (n: number, seat: string, agent = true): Rec => chatRow(n, seat, 'joined · team lists', { kind: 'joined' }, agent)

class Output extends EventEmitter {
  isTTY = true
  rows = 40
  constructor(public columns: number) { super() }
  write(): boolean { return true }
}
class Input extends EventEmitter {
  isTTY = true
  isRaw = false
  setEncoding(): this { return this }
  setRawMode(value: boolean): this { this.isRaw = value; return this }
  ref(): this { return this }
  unref(): this { return this }
  read(): string | null { return null }
  get readableLength(): number { return 0 }
}
const tools = [...getTools(getDefaultAppState().toolPermissionContext).filter((tool: { name: string }) => tool.name !== CREWMATE_TOOL_NAME), CrewmateTool]
async function frameOf(records: Rec[], columns = 100, later?: Rec[]): Promise<string[]> {
  initializeSurfaceRoute(ROOT_CHAT_ROUTE)
  let shown = records
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  const read = (): Rec[] => shown
  function Harness(): React.ReactNode {
    const now = React.useSyncExternalStore(subscribe, read, read)
    return h(KeybindingSetup, null, h(Messages as never, { messages: now, tools, commands: [], verbose: false, toolJSX: null, toolUseConfirmQueue: [], inProgressToolUseIDs: new Set<string>(), isRewindPickerVisible: false, conversationId: 'seat-rows', screen: 'prompt', streamingToolUses: [], isLoading: false, suppressLogo: true } as never))
  }
  const stdout = new Output(columns)
  const ink = new ScreenInstance({ stdout: stdout as never, stdin: new Input() as never, stderr: new Output(columns) as never, exitOnCtrlC: false, patchConsole: false })
  instances.set(stdout as never, ink)
  ink.render(h(App, { initialState: { ...getDefaultAppState(), expandedView: 'none' }, getFpsMetrics: () => undefined }, h(Harness)))
  const lines = (): string[] => stripAnsi(ink.lastFrameText()).split('\n').map(line => line.replace(/\s+$/, '')).filter(line => line.trim() !== '')
  const steadied = async (): Promise<void> => {
    const end = Date.now() + 6000
    let last = ''
    let steady = 0
    while (Date.now() < end && steady < 12) {
      await new Promise(tick => setTimeout(tick, 50))
      const now = lines().join('\n')
      steady = now === last && now !== '' ? steady + 1 : 0
      last = now
    }
  }
  await steadied()
  if (later !== undefined) {
    shown = later
    for (const listener of listeners) listener()
    await steadied()
  }
  const out = lines()
  ink.unmount()
  await ink.waitUntilExit()
  instances.delete(stdout as never)
  return out
}
const tree = (lines: string[]): string[] => lines.filter(line => /[├└]─/.test(line)).map(line => line.trim())
const calls = [{ type: 'user', uuid: uuidAt(1), timestamp: iso(T0 - 1000), message: { role: 'user', content: 'launch the seats' } }, ...SEATS.map((seat, n) => launch(10 + n, seat))]
const answers = SEATS.map((seat, n) => launched(20 + n, seat))

section('§4 the launch block is decided from the transcript: a member leaves the tree only when the transcript holds that seat\'s start row')
{
  const none = await frameOf([...calls, ...answers])
  check('with no start row in the transcript the block paints every member\'s two lines, as on an older build', none.some(line => line.includes('3 background crewmates launched')) && tree(none).length === 3 && SEATS.every(seat => tree(none).some(line => line.includes(`(Seat ${seat})`))), j(none))
  const mixed = await frameOf([...calls, ...answers, started(30, 'judge'), started(31, 'writer')])
  check('with two start rows the header keeps its count and the tree lists the one member without a row', mixed.some(line => line.includes('3 background crewmates launched')) && tree(mixed).length === 1 && tree(mixed)[0]!.includes('(Seat keeper)') && tree(mixed)[0]!.startsWith('└─'), j(mixed))
  const all = await frameOf([...calls, ...answers, ...SEATS.map((seat, n) => started(30 + n, seat))])
  check('with every start row the header stands alone', all.some(line => line.includes('3 background crewmates launched')) && tree(all).length === 0 && SEATS.every(seat => all.filter(line => line.includes(`[${seat}] joined · team lists`)).length === 1), j(all))
  const old = await frameOf([...calls, ...answers, ...SEATS.map((seat, n) => started(30 + n, seat, false))])
  check('a start row from an older build carries no agent id: it paints as it did, and the block keeps its members', tree(old).length === 3 && SEATS.every(seat => old.some(line => /^\d\d:\d\d:\d\d \[/.test(line.trim()) && line.trim().endsWith(`[${seat}] joined · team lists`))), j(old))
  const late = await frameOf([...calls, ...answers], 100, [...calls, ...answers, ...SEATS.map((seat, n) => started(30 + n, seat))])
  check('start rows that land after the block has settled still take their seats out of its tree', late.some(line => line.includes('3 background crewmates launched')) && tree(late).length === 0 && SEATS.every(seat => late.filter(line => line.includes(`[${seat}] joined · team lists`)).length === 1), j(late))
}

section('§5 the park row: one row, with the fold when it carries the seat\'s final message')
{
  const park = (result?: string): Rec => chatRow(40, 'judge', 'parked · waiting on seat writer posts', { kind: 'parked', event: 'seat writer posts', ...(result === undefined ? {} : { result }) }, true)
  const withWords = await frameOf([park('First line.\nSecond line.\nThird line.')])
  check('a park row that carries a final message ends with its line count and the fold mark', withWords.some(line => /^\d\d:\d\d:\d\d \[judge\] parked · waiting on seat writer posts · 3 lines ›$/.test(line.trim())), j(withWords))
  const single = await frameOf([park('Only line.')])
  check('one line is counted as one line', single.some(line => line.trim().endsWith('parked · waiting on seat writer posts · 1 line ›')), j(single))
  const bare = await frameOf([park()])
  check('a park row with no final message is the row as it paints today, with no fold', bare.some(line => /^\d\d:\d\d:\d\d \[judge\] parked · waiting on seat writer posts$/.test(line.trim())) && !bare.some(line => line.includes('›')), j(bare))
}

clearTimeout(hardLimit)
rmSync(SCRATCH, { recursive: true, force: true })
console.log(`\nprove-seat-rows: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
