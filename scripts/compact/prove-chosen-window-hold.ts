#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { aboutTheWindow, BASE, check, CHOSEN, CHOSEN_BLOCKING_LIMIT, CHOSEN_FOLD_LINE, choose, failed, FOLD, foldPointOf, foldPointReads, grow, grown, landed, long, notes, noticesOf, refusalsStored, REPORTED, said, scene, sent, STEP, summaries, SUMMARY, tokensOf, turn, TURNS, turnsSent, wordsOf } from './chosenWindowScenes.ts'

const GATE = 'holdBlockingLimit in src/engine/loop/turn/makeRequest.ts must send what the model\'s own window holds, run the chosen window\'s ladder only at its working limit (workingWindow in src/engine/compaction/windowHold.ts), and say the sentence once'
const SKIPS = 'autoFoldIfNeeded and detectFixedPrefixOverflow in src/engine/compaction/autoFold.ts must ask "compaction cannot help" of the window that holds the conversation (windowHolding in src/engine/compaction-window/autoFoldWindow.ts), keep the chosen numbers for the raised fold point, and hold no due fold back'
const LIFE = 'workingWindow in src/engine/compaction/windowHold.ts must end the hold when the conversation is found under the chosen fold line, and settleHoldAfterFold must set it for every fold that lands short, whoever asked for the fold'
const WALL = 'foldConversation in src/engine/compaction/foldConversation.ts must land a short fold only under the model\'s own fold line and under a limit the provider stated, and throw as before above either'
const FIT = 'summariserFitFor in src/engine/compaction/fold/summariserFit.ts must fit the summary request to the window that holds the conversation, and landFold in src/engine/compaction/fold/foldLanding.ts must still land it under the chosen window'
const TOLD = /^This conversation \(about [\d,]+ tokens\) is over the 100,000-token auto-compact window and could not be folded under it, so it carries on under the model's own 1,000,000-token window\. \/config changes the window; \/clear starts fresh\.$/
const wide = `<summary>${notes(99, 480_000)}</summary>`
const summary = (text: string): ScriptedTurn => ({ kind: 'text', text, whenBody: FOLD })
const toldOf = (runner: Parameters<typeof noticesOf>[0]): string[] => aboutTheWindow(noticesOf(runner))

async function fixedMaterialAloneIsOverTheWindow(): Promise<void> {
  const reported = [112_000, 122_000, 132_000, 142_000, 152_000, 182_000, 122_000, 124_000]
  await scene(
    [...reported.slice(0, 6).map((tokens, index) => long(index + 1, tokens, 24_000, 8_000)), summary(SUMMARY), ...reported.slice(6).map((tokens, index) => long(index + 7, tokens, 24_000, 8_000))],
    async ({ home, session, runner, api }) => {
      const first = await turn(runner, 1, 'record the notes of part 1')
      const second = await turn(runner, 2, 'record the notes of part 2')
      check('fixed material alone over the chosen fold line: the turn that today is refused answers, with no fold asked for', first.status === 'completed' && second.status === 'completed' && summaries(api).length === 0 && tokensOf(turnsSent(api)[0]) >= CHOSEN_BLOCKING_LIMIT, { first: first.status, second: second.status, words: wordsOf(second), stored: refusalsStored(home, session), summaries: summaries(api).length, request: tokensOf(turnsSent(api)[0]) }, SKIPS)
      check('fixed material alone over the chosen fold line: the person is told once', toldOf(runner).length === 1 && TOLD.test(toldOf(runner)[0] ?? ''), toldOf(runner), GATE)
      for (let ordinal = 3; ordinal <= 7; ordinal++) await turn(runner, ordinal, `record the notes of part ${ordinal}`)
      check('fixed material alone over the chosen fold line: over five turns of growth the folds are neither five nor none, and the sentence is not said again', summaries(api).length === 1 && landed(runner) === 1 && toldOf(runner).length === 1, { summaries: summaries(api).length, landed: landed(runner), told: toldOf(runner).length }, SKIPS)
      const eighth = await turn(runner, 8, 'record the notes of part 8')
      check('fixed material alone over the chosen fold line: the turn after that fold answers and folds nothing', eighth.status === 'completed' && summaries(api).length === 1 && toldOf(runner).length === 1, { status: eighth.status, summaries: summaries(api).length, told: toldOf(runner).length }, SKIPS)
    },
    {
      settings: { autoCompactWindow: CHOSEN },
      argv: home => {
        const brief = join(home, 'brief-add.txt')
        writeFileSync(brief, notes(77, 320_000))
        return ['--brief-add-file', brief]
      },
    },
  )
}

async function rewoundUnderTheChosenFoldLine(): Promise<void> {
  const early = randomUUID()
  const refused: ScriptedTurn = { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'The fixture refused this summary.', whenBody: FOLD }
  await scene([...grown(), refused, refused, said('went on over the window', REPORTED + 400), said('after the rewind', 70_000), summary(SUMMARY), said('folded as an ordinary session', 30_000)], async ({ home, runner, api }) => {
    for (let ordinal = 1; ordinal <= TURNS; ordinal++) await turn(runner, ordinal, `record the notes of part ${ordinal}`, ordinal === 3 ? early : undefined)
    choose(home, { autoCompactWindow: CHOSEN })
    await foldPointReads(runner, CHOSEN_FOLD_LINE)
    const held = await turn(runner, TURNS + 1, 'carry on')
    const asked = summaries(api).length
    check('rewound: a session whose fold failed is held first — the turn answers whole over the chosen window and is told once', held.status === 'completed' && wordsOf(held) === 'went on over the window' && asked >= 1 && landed(runner) === 0 && toldOf(runner).length === 1 && tokensOf(turnsSent(api).at(-1)) >= CHOSEN_BLOCKING_LIMIT, { status: held.status, words: wordsOf(held), asked, landed: landed(runner), told: toldOf(runner).length, request: tokensOf(turnsSent(api).at(-1)) }, GATE)
    const rewound = (await runner.request('session/rewind', { user_message_id: early, mode: 'conversation', dry_run: false }, 40_000).catch((error: unknown) => ({ refused: String(error).slice(0, 200) }))) as Record<string, unknown>
    const under = await turn(runner, TURNS + 2, 'carry on from the earlier point')
    check('rewound: the turn after the rewind is sent a conversation under the chosen fold line, with no fold', under.status === 'completed' && wordsOf(under) === 'after the rewind' && summaries(api).length === asked && tokensOf(turnsSent(api).at(-1)) < CHOSEN_FOLD_LINE, { rewound, status: under.status, words: wordsOf(under), summaries: summaries(api).length, request: tokensOf(turnsSent(api).at(-1)) }, LIFE)
    const ordinary = await turn(runner, TURNS + 3, 'carry on once more')
    check('rewound: at 70,040 tokens reported it folds at the chosen fold line as an ordinary session does, not at the held size plus a step, and nothing more is said', ordinary.status === 'completed' && wordsOf(ordinary) === 'folded as an ordinary session' && summaries(api).length === asked + 1 && landed(runner) === 1 && toldOf(runner).length === 1, { status: ordinary.status, words: wordsOf(ordinary), summaries: summaries(api).length, landed: landed(runner), told: toldOf(runner).length }, LIFE)
  })
}

async function autoCompactOff(): Promise<void> {
  await scene([...grown(), summary(SUMMARY), ...Array.from({ length: 5 }, (_, index) => said(`carried on ${index + 1}`, 40_000 + index * 400))], async ({ home, runner, api }) => {
    await grow(runner, TURNS)
    choose(home, { autoCompactWindow: CHOSEN, autoCompactEnabled: false })
    check('auto-compact off: the session reads the two settings written while it runs (no fold point is published)', await foldPointReads(runner, null), await foldPointOf(runner), GATE)
    const answered = await turn(runner, TURNS + 1, 'carry on')
    const notices = noticesOf(runner)
    check('auto-compact off, 100,000 chosen, 411,048 tokens: the turn answers after the one emergency fold, announced in today\'s words against 77,000', answered.status === 'completed' && wordsOf(answered) === 'carried on 1' && summaries(api).length === 1 && landed(runner) === 1 && notices.some(text => /^context overflowed \(estimated [\d,]+ tokens > 77,000\) — folding the conversation and retrying$/.test(text)) && tokensOf(turnsSent(api).at(-1)) < CHOSEN_FOLD_LINE, { status: answered.status, words: wordsOf(answered), summaries: summaries(api).length, landed: landed(runner), notices, after: tokensOf(turnsSent(api).at(-1)) }, GATE)
    for (let ordinal = TURNS + 2; ordinal <= TURNS + 5; ordinal++) await turn(runner, ordinal, `carry on again ${ordinal}`)
    check('auto-compact off: five turns do not give five folds, and nothing is said about the window when the fold reaches it', summaries(api).length === 1 && toldOf(runner).length === 0, { summaries: summaries(api).length, told: toldOf(runner) }, GATE)
  })
}

async function emergencyFoldFails(): Promise<void> {
  const refused: ScriptedTurn = { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'The fixture refused this summary.', whenBody: FOLD }
  await scene([...grown(), refused, refused, refused, said('went on 1', REPORTED + 400), said('went on 2', REPORTED + 800), said('went on 3', REPORTED + 1_200)], async ({ home, session, runner, api }) => {
    await grow(runner, TURNS)
    choose(home, { autoCompactWindow: CHOSEN, autoCompactEnabled: false })
    await foldPointReads(runner, null)
    const answered = await turn(runner, TURNS + 1, 'carry on')
    const asked = summaries(api).length
    check('auto-compact off, the emergency fold fails: the turn answers whole under the model\'s own window and the person is told once', answered.status === 'completed' && wordsOf(answered) === 'went on 1' && asked >= 1 && landed(runner) === 0 && toldOf(runner).length === 1 && refusalsStored(home, session).length === 0, { status: answered.status, words: wordsOf(answered), asked, landed: landed(runner), told: toldOf(runner), stored: refusalsStored(home, session) }, GATE)
    for (const ordinal of [TURNS + 2, TURNS + 3]) await turn(runner, ordinal, `carry on again ${ordinal}`)
    check('auto-compact off, the emergency fold fails: the two turns after it ask for no fold and are not told again', summaries(api).length === asked && toldOf(runner).length === 1 && sent(api).filter(request => !request.raw.includes(FOLD)).length === TURNS + 3, { summaries: summaries(api).length, asked, told: toldOf(runner).length }, GATE)
  })
}

const OFF = /^Prompt is too long — the request is over the window \(estimated [\d,]+ tokens > 977,000\): compaction is disabled \(MERCURY_COMPACT=0\), so nothing could fold\. \/clear starts fresh, or \/model picks a model with a larger window\.$/

async function compactionOff(): Promise<void> {
  const turns = 12
  await scene(
    [...Array.from({ length: turns }, (_, index) => long(index + 1, BASE + STEP * index)), said('a short answer', 990_000), said('never reached', 25)],
    async ({ home, session, runner, api }) => {
      await grow(runner, turns)
      check(`MERCURY_COMPACT=0, 100,000 chosen: twelve turns to ${(BASE + STEP * turns).toLocaleString('en-US')} tokens all answer, nothing folds and the person is told once`, sent(api).length === turns && summaries(api).length === 0 && toldOf(runner).length === 1 && /^This conversation \(about [\d,]+ tokens\) is over the 100,000-token auto-compact window and could not be folded under it/.test(toldOf(runner)[0] ?? '') && refusalsStored(home, session).length === 0, { requests: sent(api).length, summaries: summaries(api).length, told: toldOf(runner), stored: refusalsStored(home, session) }, GATE)
      await turn(runner, turns + 1, 'record the notes of the last part')
      const refused = await turn(runner, turns + 2, 'carry on')
      const stored = refusalsStored(home, session)
      check('MERCURY_COMPACT=0: at the model\'s own ceiling it is refused in today\'s words, against the model\'s own 977,000', refused.status === 'failed' && stored.length === 1 && OFF.test(stored[0] ?? '') && sent(api).length === turns + 1 && toldOf(runner).length === 1, { status: refused.status, stored, requests: sent(api).length }, GATE)
    },
    { settings: { autoCompactWindow: CHOSEN }, env: { MERCURY_COMPACT: '0' } },
  )
}

const FORCED = /^Prompt is too long — the request overflowed the window \(Anthropic: 185,040 tokens > 120,000\): the fold failed \(Compaction cannot bring the context under its threshold: [^)]+\)\. The conversation is kept whole; nothing moved\. \/compact folds the conversation by hand; \/clear starts fresh, or \/model picks a model with a larger window\.$/

async function providerStatesALimit(): Promise<void> {
  const refusal: ScriptedTurn = { kind: 'error', status: 400, errorType: 'invalid_request_error', message: 'prompt is too long: 185040 tokens > 120000 maximum' }
  await scene([...grown(), summary(wide), said('went on 1', 185_000), refusal, summary(wide), said('never reached', 25)], async ({ home, session, runner, api }) => {
    await grow(runner, TURNS)
    choose(home, { autoCompactWindow: CHOSEN })
    await foldPointReads(runner, CHOSEN_FOLD_LINE)
    await turn(runner, TURNS + 1, 'carry on')
    const held = tokensOf(turnsSent(api).at(-1))
    const refused = await turn(runner, TURNS + 2, 'carry on again')
    const stored = refusalsStored(home, session)
    check('a fold the provider forced: a short landing may not sit above the limit the provider stated — the fold throws and the request is refused in today\'s words', held >= CHOSEN_BLOCKING_LIMIT && refused.status === 'failed' && summaries(api).length === 2 && landed(runner) === 1 && stored.length === 1 && FORCED.test(stored[0] ?? ''), { held, status: refused.status, summaries: summaries(api).length, landed: landed(runner), stored }, WALL)
  })
}

async function compactByHand(): Promise<void> {
  await scene([...grown(), summary(wide), said('went on 1', 185_000), said('went on 2', 186_000)], async ({ home, session, runner, api }) => {
    await grow(runner, TURNS)
    choose(home, { autoCompactWindow: CHOSEN })
    await foldPointReads(runner, CHOSEN_FOLD_LINE)
    const folded = await turn(runner, TURNS + 1, '/compact')
    check('/compact by hand: a fold that cannot reach the chosen window lands smaller, with its receipt, and says nothing yet', folded.status === 'completed' && wordsOf(folded).startsWith('Compacted — folded ') && summaries(api).length === 1 && toldOf(runner).length === 0, { status: folded.status, words: wordsOf(folded).slice(0, 300), stored: refusalsStored(home, session), summaries: summaries(api).length, told: toldOf(runner) }, WALL)
    const next = await turn(runner, TURNS + 2, 'carry on')
    check('/compact by hand: the next turn answers over the chosen window, says the sentence once and does not fold again', next.status === 'completed' && wordsOf(next) === 'went on 1' && tokensOf(turnsSent(api).at(-1)) >= CHOSEN_BLOCKING_LIMIT && summaries(api).length === 1 && toldOf(runner).length === 1 && TOLD.test(toldOf(runner)[0] ?? ''), { status: next.status, words: wordsOf(next), request: tokensOf(turnsSent(api).at(-1)), summaries: summaries(api).length, told: toldOf(runner) }, LIFE)
    const after = await turn(runner, TURNS + 3, 'carry on again')
    check('/compact by hand: the turn after that is not told again', after.status === 'completed' && summaries(api).length === 1 && toldOf(runner).length === 1, { status: after.status, summaries: summaries(api).length, told: toldOf(runner).length }, LIFE)
  })
}

async function justPastTheChosenBlockingLimit(): Promise<void> {
  const reported = [BASE, 21_000, 31_000, 41_000, 51_000, 70_000]
  await scene(
    [...reported.map((tokens, index) => long(index + 1, tokens)), summary(SUMMARY), said('carried on', 40_000)],
    async ({ runner, api }) => {
      await grow(runner, reported.length)
      const answered = await turn(runner, reported.length + 1, 'carry on')
      const after = turnsSent(api).at(-1)
      check('80,000 tokens on a 100,000 window: the fold still lands under the chosen window, nothing is said, and the turn answers', answered.status === 'completed' && wordsOf(answered) === 'carried on' && landed(runner) === 1 && tokensOf(after) < CHOSEN_FOLD_LINE && toldOf(runner).length === 0, { status: answered.status, words: wordsOf(answered), landed: landed(runner), after: tokensOf(after), told: toldOf(runner) }, FIT)
      console.log(`MEASURE 80,000 on a 100,000 window: summary requests ${summaries(api).length}, the largest ${Math.max(0, ...summaries(api).map(tokensOf)).toLocaleString('en-US')} tokens by its bytes; the request after the fold ${tokensOf(after).toLocaleString('en-US')}`)
    },
    { settings: { autoCompactWindow: CHOSEN } },
  )
}

const only = process.argv.slice(2)
const rows: Array<[string, () => Promise<void>]> = [
  ['fixed-material', fixedMaterialAloneIsOverTheWindow],
  ['rewound', rewoundUnderTheChosenFoldLine],
  ['auto-compact-off', autoCompactOff],
  ['emergency-fails', emergencyFoldFails],
  ['compaction-off', compactionOff],
  ['provider', providerStatesALimit],
  ['compact-by-hand', compactByHand],
  ['just-past', justPastTheChosenBlockingLimit],
]
for (const [name, run] of rows) {
  if (only.length > 0 && !only.includes(name)) continue
  await run()
}
console.log(`reported ${REPORTED.toLocaleString('en-US')} tokens before the window was chosen, where a row grows a conversation first`)
process.exitCode = failed() ? 1 : 0
