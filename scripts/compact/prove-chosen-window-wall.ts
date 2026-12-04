#!/usr/bin/env bun
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
for (const key of ['MERCURY_COMPACT', 'MERCURY_AUTO_COMPACT', 'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_BLOCKING_LIMIT_OVERRIDE', 'MERCURY_DISABLE_1M_CONTEXT', 'MERCURY_MODEL']) delete process.env[key]
const home = mkdtempSync(join(tmpdir(), 'chosen-window-wall-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { enableConfigs, saveGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const SMALL = 'compat/pod-small/fixture/small-model'
saveGlobalConfig(config => ({ ...config, compatProvider: { 'pod-small': { baseUrl: 'http://127.0.0.1:1/v1', models: ['fixture/small-model'] } } }))
const { configuredCompatEndpoints } = await import('../../src/models/roads/openaicompat/compatAccounts.ts')
const { rememberCompatCatalogue } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
rememberCompatCatalogue(configuredCompatEndpoints()[0]!, { models: ['fixture/small-model'], contextWindows: { 'fixture/small-model': 65_536 }, dialect: 'vllm' })
const lines = await import('../../src/engine/compaction-window/autoFoldWindow.ts')
const hold = await import('../../src/engine/compaction/windowHold.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')

const WHERE = 'getModelBlockingLimit, getModelFoldThreshold and windowHolding in src/engine/compaction-window/autoFoldWindow.ts must read the model\'s own window as auto reads it, with the setting absent'
const HOLD = 'workingWindow, holdAt and overWindowFacts in src/engine/compaction/windowHold.ts must lift the chosen window\'s two lines by the held size, keep the model\'s own lines as the most, and end the hold under the chosen fold line'
let failures = 0
let checks = 0
function check(label: string, ok: boolean, seen: unknown, change: string): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : `: ${JSON.stringify(seen)} — change: ${change}`}`)
}
const choose = (window: number | undefined): void => saveGlobalConfig(config => ({ ...config, autoCompactWindow: window }))
const ownerOf = (lane: string) => ({ owner: makeOwnerKey({ workspace: home, sessionId: 'wall', lane }) })

for (const [model, named] of [[SMALL, 'a model of 65,536'], ['claude-fable-5-2', 'a model of 1,000,000'], ['deepseek-v4-pro', 'a model of 1,048,576']] as const) {
  choose(undefined)
  const auto = { window: lines.resolveAutoFoldWindow(model).window, blocking: lines.getBlockingLimit(model), fold: lines.getAutoFoldThreshold(model), effective: lines.getEffectiveContextWindowSize(model) }
  choose(100_000)
  const chosen = { blocking: lines.getBlockingLimit(model), fold: lines.getAutoFoldThreshold(model) }
  const below = auto.window > 100_000
  check(`${named}: with 100,000 chosen its wall and its own fold line are what auto gives (${auto.blocking.toLocaleString('en-US')} and ${auto.fold.toLocaleString('en-US')})`, lines.getModelBlockingLimit(model) === auto.blocking && lines.getModelFoldThreshold(model, 0) === auto.fold && lines.modelMaxWindow(model) === auto.window, { auto, wall: lines.getModelBlockingLimit(model), fold: lines.getModelFoldThreshold(model, 0), window: lines.modelMaxWindow(model) }, WHERE)
  check(`${named}: the chosen window's own lines are untouched (${below ? '77,000 and 64,500' : 'the model\'s, which is under 100,000'})`, below ? chosen.blocking === 77_000 && chosen.fold === 64_500 : chosen.blocking === auto.blocking && chosen.fold === auto.fold, chosen, WHERE)
  const under = lines.windowHolding(model, chosen.blocking - 1)
  const past = lines.windowHolding(model, chosen.blocking)
  check(`${named}: one token under the chosen blocking limit a reader takes the chosen window; at it, the model's own`, under.own === false && under.blockingLimit === chosen.blocking && past.own === below && past.window === auto.window && past.blockingLimit === auto.blocking && past.effective === auto.effective, { under, past }, WHERE)
}

choose(100_000)
process.env.MERCURY_BLOCKING_LIMIT_OVERRIDE = '300000'
const overridden = lines.windowHolding('claude-fable-5-2', 350_000)
check('MERCURY_BLOCKING_LIMIT_OVERRIDE is the aim and the wall both, as today: a count over it still reads the chosen window in every field', lines.getBlockingLimit('claude-fable-5-2') === 300_000 && lines.getModelBlockingLimit('claude-fable-5-2') === 300_000 && !lines.chosenBelowModel('claude-fable-5-2') && overridden.own === false && overridden.window === 100_000 && overridden.effective === 80_000 && overridden.blockingLimit === 300_000, { aim: lines.getBlockingLimit('claude-fable-5-2'), wall: lines.getModelBlockingLimit('claude-fable-5-2'), overridden }, WHERE)
delete process.env.MERCURY_BLOCKING_LIMIT_OVERRIDE

const MODEL = 'claude-fable-5-2'
const seat = ownerOf('agent:held')
const plain = hold.workingWindow(seat, MODEL, 411_048)
check('a conversation over the chosen window with no hold yet reads the chosen lines, and the model\'s own limit as what holds it', plain.foldLine === 64_500 && plain.blockingLimit === 77_000 && plain.wall === 977_000 && plain.holds === 977_000, plain, HOLD)
hold.holdAt(seat, MODEL, 150_000)
const held = hold.workingWindow(seat, MODEL, 160_000)
check('held at 150,000, the next fold is due at 214,500 and the chosen ladder at 227,000; the wall stays 977,000', held.foldLine === 214_500 && held.blockingLimit === 227_000 && held.wall === 977_000 && held.holds === 227_000 && held.window === 250_000, held, HOLD)
const told = [hold.overWindowFacts(seat, MODEL, 160_000), hold.overWindowFacts(seat, MODEL, 170_000)]
check('the hold is told once: the facts of the sentence come the first time and not the second', told[0] !== null && told[0].chosen === 100_000 && told[0].own === 1_000_000 && told[0].tokens === 160_000 && told[1] === null, told, HOLD)
for (let index = 0; index < 80; index++) hold.workingWindow(ownerOf(`agent:other-${index}`), MODEL, 70_000)
const kept = hold.workingWindow(seat, MODEL, 160_000)
check('eighty other owners later the hold still stands: the store keeps a held owner past its cap of 64', kept.foldLine === 214_500 && hold.overWindowFacts(seat, MODEL, 160_000) === null, kept, HOLD)
hold.holdAt(seat, MODEL, 940_000)
const near = hold.workingWindow(seat, MODEL, 945_000)
check('held near the model\'s own limit, the model\'s own fold line comes first (957,000), with the chosen window\'s reserve of 12,500 above it', near.foldLine === 957_000 && near.blockingLimit === 969_500 && near.wall === 977_000, near, HOLD)
hold.holdAt(seat, MODEL, 150_000)
choose(200_000)
const rechosen = hold.workingWindow(seat, MODEL, 160_000)
check('a new choice in /config starts afresh: the hold of the old window is gone and the lines are the new window\'s', rechosen.foldLine === 157_000 && rechosen.blockingLimit === 177_000 && hold.overWindowFacts(seat, MODEL, 180_000) !== null, rechosen, HOLD)
choose(100_000)
hold.holdAt(seat, MODEL, 150_000)
hold.overWindowFacts(seat, MODEL, 160_000)
const released = hold.workingWindow(seat, MODEL, 64_499)
const again = hold.workingWindow(seat, MODEL, 160_000)
check('found under the chosen fold line the hold ends: the next reading is the chosen lines, and a later hold is told again', released.foldLine === 64_500 && again.foldLine === 64_500 && again.blockingLimit === 77_000 && hold.overWindowFacts(seat, MODEL, 160_000) !== null, { released, again }, HOLD)
hold.settleHoldAfterFold(seat, MODEL, 70_000, 64_500)
const short = hold.workingWindow(seat, MODEL, 70_000)
hold.settleHoldAfterFold(seat, MODEL, 66_000, 69_250)
const fitted = hold.workingWindow(seat, MODEL, 66_000)
hold.settleHoldAfterFold(seat, MODEL, 112_000, 129_250)
const stillOver = hold.workingWindow(seat, MODEL, 112_000)
check('a fold that lands at or over its ceiling holds; one under its ceiling and under the chosen blocking limit does not; one under a raised ceiling but over the chosen blocking limit does', short.foldLine === 134_500 && fitted.foldLine === 64_500 && stillOver.foldLine === 176_500, { short, fitted, stillOver }, HOLD)
hold.holdAt(seat, MODEL, 150_000)
const fork = { owner: ownerOf('agent:fork').owner, rosterOwner: seat.owner }
const borrowed = hold.workingWindow(fork, MODEL, 160_000)
hold.holdAt(fork, MODEL, 500_000)
hold.settleHoldAfterFold(fork, MODEL, 30_000, 64_500)
const small = hold.workingWindow(fork, MODEL, 30_000)
const after = hold.workingWindow(seat, MODEL, 160_000)
check('a fork reads the hold of the conversation it was cut from and can neither move it, end it nor be told: its own small count leaves the hold standing', borrowed.foldLine === 214_500 && small.foldLine === 214_500 && after.foldLine === 214_500 && after.blockingLimit === 227_000 && hold.overWindowFacts(fork, MODEL, 160_000) === null && hold.overWindowFacts(seat, MODEL, 160_000) !== null, { borrowed, small, after }, HOLD)
choose(undefined)
hold.holdAt(seat, MODEL, 150_000)
const auto = hold.workingWindow(seat, MODEL, 160_000)
check('on auto nothing is ever held: the lines are the model\'s own and no sentence is due', auto.foldLine === 957_000 && auto.blockingLimit === 977_000 && auto.holds === 977_000 && hold.overWindowFacts(seat, MODEL, 980_000) === null, auto, HOLD)

rmSync(home, { recursive: true, force: true })
console.log(`${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} — ${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
