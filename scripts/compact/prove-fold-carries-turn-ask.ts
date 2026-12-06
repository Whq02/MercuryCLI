#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Message } from '../../src/engine/message-shapes/message.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

for (const ambient of ['MERCURY_COMPACT_KEEP_TAIL', 'MERCURY_CTX_COMPACTION', 'MERCURY_SUBSTRATE', 'MERCURY_BLOCKING_LIMIT_OVERRIDE', 'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_MODEL']) delete process.env[ambient]
const home = mkdtempSync(join(tmpdir(), 'fold-carries-turn-ask-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_TMPDIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY ??= 'proof-key-ci-gate-not-a-real-key'
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { encodeSeedTranscript } = await import('../lib/seedTranscript.ts')
const { readTranscriptChainSince, _resetTranscriptReaderForTesting } = await import('../../src/sessions/transcripts/transcriptReader.ts')
const { foldConversation, buildPostFoldMessages, ERROR_MESSAGE_POST_FOLD_OVER_THRESHOLD } = await import('../../src/engine/compaction/foldConversation.ts')
const { getFoldTailTokenBudget } = await import('../../src/engine/compaction-window/autoFoldWindow.ts')
const { verbatimTailTokens } = await import('../../src/engine/compaction/verbatimTail.ts')
const { foldReceipt, foldReceiptWords } = await import('../../src/engine/compaction/foldReceipt.ts')
const { groupMessagesByApiRound } = await import('../../src/engine/compaction/groupByApiRound.ts')
const { normalizeMessagesForAPI } = await import('../../src/engine/messages/apiView.ts')
const { createAttachmentMessage } = await import('../../src/engine/attachments/turnAttachments.ts')
const { createUserInterruptionMessage, createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { countOperatorTurns } = await import('../../src/engine/message-shapes/operatorTurns.ts')
const { roughTokenCountEstimationForMessages } = await import('../../src/models/facts/tokenEstimation.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { createContentReplacementState } = await import('../../src/engine/tool-dispatch/toolResultStorage.ts')
const chain = await import('../../src/sessions/transcripts/chain.ts')
const { composedRowsOf, screenRowsOf } = await import('./foldScenes.ts')
const { withFixtureRunner } = await import('../lib/builtProduct.ts')
const { transcriptFiles } = await import('../daemon/dupline-world.ts')

const WHERE = 'the message that opened the turn in flight is found by turnAskInFlight and carried by turnAskRows (src/engine/compaction/fold/turnAsk.ts); foldConversation (src/engine/compaction/foldConversation.ts) writes it after the summary, computeVerbatimRecentTail (src/engine/compaction/verbatimTail.ts) counts it against the tail, landFold (src/engine/compaction/fold/foldLanding.ts) keeps it through the landing'
let checks = 0
let failures = 0
const check = (label: string, condition: boolean, detail: string, where = WHERE): void => {
  checks++
  if (!condition) failures++
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${condition ? '' : `: ${detail}; ${where}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)
const j = (value: unknown): string => JSON.stringify(value)
const times = (haystack: string, needle: string): number => haystack.split(needle).length - 1

const MODEL = 'claude-opus-4-8'
let clock = Date.UTC(2026, 11, 6)
const stamp = (): string => new Date(clock++).toISOString()
const typed = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: stamp(), message: { role: 'user', content } }) as Message
const said = (text: string): Message => ({ type: 'assistant', uuid: randomUUID(), timestamp: stamp(), message: { id: randomUUID(), role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } }) as Message
function work(rounds: number, resultChars: number, label: string): Message[] {
  const rows: Message[] = []
  for (let at = 0; at < rounds; at++) {
    const call = randomUUID()
    rows.push({ type: 'assistant', uuid: randomUUID(), timestamp: stamp(), message: { id: randomUUID(), role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: call, name: 'Read', input: { file_path: `/notes/${label}-${at}.txt` } }] } } as Message)
    rows.push({ ...typed([{ type: 'tool_result', tool_use_id: call, content: `${label} note ${at} `.repeat(Math.ceil(resultChars / (label.length + 8))) }]), toolUseResult: { code: 0 } } as Message)
  }
  return rows
}
const settled = (turns: number, label: string): Message[] => Array.from({ length: turns }, (_, at) => [typed(`${label} ask ${at}: tidy module ${at}`), said(`${label} reply ${at}: module ${at} is tidy. ${'its checks pass and the notes are filed. '.repeat(60)}`)]).flat()

const api = await startFixtureApi(Array.from({ length: 24 }, () => ({ kind: 'text' as const, text: 'Where Work Stands: The modules were tidied and the notes read; the work stands at the last note read.' })))
process.env.ANTHROPIC_BASE_URL = api.url
const owner = makeOwnerKey({ workspace: process.cwd(), sessionId: 'fold-carries-turn-ask-proof', lane: 'main' })
const context = () => ({
  owner,
  abortController: new AbortController(),
  messages: [],
  readFileState: createFileStateCacheWithSizeLimit(20),
  contentReplacementState: createContentReplacementState(),
  loadedNestedMemoryPaths: new Set<string>(),
  setAppState: () => {},
  getAppState: () => ({ toolPermissionContext: { ...getEmptyToolPermissionContext(), mode: 'default' as const }, sessionHooks: new Map(), tasks: {}, mcp: { tools: [], clients: [], commands: [], resources: {} }, effortValue: 'high', verbose: false, engineModel: MODEL }),
  options: { tools: [], mcpClients: [], commands: [], agentDefinitions: { activeAgents: [] }, engineModel: MODEL, maxThinkingTokens: 0, thinkingConfig: { type: 'disabled' }, isNonInteractiveSession: true },
}) as never
const fold = (messages: Message[], extra: { threshold?: number; carry?: Message[] } = {}) => {
  const ctx = context()
  return foldConversation(messages, ctx, { systemPrompt: ['fixture'] as never, userContext: {}, systemContext: {}, toolUseContext: ctx, forkContextMessages: [], ...(extra.carry ? { postFoldCarry: extra.carry } : {}) } as never, true, undefined, true, extra.threshold === undefined ? undefined : { autoFoldThreshold: extra.threshold, isRefold: false, turnsSincePreviousFold: -1, querySource: 'sdk' })
}
type Folded = Awaited<ReturnType<typeof fold>>
type Part = { type?: string; text?: string }
type Turn = { role: string; texts: string[] }
const turnsOf = (rows: readonly Message[]): Turn[] => (normalizeMessagesForAPI([...rows] as never, []) as unknown as Array<{ message: { role: string; content: string | Part[] } }>).map(row => ({ role: row.message.role, texts: typeof row.message.content === 'string' ? [row.message.content] : row.message.content.flatMap(part => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : [])) }))
const wireOf = (rows: readonly Message[]): string => j(normalizeMessagesForAPI([...rows] as never, []))
const carriedOf = (result: Folded): Array<{ isMeta?: boolean; isTurnAsk?: boolean; uuid: string; message: { content: Part[] } }> => result.summaryMessages.slice(1) as never
const reminder = (text: string | undefined): boolean => text !== undefined && text.startsWith('<system-reminder>') && text.trimEnd().endsWith('</system-reminder>') && text.includes('opened the turn in flight')

const ASK = `TURN-ASK: move the parser to two files; do not touch the lexer, only the parser, and run all its checks first. ${'Keep every exported name as it is. '.repeat(260)}`
const budget = getFoldTailTokenBudget(MODEL)

try {
  section('C1 a fold in the middle of a turn whose tail does not reach back to the message that opened it')
  const longTurn = [...settled(2, 'older'), typed(ASK), ...work(40, 6_000, 'loop')]
  const first = await fold(longTurn)
  {
    const post = buildPostFoldMessages(first)
    const carried = carriedOf(first)
    const kept = first.messagesToKeep ?? []
    const rounds = first.boundaryMarker.compactMetadata.recentRounds!
    check('the fold writes one row after its summary: a machine note, then the message as it was typed', carried.length === 1 && carried[0]!.isMeta === true && carried[0]!.isTurnAsk === true && carried[0]!.message.content.length === 2 && reminder(carried[0]!.message.content[0]!.text) && carried[0]!.message.content[1]!.text === ASK, j(carried.map(row => row.message.content.map(part => String(part.text).slice(0, 60)))))
    check('it stands between the summary and the kept rounds', post[1]?.uuid === first.summaryMessages[0]!.uuid && post[2]?.uuid === carried[0]?.uuid && post[3]?.uuid === kept[0]?.uuid && kept[0]?.type === 'assistant', j(post.slice(0, 4).map(row => row.type)))
    const turns = turnsOf(post)
    const opening = turns[0]?.texts ?? []
    check('in the request as it is sent the message is a text part of its own, the last of the turn that holds the summary, right after the note that says whose words follow, and the assistant speaks next', turns[0]?.role === 'user' && opening.at(-1) === ASK && reminder(opening.at(-2)) && opening[0]!.includes('The context window turned over') && turns[1]?.role === 'assistant', j(opening.map(text => text.slice(0, 50))))
    check('the request holds it once and holds no other message the operator typed', times(wireOf(post), ASK) === 1 && times(wireOf(post), 'older ask') === 0, `${times(wireOf(post), ASK)} · ${times(wireOf(post), 'older ask')}`)
    const perRound = roughTokenCountEstimationForMessages(groupMessagesByApiRound(longTurn).at(-2)!)
    const askTokens = verbatimTailTokens(carried as never)
    check(`it counts against the tail: ${rounds.kept} rounds fit beside its ${askTokens} tokens, where ${Math.floor(budget / perRound)} would fit alone, and the boundary states both together inside the ${budget}`, askTokens > perRound && rounds.kept === Math.floor((budget - askTokens) / perRound) && rounds.kept < Math.floor(budget / perRound) && rounds.tokens === verbatimTailTokens([...carried, ...kept] as never) && rounds.tokens <= budget && rounds.reason === 'tail-budget' && rounds.turnAsk === true, j({ rounds, perRound, askTokens }))
    check('the fold receipt says so', /^last \d+ rounds and the turn's opening message kept whole \([\d.]+k of 30k tokens\)$/.test(foldReceiptWords(foldReceipt(first.boundaryMarker.compactMetadata))[0] ?? ''), foldReceiptWords(foldReceipt(first.boundaryMarker.compactMetadata))[0] ?? '', 'the words are roundWords in src/engine/compaction/foldReceipt.ts')
    const segment = first.boundaryMarker.compactMetadata.preservedSegment
    check('the kept rounds hang from that row in the record', segment?.anchorUuid === carried[0]?.uuid && segment?.headUuid === kept[0]?.uuid && segment?.tailUuid === kept.at(-1)?.uuid, j(segment))
    check('it is no operator turn of its own: the turn counter counts nothing new, and the turn it opened is counted once, among the folded', countOperatorTurns(post) === 0 && first.boundaryMarker.compactMetadata.work?.recap.turns === 3, `${countOperatorTurns(post)} · ${first.boundaryMarker.compactMetadata.work?.recap.turns}`)
    const laid = (await composedRowsOf(post)).collapsed as Array<{ type: string; text?: string; message?: { content?: unknown } }>
    check('the screen is as it was: the folded prompt is laid once above the kept rows and no row is painted for the carried copy', laid.filter(row => row.type === 'folded_prompt').length === 1 && laid.find(row => row.type === 'folded_prompt')?.text === ASK && !laid.some(row => row.type === 'user' && j(row.message?.content ?? '').includes('TURN-ASK')), j(laid.map(row => row.type)), 'the carried row is a meta row (createUserMessage isMeta in src/engine/compaction/fold/turnAsk.ts); the folded prompt is injectFoldedPrompts in src/screen/cockpit/turnReceipt.ts')
    type Linked = Message & { parentUuid: string | null; isSidechain: boolean }
    const linked: Linked[] = []
    let parent: string | null = null
    for (const row of longTurn) {
      linked.push({ ...row, parentUuid: parent, isSidechain: false })
      parent = row.uuid
    }
    parent = null
    const after = said('the reply after the fold')
    for (const row of [first.boundaryMarker, ...first.summaryMessages, after] as Message[]) {
      linked.push({ ...row, parentUuid: parent, isSidechain: false })
      parent = row.uuid
    }
    const map = new Map(linked.map(each => [each.uuid as never, each as never]))
    chain.applyPreservedSegmentRelinks(map as never)
    const reloaded = (chain.buildConversationChain(map as never, map.get(after.uuid as never) as never) as unknown as Message[]).map(row => row.uuid)
    check('a reload reads the same order: the fold line, the summary, the carried message, the kept rounds, then what came after', j(reloaded) === j([first.boundaryMarker.uuid, first.summaryMessages[0]!.uuid, carried[0]!.uuid, ...kept.map(row => row.uuid), after.uuid]), `${reloaded.length} rows against ${kept.length + 4}`, 'the kept rounds are relinked to the boundary\'s preservedSegment.anchorUuid by applyPreservedSegmentRelinks in src/sessions/transcripts/chain.ts; buildBoundaryAndSummary in src/engine/compaction/foldConversation.ts must name the carried row as that anchor')
  }

  section('C2 the same turn folded again: in the same process, after a resume from the transcript, and with a note in other words')
  {
    const again = await fold([...buildPostFoldMessages(first), ...work(40, 6_000, 'later')])
    const carried = carriedOf(again)
    const post = buildPostFoldMessages(again)
    check('the second fold finds the copy the first one wrote and writes it again as it was: one note, the message, nothing doubled', carried.length === 1 && j(carried[0]!.message.content) === j(carriedOf(first)[0]!.message.content) && times(wireOf(post), ASK) === 1 && times(wireOf(post), 'opened the turn in flight') === 1, j(carried.map(row => row.message.content.map(part => String(part.text).slice(0, 60)))))
    const sessionId = randomUUID()
    const file = join(home, `${sessionId}.jsonl`)
    const entries: Array<Record<string, unknown>> = []
    let parent: string | null = null
    for (const row of longTurn) {
      entries.push({ ...row, parentUuid: parent, cwd: home, sessionId, version: '1.1.4', isSidechain: false })
      parent = row.uuid
    }
    parent = null
    for (const row of [first.boundaryMarker, ...first.summaryMessages] as Message[]) {
      entries.push({ ...row, parentUuid: parent, cwd: home, sessionId, version: '1.1.4', isSidechain: false })
      parent = row.uuid
    }
    writeFileSync(file, encodeSeedTranscript(entries, sessionId, stamp()))
    _resetTranscriptReaderForTesting()
    const read = await readTranscriptChainSince(file, null)
    const loaded = [...read.rows] as unknown as Message[]
    const marked = loaded.filter(row => row.type === 'user' && (row as { isTurnAsk?: boolean }).isTurnAsk === true)
    check('the transcript keeps the mark on the carried row: a reload reads the fold line, the summary, that row and the kept rounds', read.view.refusal === null && marked.length === 1 && marked[0]!.uuid === carriedOf(first)[0]!.uuid && j(loaded.map(row => row.uuid)) === j([first.boundaryMarker, ...first.summaryMessages, ...(first.messagesToKeep ?? [])].map(row => row.uuid)), `${String(read.view.refusal)} · ${marked.length} marked of ${loaded.length} rows`, 'the mark is isTurnAsk on the user row (createUserMessage in src/engine/message-shapes/factories.ts); the transcript keeps a user row\'s other fields as annotations (entryToRecord and recordToEntry in src/sessions/fabric/entryCodec.ts)')
    const resumed = await fold([...loaded, ...work(40, 6_000, 'resumed')])
    check('a session resumed from that transcript in the middle of the turn carries the message at its next fold, once', carriedOf(resumed).length === 1 && j(carriedOf(resumed)[0]!.message.content) === j(carriedOf(first)[0]!.message.content) && times(wireOf(buildPostFoldMessages(resumed)), ASK) === 1, j(resumed.summaryMessages.length))
    const reworded = buildPostFoldMessages(first).map(row => (row.uuid === carriedOf(first)[0]!.uuid && row.type === 'user' ? { ...row, message: { ...row.message, content: [{ type: 'text', text: '<system-reminder>\nWhat the operator asked at the start of this turn:\n</system-reminder>' }, ...(row.message.content as Part[]).slice(1)] } } : row)) as Message[]
    const later = await fold([...reworded, ...work(40, 6_000, 'later')])
    check('the row is known by its mark, not by the words of its note: a carried row whose note reads otherwise is found and carried, with this build\'s note and the message once', carriedOf(later).length === 1 && j(carriedOf(later)[0]!.message.content) === j(carriedOf(first)[0]!.message.content) && times(wireOf(buildPostFoldMessages(later)), ASK) === 1 && !wireOf(buildPostFoldMessages(later)).includes('What the operator asked at the start of this turn'), j(carriedOf(later).map(row => row.message.content.map(part => String(part.text).slice(0, 60)))))
  }

  section('C3 a fold between turns, a newest message nothing has answered, and a turn whose opening message is inside the tail carry nothing extra')
  {
    const between = await fold([...longTurn, said('The parser is in two files and its checks pass.')])
    check('a turn that has ended is not carried, though its opening message is outside the tail: one summary row, and the message is nowhere in the request', between.summaryMessages.length === 1 && between.boundaryMarker.compactMetadata.recentRounds?.turnAsk === undefined && !(between.messagesToKeep ?? []).some(row => row.type === 'user' && row.message.content === ASK) && !wireOf(buildPostFoldMessages(between)).includes('TURN-ASK'), j(between.summaryMessages.length))
    const newest = typed('NEWEST: and now the docs')
    const followed = await fold(longTurn, { carry: [newest] })
    check('when the operator\'s newest message follows the fold, that message has the floor and the older one is not carried', followed.summaryMessages.length === 1 && !wireOf(buildPostFoldMessages(followed)).includes('TURN-ASK'), j(followed.summaryMessages.length))
    const near = [...settled(30, 'done'), typed(ASK), ...work(3, 2_000, 'short')]
    const inside = await fold(near)
    check('a turn in flight whose opening message the tail holds carries nothing extra: the message rides once, in the tail', inside.summaryMessages.length === 1 && (inside.messagesToKeep ?? []).some(row => row.type === 'user' && row.message.content === ASK) && times(wireOf(buildPostFoldMessages(inside)), ASK) === 1, `${inside.summaryMessages.length} · ${times(wireOf(buildPostFoldMessages(inside)), ASK)}`)
  }

  section('C4 a turn the operator did not open and a turn he cut carry nothing; a steer is not carried; the tail switched off still carries the message')
  {
    const monitor = typed('<monitor task="b7k2" name="release watch">\nrelease 1.1.5 published\n</monitor>')
    const event = await fold([...settled(2, 'older'), typed(ASK), said('The parser is in two files.'), monitor, ...work(40, 6_000, 'loop')])
    check('a turn a monitor event opened has no operator message to carry, and the message of the turn before it stays folded', event.summaryMessages.length === 1 && !wireOf(buildPostFoldMessages(event)).includes('TURN-ASK'), j(event.summaryMessages.length), `${WHERE}; what an operator message is, is isOperatorTurn in src/engine/message-shapes/operatorTurns.ts`)
    const notice = { ...createUserMessage({ content: '<task-notification>\n<task-id>a1b2c3</task-id>\n<status>completed</status>\n<summary>Crewmate "builder" completed</summary>\n</task-notification>', isMeta: true }), origin: { kind: 'task-notification' } } as unknown as Message
    const woken = await fold([...settled(2, 'older'), typed(ASK), said('The parser is in two files.'), notice, ...work(40, 6_000, 'loop')])
    check('nor has a turn a task notice opened', woken.summaryMessages.length === 1 && !wireOf(buildPostFoldMessages(woken)).includes('TURN-ASK'), j(woken.summaryMessages.length))
    const nudged = await fold([...settled(2, 'older'), typed(ASK), said('I will move the parser now.'), createUserMessage({ content: 'You said what you would do and called no tool: carry on.', isMeta: true }) as Message, ...work(40, 6_000, 'loop')])
    check('a turn the harness told to carry on after a reply with no tool call is still the operator\'s turn: its message is carried', carriedOf(nudged).length === 1 && carriedOf(nudged)[0]!.message.content[1]!.text === ASK, j(nudged.summaryMessages.length))
    const cut = await fold([...settled(2, 'older'), typed(ASK), ...work(40, 6_000, 'loop'), createUserInterruptionMessage({ toolUse: false }) as Message])
    check('a turn the operator interrupted is over: nothing is carried', cut.summaryMessages.length === 1 && !wireOf(buildPostFoldMessages(cut)).includes('opened the turn in flight'), j(cut.summaryMessages.length))
    const steer = createAttachmentMessage({ type: 'queued_command', prompt: 'STEER: and keep the old file names', commandMode: 'prompt' } as never) as Message
    const steered = await fold([...settled(2, 'older'), typed(ASK), ...work(2, 2_000, 'early'), steer, ...work(40, 6_000, 'loop')])
    check('a steer sent since is not carried: the row holds the opening message alone', carriedOf(steered).length === 1 && carriedOf(steered)[0]!.message.content.length === 2 && !j(steered.summaryMessages.slice(1)).includes('STEER'), j(carriedOf(steered).map(row => row.message.content.length)))
    process.env.MERCURY_COMPACT_KEEP_TAIL = '0'
    const off = await fold(longTurn)
    delete process.env.MERCURY_COMPACT_KEEP_TAIL
    const offTurns = turnsOf(buildPostFoldMessages(off))
    check('with MERCURY_COMPACT_KEEP_TAIL=0 no round is kept and the message is still carried: alone after the summary, once in the request', off.messagesToKeep === undefined && carriedOf(off).length === 1 && offTurns.length === 1 && offTurns[0]!.texts.at(-1) === ASK && reminder(offTurns[0]!.texts.at(-2)) && times(wireOf(buildPostFoldMessages(off)), ASK) === 1 && off.boundaryMarker.compactMetadata.recentRounds?.kept === 0 && off.boundaryMarker.compactMetadata.recentRounds?.turnAsk === true, j({ kept: off.messagesToKeep?.length ?? 0, carried: carriedOf(off).length, turns: offTurns.length, rounds: off.boundaryMarker.compactMetadata.recentRounds }))
    check('and the receipt says both', foldReceiptWords(foldReceipt(off.boundaryMarker.compactMetadata))[0] === `the turn's opening message kept whole, no recent rounds (tail disabled)`, foldReceiptWords(foldReceipt(off.boundaryMarker.compactMetadata))[0] ?? '', 'the words are roundWords in src/engine/compaction/foldReceipt.ts')
  }

  section('C5 a message with a picture, and a message larger than the tail')
  {
    const blocks = [{ type: 'text', text: ASK }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=' } }]
    const pictured = await fold([...settled(2, 'older'), typed(blocks), ...work(40, 6_000, 'loop')])
    check('its blocks are carried as they are, the picture with the words', j(carriedOf(pictured)[0]?.message.content.slice(1)) === j(blocks), j(carriedOf(pictured)[0]?.message.content.map(part => part.type)))
    const large = `${ASK} ${'and this pasted log line rides whole. '.repeat(4_000)}`
    const wide = [...settled(2, 'older'), typed(large), ...work(40, 6_000, 'loop')]
    const threshold = 120_000
    const landed = await fold(wide, { threshold })
    const rounds = landed.boundaryMarker.compactMetadata.recentRounds!
    check(`a message of ≈${verbatimTailTokens(carriedOf(landed) as never)} tokens, over the ${budget} of the tail, is carried whole with the newest round, and the fold still lands under its trigger of ${threshold}`, carriedOf(landed)[0]?.message.content[1]?.text === large && rounds.kept === 1 && rounds.reason === 'over-budget' && rounds.tokens > budget && (landed.truePostFoldTokenCount ?? Infinity) < threshold, j({ rounds, post: landed.truePostFoldTokenCount }))
    let refusal = ''
    try { await fold(wide, { threshold: 30_000 }) } catch (error) { refusal = error instanceof Error ? error.message : String(error) }
    console.log(`  the refusal at a trigger of 30000: ${refusal}`)
    check('where the fold cannot land with it, the fold is refused in the product\'s own words and the message is not cut to make room', refusal.startsWith(ERROR_MESSAGE_POST_FOLD_OVER_THRESHOLD), refusal.slice(0, 200), `${WHERE}; the refusal is ERROR_MESSAGE_POST_FOLD_OVER_THRESHOLD in src/engine/compaction/fold/foldLimits.ts`)
  }

  section('C6 through the built runner: an auto-compaction in the middle of a tool loop, the request after it, the record on disk and the screen\'s rows')
  {
    const runHome = mkdtempSync(join(tmpdir(), 'fold-carries-turn-ask-run-'))
    const sid = randomUUID()
    const RUN_ASK = 'RUN-ASK: read the nine notes and say which seats they name; do not skip any, and read them in order.'
    const FOLD_ASK = 'Write the running record of this conversation'
    mkdirSync(join(runHome, 'notes'), { recursive: true })
    const notes = Array.from({ length: 9 }, (_, n) => {
      const file = join(runHome, 'notes', `note-${n + 1}.txt`)
      writeFileSync(file, Array.from({ length: 160 }, (_, line) => `note ${n + 1} line ${line + 1}: the crew keeps a ledger of what each seat holds.`).join('\n') + '\n')
      return file
    })
    const replies: ScriptedTurn[] = [
      ...notes.slice(0, 7).map((file, at): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', input: { file_path: file }, usage: { input_tokens: 10_000 + 6_000 * (at + 1), output_tokens: 50 } })),
      { kind: 'text', text: '<summary>Where Work Stands: RUN-SUMMARY: the first notes were read; they name the lead and two seats.</summary>', whenBody: FOLD_ASK },
      ...notes.slice(7).map((file): ScriptedTurn => ({ kind: 'tool_use', name: 'Read', input: { file_path: file } })),
      { kind: 'text', text: 'RUN-DONE: the nine notes name the lead and two seats.' },
    ]
    try {
      await withFixtureRunner(replies, async (runner, fixture) => {
        runner.onAsk(() => ({ outcome: 'allow' }))
        await runner.prompt(RUN_ASK)
        const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 180_000)
        const sent = fixture.messageRequests().filter(request => !request.path.includes('count_tokens'))
        const folds = sent.filter(request => request.raw.includes(FOLD_ASK))
        const next = sent[sent.indexOf(folds[0]!) + 1]
        const items = ((next?.body as { messages?: Array<{ role: string; content: string | Part[] }> } | undefined)?.messages ?? []).map(item => ({ role: item.role, texts: typeof item.content === 'string' ? [item.content] : item.content.flatMap(part => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : [])) }))
        check('the turn folds once in the middle of its tool loop and runs to its end', outcome.status === 'completed' && String(outcome.answer ?? '').includes('RUN-DONE') && folds.length === 1 && sent.indexOf(folds[0]!) >= 7, j({ status: outcome.status, folds: folds.length, at: sent.indexOf(folds[0]!), requests: sent.length }), `${WHERE}; the fold in the turn's loop is autoFoldIfNeeded in src/engine/compaction/autoFold.ts`)
        check('the request after the fold holds the message once: the last text part of its first user turn, after the note, with the assistant\'s kept call next', next !== undefined && times(next.raw, 'RUN-ASK') === 1 && items[0]?.role === 'user' && items[0].texts.at(-1) === RUN_ASK && reminder(items[0].texts.at(-2)) && items[0].texts.some(text => text.includes('RUN-SUMMARY')) && items[1]?.role === 'assistant', j(items.slice(0, 2).map(item => [item.role, item.texts.map(text => text.slice(0, 40))])))
        const file = transcriptFiles(join(runHome, 'projects')).find(path => path.endsWith(`${sid}.jsonl`))
        const { loaded, shown } = file === undefined ? { loaded: [], shown: [] } : await screenRowsOf(file, sid)
        const kinds = (loaded as unknown as Array<Message & { isTurnAsk?: boolean; isCompactSummary?: boolean }>).map(row => (row.type === 'system' ? 'line' : row.type === 'user' && row.isCompactSummary === true ? 'summary' : row.type === 'user' && row.isTurnAsk === true ? 'carried' : row.type))
        check('the record on disk reads back as the fold line, the summary, the carried message and then the kept rounds', kinds[0] === 'line' && kinds[1] === 'summary' && kinds[2] === 'carried' && kinds[3] === 'assistant' && kinds.filter(kind => kind === 'carried').length === 1, j(kinds.slice(0, 6)), 'the kept rounds hang from preservedSegment.anchorUuid, read by src/sessions/transcripts/rowGraph.ts; the carried row is written as the anchor by buildBoundaryAndSummary in src/engine/compaction/foldConversation.ts')
        check('the screen\'s row list holds the same rows in the same order', loaded.length > 3 && j((shown as Message[]).map(row => row.uuid)) === j((loaded as unknown as Message[]).map(row => row.uuid)), `${shown.length} shown against ${loaded.length} loaded`, 'the screen\'s rows are the daemon connector\'s records (src/engine/connector/daemon/transcript.ts)')
      }, { model: 'claude-opus-4-6', argv: ['--session-id', sid], env: { MERCURY_CONFIG_DIR: runHome, MERCURY_SESSION_KIND: 'oculus', MERCURY_CONCOURSE_WORKER: '1', MERCURY_EAGER_FLUSH: '1', MERCURY_AUTOCOMPACT_PCT_OVERRIDE: '30' } })
    } finally {
      rmSync(runHome, { recursive: true, force: true })
    }
  }
} finally {
  await api.close()
  rmSync(home, { recursive: true, force: true })
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} fold carries the turn's ask (${checks} checks, ${failures} failures)`)
process.exit(failures ? 1 : 0)
