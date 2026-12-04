#!/usr/bin/env bun
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountOffscreen, waitFor } from '../lib/settingsPopupHarness.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
for (const key of ['MERCURY_COMPACT', 'MERCURY_AUTO_COMPACT', 'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_BLOCKING_LIMIT_OVERRIDE', 'MERCURY_DISABLE_1M_CONTEXT', 'MERCURY_MODEL']) delete process.env[key]
const home = mkdtempSync(join(tmpdir(), 'chosen-window-gauge-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { enableConfigs, saveGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const lines = await import('../../src/engine/compaction-window/autoFoldWindow.ts')
const hold = await import('../../src/engine/compaction/windowHold.ts')
const { contextFillView, foldLineOfView } = await import('../../src/engine/context-window/contextFill.ts')
const { analyzeContextUsage } = await import('../../src/engine/context-window/analyzeContext.ts')
const { transitionWindowFact } = await import('../../src/models/roads/transitionPreview.ts')
const { requestSizeWarning } = await import('../../src/engine/compaction/overflowRecovery.ts')
const { runWithCrewmateContext } = await import('../../src/crew/agents/crewmateContext.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { createSystemMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
const React = await import('react')
const { SystemTextMessage } = await import('../../src/screen/messages/SystemTextMessage.tsx')
const { TokenWarning } = await import('../../src/screen/composer/TokenWarning.tsx')

const MODEL = 'claude-fable-5-2'
const STATE = 'calculateTokenWarningState in src/engine/compaction-window/autoFoldWindow.ts must give today\'s answer when it is handed no fold line or the chosen one, count to a higher line it is handed, and take the model\'s own lines past the chosen blocking limit when it is told no line is known'
const VIEW = 'contextFillView in src/engine/context-window/contextFill.ts must publish the line knownFoldLine (src/engine/compaction/windowHold.ts) gives for the conversation it measures: the due line of a hold, the chosen line where none stands, and none where this process cannot know'
const SCREEN = 'TokenWarning (src/screen/composer/TokenWarning.tsx), Notifications.tsx beside it and buildVitalsModel (src/screen/cockpit-gauges/helmVitalsModel.ts) must hand calculateTokenWarningState the line of the view they paint (foldLineOfView)'
let failures = 0
let checks = 0
function check(label: string, ok: boolean, seen: unknown, change: string): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : `: ${JSON.stringify(seen)} — change: ${change}`}`)
}
const choose = (settings: Record<string, unknown>): void => saveGlobalConfig(config => ({ ...config, ...settings }))
const used = (tokens: number): unknown[] => [{ type: 'assistant', uuid: 'gauge-reply', message: { id: 'reply', role: 'assistant', model: MODEL, content: [{ type: 'text', text: 'reply' }], stop_reason: 'end_turn', usage: { input_tokens: tokens, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }]
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const COUNTS = [0, 10_000, 44_499, 44_500, 51_600, 64_499, 64_500, 70_000, 76_999, 77_000, 100_000, 500_000, 956_999, 957_000, 977_000]

for (const [named, settings] of [['auto', { autoCompactWindow: undefined }], ['100,000 chosen', { autoCompactWindow: 100_000 }]] as const) {
  choose({ ...settings, autoCompactEnabled: true })
  const chosen = lines.getAutoFoldThreshold(MODEL)
  check(`${named}: handed the chosen fold line, every count reads as it does handed none`, COUNTS.every(count => same(lines.calculateTokenWarningState(count, MODEL), lines.calculateTokenWarningState(count, MODEL, undefined, chosen))), COUNTS.map(count => [count, lines.calculateTokenWarningState(count, MODEL), lines.calculateTokenWarningState(count, MODEL, undefined, chosen)]).find(([, a, b]) => !same(a, b)), STATE)
}
choose({ autoCompactWindow: undefined })
check('auto: told no line is known, every count still reads as today (nothing is chosen below the model)', COUNTS.every(count => same(lines.calculateTokenWarningState(count, MODEL), lines.calculateTokenWarningState(count, MODEL, undefined, null))), null, STATE)

choose({ autoCompactWindow: 100_000 })
const main = {}
hold.workingWindow(main, MODEL, 50_000)
const unheld = contextFillView(used(70_000) as never, MODEL)
check('100,000 chosen, no hold, 70,000 used: the view publishes the chosen line (6.45% of the window) and nothing left, as today', unheld.compactAtPct === 6.45 && unheld.leftUntilCompactPct === 0 && foldLineOfView(unheld) === 64_500, unheld, VIEW)
hold.holdAt(main, MODEL, 157_838)
const far = contextFillView(used(160_000) as never, MODEL)
const state = (count: number, line: number | null): { level: string; pctLeft?: number } => lines.calculateTokenWarningState(count, MODEL, undefined, line)
check('held at 157,838 with 160,000 used: the view publishes the due line 222,338 and 6% left until it', foldLineOfView(far) === 222_338 && far.leftUntilCompactPct === 6 && Math.abs((far.compactAtPct ?? 0) - 22.2338) < 1e-9, far, VIEW)
check('held: far under the due line the level is ok; in its last 20,000 it warns; at it the fold is due; the chosen ladder is 12,500 above it', same([state(160_000, 222_338).level, state(202_337, 222_338).level, state(202_338, 222_338).level, state(222_338, 222_338).level, state(234_837, 222_338).level, state(234_838, 222_338).level], ['ok', 'ok', 'warn', 'compact', 'compact', 'blocked']) && state(215_000, 222_338).pctLeft === 1, [202_337, 202_338, 222_338, 234_837, 234_838].map(count => [count, state(count, 222_338)]), STATE)
const working = hold.workingWindow(main, MODEL, 160_000)
check('the engine\'s trigger and gate read the same two lines the screen is handed: 222,338 and 234,838', working.foldLine === 222_338 && working.blockingLimit === 234_838 && lines.blockingLimitAt(MODEL, 222_338) === 234_838, working, STATE)

const seat = { agentType: 'subagent' as const, agentId: 'gauge-seat' }
hold.workingWindow({ agentId: seat.agentId }, MODEL, 50_000)
const seatView = runWithCrewmateContext(seat, () => contextFillView(used(70_000) as never, MODEL))
check('a held lead with an unheld seat: inside the seat\'s run the view reads the seat\'s own line, the chosen 64,500', foldLineOfView(seatView) === 64_500 && foldLineOfView(contextFillView(used(160_000) as never, MODEL)) === 222_338, seatView, VIEW)
hold.holdAt({ agentId: seat.agentId }, MODEL, 300_000)
hold.workingWindow(main, MODEL, 30_000)
const heldSeat = runWithCrewmateContext(seat, () => contextFillView(used(310_000) as never, MODEL))
const freeLead = contextFillView(used(70_000) as never, MODEL)
check('the reverse, a held seat with an unheld lead: the seat counts to 364,500 and the lead to 64,500', foldLineOfView(heldSeat) === 364_500 && heldSeat.leftUntilCompactPct === 5 && foldLineOfView(freeLead) === 64_500, { heldSeat, freeLead }, VIEW)

const stranger = { agentType: 'subagent' as const, agentId: 'gauge-stranger' }
const unknown = runWithCrewmateContext(stranger, () => contextFillView(used(160_000) as never, MODEL))
check('a conversation past the chosen blocking limit that this process has never sent a request for: the view publishes no line, where it said 0% left', unknown.compactAtPct === null && unknown.leftUntilCompactPct === null && unknown.usedTokens === 160_000, unknown, VIEW)
check('told no line is known past the chosen blocking limit, the level is read against the model\'s own lines: ok at 160,000, warning from 937,000, due at 957,000', same([state(160_000, null).level, state(936_999, null).level, state(937_000, null).level, state(957_000, null).level, state(977_000, null).level], ['ok', 'ok', 'warn', 'compact', 'blocked']), [160_000, 937_000, 957_000, 977_000].map(count => [count, state(count, null)]), STATE)
check('told no line is known under the chosen blocking limit, every count reads as today', [0, 44_500, 51_600, 64_500, 70_000, 76_999].every(count => same(lines.calculateTokenWarningState(count, MODEL), state(count, null))), null, STATE)

hold.holdAt(main, MODEL, 157_838)
const preview = transitionWindowFact(used(160_000) as never, MODEL)
hold.workingWindow(main, MODEL, 30_000)
const previewFree = transitionWindowFact(used(70_000) as never, MODEL)
check('/model\'s preview: a held conversation under its due lines fits and is not said to fold before the first request; an unheld one at 70,000 reads as today (limit 77,000)', preview?.fits === true && preview.limit === 234_838 && preview.window === 100_000 && previewFree?.fits === true && previewFree.limit === 77_000, { preview, previewFree }, 'transitionWindowFact in src/models/roads/transitionPreview.ts must take its limit from knownFoldLine and blockingLimitAt')

hold.holdAt(main, MODEL, 157_838)
const data = await analyzeContextUsage(used(160_000) as never, MODEL, async () => getEmptyToolPermissionContext(), [], { activeAgents: [], allAgents: [] } as never, 120, { options: {} } as never)
const buffer = data.categories.find(category => category.name === 'Autocompact buffer')
check('/context: the Autocompact buffer row counts to the due line (1,000,000 less 222,338)', buffer?.tokens === 777_662, buffer, 'analyzeContextUsage in src/engine/context-window/analyzeContext.ts must take its fold line from knownFoldLine')
console.log(`STILL /context, held at 157,838: ${buffer?.name} ${buffer?.tokens.toLocaleString('en-US')} tokens of ${data.maxTokens.toLocaleString('en-US')}`)

hold.holdAt(main, MODEL, 780_000)
const sized = (tokens: number): string | null => requestSizeWarning(used(tokens) as never, MODEL)
const heldUnder = sized(810_000)
const heldDue = sized(850_000)
hold.workingWindow(main, MODEL, 30_000)
const unheldNear = sized(810_000)
choose({ autoCompactWindow: undefined })
const autoUnder = sized(810_000)
const autoDue = sized(960_000)
choose({ autoCompactWindow: 100_000 })
console.log(`SAID after a failed request, held at 780,000 with 810,000 used: ${heldUnder}`)
check('the line after a failed request near the window: held at 780,000 and under its due line (844,500) it names /compact, at the line it says Mercury folds it; unheld, and on auto, it reads as today', heldUnder?.endsWith('/compact folds it by hand') === true && heldDue?.endsWith('Mercury folds it before the next request') === true && unheldNear?.endsWith('Mercury folds it before the next request') === true && autoUnder?.endsWith('/compact folds it by hand') === true && autoDue?.endsWith('Mercury folds it before the next request') === true, { heldUnder, heldDue, unheldNear, autoUnder, autoDue }, 'requestSizeWarning in src/engine/compaction/overflowRecovery.ts must take the line the next fold is due at from knownFoldLine (src/engine/compaction/windowHold.ts), where it reads the chosen fold line')
hold.holdAt(main, MODEL, 157_838)

choose({ autoCompactEnabled: false })
const off = contextFillView(used(160_000) as never, MODEL)
check('auto-compact off: no fold line is published, as today, and past the chosen blocking limit the warning is read against the model\'s own window', off.compactAtPct === null && state(160_000, foldLineOfView(off)).level === 'ok' && state(960_000, null).level === 'warn' && [0, 44_500, 64_500, 76_999].every(count => same(lines.calculateTokenWarningState(count, MODEL), state(count, null))), { off, at: state(160_000, null) }, STATE)
choose({ autoCompactEnabled: true })

const SENTENCE = "This conversation (about 157,838 tokens) no longer fits the 100,000-token auto-compact window with room for a reply, and could not be folded to fit, so it carries on under the model's own 1,000,000-token window. /config changes the window; /clear starts fresh."
const painted = async (element: unknown, columns: number, rows: number): Promise<string[]> => {
  const mounted = await mountOffscreen(element, columns, rows)
  await waitFor(() => mounted.screen().trim().length > 0, 1_500)
  const out = mounted.lines().map(line => line.replace(/\s+$/, ''))
  mounted.unmount()
  while (out.length > 0 && out.at(-1) === '') out.pop()
  return out
}
for (const columns of [80, 120]) {
  const sentence = await painted(React.createElement(SystemTextMessage, { message: createSystemMessage(SENTENCE, 'warning') }), columns, 8)
  console.log(`\nSTILL the sentence at ${columns} columns:\n${sentence.join('\n')}`)
  check(`the sentence paints whole at ${columns} columns, on ${columns === 80 ? 4 : 3} rows, none wider than the screen`, sentence.join(' ').replace(/\s+/g, ' ') === `▲ ${SENTENCE}` && sentence.length === (columns === 80 ? 4 : 3) && sentence.every(row => row.length <= columns), sentence, 'overWindowWords in src/engine/compaction/overflowRecovery.ts writes the sentence; SystemTextMessage (src/screen/messages/SystemTextMessage.tsx) paints it')
  const quiet = await painted(React.createElement(TokenWarning, { tokenUsage: 160_000, model: MODEL, foldLine: 222_338 }), columns, 3)
  const near = await painted(React.createElement(TokenWarning, { tokenUsage: 215_000, model: MODEL, foldLine: 222_338 }), columns, 3)
  const due = await painted(React.createElement(TokenWarning, { tokenUsage: 222_400, model: MODEL, foldLine: 222_338 }), columns, 3)
  const free = await painted(React.createElement(TokenWarning, { tokenUsage: 30_000, model: MODEL, foldLine: 64_500 }), columns, 3)
  console.log(`STILL the warning line at ${columns} columns: held at 157,838 with 160,000 used ${JSON.stringify(quiet)} · with 215,000 used ${JSON.stringify(near)} · with 222,400 used ${JSON.stringify(due)} · unheld with 30,000 used ${JSON.stringify(free)}`)
  check(`at ${columns} columns a held session far under its due line paints no warning line, as an unheld session far from its fold does; near the line the percent counts down to it`, quiet.length === 0 && free.length === 0 && same(near, ['Context left until auto-compact: 1%']) && same(due, ['Context left until auto-compact: 0%']), { quiet, near, due, free }, SCREEN)
}

rmSync(home, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} — ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
