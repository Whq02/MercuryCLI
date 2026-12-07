#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Message } from '../../src/engine/message-shapes/message.ts'

for (const ambient of ['MERCURY_COMPACT_KEEP_TAIL', 'MERCURY_CTX_COMPACTION', 'MERCURY_SUBSTRATE', 'MERCURY_BLOCKING_LIMIT_OVERRIDE', 'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_MODEL']) delete process.env[ambient]
const home = mkdtempSync(join(tmpdir(), 'fold-tail-by-tokens-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_TMPDIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY ??= 'proof-key-ci-gate-not-a-real-key'
const { enableConfigs, saveGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { foldConversation } = await import('../../src/engine/compaction/foldConversation.ts')
const { DEFAULT_FOLD_TAIL_TOKENS, MAX_FOLD_TAIL_TOKENS, MIN_FOLD_TAIL_TOKENS, foldTailBudgetAt, getFoldTailTokenBudget, resolveAutoFoldWindow, resolveFoldTailSetting } = await import('../../src/engine/compaction-window/autoFoldWindow.ts')
const { groupMessagesByApiRound } = await import('../../src/engine/compaction/groupByApiRound.ts')
const { calibrationKeyFor } = await import('../../src/engine/run/contextCalibration.ts')
const { readRequestGauge } = await import('../../src/engine/run/requestGauge.ts')
const { roughTokenCountEstimationForMessages } = await import('../../src/models/facts/tokenEstimation.ts')
const { call } = await import('../../src/commands/compact/compact.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { createContentReplacementState } = await import('../../src/engine/tool-dispatch/toolResultStorage.ts')

const CURVE = 'the curve is foldTailBudgetAt and the setting resolveFoldTailSetting, both in src/engine/compaction-window/autoFoldWindow.ts'
const CUT = 'the cut is computeVerbatimRecentTail in src/engine/compaction/verbatimTail.ts, called with the budget by foldConversation (src/engine/compaction/foldConversation.ts) and projectManualFold (src/engine/compaction/fold/projection.ts)'
let checks = 0
let failures = 0
const check = (label: string, condition: boolean, detail: string, where: string): void => {
  checks++
  if (!condition) failures++
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${condition ? '' : `: ${detail}; ${where}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)

const MODEL = 'claude-opus-4-8'
let clock = Date.UTC(2026, 11, 6)
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date(clock++).toISOString(), message: { role: 'user', content } }) as Message
const assistant = (id: string, content: unknown): Message => ({ type: 'assistant', uuid: randomUUID(), timestamp: new Date(clock++).toISOString(), message: { id, role: 'assistant', stop_reason: 'tool_use', content } }) as Message
function reads(rounds: number, resultChars: number, label: string): Message[] {
  const rows: Message[] = []
  for (let at = 0; at < rounds; at++) {
    const index = String(at).padStart(2, '0')
    rows.push(user(`${label} ask ${index}: read the next two notes`))
    const turn = randomUUID()
    const first = randomUUID()
    const second = randomUUID()
    rows.push(assistant(turn, [{ type: 'tool_use', id: first, name: 'Read', input: { file_path: `/notes/${label}-${index}-a.txt` } }]))
    rows.push(assistant(turn, [{ type: 'tool_use', id: second, name: 'Read', input: { file_path: `/notes/${label}-${index}-b.txt` } }]))
    rows.push({ ...user([{ type: 'tool_result', tool_use_id: first, content: `${label} a ${index} `.repeat(Math.ceil(resultChars / 2 / (label.length + 6))) }]), toolUseResult: { code: 0 } } as Message)
    rows.push({ ...user([{ type: 'tool_result', tool_use_id: second, content: `${label} b ${index} `.repeat(Math.ceil(resultChars / 2 / (label.length + 6))) }]), toolUseResult: { code: 0 } } as Message)
  }
  return rows
}
const api = await startFixtureApi(Array.from({ length: 16 }, () => ({ kind: 'text' as const, text: 'Where Work Stands: The notes were read two by two and summarised; the open asks are listed and the work stands at the last pair read.' })))
process.env.ANTHROPIC_BASE_URL = api.url
const owner = makeOwnerKey({ workspace: process.cwd(), sessionId: 'fold-tail-by-tokens-proof', lane: 'main' })
const context = (messages: Message[] = []) => ({
  owner,
  abortController: new AbortController(),
  messages,
  readFileState: createFileStateCacheWithSizeLimit(20),
  contentReplacementState: createContentReplacementState(),
  loadedNestedMemoryPaths: new Set<string>(),
  setAppState: () => {},
  getAppState: () => ({ toolPermissionContext: { ...getEmptyToolPermissionContext(), mode: 'default' as const }, sessionHooks: new Map(), tasks: {}, mcp: { tools: [], clients: [], commands: [], resources: {} }, effortValue: 'high', verbose: false, engineModel: MODEL }),
  options: { tools: [], mcpClients: [], commands: [], agentDefinitions: { activeAgents: [] }, engineModel: MODEL, maxThinkingTokens: 0, thinkingConfig: { type: 'disabled' }, isNonInteractiveSession: true },
}) as never
const fold = (messages: Message[], threshold?: number) => {
  const ctx = context()
  return foldConversation(messages, ctx, { systemPrompt: ['fixture'] as never, userContext: {}, systemContext: {}, toolUseContext: ctx, forkContextMessages: [] }, true, undefined, true, threshold === undefined ? undefined : { autoFoldThreshold: threshold, isRefold: false, turnsSincePreviousFold: -1, querySource: 'sdk' })
}
type Folded = Awaited<ReturnType<typeof fold>>
const roundsOf = (result: Folded) => result.boundaryMarker.compactMetadata.recentRounds!
const pairsWhole = (kept: readonly Message[]): boolean => {
  const calls = new Set<string>()
  const results = new Set<string>()
  for (const row of kept) {
    if ((row.type !== 'user' && row.type !== 'assistant') || !Array.isArray(row.message.content)) continue
    for (const block of row.message.content) {
      if (block.type === 'tool_use') calls.add(block.id)
      if (block.type === 'tool_result') results.add(block.tool_use_id)
    }
  }
  return calls.size > 0 && calls.size === results.size && [...calls].every(id => results.has(id))
}
const opensARound = (history: Message[], kept: readonly Message[]): boolean => groupMessagesByApiRound(history).some(group => group[0]?.uuid === kept[0]?.uuid)

try {
  section('T1 the budget at the windows of the table, with the setting at its default')
  {
    const table: Array<[window: number, tail: number]> = [[1_000_000, 30_000], [400_000, 23_900], [200_000, 20_100], [100_000, 16_900], [32_000, 6_400], [8_000, 1_600]]
    const got = table.map(([window]) => foldTailBudgetAt(window, DEFAULT_FOLD_TAIL_TOKENS))
    check(`the default is ${DEFAULT_FOLD_TAIL_TOKENS} tokens and a 1,000,000-token window keeps all of it`, DEFAULT_FOLD_TAIL_TOKENS === 30_000 && got[0] === 30_000, JSON.stringify(got), CURVE)
    check('each window of the table gives the table\'s tail within its rounding to a hundred', table.every(([, tail], index) => Math.abs(got[index]! - tail) <= 50), JSON.stringify(table.map(([window, tail], index) => ({ window, table: tail, got: got[index] }))), CURVE)
    check('the tail never exceeds a fifth of the window, and the share grows as the window shrinks: 3% at 1,000,000, a fifth from 32,000 down', table.every(([window], index) => got[index]! <= window / 5) && got[0]! / 1_000_000 === 0.03 && got[4] === 32_000 / 5 && got[5] === 8_000 / 5 && table.every(([window], index) => index === 0 || got[index]! / window >= got[index - 1]! / table[index - 1]![0]), JSON.stringify(got), CURVE)
    check('a window above 1,000,000 keeps the setting and no more', foldTailBudgetAt(2_000_000, DEFAULT_FOLD_TAIL_TOKENS) === 30_000, String(foldTailBudgetAt(2_000_000, DEFAULT_FOLD_TAIL_TOKENS)), CURVE)
  }

  section('T2 the setting moves the tail up and down at every window')
  {
    const windows = [1_000_000, 400_000, 200_000, 100_000]
    const at = (setting: number): number[] => windows.map(window => foldTailBudgetAt(window, setting))
    const lower = at(10_000)
    const base = at(DEFAULT_FOLD_TAIL_TOKENS)
    const higher = at(60_000)
    check('a setting of 10,000 keeps less than the default at each window and 60,000 keeps more', windows.every((_, index) => lower[index]! < base[index]! && base[index]! < higher[index]!), JSON.stringify({ lower, base, higher }), CURVE)
    check('the setting scales the whole curve: 10,000 keeps a third of the default at each window', windows.every((_, index) => Math.abs(lower[index]! * 3 - base[index]!) <= 3), JSON.stringify({ lower, base }), CURVE)
    check('60,000 keeps 60,000 at 1,000,000 and stops at a fifth of a 200,000 or a 100,000 window', higher[0] === 60_000 && higher[2] === 40_000 && higher[3] === 20_000, JSON.stringify(higher), CURVE)
    check(`a hand-set value is held between ${MIN_FOLD_TAIL_TOKENS} and ${MAX_FOLD_TAIL_TOKENS}, and nothing, zero or a negative is the default`, resolveFoldTailSetting(1) === MIN_FOLD_TAIL_TOKENS && resolveFoldTailSetting(9_999_999) === MAX_FOLD_TAIL_TOKENS && MIN_FOLD_TAIL_TOKENS === 5_000 && MAX_FOLD_TAIL_TOKENS === 200_000 && resolveFoldTailSetting(0) === 30_000 && resolveFoldTailSetting(-5) === 30_000 && resolveFoldTailSetting() === 30_000, JSON.stringify([resolveFoldTailSetting(1), resolveFoldTailSetting(9_999_999), resolveFoldTailSetting(0), resolveFoldTailSetting(-5), resolveFoldTailSetting()]), CURVE)
    const own = resolveAutoFoldWindow(MODEL).window
    saveGlobalConfig(config => ({ ...config, compactTailTokens: 45_000 }))
    const raised = getFoldTailTokenBudget(MODEL)
    saveGlobalConfig(config => ({ ...config, compactTailTokens: 45_000, autoCompactWindow: 200_000 }))
    const narrowed = getFoldTailTokenBudget(MODEL)
    saveGlobalConfig(config => ({ ...config, compactTailTokens: undefined, autoCompactWindow: undefined }))
    check(`the fold reads the setting from the global config and the window it works in: ${MODEL} keeps ${foldTailBudgetAt(own, 45_000)} with compactTailTokens 45,000, and ${foldTailBudgetAt(200_000, 45_000)} once the auto-compact window is 200,000`, raised === foldTailBudgetAt(own, 45_000) && narrowed === foldTailBudgetAt(200_000, 45_000) && narrowed < raised && getFoldTailTokenBudget(MODEL) === foldTailBudgetAt(own, 30_000), JSON.stringify({ own, raised, narrowed }), `getFoldTailTokenBudget in src/engine/compaction-window/autoFoldWindow.ts must read compactTailTokens (src/platform/config/schema.ts) and resolveAutoFoldWindow(model).window`)
  }

  const budget = getFoldTailTokenBudget(MODEL)
  const history = reads(16, 24_000, 'pair')
  const perRound = roughTokenCountEstimationForMessages(groupMessagesByApiRound(history)[1]!)
  section(`T3 a fold on ${MODEL}: the newest whole rounds inside ${budget} tokens (each round here ≈${perRound})`)
  {
    const result = await fold(history)
    const kept = result.messagesToKeep ?? []
    const rounds = roundsOf(result)
    const expected = Math.floor(budget / perRound)
    check(`the tail holds ${expected} rounds: as many as fit the budget, and one more would not`, rounds.kept === expected && rounds.tokens <= budget && rounds.tokens + perRound > budget && rounds.budget === budget && rounds.reason === 'tail-budget', JSON.stringify(rounds), CUT)
    check('the estimate on the boundary is the estimate of the rows kept', rounds.tokens === roughTokenCountEstimationForMessages(kept), `${rounds.tokens} against ${roughTokenCountEstimationForMessages(kept)}`, CUT)
    check('the cut falls on a round boundary: the first kept row opens a round, and the kept rows are the end of the history, in order', kept.length === expected * 5 - 1 && opensARound(history, kept) && kept.every((row, index) => row.uuid === history[history.length - kept.length + index]!.uuid), `${kept.length} rows, first ${kept[0]?.type}`, CUT)
    check('every tool call in the tail stands beside its result, both calls of a round and both results', pairsWhole(kept), `${kept.length} rows`, CUT)
  }

  section('T3b the budget is in the tokens the fold\'s own gauge counts: with a learned density of 1.5 the same budget holds two thirds of the rounds')
  {
    const ratio = 1.5
    const dense = reads(16, 24_000, 'pair')
    const at = dense.length - 3
    const last = dense[at] as Message & { type: 'assistant' }
    dense[at] = { ...last, message: { ...last.message, usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }, contextGauge: { version: 1 as const, key: calibrationKeyFor('anthropic', MODEL), epoch: 7, digest: 'proof', rawTokens: 0, fixed: { digest: 'proof-fixed', tokens: 0 }, density: { ratio, samples: 1, residuals: [] }, sample: { eligible: false, denominator: 0, measured: 0, reason: 'proof' } } } as unknown as Message
    const result = await fold(dense)
    const rounds = roundsOf(result)
    const expected = Math.floor(budget / Math.ceil(perRound * ratio))
    check(`the rig binds a gauge of density ${ratio}; the tail holds ${expected} rounds where the plain count held ${Math.floor(budget / perRound)}, and the boundary states their size in the gauge's tokens`, readRequestGauge(dense, MODEL)?.density.ratio === ratio && rounds.kept === expected && expected < Math.floor(budget / perRound) && rounds.tokens === Math.ceil(roughTokenCountEstimationForMessages(result.messagesToKeep ?? []) * ratio) && rounds.tokens <= budget && pairsWhole(result.messagesToKeep ?? []), JSON.stringify(rounds), `${CUT}; the density is the request gauge's (readRequestGauge, src/engine/run/requestGauge.ts)`)
  }

  section('T4 the same history under a setting of 10,000, then of 60,000')
  {
    saveGlobalConfig(config => ({ ...config, compactTailTokens: 10_000 }))
    const less = await fold(reads(16, 24_000, 'pair'))
    saveGlobalConfig(config => ({ ...config, compactTailTokens: 60_000 }))
    const more = await fold(reads(16, 24_000, 'pair'))
    saveGlobalConfig(config => ({ ...config, compactTailTokens: undefined }))
    const [low, high] = [roundsOf(less), roundsOf(more)]
    check('10,000 keeps fewer whole rounds and 60,000 more, each inside its own budget and each on a round boundary with its pairs whole', low.kept === Math.floor(10_000 / perRound) && high.kept === Math.floor(60_000 / perRound) && low.kept < Math.floor(budget / perRound) && high.kept > Math.floor(budget / perRound) && low.budget === 10_000 && high.budget === 60_000 && low.tokens <= 10_000 && high.tokens <= 60_000 && pairsWhole(less.messagesToKeep ?? []) && pairsWhole(more.messagesToKeep ?? []), JSON.stringify({ low, high }), CUT)
  }

  section('T5 the newest round is kept when it alone is over the budget')
  {
    const big = [...reads(4, 2_000, 'small'), ...reads(1, 200_000, 'wide')]
    const result = await fold(big)
    const kept = result.messagesToKeep ?? []
    const rounds = roundsOf(result)
    check(`one round of ≈${rounds.tokens} tokens, over the ${budget} of the tail, stays whole with both its results`, rounds.kept === 1 && rounds.tokens > budget && rounds.reason === 'over-budget' && (rounds.folded ?? 0) === 0 && kept.length === 4 && opensARound(big, kept) && pairsWhole(kept) && kept.every((row, index) => row.uuid === big[big.length - 4 + index]!.uuid), JSON.stringify(rounds), CUT)
    const few = reads(3, 2_000, 'few')
    const head = await fold(few)
    check(`the two oldest rounds always go to the summary: of the ${groupMessagesByApiRound(few).length} rounds of a small history two are kept, though the budget holds them all`, groupMessagesByApiRound(few).length === 4 && roundsOf(head).kept === 2 && roundsOf(head).reason === 'available-rounds' && roundsOf(head).tokens < budget / 10, JSON.stringify(roundsOf(head)), `${CUT} (MIN_HEAD_ROUNDS)`)
  }

  section('T6 the fold still lands under its trigger: the request has the last word over the budget')
  {
    const threshold = 40_000
    const result = await fold(reads(16, 24_000, 'pair'), threshold)
    const rounds = roundsOf(result)
    check(`with a trigger of ${threshold} the tail is narrower than the budget's own ${Math.floor(budget / perRound)} rounds, whole, and the folded context is under the trigger`, (result.truePostFoldTokenCount ?? Infinity) < threshold && rounds.kept >= 1 && rounds.kept < Math.floor(budget / perRound) && rounds.reason === 'request-budget' && pairsWhole(result.messagesToKeep ?? []), JSON.stringify({ post: result.truePostFoldTokenCount, rounds }), 'the landing is landFold in src/engine/compaction/fold/foldLanding.ts and chooseFoldTail in src/engine/compaction/fold/foldTail.ts')
  }

  section('T7 MERCURY_COMPACT_KEEP_TAIL=0 drops the tail')
  {
    process.env.MERCURY_COMPACT_KEEP_TAIL = '0'
    const result = await fold(reads(16, 24_000, 'pair'))
    delete process.env.MERCURY_COMPACT_KEEP_TAIL
    check('no row is kept and the boundary says the tail is disabled', result.messagesToKeep === undefined && roundsOf(result).kept === 0 && roundsOf(result).reason === 'disabled', JSON.stringify(roundsOf(result)), 'isMercuryFoldKeepTailEnabled in src/engine/compaction/verbatimTail.ts and chooseFoldTail in src/engine/compaction/fold/foldTail.ts')
  }

  section('T8 /compact on a conversation that fits inside the tail has nothing to fold; with the setting lowered it folds')
  {
    const small = reads(14, 4_000, 'short')
    const tokens = roughTokenCountEstimationForMessages(small)
    const before = api.messageRequests().length
    let refusal = ''
    try { await call('', context(small)) } catch (error) { refusal = error instanceof Error ? error.message : String(error) }
    check(`a conversation of ≈${tokens} tokens, under the ${budget} a compact keeps, is refused in the product's own words and no summary is asked for`, tokens < budget && /^Nothing to compact yet: the recent turns are kept whole and hold most of the [\d.]+k? tokens\.$/.test(refusal) && api.messageRequests().length === before, `${refusal} · ${api.messageRequests().length - before} request(s)`, 'the refusal is nothingToFoldReason in src/engine/compaction/fold/projection.ts, said by the /compact command (src/commands/compact/compact.ts)')
    saveGlobalConfig(config => ({ ...config, compactTailTokens: MIN_FOLD_TAIL_TOKENS }))
    let folded: { type?: string; foldHandoff?: { messagesToKeep?: Message[]; boundaryMarker: { compactMetadata: { recentRounds?: { kept: number; tokens: number; budget?: number } } } } } | undefined
    let threw = ''
    try { folded = (await call('', context(small))) as typeof folded } catch (error) { threw = error instanceof Error ? error.message : String(error) }
    saveGlobalConfig(config => ({ ...config, compactTailTokens: undefined }))
    const lowered = folded?.foldHandoff?.boundaryMarker.compactMetadata.recentRounds
    check(`the same conversation with the setting at ${MIN_FOLD_TAIL_TOKENS} folds: one summary, a tail inside ${MIN_FOLD_TAIL_TOKENS} tokens and the rest summarised`, folded?.type === 'compact' && lowered !== undefined && lowered.budget === MIN_FOLD_TAIL_TOKENS && lowered.kept >= 1 && lowered.tokens <= MIN_FOLD_TAIL_TOKENS && (folded.foldHandoff?.messagesToKeep?.length ?? 0) < small.length / 2 && api.messageRequests().length === before + 1, `${threw} ${JSON.stringify(lowered)} · ${api.messageRequests().length - before} request(s)`, CUT)
  }

  section('T9 the tail search goes past the round that holds the opening message: the carried ask leaves the count there')
  {
    const { computeVerbatimRecentTail, verbatimTailTokens, MIN_HEAD_ROUNDS } = await import('../../src/engine/compaction/verbatimTail.ts')
    const { turnAskInFlight, turnAskRows } = await import('../../src/engine/compaction/fold/turnAsk.ts')
    const toolRounds = (results: readonly string[], openerAfter: number, opener = 'x'): Message[] => {
      const rows: Message[] = []
      for (const [at, result] of results.entries()) {
        const id = `call-${at}`
        rows.push(assistant(randomUUID(), [{ type: 'tool_use', id, name: 'r', input: {} }]))
        rows.push({ ...user([{ type: 'tool_result', tool_use_id: id, content: result }]), toolUseResult: {} } as Message)
        if (at + 1 === openerAfter) rows.push({ type: 'user', uuid: randomUUID(), message: { role: 'user', content: opener } } as Message)
      }
      return rows
    }
    const costsOf = (messages: Message[]): number[] => {
      const ask = turnAskInFlight(messages)
      const groups = groupMessagesByApiRound(messages)
      const askRound = ask === null ? Infinity : groups.length - groups.findIndex(group => group.some(row => row.uuid === ask.opener.uuid))
      const askTokens = ask === null ? 0 : verbatimTailTokens([ask.row])
      const costs: number[] = []
      let sum = 0
      for (let n = 1; n <= groups.length - MIN_HEAD_ROUNDS; n++) {
        sum += verbatimTailTokens(groups[groups.length - n]!)
        costs.push(sum + (n < askRound ? askTokens : 0))
      }
      return costs
    }
    const PAST = `${CUT}: a count is tried on each side of the round that holds the opener, since the ask is carried only below it`

    const measured = toolRounds(['x', 'x', 'x', 'x', 'x'.repeat(52413)], 3)
    const ask = turnAskInFlight(measured)
    const wide = computeVerbatimRecentTail(measured, { tokenBudget: 13107, turnAsk: ask })
    check('the measured 64k tail: one, two and three rounds cost 13133, 13134 and 13107 tokens, and a budget of 13107 keeps the three', costsOf(measured).join(',') === '13133,13134,13107' && wide?.roundsKept === 3 && wide.estimatedTokens === 13107 && wide.reason === 'available-rounds' && ask !== null && turnAskRows(ask, wide.keep).length === 0, `costs ${costsOf(measured).join(',')}; kept ${wide?.roundsKept} rounds of ${wide?.estimatedTokens} tokens (${wide?.reason})`, PAST)

    const small = toolRounds(['x', 'x', 'x', 'x', 'x'], 3)
    const narrow = computeVerbatimRecentTail(small, { tokenBudget: 4, turnAsk: turnAskInFlight(small) })
    check('the small witness: costs 30, 31 and 4 under a budget of 4 keep three rounds inside it', costsOf(small).join(',') === '30,31,4' && narrow?.roundsKept === 3 && narrow.estimatedTokens === 4 && narrow.reason !== 'over-budget', `costs ${costsOf(small).join(',')}; kept ${narrow?.roundsKept} rounds of ${narrow?.estimatedTokens} tokens (${narrow?.reason})`, PAST)

    const offered: number[] = []
    const refused = computeVerbatimRecentTail(small, { tokenBudget: 4, turnAsk: turnAskInFlight(small), fits: keep => (offered.push(groupMessagesByApiRound(keep).length), offered.at(-1)! < 3) })
    check('when the request refuses the three, the latest round alone is tried next, never the two that cost 31', offered.join(',') === '3,1' && refused?.roundsKept === 1 && refused.reason === 'request-budget', `offered ${offered.join(',')}; kept ${refused?.roundsKept} (${refused?.reason})`, PAST)

    let seed = 0x2545f491
    const random = (below: number): number => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return (seed >>> 0) % below
    }
    let wrong = 0
    let pastOpener = 0
    let first = ''
    for (let round = 0; round < 3000; round++) {
      const count = 3 + random(7)
      const history = toolRounds(Array.from({ length: count }, () => 'x'.repeat(1 + random(240))), random(count + 1), 'y'.repeat(1 + random(400)))
      const costs = costsOf(history)
      if (costs.length === 0) continue
      const tokenBudget = random(Math.max(...costs) + 40)
      const fitting = costs.map((cost, at) => (cost <= tokenBudget ? at + 1 : 0)).filter(n => n > 0)
      const want = fitting.length === 0 ? 1 : Math.max(...fitting)
      const tail = computeVerbatimRecentTail(history, { tokenBudget, turnAsk: turnAskInFlight(history) })
      if (want > 1 && costs.slice(0, want - 1).some(cost => cost > tokenBudget)) pastOpener++
      if (tail?.roundsKept === want) continue
      wrong++
      if (first === '') first = `costs ${costs.join(',')} budget ${tokenBudget}: kept ${tail?.roundsKept}, the largest fitting count is ${want}`
    }
    check(`3000 seeded histories against an exhaustive search: the largest count that fits is the one kept (${pastOpener} fit only past the opener)`, wrong === 0 && pastOpener > 0, `${wrong} wrong; ${first}`, PAST)
  }
} finally {
  await api.close()
  rmSync(home, { recursive: true, force: true })
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} fold tail by tokens (${checks} checks, ${failures} failures)`)
process.exit(failures ? 1 : 0)
