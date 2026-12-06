;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Message } from '../../src/engine/message-shapes/message.ts'

const home = mkdtempSync(join(tmpdir(), 'fold-receipt-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_TMPDIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY ??= 'proof-key-ci-gate-not-a-real-key'
process.env.MERCURY_COMPACT_KEEP_TAIL = '1'
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { foldConversation } = await import('../../src/engine/compaction/foldConversation.ts')
const receipts = await import('../../src/engine/compaction/foldReceipt.ts').catch(() => null)
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
const { acceptUserRequest, noteRunEvent } = await import('../../src/engine/run/runCoordinator.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { overflowRecoveryNotice, overflowRefusalText } = await import('../../src/engine/compaction/overflowRecovery.ts')
const { formatTokens } = await import('../../src/platform/text/format.ts')
const { getFoldTailTokenBudget } = await import('../../src/engine/compaction-window/autoFoldWindow.ts')
const { pendingRows } = await import('../../src/sessions/mneme/mnemeBuffer.ts')
const { mnemeLibraryDir } = await import('../../src/sessions/mneme/mnemeGates.ts')

let checks = 0
let failures = 0
const check = (label: string, condition: boolean, detail = ''): void => {
  checks++
  if (!condition) failures++
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${condition || !detail ? '' : `: ${detail}`}`)
}

const hintReceiptRead = 'change foldReceipt or foldReceiptWords in src/engine/compaction/foldReceipt.ts'
const hintBoundary = 'the committed boundary metadata comes from compactConversation in src/engine/compaction/foldConversation.ts; the receipt reading it is foldReceipt in src/engine/compaction/foldReceipt.ts'
const hintOverflow = 'change overflowRecoveryNotice or overflowRefusalText in src/engine/compaction/overflowRecovery.ts'

let clock = Date.UTC(2026, 9, 16)
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date(clock++).toISOString(), message: { role: 'user', content } }) as Message
const assistant = (content: unknown): Message => ({ type: 'assistant', uuid: randomUUID(), timestamp: new Date(clock++).toISOString(), message: { id: randomUUID(), role: 'assistant', stop_reason: 'tool_use', content } }) as Message
function rounds(count: number): Message[] {
  const rows: Message[] = []
  for (let index = 0; index < count; index++) {
    const id = randomUUID()
    rows.push(assistant([{ type: 'tool_use', id, name: 'Read', input: { file_path: `/repo/source${index}.ts` } }]))
    rows.push(user([{ type: 'tool_result', tool_use_id: id, content: `line ${index} `.repeat(4_000) }]))
  }
  return rows
}
const NEXT_STEP = 'Now reading source9.ts:'
const api = await startFixtureApi([{ kind: 'text' as const, text: 'Where Work Stands: The compaction road was rebuilt on the measurement; the receipt is the committed transition.' }, ...Array.from({ length: 6 }, () => ({ kind: 'text' as const, text: NEXT_STEP }))])
process.env.ANTHROPIC_BASE_URL = api.url
const owner = makeOwnerKey({ workspace: process.cwd(), sessionId: 'fold-receipt-proof', lane: 'main' })
const context = (overrides: Record<string, unknown> = {}) => ({
  owner,
  abortController: new AbortController(),
  readFileState: createFileStateCacheWithSizeLimit(20),
  loadedNestedMemoryPaths: new Set<string>(),
  getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, mcp: { tools: [], clients: [], commands: [], resources: {} } }),
  options: { tools: [], mcpClients: [], commands: [], agentDefinitions: { activeAgents: [] }, engineModel: 'claude-opus-4-8', thinkingConfig: { type: 'disabled' }, isNonInteractiveSession: true },
  ...overrides,
}) as never
const fold = (messages: Message[], ctx = context()) =>
  foldConversation(messages, ctx, { systemPrompt: ['fixture'], userContext: {}, systemContext: {}, toolUseContext: ctx, forkContextMessages: [] }, true, undefined, true)

try {
  assert.ok(receipts, 'the fold receipt module exists')
  const { foldReceipt, foldReceiptWords } = receipts
  acceptUserRequest(owner, { objective: 'Paint the exact fold receipt from the committed transition.', rootMessageId: null })
  noteRunEvent(owner, { type: 'substantive', at: Date.now(), reason: 'implementation began' })
  noteRunEvent(owner, { type: 'task-transition', at: Date.now(), taskId: 'row-7', title: 'Row seven: the visible receipt', state: 'in-progress' })

  const result = await fold([user('Rebuild the compaction road on the measurement.'), user('Keep the receipt exact.'), ...rounds(14)])
  const meta = result.boundaryMarker.compactMetadata
  const receipt = foldReceipt(meta)
  check('the boundary records the post-fold estimate the result reports', meta.postTokens === result.truePostFoldTokenCount && typeof meta.postTokens === 'number', `${String(meta.postTokens)}; ${hintBoundary}`)
  check('the receipt reads the trigger and the before/after counts from the committed boundary', receipt.trigger === 'auto' && receipt.before === meta.preTokens && receipt.after?.tokens === meta.postTokens && receipt.after.source === 'estimate', hintBoundary)
  const budget = getFoldTailTokenBudget('claude-opus-4-8')
  check('the receipt\'s kept rounds equal the committed tail, cut by the token budget', receipt.rounds !== null && meta.recentRounds !== undefined && receipt.rounds.kept === meta.recentRounds.kept && receipt.rounds.budget === budget && meta.recentRounds.budget === budget && receipt.rounds.tokens === meta.recentRounds.tokens && receipt.rounds.reason === 'tail-budget' && receipt.rounds.kept >= 1 && receipt.rounds.kept < 12 && receipt.rounds.tokens <= budget, `${JSON.stringify(receipt.rounds)}; ${hintBoundary}`)
  check('the kept tail the result carries is exactly those rounds', (result.messagesToKeep?.length ?? 0) === receipt.rounds!.kept * 2, hintBoundary)
  check('the receipt\'s memory move equals the committed envelope', meta.memory?.state === 'committed' && receipt.memory?.state === 'committed' && receipt.memory.id === meta.memory.pointer.id && pendingRows(mnemeLibraryDir()).some(row => `pending:${row.ts}` === receipt.memory?.id), `${JSON.stringify(receipt.memory)}; ${hintBoundary}`)
  check('a fold prunes nothing and the receipt says so', receipt.prunedBodies === 0, hintReceiptRead)
  const words = foldReceiptWords(receipt)
  check('the words name the kept rounds and the opening message of the turn in flight with their share of the tail, the memory move, nothing pruned and the before → after estimate, in that order, and nothing else',
    words.length === 4 && words[0] === `last ${receipt.rounds!.kept} rounds and the turn's opening message kept whole (${formatTokens(receipt.rounds!.tokens)} of ${formatTokens(budget)} tokens)` && words[1] === `1 fact moved to memory [${receipt.memory!.id}]` && words[2] === 'nothing pruned' && words[3] === `${formatTokens(meta.preTokens)} → ${formatTokens(meta.postTokens!)} tokens (estimate)`, `${JSON.stringify(words)}; ${hintReceiptRead}`)
  const hintSkipped = 'where a fold lands with its prose skipped, compactConversation in src/engine/compaction/foldConversation.ts must record proseSkipped on the boundary, and foldReceiptWords in src/engine/compaction/foldReceipt.ts must say "no summary taken" in one segment after the kept rounds; a fold whose summary was taken says nothing of it'
  const taken = foldReceiptWords(foldReceipt({ ...meta, proseSkipped: true } as typeof meta))
  check('a boundary that records its prose as skipped says so in one segment after the kept rounds, and nothing else moves', JSON.stringify(taken) === JSON.stringify([words[0], 'no summary taken', ...words.slice(1)]) && (meta as { proseSkipped?: true }).proseSkipped === undefined, `${JSON.stringify(taken)}; ${hintSkipped}`)
  const landed = foldReceiptWords(foldReceipt(meta, { input: 57_900 }))
  check('once the first post-fold response lands, the after count reads the provider\'s input, not the estimate', landed[3] === `${formatTokens(meta.preTokens)} → ${formatTokens(57_900)} tokens (provider)`, `${landed[3]}; ${hintReceiptRead}`)

  const narrowed = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { budget: 30_000, kept: 4, tokens: 12_000, reason: 'request-budget' } }))
  check('a tail the request narrowed names the count and the reason', narrowed[0] === 'last 4 rounds kept whole (the request budget)', `${narrowed[0]}; ${hintReceiptRead}`)
  const fewer = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { budget: 30_000, kept: 8, tokens: 9_000, reason: 'available-rounds' } }))
  check('every round beyond the head inside the tail reads as all there were', fewer[0] === 'last 8 rounds kept whole (all there were)', `${fewer[0]}; ${hintReceiptRead}`)
  const over = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { budget: 30_000, kept: 1, tokens: 41_200, reason: 'over-budget' } }))
  check('a newest round larger than the tail is kept and the words say by how much', over[0] === 'last 1 round kept whole (41.2k tokens, over the 30k tail)', `${over[0]}; ${hintReceiptRead}`)
  const none = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { budget: 30_000, kept: 0, tokens: 0, reason: 'no-complete-tail' } }))
  const asked = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { budget: 30_000, kept: 0, tokens: 2_400, reason: 'no-complete-tail', turnAsk: true } }))
  check('a carried opening message beside no kept round says both', asked[0] === `the turn's opening message kept whole, no recent rounds (no complete round)`, `${asked[0]}; ${hintReceiptRead}`)
  check('no kept rounds says so with the reason', none[0] === 'no recent rounds kept whole (no complete round)', `${none[0]}; ${hintReceiptRead}`)
  const off = foldReceiptWords(foldReceipt({ ...meta, memory: { ...meta.memory!, state: 'failed', reason: 'memory is off — nothing was stored' } as never }))
  check('memory off reads as nothing moved with the reason, never a claimed move', off[1] === 'nothing moved to memory (memory is off — nothing was stored)', `${off[1]}; ${hintReceiptRead}`)
  const counted = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { requested: 10, kept: 10, tokens: 200_000, reason: 'requested-rounds-fit' } }))
  const countedShort = foldReceiptWords(foldReceipt({ ...meta, recentRounds: { requested: 10, kept: 4, tokens: 1, reason: 'request-budget' } }))
  check('a boundary record written when the tail was a count of rounds still reads as it was written', counted[0] === 'last 10 rounds kept whole' && countedShort[0] === 'last 4 of 10 rounds kept whole (the request budget)' && counted.length === 4, `${JSON.stringify([counted, countedShort])}; ${hintReceiptRead}`)
  const old = foldReceiptWords(foldReceipt({ trigger: 'auto', preTokens: 180_000 }))
  check('an older record without the typed fields speaks only its folded weight and claims nothing about pruning or memory', old.length === 1 && old[0] === `folded ${formatTokens(180_000)} tokens of history`, `${JSON.stringify(old)}; ${hintReceiptRead}`)
  check('an older record with no count speaks nothing', foldReceiptWords(foldReceipt({ trigger: 'manual', preTokens: 0 })).length === 0, hintReceiptRead)

  const requestsBefore = api.messageRequests().length
  const skipped = await fold([user('Read the sources one by one.'), ...rounds(14)])
  const skippedMeta = skipped.boundaryMarker.compactMetadata as typeof meta & { proseSkipped?: true }
  const skippedWords = foldReceiptWords(foldReceipt(skippedMeta))
  check('a fold whose summariser gives its next step every time lands with no summary, and its boundary and its line say so', api.messageRequests().length - requestsBefore >= 3 && (skipped.notes ?? []).some(note => note.includes(NEXT_STEP)) && skippedMeta.proseSkipped === true && skippedWords[0]!.startsWith('last ') && skippedWords[1] === 'no summary taken' && skippedWords.filter(word => word === 'no summary taken').length === 1, `${JSON.stringify({ requests: api.messageRequests().length - requestsBefore, notes: skipped.notes ?? null, recorded: skippedMeta.proseSkipped ?? null, words: skippedWords })}; ${hintSkipped}`)

  const prune = overflowRecoveryNotice({ source: 'estimate', family: 'unknown', shape: 'estimate', actualTokens: 1_047_974, limitTokens: 1_025_576 } as never, 'prune', { cleared: 154, tokensSaved: 740_942 })
  check('the session-2 emergency prune receipt says 154 bodies, names Mercury\'s gross estimate and asserts no summary or memory move', prune === 'context overflowed (estimated 1,047,974 tokens > 1,025,576) — pruned 154 superseded tool-result bodies (about 740,942 tokens by Mercury\'s estimate, net of placeholders; no summary written, nothing moved to memory) and retrying', `${prune}; ${hintOverflow}`)
  const failed = overflowRefusalText({ source: 'estimate', family: 'unknown', shape: 'estimate', actualTokens: 10, limitTokens: 5 } as never, 'fold-failed', { nonInteractive: true, detail: 'the summary call stalled' })
  check('a failed fold says the conversation is kept whole and nothing moved', failed.includes('the fold failed (the summary call stalled). The conversation is kept whole; nothing moved.'), `${failed}; ${hintOverflow}`)
  const notLanded = overflowRefusalText({ source: 'estimate', family: 'unknown', shape: 'estimate', actualTokens: 10, limitTokens: 5 } as never, 'fold-did-not-land', { nonInteractive: false })
  check('a fold that did not land says the conversation is kept whole', notLanded.includes('kept whole and nothing moved'), `${notLanded}; ${hintOverflow}`)
} finally {
  await api.close()
  rmSync(home, { recursive: true, force: true })
}
console.log(`${failures ? 'FAIL' : 'PASS'} fold receipt (${checks} checks, ${failures} failures)`)
process.exit(failures ? 1 : 0)
