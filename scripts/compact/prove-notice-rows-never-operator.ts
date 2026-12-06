#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'notice-rows-operator-'))
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY ??= 'proof-key-ci-gate-not-a-real-key'

let failures = 0
let count = 0
const NOTICE_ROWS_FAILURE_HINT = ' | change isCommandEcho, isOperatorTurn and countOperatorTurns in src/engine/message-shapes/operatorTurns.ts, or operatorTextOf in src/engine/compaction-window/operatorMessages.ts, so a task-notification row or a monitor event is never read as an operator message'
function check(label: string, cond: boolean, detail = ''): void {
  count++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 400)}` : ''}${cond ? '' : NOTICE_ROWS_FAILURE_HINT}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const { createUserMessage, createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { isOperatorTurn, countOperatorTurns } = await import('../../src/engine/message-shapes/operatorTurns.ts')
const { operatorTextOf } = await import('../../src/engine/compaction-window/operatorMessages.ts')
const { buildAwaySummary } = await import('../../src/screen/cockpit/awaySummary.ts')
type AnyMsg = import('../../src/engine/message-shapes/message.ts').Message

const NOTICE = `<task-notification>\n<task-id>a1b2c3</task-id>\n<status>completed</status>\n<summary>Crewmate "builder" completed</summary>\n</task-notification>`
const HIS = 'carry on with the lane; fold the reviewed waves and ask me before any push'

section('§1 a notice row is never an operator turn, whichever way it was written (the field row M39-07)')
{
  const olderBuild = createUserMessage({ content: NOTICE }) as unknown as AnyMsg
  const currentBuild = createUserMessage({ content: `<system-reminder>\n${NOTICE}\n</system-reminder>`, origin: { kind: 'task-notification' } as never, isMeta: true }) as unknown as AnyMsg
  const originOnly = createUserMessage({ content: NOTICE, origin: { kind: 'task-notification' } as never }) as unknown as AnyMsg
  const his = createUserMessage({ content: HIS }) as unknown as AnyMsg
  check('an origin-less notice row (the shape an older build wrote into the transcript) is not an operator turn', !isOperatorTurn(olderBuild) && operatorTextOf(olderBuild) === null)
  check('a notice carrying its origin is not an operator turn even when it is not meta', !isOperatorTurn(originOnly) && operatorTextOf(originOnly) === null)
  check("the current build's wrapped notice is not an operator turn", !isOperatorTurn(currentBuild) && operatorTextOf(currentBuild) === null)
  check("the operator's own words are", isOperatorTurn(his) && operatorTextOf(his) === HIS)
  check('the turn counter counts his words only', countOperatorTurns([olderBuild, his, originOnly, currentBuild]) === 1)
}

const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { monitorNoticeBlock } = await import('../../src/tools/monitor/watchReceipts.ts')
const { buildFoldLedger } = await import('../../src/engine/compaction/foldLedger.ts')
const { foldConversation, foldedWorkOf } = await import('../../src/engine/compaction/foldConversation.ts')
const { NEWEST_MESSAGE_HAS_THE_FLOOR } = await import('../../src/engine/compaction/summariserPrompt.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { composedRowsOf } = await import('./foldScenes.ts')

const EVENT = monitorNoticeBlock('b6e253rlo', "the release lead's lines on the shared file", '05:21 UTC RELEASE: 1.1.4 is published.')
const ON_DISK = '<monitor task="baj71x1bi" name="the CI runner: reds, holds and the end of each stream">\n06:03:09 notpty: RED ui-pure-1 prove-drive-witness-census.ts rc=1\n</monitor>'
const eventRow = (): AnyMsg => createUserMessage({ content: EVENT }) as unknown as AnyMsg
const blockRow = (): AnyMsg => createUserMessage({ content: [{ type: 'text', text: ON_DISK }, { type: 'text', text: EVENT }] as never }) as unknown as AnyMsg
const typed = (text: string): AnyMsg => createUserMessage({ content: text }) as unknown as AnyMsg
const said = (text: string): AnyMsg => createAssistantMessage({ content: text }) as unknown as AnyMsg

section('§2 a monitor event that opens a turn is never an operator turn: the row this build writes and the row on disk, as one string and as text blocks')
{
  const rows = [eventRow(), createUserMessage({ content: ON_DISK }) as unknown as AnyMsg, blockRow()]
  check('the rig holds the shape the runner writes for a turn a notice opens (src/daemon/runner/runnerTurn.ts): a user row with no origin and no meta mark', rows.every(row => row.type === 'user' && (row as { origin?: unknown }).origin === undefined && (row as { isMeta?: boolean }).isMeta !== true))
  check('none of the three is an operator turn and none yields operator text', rows.every(row => !isOperatorTurn(row) && operatorTextOf(row) === null), JSON.stringify(rows.map(row => [isOperatorTurn(row), operatorTextOf(row) !== null])))
  check("the operator's words that quote a monitor line further in are still his", isOperatorTurn(typed(`look at this: ${ON_DISK}`)) && operatorTextOf(typed(`look at this: ${ON_DISK}`)) !== null)
}

section('§3 what counts turns counts his alone: the turn counter the frame paints, the line a resumed session opens with, the ledger of a fold, and the words a fold says about the newest message')
{
  const conversation = [typed(HIS), said('on it'), eventRow(), said('noted the release'), blockRow(), said('noted the red'), typed('and the docs?'), said('done')]
  check('a conversation of two typed turns and two monitor-opened turns counts two turns', countOperatorTurns(conversation) === 2, String(countOperatorTurns(conversation)))
  const resumed = buildAwaySummary(conversation, Date.now())
  check('the line a resumed session opens with counts the same two turns', resumed !== null && resumed.startsWith('Resumed — 2 turns'), String(resumed))
  const owner = makeOwnerKey({ workspace: process.cwd(), sessionId: 'notice-rows-proof', lane: 'main' })
  const ledger = buildFoldLedger(conversation, owner, 1)
  check("the fold ledger's operator count is his two messages, and its bytes are theirs", ledger.operator.length === 2 && ledger.totals.operator.messages === 2 && ledger.totals.operator.bytes === Buffer.byteLength(HIS) + Buffer.byteLength('and the docs?'), JSON.stringify(ledger.totals.operator))
  const api = await startFixtureApi(Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'Where Work Stands: The lane was carried on and the release noted; the docs are done.' })))
  process.env.ANTHROPIC_BASE_URL = api.url
  const context = () => ({
    owner,
    abortController: new AbortController(),
    readFileState: createFileStateCacheWithSizeLimit(20),
    loadedNestedMemoryPaths: new Set<string>(),
    getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, mcp: { tools: [], clients: [], commands: [], resources: {} } }),
    options: { tools: [], mcpClients: [], commands: [], agentDefinitions: { activeAgents: [] }, engineModel: 'claude-opus-4-8', thinkingConfig: { type: 'disabled' }, isNonInteractiveSession: true },
  }) as never
  const summaryAfter = async (follows: AnyMsg): Promise<string> => {
    const ctx = context()
    const result = await foldConversation([...conversation], ctx, { systemPrompt: ['fixture'] as never, userContext: {}, systemContext: {}, toolUseContext: ctx, forkContextMessages: [], postFoldCarry: [follows] }, true, undefined, true)
    return String(result.summaryMessages[0]?.message.content ?? '')
  }
  try {
    const [afterEvent, afterWords] = [await summaryAfter(eventRow()), await summaryAfter(typed('what is left?'))]
    check('a fold a monitor event follows does not give it the floor: the summary says to carry the work on', !afterEvent.includes(NEWEST_MESSAGE_HAS_THE_FLOOR) && afterEvent.includes('Pick the work up exactly where it stopped'), afterEvent.slice(-400))
    check("a fold his own message follows gives that message the floor", afterWords.includes(NEWEST_MESSAGE_HAS_THE_FLOOR), afterWords.slice(-400))
  } finally {
    await api.close()
  }
}

section('§4 a folded turn a monitor event opened lays no prompt row above its kept rows')
{
  const [first, reply, opener, work, more] = [typed(HIS), said('on it'), eventRow(), said('noted the release'), said('and filed it')]
  const summaryRow = createUserMessage({ content: 'the summary', isCompactSummary: true }) as unknown as AnyMsg
  const promptsOf = (messages: AnyMsg[], keep: AnyMsg[]): unknown[] => foldedWorkOf(messages, keep, summaryRow.uuid).receipts.flatMap(receipt => ((receipt as { prompt?: unknown }).prompt === undefined ? [] : [(receipt as { prompt?: unknown }).prompt]))
  check('the fold stamps no prompt for the half-kept turn the event opened', promptsOf([first, reply, opener, work, more], [more]).length === 0, JSON.stringify(promptsOf([first, reply, opener, work, more], [more])))
  const typedOpener = typed('and the docs?')
  check('and still stamps his own prompt for a half-kept turn he opened', JSON.stringify(promptsOf([first, reply, typedOpener, work, more], [more])) === JSON.stringify([{ timestamp: typedOpener.timestamp, text: 'and the docs?' }]), JSON.stringify(promptsOf([first, reply, typedOpener, work, more], [more])))
  const { createFoldBoundaryMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
  const line = createFoldBoundaryMessage('auto', 50_000)
  line.compactMetadata.work = foldedWorkOf([first, reply, opener, work, more], [more], summaryRow.uuid)
  const laid = ((await composedRowsOf([line as unknown as AnyMsg, summaryRow, more])).collapsed as Array<{ type: string }>).map(row => row.type)
  check('the screen composes no folded-prompt row for it', !laid.includes('folded_prompt') && laid.includes('assistant'), JSON.stringify(laid))
}

console.log(`\n${count} checks, ${failures} failures`)
if (failures > 0) {
  console.log('NOTICE ROWS NEVER OPERATOR RED')
  process.exit(1)
}
console.log('NOTICE ROWS NEVER OPERATOR GREEN')
