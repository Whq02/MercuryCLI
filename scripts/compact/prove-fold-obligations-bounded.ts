;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Message } from '../../src/engine/message-shapes/message.ts'

const home = mkdtempSync(join(tmpdir(), 'fold-obligations-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_TMPDIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY ??= 'proof-key-ci-gate-not-a-real-key'
process.env.MERCURY_COMPACT_KEEP_TAIL = '1'
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { foldConversation, buildPostFoldMessages, ERROR_MESSAGE_POST_FOLD_OVER_THRESHOLD } = await import('../../src/engine/compaction/foldConversation.ts')
const { renderFoldLedger } = await import('../../src/engine/compaction/foldLedger.ts')
const { bindRequestGauge } = await import('../../src/engine/run/requestGauge.ts')
const { calibrationKeyFor } = await import('../../src/engine/run/contextCalibration.ts')
const { declaredRouteOf } = await import('../../src/models/roads/routeLaw.ts')
const { normalizeMessagesForAPI } = await import('../../src/engine/messages/apiView.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')

let checks = 0
let failures = 0
const check = (label: string, condition: boolean, detail = '', changeHint = ''): void => {
  checks++
  if (!condition) failures++
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${condition || !(detail || changeHint) ? '' : `: ${[detail, changeHint].filter(Boolean).join(' | ')}`}`)
}
const ledgerWhere = 'change the fold ledger index built in compactConversation (src/engine/compaction/foldConversation.ts) or rendered by renderFoldLedger (src/engine/compaction/foldLedger.ts)'
const handOnWhere = 'change what the fold hands the model: buildPostFoldMessages (src/engine/compaction/fold/foldResult.ts) carries the boundary, the summary and the kept rounds, and the request built from them (normalizeMessagesForAPI, src/engine/messages/apiView.ts) holds no ask a second time'
const refuseWhere = 'change the over-threshold refusal in compactConversation (src/engine/compaction/foldConversation.ts), ERROR_MESSAGE_POST_COMPACT_OVER_THRESHOLD'

let clock = Date.UTC(2026, 9, 16)
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date(clock++).toISOString(), message: { role: 'user', content } }) as Message
const assistant = (content: unknown): Message => ({ type: 'assistant', uuid: randomUUID(), timestamp: new Date(clock++).toISOString(), message: { id: randomUUID(), role: 'assistant', stop_reason: 'tool_use', content } }) as Message
function stretch(rounds: number, askChars: number, label: string): Message[] {
  const rows: Message[] = []
  for (let index = 0; index < rounds; index++) {
    rows.push(user(`${label} ask ${index}: ${'keep every operator word whole '.repeat(Math.ceil(askChars / 31))}`))
    const id = randomUUID()
    rows.push(assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: `${label}-command-${index} --check` } }]))
    rows.push({ ...user([{ type: 'tool_result', tool_use_id: id, content: `${label} result ${index} `.repeat(200) }]), toolUseResult: { code: 0 } } as Message)
    rows.push({ ...assistant([{ type: 'text', text: `${label} reply ${index}: done.` }]), message: { id: randomUUID(), role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: `${label} reply ${index}: done.` }] } } as Message)
  }
  return rows
}
const api = await startFixtureApi(Array.from({ length: 8 }, () => ({ kind: 'text' as const, text: 'Where Work Stands: The stretch was folded; the summary names each open ask and what was done about the others.' })))
process.env.ANTHROPIC_BASE_URL = api.url
const owner = makeOwnerKey({ workspace: process.cwd(), sessionId: 'fold-obligations-proof', lane: 'main' })
type Progress = { type: string; stage?: string; hookType?: string }
const context = (events: Progress[] = [], abort = new AbortController()) => ({
  owner,
  abortController: abort,
  readFileState: createFileStateCacheWithSizeLimit(20),
  loadedNestedMemoryPaths: new Set<string>(),
  getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, mcp: { tools: [], clients: [], commands: [], resources: {} } }),
  options: { tools: [], mcpClients: [], commands: [], agentDefinitions: { activeAgents: [] }, engineModel: MODEL, thinkingConfig: { type: 'disabled' }, isNonInteractiveSession: true },
  onFoldProgress: (event: Progress) => { events.push(event) },
}) as never
const fold = (messages: Message[], ctx: unknown, ceiling?: number) =>
  foldConversation(messages, ctx as never, { systemPrompt: ['fixture'], userContext: {}, systemContext: {}, toolUseContext: ctx as never, forkContextMessages: [] }, true, undefined, true, ceiling === undefined ? undefined : { autoFoldThreshold: ceiling } as never)
const indexOf = (result: Awaited<ReturnType<typeof fold>>) => renderFoldLedger(result.boundaryMarker.compactMetadata.ledger!)
const indexJson = (result: Awaited<ReturnType<typeof fold>>) => JSON.parse(indexOf(result).split('\n\n')[1]!) as Record<string, any>
const MODEL = 'claude-opus-4-8'
const asksOf = (rows: readonly Message[]): string[] => rows.flatMap(row => row.type === 'user' && typeof row.message.content === 'string' && / ask \d+: /.test(row.message.content) ? [row.message.content] : [])
const timesHandedOn = (result: Awaited<ReturnType<typeof fold>>, ask: string): number => JSON.stringify(normalizeMessagesForAPI(buildPostFoldMessages(result) as never, [])).split(JSON.stringify(ask).slice(1, -1)).length - 1
const headOf = (result: Awaited<ReturnType<typeof fold>>): boolean => {
  const post = buildPostFoldMessages(result)
  const kept = result.messagesToKeep ?? []
  return post[0] === result.boundaryMarker && post[1] === result.summaryMessages[0] && kept.every((row, index) => post[2 + index] === row)
}
const postCompactHooks = (events: Progress[]) => events.filter(event => event.type === 'hooks_start' && event.hookType === 'post_compact').length
const keptAsks = (result: Awaited<ReturnType<typeof fold>>, label: string) => (result.messagesToKeep ?? []).filter(row => row.type === 'user' && typeof row.message.content === 'string' && row.message.content.startsWith(`${label} ask `)).length

try {
  const one = stretch(14, 1_200, 'one')
  const first = await fold([...one], context())
  const firstIndex = indexJson(first)
  check('fold 1: the index covers its own stretch (14 tools) with nothing earlier', firstIndex.tools.length === 14 && firstIndex.earlierFolds.tools === 0 && firstIndex.earlierFolds.operatorMessages === 0 && firstIndex.earlierFolds.records === 0, JSON.stringify(firstIndex.earlierFolds), ledgerWhere)
  const keptOne = keptAsks(first, 'one')
  check(`fold 1: the boundary, the summary and the kept rounds are handed on, in that order; the ${keptOne} asks in the kept rounds ride once and the ${14 - keptOne} that left the context are carried by the summary alone`, headOf(first) && keptOne > 0 && keptOne < 14 && asksOf(one).filter(ask => timesHandedOn(first, ask) === 1).length === keptOne && asksOf(one).filter(ask => timesHandedOn(first, ask) === 0).length === 14 - keptOne, JSON.stringify(asksOf(one).map(ask => timesHandedOn(first, ask))), handOnWhere)
  check('fold 1: the index carries no per-message open-ask rows', !('openAsks' in firstIndex), '', ledgerWhere)

  const two = stretch(14, 1_200, 'two')
  const second = await fold([...buildPostFoldMessages(first), ...two], context())
  const secondIndex = indexJson(second)
  const secondLedger = second.boundaryMarker.compactMetadata.ledger!
  check('fold 2: the index covers only the second stretch (14 new tools) and counts the earlier fold', secondIndex.tools.length === 14 && secondIndex.tools.every((tool: { command?: string }) => tool.command?.startsWith('two-command-')) && secondIndex.earlierFolds.tools === 14, JSON.stringify({ tools: secondIndex.tools.length, earlier: secondIndex.earlierFolds }), ledgerWhere)
  const pair = [first.boundaryMarker.compactMetadata.ledger!, secondLedger]
  const calls = pair.flatMap(l => l.tools.filter(t => l.version !== 1 || t.epoch === l.epoch).map(t => t.id))
  const asks = pair.flatMap(l => l.operator.filter(t => l.version !== 1 || t.epoch === l.epoch).map(t => t.sourceId))
  check('fold 2: the earlier operator messages are counted, not repeated, and the boundary chain carries every receipt whole', secondIndex.earlierFolds.operatorMessages === 14 && calls.length === 28 && new Set(calls).size === 28 && asks.length === 28 && new Set(asks).size === 28 && secondIndex.witnessesInBoundary.argumentHashes === 28, JSON.stringify(secondIndex.witnessesInBoundary), ledgerWhere)
  const handedOn = [...asksOf(one), ...asksOf(two)].map(ask => timesHandedOn(second, ask))
  check(`fold 2: no ask is handed on twice, and the ${14 - keptOne} that fold 1 folded do not come back: each of the 28 asks rides once in the kept rounds or not at all`, headOf(second) && handedOn.every(times => times <= 1) && handedOn.filter(times => times === 1).length === asksOf(second.messagesToKeep ?? []).length && asksOf(one).filter(ask => timesHandedOn(first, ask) === 0).every(ask => timesHandedOn(second, ask) === 0), JSON.stringify(handedOn), handOnWhere)
  const indexBytes = [Buffer.byteLength(indexOf(first)), Buffer.byteLength(indexOf(second))]
  const summaryBytes = [first, second].map(result => Buffer.byteLength(result.summaryMessages[0]!.message.content as string))
  check(`what a fold adds beside the kept rounds stays bounded fold after fold: the index (${indexBytes[0]} → ${indexBytes[1]} bytes) and the whole summary message (${summaryBytes[0]} → ${summaryBytes[1]} bytes)`, indexBytes[1]! < indexBytes[0]! * 1.5 && summaryBytes[1]! < summaryBytes[0]! * 1.5, `index bytes ${indexBytes.join(' -> ')}, summary bytes ${summaryBytes.join(' -> ')}`, ledgerWhere + ' (index size) or ' + handOnWhere)
  const second2 = (first.summaryMessages[0]!.message.content as string)
  check('the summary message opens with the summary and ends with the stretch\'s index', second2.startsWith('The context window turned over') && second2.includes('## Fold ledger'), second2.slice(0, 120), 'change how compactConversation (src/engine/compaction/foldConversation.ts) assembles the summary message and appends the ledger')

  const paged = await fold(stretch(50, 300, 'paged'), context())
  const pagedIndex = indexJson(paged)
  check('a stretch of fifty tool calls: the index pages the newest forty receipts whole, counts the ten older ones and every call by tool, and the boundary record carries all fifty', pagedIndex.tools.length === 40 && pagedIndex.page.olderToolsOmitted === 10 && pagedIndex.stretch.tools === 50 && pagedIndex.stretch.byTool.Bash.calls === 50 && pagedIndex.tools[39].command === 'paged-command-49 --check' && paged.boundaryMarker.compactMetadata.ledger!.tools.length === 50, JSON.stringify(pagedIndex.page), ledgerWhere + ' (the newest-forty page)')

  const smallWindow = 40_000
  const bigAsks = stretch(12, 6_000, 'wide')
  const third = await fold(bigAsks, context(), smallWindow)
  check(`a small window: fold 1 of a wide stretch lands under ${smallWindow} tokens with a round kept and nothing beside the summary`, third.truePostFoldTokenCount !== undefined && third.truePostFoldTokenCount < smallWindow && headOf(third) && (third.boundaryMarker.compactMetadata.recentRounds?.kept ?? 0) >= 1, String(third.truePostFoldTokenCount), 'change how compactConversation (src/engine/compaction/foldConversation.ts) fits the fold under the autoFoldThreshold option')
  const wider = stretch(12, 6_000, 'wider')
  const fourth = await fold([...buildPostFoldMessages(third), ...wider], context(), smallWindow)
  const widerHandedOn = [...asksOf(bigAsks), ...asksOf(wider)].map(ask => timesHandedOn(fourth, ask))
  check(`fold 46ao: fold 2 lands under ${smallWindow} with a round kept, and the asks that left the context are not carried again`, fourth.truePostFoldTokenCount !== undefined && fourth.truePostFoldTokenCount < smallWindow && headOf(fourth) && (fourth.boundaryMarker.compactMetadata.recentRounds?.kept ?? 0) >= 1 && widerHandedOn.every(times => times <= 1) && widerHandedOn.filter(times => times === 1).length === asksOf(fourth.messagesToKeep ?? []).length, JSON.stringify({ rounds: fourth.boundaryMarker.compactMetadata.recentRounds, handedOn: widerHandedOn }), handOnWhere)

  const paidBefore = api.messageRequests().length
  const events: Progress[] = []
  const heavy = stretch(12, 20_000, 'heavy')
  bindRequestGauge(heavy, calibrationKeyFor(declaredRouteOf(MODEL) ?? 'unrecognised', MODEL), 1, { digest: 'fixture-heavy', tokens: 12_000 })
  const before = JSON.stringify(heavy)
  const ctxHeavy = context(events)
  ;(ctxHeavy as { readFileState: Map<string, unknown> }).readFileState.set('kept.ts', { content: 'original', timestamp: 1 } as never)
  let refusal = ''
  try { await fold(heavy, ctxHeavy, 10_000) } catch (error) { refusal = error instanceof Error ? error.message : String(error) }
  check('obligations over the ceiling: the fold refuses BEFORE any summary request, with the threshold key so the prune rung opens', refusal.startsWith(ERROR_MESSAGE_POST_FOLD_OVER_THRESHOLD) && refusal.includes('no summary was requested') && api.messageRequests().length === paidBefore, `${refusal.slice(0, 120)} requests=${api.messageRequests().length - paidBefore}`, refuseWhere + ' so it throws before any summary request')
  check('…the original context is byte-identical, the read state kept, and no compaction.after hook fired', JSON.stringify(heavy) === before && (ctxHeavy as { readFileState: Map<string, { content: string }> }).readFileState.get('kept.ts')?.content === 'original' && postCompactHooks(events) === 0, JSON.stringify(events.map(e => e.hookType ?? e.stage ?? e.type)), 'change compactConversation (src/engine/compaction/foldConversation.ts) so a refused fold leaves the context, the read state and the post_compact hook untouched')

  const events2: Progress[] = []
  const giantId = randomUUID()
  const oneGiantRound = [user('fold me'), assistant([{ type: 'text', text: 'ready' }]), ...stretch(1, 100, 'small'), user('giant ask'), assistant([{ type: 'tool_use', id: giantId, name: 'Bash', input: { command: 'giant --dump' } }]), user([{ type: 'tool_result', tool_use_id: giantId, content: 'x'.repeat(200_000) }])]
  const paid2 = api.messageRequests().length
  let tailRefusal = ''
  let giant: Awaited<ReturnType<typeof fold>> | undefined
  try { giant = await fold(oneGiantRound, context(events2), 20_000) } catch (error) { tailRefusal = error instanceof Error ? error.message : String(error) }
  const giantRounds = giant?.boundaryMarker.compactMetadata.recentRounds
  const giantResults = (giant?.messagesToKeep ?? []).flatMap(row => row.type === 'user' && Array.isArray(row.message.content) ? row.message.content.filter(block => block.type === 'tool_result').map(block => String(block.content)) : [])
  check('a stretch whose latest complete round cannot fit whole: the round is kept with its giant result folded into the summary (one summary paid) and the fold lands under the threshold — no refusal, no prune rung', tailRefusal === '' && giant !== undefined && (giantRounds?.kept ?? 0) >= 1 && giantRounds?.folded === 1 && giantResults.filter(text => text.startsWith('[result folded into the summary above')).length === 1 && (giant.truePostFoldTokenCount ?? Infinity) < 20_000 && api.messageRequests().length === paid2 + 1, `${tailRefusal.slice(0, 140)} rounds=${JSON.stringify(giantRounds)} requests=${api.messageRequests().length - paid2}`, 'change compactConversation (src/engine/compaction/foldConversation.ts) so the latest round is kept with its giant tool result folded into the summary, one summary request, and no refusal')
  check('…and compaction.after fired once for the landed fold', postCompactHooks(events2) === 1, JSON.stringify(events2.map(e => e.hookType ?? e.stage ?? e.type)), 'change compactConversation (src/engine/compaction/foldConversation.ts) so the post_compact hook fires once for a landed fold')

  const events3: Progress[] = []
  const landed = await fold(stretch(6, 400, 'hooks'), context(events3), 200_000)
  const order = events3.map(e => e.hookType ?? e.stage ?? e.type)
  check('a landed fold fires compaction.after exactly once, after the restore stage', postCompactHooks(events3) === 1 && order.includes('restoring') && order.indexOf('post_compact') > order.indexOf('restoring') && landed.summaryMessages.length === 1, JSON.stringify(order), 'change compactConversation (src/engine/compaction/foldConversation.ts) so the post_compact hook fires once, after the restoring stage')
} finally {
  await api.close()
  rmSync(home, { recursive: true, force: true })
}
console.log(`${failures ? 'FAIL' : 'PASS'} fold obligations bounded (${checks} checks, ${failures} failures)`)
process.exit(failures ? 1 : 0)
