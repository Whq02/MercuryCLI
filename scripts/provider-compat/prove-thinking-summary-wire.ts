#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../..')
const DISPLAY = 'src/models/roads/anthropic/thinkingDisplay.ts'
const HINTS = {
  ask: `change applyThinkingDisplay in ${DISPLAY}, or modelThinkingDisplayDefaultsOmitted in src/models/facts/capabilities.ts`,
  setting: `change resolveThinkingDisplaySetting in ${DISPLAY}`,
  keep: 'find what changed the block between the stream and the next request: applyBlockDelta in src/models/roads/anthropic/stream-core/streamEvents.ts, finishApiContent in src/engine/messages/apiPlan.ts, or encodeAnthropicTurn in src/models/roads/anthropic/messageParams.ts',
  draw: 'change AssistantThinkingMessage in src/screen/messages/AssistantThinkingMessage.tsx',
  resend: `change the display resend in src/models/roads/anthropic/stream-core/passRetries.ts and thinkingSummaryRefusedBy in ${DISPLAY}`,
  line: `change takeThinkingSummaryNotice in ${DISPLAY} and its caller in src/engine/loop/turn/readStream.ts`,
  rider: `the thinking field is decided once, by applyThinkingDisplay in ${DISPLAY}, and no query source may change it: take the source test out of its caller in src/models/roads/anthropic/stream-core/wireParams.ts`,
  count: 'change the thinking case of contentTokenWeight in src/engine/context-window/roughTokenEstimation.ts',
}

type Thinking = { type?: string; display?: string; block_binding?: unknown; budget_tokens?: number } | null
type Sent = { firstParty: boolean; auth: string; betas: string[]; model: string; thinking: Thinking; rest: string; blocks: string[]; failed?: string | null }
type Turn = { requests: Sent[]; threw: string | null; thinking: Array<{ thinking: string; signature: string }>; said: string[]; notes: string[]; errors: string[]; gauge: number; estimate: number }
type Capture = {
  arm: string; subscriber: boolean; failed: string; leftTheMachine: string[]; summaries: string[]; signed: string[]; refusal: string
  shapes?: Record<string, Sent>; older?: Record<string, Sent>; predicate?: Array<[string, boolean | null]>
  off?: Sent; updates?: Sent; updatesOnOpus5?: Sent; unknownValue?: Sent; thinkingOff?: Sent; betweenTools?: Sent; crewmate?: Sent
  riders?: Record<string, { asked: unknown; off: unknown }>
  gateway?: Sent; gatewayAsked?: Sent; gatewayUpdates?: Sent
  first?: Turn; second?: Turn; hiddenTurn?: Turn; shownAgain?: Turn
  painted?: { folded: string; open: string; interrupted: string; empty: string }
  weights?: { shown: number; hidden: number; older: number; olderEmpty: number }
}

let failures = 0
let checks = 0
const j = (value: unknown): string => JSON.stringify(value)
function check(label: string, ok: boolean, detail: string, hint: string): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — to fix, ${hint}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)

function capture(arm: string): Capture {
  const child = spawnSync(process.execPath, [join(import.meta.dir, 'thinkingSummaryCapture.ts'), arm], { cwd: root, env: process.env, encoding: 'utf8', timeout: 150_000, maxBuffer: 16 * 1024 * 1024 })
  const line = child.stdout.split('\n').find(row => row.startsWith('CAPTURE '))
  if (line === undefined) {
    console.log(`  [FAIL] the ${arm} capture printed nothing — exit ${child.status}: ${child.stderr.slice(-600)}`)
    failures++
    return { arm, subscriber: false, failed: 'no capture', leftTheMachine: [], summaries: [], signed: [], refusal: '' }
  }
  return JSON.parse(line.slice(8)) as Capture
}

const BINDING = { prefix_mismatch_behavior: 'drop_block' }
const SUMMARIZED = j({ type: 'adaptive', display: 'summarized', block_binding: BINDING })
const HIDDEN = j({ type: 'adaptive', block_binding: BINDING })
const UPDATES_BETA = 'thinking-display-updates-2026-08-18'
const LINE = 'Thinking summaries are unavailable on this sign-in; thinking stays hidden.'
const block = (thinking: string, signature: string): string => j({ type: 'thinking', thinking, signature })
const shown = (sent: Sent | undefined): string => j(sent === undefined ? null : { thinking: sent.thinking, firstParty: sent.firstParty, auth: sent.auth, betas: sent.betas.filter(beta => beta.includes('thinking')), failed: sent.failed })
const asks = (sent: Sent | undefined, thinking: string): boolean => sent !== undefined && !sent.failed && j(sent.thinking) === thinking
const noted = (turn: Turn | undefined): string[] => (turn?.notes ?? []).filter(note => note.includes('summaries'))

const key = capture('key')
const [one = '', two = '', interrupted = ''] = key.summaries
const [s1 = '', s2 = '', s3 = '', s4 = ''] = key.signed

section('§1 a first-party base, an API key, a model whose default is omitted: the request asks for the summary')
check('the capture ran', key.failed === '', key.failed, HINTS.ask)
for (const [model, sent] of Object.entries(key.shapes ?? {})) {
  check(`${model}: thinking is adaptive with display "summarized", no display header, sent to the first-party base under x-api-key`, asks(sent, SUMMARIZED) && sent.firstParty && sent.auth === 'x-api-key' && !sent.betas.includes(UPDATES_BETA), shown(sent), HINTS.ask)
}
check('thirteen models were asked', Object.keys(key.shapes ?? {}).length === 13, j(Object.keys(key.shapes ?? {})), HINTS.ask)
check('a model whose default is summarized keeps the body it sent (Opus 4.6, Sonnet 4.6, Haiku 4.5)', asks(key.older?.['claude-opus-4-6'], HIDDEN) && asks(key.older?.['claude-sonnet-4-6'], HIDDEN) && asks(key.older?.['claude-haiku-4-5'], j({ budget_tokens: 2048, type: 'enabled', block_binding: BINDING })), j(Object.values(key.older ?? {}).map(shown)), HINTS.ask)
check('the rule: the [1m] twin takes it; Opus 4.6, an undeclared generation and a carrier spelling do not', j(key.predicate) === j([['claude-opus-5-5[1m]', true], ['claude-opus-4-6', false], ['claude-opus-5-7', false], ['openrouter/anthropic/claude-opus-5-5', false]]), j(key.predicate), HINTS.ask)

section('§2 the same by the subscription sign-in')
const subscription = capture('subscription')
check('the capture ran signed in by subscription', subscription.failed === '' && subscription.subscriber, `${subscription.failed} subscriber=${subscription.subscriber}`, HINTS.ask)
for (const [model, sent] of Object.entries(subscription.shapes ?? {})) {
  check(`${model}: display "summarized" under the bearer and the OAuth beta`, asks(sent, SUMMARIZED) && sent.firstParty && sent.auth === 'bearer' && sent.betas.some(beta => beta.startsWith('oauth-')), `${shown(sent)} ${j(sent.betas)}`, HINTS.ask)
}
check('a tool round by subscription: both requests ask, the summary arrives and goes back whole', subscription.first !== undefined && subscription.first.threw === null && subscription.first.requests.length === 2 && subscription.first.requests.every(sent => j(sent.thinking) === SUMMARIZED && sent.auth === 'bearer') && j(subscription.first.requests[1]?.blocks) === j([block(one, s1)]), j(subscription.first), HINTS.keep)

section('§3 the switch')
check('off: no display', asks(key.off, HIDDEN), shown(key.off), HINTS.setting)
check('updates: the body and the header it has today', asks(key.updates, j({ type: 'adaptive', display: 'updates', block_binding: BINDING })) && key.updates!.betas.includes(UPDATES_BETA), shown(key.updates), HINTS.setting)
check('updates on a model that writes no progress notes (Opus 5): nothing, as today', asks(key.updatesOnOpus5, HIDDEN) && !key.updatesOnOpus5!.betas.includes(UPDATES_BETA), shown(key.updatesOnOpus5), HINTS.setting)
check('a value that is none of the three rides the default', asks(key.unknownValue, SUMMARIZED) && !key.unknownValue!.betas.includes(UPDATES_BETA), shown(key.unknownValue), HINTS.setting)
check('thinking switched off sends no thinking parameter', key.thinkingOff !== undefined && !key.thinkingOff.failed && key.thinkingOff.thinking === null, shown(key.thinkingOff), HINTS.ask)
check('between_tools stands alone', asks(key.betweenTools, j({ type: 'between_tools' })), shown(key.betweenTools), HINTS.ask)
check("a crewmate's turn asks as the main thread does", asks(key.crewmate, SUMMARIZED), shown(key.crewmate), HINTS.ask)

section('§3a a request built beside a turn sends the turn\'s thinking field, byte for byte')
const turnAsked = j(key.shapes?.['claude-opus-5-5']?.thinking)
const turnOff = j(key.off?.thinking)
check('the turn it is read against asks with summaries on and not with the switch off', turnAsked === SUMMARIZED && turnOff === HIDDEN, `${turnAsked} ${turnOff}`, HINTS.ask)
for (const [source, sent] of Object.entries(key.riders ?? {})) {
  check(`${source}: thinking is the turn's with summaries on, and the turn's with MERCURY_THINKING_DISPLAY=off`, j(sent.asked) === turnAsked && j(sent.off) === turnOff, `asked ${j(sent.asked)} against ${turnAsked}; off ${j(sent.off)} against ${turnOff}`, HINTS.rider)
}
check('eight sources were read, side_question among them', Object.keys(key.riders ?? {}).length === 8 && key.riders?.side_question !== undefined, j(Object.keys(key.riders ?? {})), HINTS.rider)

section('§4 a base address that is not first-party')
check('unset: no display', asks(key.gateway, j({ type: 'adaptive' })) && !key.gateway!.firstParty, shown(key.gateway), HINTS.ask)
check('summarized asked for: display "summarized"', asks(key.gatewayAsked, j({ type: 'adaptive', display: 'summarized' })) && !key.gatewayAsked!.firstParty && !key.gatewayAsked!.betas.includes(UPDATES_BETA), shown(key.gatewayAsked), HINTS.ask)
check('updates asked for: as today', asks(key.gatewayUpdates, j({ type: 'adaptive', display: 'updates' })) && key.gatewayUpdates!.betas.includes(UPDATES_BETA), shown(key.gatewayUpdates), HINTS.setting)

section('§5 the summary is drawn, and the block goes back byte for byte')
const first = key.first
check('the tool round made two requests and both asked', first !== undefined && first.threw === null && first.requests.length === 2 && first.requests.every(sent => j(sent.thinking) === SUMMARIZED), j(first?.requests.map(shown)), HINTS.ask)
check('the stream\'s thinking_delta text is the stored block, with its signature', j(first?.thinking) === j([{ thinking: one, signature: s1 }, { thinking: two, signature: s2 }]), j(first?.thinking), HINTS.keep)
check('the row is drawn folded, and opens to the text', key.painted !== undefined && key.painted.folded.startsWith('✻ thinking…') && /to expand|⌄/.test(key.painted.folded) && key.painted.open.includes('Use Euclid.') && key.painted.open.includes('1071 = 2*462 + 147') && key.painted.open.includes('GCD → 21 ✓ é "quoted"'), j(key.painted), HINTS.draw)
check('the interrupted sentence is drawn as any other; an empty block draws nothing', key.painted?.interrupted.includes(interrupted) === true && key.painted.empty === '', j(key.painted), HINTS.draw)
check('the second request of the round sends the first block back byte for byte', j(first?.requests[1]?.blocks) === j([block(one, s1)]), j(first?.requests[1]?.blocks), HINTS.keep)

section('§6 summarized, then hidden, then summarized again: every block unchanged')
const hiddenTurn = key.hiddenTurn
const again = key.shownAgain
check('with the switch off the next turn asks for nothing and still sends both summaries back whole', hiddenTurn !== undefined && hiddenTurn.threw === null && hiddenTurn.requests.length === 1 && j(hiddenTurn.requests[0]!.thinking) === HIDDEN && j(hiddenTurn.requests[0]!.blocks) === j([block(one, s1), block(two, s2)]), j(hiddenTurn?.requests.map(sent => [sent.thinking, sent.blocks])), HINTS.keep)
check('that turn\'s block arrives signed and empty', j(hiddenTurn?.thinking) === j([{ thinking: '', signature: s3 }]), j(hiddenTurn?.thinking), HINTS.keep)
check('summaries on again: the request asks, and carries the two summaries and the empty block unchanged', again !== undefined && again.threw === null && again.requests.length === 1 && j(again.requests[0]!.thinking) === SUMMARIZED && j(again.requests[0]!.blocks) === j([block(one, s1), block(two, s2), block('', s3)]), j(again?.requests.map(sent => [sent.thinking, sent.blocks])), HINTS.keep)
check('and its own block arrives with text', j(again?.thinking) === j([{ thinking: two, signature: s4 }]), j(again?.thinking), HINTS.keep)
check('no note was written on a route that takes the field: none about summaries, none about rewritten history', [first, hiddenTurn, again].every(turn => turn !== undefined && turn.notes.length === 0 && turn.errors.length === 0), j([first?.notes, hiddenTurn?.notes, again?.notes]), HINTS.line)

section('§7 a route that answers 400 naming display')
const refused = capture('refused')
const r1 = refused.first
const r2 = refused.second
check('the capture ran', refused.failed === '', refused.failed, HINTS.resend)
check('the first request asked; one resend followed without the field and with nothing else changed', r1 !== undefined && r1.requests.length >= 2 && j(r1.requests[0]!.thinking) === SUMMARIZED && j(r1.requests[1]!.thinking) === HIDDEN && r1.requests[0]!.rest === r1.requests[1]!.rest, j(r1?.requests.map(sent => sent.thinking)), HINTS.resend)
check('the turn then ran to its answer on three requests in all, none of the later ones asking', r1 !== undefined && r1.threw === null && r1.errors.length === 0 && r1.requests.length === 3 && j(r1.requests[2]!.thinking) === HIDDEN && j(r1.said) === j(['The answer is 21.']), j({ requests: r1?.requests.length, said: r1?.said, errors: r1?.errors, threw: r1?.threw }), HINTS.resend)
check('one line says so, at warning level', j(noted(r1)) === j([`informational/warning: ${LINE}`]), j(r1?.notes), HINTS.line)
check('the next turn sends one request with no display and writes no second line', r2 !== undefined && r2.threw === null && r2.requests.length === 1 && j(r2.requests[0]!.thinking) === HIDDEN && noted(r2).length === 0 && r2.errors.length === 0, j({ requests: r2?.requests.map(sent => sent.thinking), notes: r2?.notes, errors: r2?.errors }), HINTS.resend)

section('§8 every other 400 is today\'s, and a resend is never repeated')
const other = capture('other-400')
check('a 400 that does not name display: one request, the error shown, no line', other.first !== undefined && other.first.requests.length === 1 && other.first.errors.length === 1 && noted(other.first).length === 0, j({ requests: other.first?.requests.length, errors: other.first?.errors, notes: other.first?.notes }), HINTS.resend)
check('and the next turn still asks', other.second !== undefined && other.second.requests.length > 0 && other.second.requests.every(sent => j(sent.thinking) === SUMMARIZED) && other.second.errors.length === 0 && noted(other.second).length === 0, j(other.second?.requests.map(sent => sent.thinking)), HINTS.resend)
const twice = capture('refused-twice')
check('a resend that is refused too: two requests, the error shown, no third request and no line', twice.first !== undefined && twice.first.requests.length === 2 && j(twice.first.requests.map(sent => j(sent.thinking))) === j([SUMMARIZED, HIDDEN]) && twice.first.errors.length === 1 && noted(twice.first).length === 0, j({ requests: twice.first?.requests.map(sent => sent.thinking), errors: twice.first?.errors, notes: twice.first?.notes }), HINTS.resend)
check('the route is not marked by it: the next turn asks again', twice.second !== undefined && twice.second.requests.length > 0 && twice.second.requests.every(sent => j(sent.thinking) === SUMMARIZED) && twice.second.errors.length === 0, j(twice.second?.requests.map(sent => sent.thinking)), HINTS.resend)

section('§8a a refusal met first by a request that is no turn: the line waits for a turn')
const rider = capture('refused-rider')
check('the capture ran', rider.failed === '', rider.failed, HINTS.line)
check('the side question asked, was refused, went once more without the field and was answered, with no line in its own rows', rider.first !== undefined && rider.first.threw === null && j(rider.first.requests.map(sent => j(sent.thinking))) === j([SUMMARIZED, HIDDEN]) && rider.first.errors.length === 0 && noted(rider.first).length === 0, j({ requests: rider.first?.requests.map(sent => sent.thinking), notes: rider.first?.notes, errors: rider.first?.errors, threw: rider.first?.threw }), HINTS.line)
check('the turn after it sends no display and says the line once', rider.second !== undefined && rider.second.threw === null && rider.second.requests.length === 1 && j(rider.second.requests[0]!.thinking) === HIDDEN && j(noted(rider.second)) === j([`informational/warning: ${LINE}`]), j({ requests: rider.second?.requests.map(sent => sent.thinking), notes: rider.second?.notes }), HINTS.line)

section('§9 the gauge and the estimate read the same with the summary shown as hidden')
const hiddenRun = capture('hidden')
check('a block of a model that hides its text by default weighs the same with its summary as without; a model that shows it by default keeps its weight', key.weights !== undefined && key.weights.shown === key.weights.hidden && key.weights.older > key.weights.olderEmpty, j(key.weights), HINTS.count)
check('the same three turns with the switch off the whole way made the same requests', hiddenRun.failed === '' && hiddenRun.first?.requests.length === 2 && hiddenRun.hiddenTurn?.requests.length === 1 && hiddenRun.shownAgain?.requests.length === 1, hiddenRun.failed, HINTS.count)
check('the context gauge reads the same after each turn', j([first?.gauge, hiddenTurn?.gauge, again?.gauge]) === j([hiddenRun.first?.gauge, hiddenRun.hiddenTurn?.gauge, hiddenRun.shownAgain?.gauge]), `${j([first?.gauge, hiddenTurn?.gauge, again?.gauge])} against ${j([hiddenRun.first?.gauge, hiddenRun.hiddenTurn?.gauge, hiddenRun.shownAgain?.gauge])}`, HINTS.count)
check('the estimate of the whole history reads the same after each turn', j([first?.estimate, hiddenTurn?.estimate, again?.estimate]) === j([hiddenRun.first?.estimate, hiddenRun.hiddenTurn?.estimate, hiddenRun.shownAgain?.estimate]), `${j([first?.estimate, hiddenTurn?.estimate, again?.estimate])} against ${j([hiddenRun.first?.estimate, hiddenRun.hiddenTurn?.estimate, hiddenRun.shownAgain?.estimate])}`, HINTS.count)

section('§10 nothing left the machine')
for (const run of [key, subscription, refused, other, twice, rider, hiddenRun]) {
  check(`${run.arm}: every request went to the stand-in`, run.leftTheMachine.length === 0, run.leftTheMachine.join(', '), 'point the proof\'s fetch at the stand-in in scripts/provider-compat/thinkingSummaryCapture.ts')
}

console.log('\n' + '='.repeat(60))
if (failures > 0) {
  console.log(` FAIL — ${failures} of ${checks} thinking summary wire check(s) failed`)
  process.exit(1)
}
console.log(` ALL ${checks} THINKING SUMMARY WIRE PROOFS PASS`)
process.exit(0)
