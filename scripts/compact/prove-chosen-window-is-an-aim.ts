#!/usr/bin/env bun
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { liveFactsOf } from '../lib/builtProduct.ts'
import { aboutTheWindow, BASE, check, CHOSEN, CHOSEN_BLOCKING_LIMIT, CHOSEN_FOLD_LINE, choose, failed, FOLD, foldPointOf, foldPointReads, grow, grown, landed, long, note, notes, noticesOf, refusalsStored, REPORTED, said, scene, sent, summaries, SUMMARY, tokensOf, turn, TURNS, turnsSent, wordsOf } from './chosenWindowScenes.ts'

const WHERE = 'holdBlockingLimit in src/engine/loop/turn/makeRequest.ts must send a request the model\'s own window holds, and autoFoldIfNeeded in src/engine/compaction/autoFold.ts must fold a conversation that is over the chosen window toward it'
const AIM = 'foldConversation in src/engine/compaction/foldConversation.ts must land the fold under the chosen window\'s fold line when the conversation can go under it, and summariserFitFor in src/engine/compaction/fold/summariserFit.ts must fit the summary request to the window that holds the conversation'
const ONCE = 'holdBlockingLimit in src/engine/loop/turn/makeRequest.ts must say the sentence of overWindowWords (src/engine/compaction/overflowRecovery.ts) once while the conversation stays over the chosen window'
const CADENCE = 'autoFoldIfNeeded in src/engine/compaction/autoFold.ts must fold again only when the conversation has grown by the chosen window\'s fold line since the fold that fell short (src/engine/compaction/windowHold.ts)'
const CEILING = 'holdBlockingLimit in src/engine/loop/turn/makeRequest.ts must refuse what the model\'s own window cannot hold with overflowRefusalText (src/engine/compaction/overflowRecovery.ts), against the model\'s own limit'
const GAUGE = 'contextFillView in src/engine/context-window/contextFill.ts must publish the line knownFoldLine (src/engine/compaction/windowHold.ts) gives the session: the held size plus the chosen fold line while a hold stands, the chosen fold line otherwise'
const SAME = 'resolveAutoFoldWindow in src/engine/compaction-window/autoFoldWindow.ts must leave auto, and a conversation under its chosen window, where they were'


async function farOverTheChosenWindow(): Promise<void> {
  await scene([...grown(), { kind: 'text', text: SUMMARY, whenBody: FOLD }, ...Array.from({ length: 5 }, (_, index) => said(`carried on ${index + 1}`, 40_000 + index * 400))], async ({ home, session, runner, api }) => {
    await grow(runner, TURNS)
    const before = turnsSent(api).at(-1)
    choose(home, { autoCompactWindow: CHOSEN })
    check('row 1: the session reads the window chosen while it runs (its fold point is 64,500)', await foldPointReads(runner, CHOSEN_FOLD_LINE), await foldPointOf(runner), SAME)
    const started = Date.now()
    const answered = await turn(runner, TURNS + 1, 'carry on')
    const took = Date.now() - started
    const folds = summaries(api)
    const after = turnsSent(api).at(-1)
    check(`row 1: a window of 100,000 chosen, a conversation of ${REPORTED.toLocaleString('en-US')} tokens on a model that holds 1,000,000 — the turn answers`, answered.status === 'completed' && wordsOf(answered) === 'carried on 1', { status: answered.status, words: wordsOf(answered), stored: refusalsStored(home, session) }, WHERE)
    check('row 2: that turn folded, in one summary request that read the whole conversation', folds.length === 1 && landed(runner) === 1 && Array.from({ length: TURNS }, (_, index) => note(index + 1, 0)).every(line => folds[0]!.raw.includes(line)), { summaries: folds.length, landed: landed(runner), bytes: folds[0]?.raw.length }, AIM)
    check('row 2: the fold aimed at the chosen window — the request after it is under the 64,500 fold line and opens on the summary', tokensOf(after) < CHOSEN_FOLD_LINE && after !== undefined && after.raw.includes('The notes of the earlier turns are recorded'), { tokens: tokensOf(after) }, AIM)
    check('row 1: nothing is said about the window when the fold brings the conversation under it', aboutTheWindow(noticesOf(runner)).length === 0, aboutTheWindow(noticesOf(runner)), ONCE)
    for (let ordinal = TURNS + 2; ordinal <= TURNS + 5; ordinal++) await turn(runner, ordinal, `carry on again ${ordinal}`)
    check('measure: one fold over the five turns after the window was chosen', summaries(api).length === 1, summaries(api).length, CADENCE)
    console.log(`MEASURE row 1: the request before the fold ${tokensOf(before).toLocaleString('en-US')} tokens by its bytes (its answer reported ${REPORTED.toLocaleString('en-US')}); summary requests ${folds.length}, the largest ${Math.max(0, ...folds.map(tokensOf)).toLocaleString('en-US')}; the request after the fold ${tokensOf(after).toLocaleString('en-US')}; folds over five turns ${summaries(api).length}; the turn that folded took ${took} ms against the fixture`)
  })
}

async function oneFoldCannotBringItUnder(): Promise<void> {
  const wide = `<summary>${notes(99, 480_000)}</summary>`
  await scene([...grown(), { kind: 'text', text: wide, whenBody: FOLD }, said('went on 1', 185_000), said('went on 2', 186_000), said('went on 3', REPORTED), { kind: 'text', text: SUMMARY, whenBody: FOLD }, said('went on 4', 40_000), said('went on 5', 40_400)], async ({ home, runner, api }) => {
    await grow(runner, TURNS)
    choose(home, { autoCompactWindow: CHOSEN })
    check('row 3: the session reads the window chosen while it runs', await foldPointReads(runner, CHOSEN_FOLD_LINE), await foldPointOf(runner), SAME)
    const answered = await turn(runner, TURNS + 1, 'carry on')
    const after = turnsSent(api).at(-1)
    const told = aboutTheWindow(noticesOf(runner))
    check('row 3: a fold that cannot reach the chosen window still lands smaller, and the turn answers under the model\'s own window', answered.status === 'completed' && wordsOf(answered) === 'went on 1' && summaries(api).length === 1 && landed(runner) === 1 && tokensOf(after) >= CHOSEN_BLOCKING_LIMIT && tokensOf(after) < tokensOf(turnsSent(api)[TURNS - 1]), { status: answered.status, words: wordsOf(answered), summaries: summaries(api).length, landed: landed(runner), after: tokensOf(after) }, WHERE)
    console.log(`SAID row 3: ${told[0] ?? ''}`)
    check('row 3: the person is told once, in one sentence that names both windows and what to do next', told.length === 1 && /^This conversation \(about [\d,]+ tokens\) no longer fits the 100,000-token auto-compact window with room for a reply, and could not be folded to fit, so it carries on under the model's own 1,000,000-token window\. \/config changes the window; \/clear starts fresh\.$/.test(told[0] ?? ''), told, ONCE)
    const heldAt = Number((/about ([\d,]+) tokens/.exec(told[0] ?? '')?.[1] ?? '').replaceAll(',', ''))
    const view = (await liveFactsOf(runner)).usage.context
    check('row 3: while it is held the session publishes the line the next fold is due at, the held size plus 64,500, and a share of the window left until it', (await foldPointOf(runner)) === heldAt + CHOSEN_FOLD_LINE && view !== undefined && view.usedTokens !== null && view.leftUntilCompactPct === Math.round(((heldAt + CHOSEN_FOLD_LINE - view.usedTokens) / 1_000_000) * 100) && view.leftUntilCompactPct > 0, { heldAt, foldPoint: await foldPointOf(runner), view }, GAUGE)
    for (const ordinal of [TURNS + 2, TURNS + 3]) {
      const next = await turn(runner, ordinal, `carry on again ${ordinal}`)
      check(`row 3: turn ${ordinal - TURNS - 1} after it answers, is not told again and asks for no second summary`, next.status === 'completed' && aboutTheWindow(noticesOf(runner)).length === 1 && summaries(api).length === 1, { status: next.status, told: aboutTheWindow(noticesOf(runner)).length, summaries: summaries(api).length }, CADENCE)
    }
    const again = await turn(runner, TURNS + 4, 'carry on once it has grown')
    check('row 3: it folds again once the conversation has grown by the chosen window\'s fold line, reaches the window, and nothing more is said', again.status === 'completed' && wordsOf(again) === 'went on 4' && summaries(api).length === 2 && landed(runner) === 2 && tokensOf(turnsSent(api).at(-1)) < CHOSEN_FOLD_LINE && aboutTheWindow(noticesOf(runner)).length === 1, { status: again.status, words: wordsOf(again), summaries: summaries(api).length, landed: landed(runner), after: tokensOf(turnsSent(api).at(-1)), told: aboutTheWindow(noticesOf(runner)).length }, CADENCE)
    check('row 3: under its window again the session publishes the chosen fold line, 64,500', (await foldPointOf(runner)) === CHOSEN_FOLD_LINE, await foldPointOf(runner), GAUGE)
    const last = await turn(runner, TURNS + 5, 'carry on under the window')
    check('row 3: under its window again, the next turn is an ordinary one', last.status === 'completed' && summaries(api).length === 2 && aboutTheWindow(noticesOf(runner)).length === 1, { status: last.status, summaries: summaries(api).length }, CADENCE)
  })
}

const REFUSED = /^Prompt is too long — the request is over the window \(estimated [\d,]+ tokens > 977,000\): the fold did not bring the conversation under the window; it is kept whole and nothing moved\. \/compact folds the conversation by hand; \/clear starts fresh, or \/model picks a model with a larger window\.$/
const ENDED = 'The turn failed: the next request would exceed the model\'s context window and nothing more could be pruned — /compact or a fresh session makes room'

async function overTheModelsOwnCeiling(window: number | undefined): Promise<void> {
  const named = window === undefined ? 'auto' : 'a window of 100,000 chosen'
  const turns: ScriptedTurn[] = [said('a short answer', 990_000), said('never reached', 25)]
  await scene(turns, async ({ home, session, runner, api }) => {
    await turn(runner, 1, 'record the notes')
    const refused = await turn(runner, 2, 'carry on')
    const stored = refusalsStored(home, session)
    check(`row 4 (${named}): a conversation over the model's own ceiling is refused with today's words, against the model's own 977,000`, refused.status === 'failed' && wordsOf(refused) === ENDED && stored.length === 1 && REFUSED.test(stored[0] ?? '') && sent(api).length === 1 && aboutTheWindow(noticesOf(runner)).length === 0, { status: refused.status, words: wordsOf(refused), stored, requests: sent(api).length }, CEILING)
  }, window === undefined ? {} : { settings: { autoCompactWindow: window } })
}

async function leftWhereItWas(window: number | undefined, reported: number): Promise<void> {
  const named = window === undefined ? 'auto' : `a window of ${window.toLocaleString('en-US')} chosen`
  await scene([long(1, BASE, 40_000), long(2, reported, 40_000, 50_000), said('the third answer', reported + 400), { kind: 'text', text: SUMMARY, whenBody: FOLD }], async ({ runner, api }) => {
    await grow(runner, 3)
    const last = sent(api).at(-1)
    check(`row 5 (${named}, the conversation at ${(reported + 50_000).toLocaleString('en-US')} tokens): no fold, no word about the window, and the third request carries both answers whole`, summaries(api).length === 0 && aboutTheWindow(noticesOf(runner)).length === 0 && sent(api).length === 3 && last !== undefined && last.raw.includes(note(1, 0)) && last.raw.includes(note(2, 0)), { summaries: summaries(api).length, told: aboutTheWindow(noticesOf(runner)), requests: sent(api).length }, SAME)
  }, window === undefined ? {} : { settings: { autoCompactWindow: window } })
}

const only = process.argv.slice(2)
const rows: Array<[string, () => Promise<void>]> = [
  ['far-over', farOverTheChosenWindow],
  ['falls-short', oneFoldCannotBringItUnder],
  ['ceiling-auto', () => overTheModelsOwnCeiling(undefined)],
  ['ceiling-chosen', () => overTheModelsOwnCeiling(CHOSEN)],
  ['auto', () => leftWhereItWas(undefined, REPORTED - 50_000)],
  ['under', () => leftWhereItWas(CHOSEN, 12_000)],
]
for (const [name, run] of rows) {
  if (only.length > 0 && !only.includes(name)) continue
  await run()
}
process.exitCode = failed() ? 1 : 0
