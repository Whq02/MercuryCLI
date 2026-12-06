#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Message } from '../../src/engine/message-shapes/message.ts'

for (const ambient of ['MERCURY_COMPACT_KEEP_TAIL', 'MERCURY_CTX_COMPACTION', 'MERCURY_SUBSTRATE', 'MERCURY_BLOCKING_LIMIT_OVERRIDE', 'MERCURY_AUTOCOMPACT_PCT_OVERRIDE', 'MERCURY_MODEL', 'MERCURY_TRANSCRIPT_READER']) delete process.env[ambient]
const home = realpathSync(mkdtempSync(join(tmpdir(), 'fold-hands-on-')))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_TMPDIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_API_KEY ??= 'proof-key-ci-gate-not-a-real-key'
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const state = await import('../../src/boot/process-state/processState.ts')
const { startFixtureApi } = await import('../lib/fixtureApi.ts')
const { encodeSeedTranscript } = await import('../lib/seedTranscript.ts')
const { frameOf } = await import('./foldScenes.ts')
const { foldConversation, partialFoldConversation, buildPostFoldMessages, projectManualFold } = await import('../../src/engine/compaction/foldConversation.ts')
const { normalizeMessagesForAPI } = await import('../../src/engine/messages/apiView.ts')
const { normalizeAttachmentForAPI } = await import('../../src/engine/messages/attachmentText.ts')
const { roughTokenCountEstimationForMessages } = await import('../../src/models/facts/tokenEstimation.ts')
const { countOperatorTurns } = await import('../../src/engine/message-shapes/operatorTurns.ts')
const { loadConversationForResume } = await import('../../src/sessions/resume/conversationRecovery.ts')
const { readTranscriptChainSince, _resetTranscriptReaderForTesting } = await import('../../src/sessions/transcripts/transcriptReader.ts')
const { createAttachmentMessage } = await import('../../src/engine/attachment-shapes/attachmentMessage.ts')
const chain = await import('../../src/sessions/transcripts/chain.ts')
const { createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createFoldBoundaryMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')

const HANDS_ON = 'what a fold hands on is buildPostFoldMessages in src/engine/compaction/fold/foldResult.ts: the boundary, the summary, the kept rounds, then the restored attachments and hook rows; the request built from it is normalizeMessagesForAPI in src/engine/messages/apiView.ts'
const OLDER_ROW = 'a row of an attachment kind this build does not know must load, send nothing (normalizeAttachmentForAPI in src/engine/messages/attachmentText.ts) and paint nothing (AttachmentMessage in src/screen/messages/AttachmentMessage.tsx)'
let checks = 0
let failures = 0
const check = (label: string, condition: boolean, detail: string, where: string): void => {
  checks++
  if (!condition) failures++
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${condition ? '' : `: ${detail}; ${where}`}`)
}
const section = (title: string): void => console.log(`\n${title}`)
const j = (value: unknown): string => JSON.stringify(value) ?? ''

const MODEL = 'claude-opus-4-8'
let clock = Date.UTC(2026, 11, 6)
const stamp = (): string => new Date(clock++).toISOString()
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: stamp(), message: { role: 'user', content } }) as Message
const assistant = (content: unknown, stop = 'tool_use'): Message => ({ type: 'assistant', uuid: randomUUID(), timestamp: stamp(), message: { id: randomUUID(), role: 'assistant', stop_reason: stop, content } }) as Message
const askOf = (label: string, index: number, chars = 0): string => `${label} ask ${String(index).padStart(2, '0')}: read the next note and keep it short${chars > 0 ? ` ${'and mind every word of this long ask '.repeat(Math.ceil(chars / 37))}` : ''}`
function stretch(rounds: number, label: string, askChars = 0, resultChars = 24_000): Message[] {
  const rows: Message[] = []
  for (let index = 0; index < rounds; index++) {
    rows.push(user(askOf(label, index, askChars)))
    const id = randomUUID()
    rows.push(assistant([{ type: 'tool_use', id, name: 'Read', input: { file_path: `/notes/${label}-${index}.txt` } }]))
    rows.push({ ...user([{ type: 'tool_result', tool_use_id: id, content: `${label} note ${String(index).padStart(2, '0')} `.repeat(Math.ceil(resultChars / (label.length + 9))) }]), toolUseResult: { code: 0 } } as Message)
    rows.push(assistant([{ type: 'text', text: `${label} reply ${String(index).padStart(2, '0')}: read.` }], 'end_turn'))
  }
  return rows
}
const asksOf = (rows: readonly Message[]): string[] => rows.flatMap(row => row.type === 'user' && typeof row.message.content === 'string' && / ask \d\d: /.test(row.message.content) ? [row.message.content] : [])
const api = await startFixtureApi(Array.from({ length: 16 }, () => ({ kind: 'text' as const, text: 'Where Work Stands: The notes were read one by one; the open asks are listed and the work stands at the last note read.' })))
process.env.ANTHROPIC_BASE_URL = api.url
const owner = makeOwnerKey({ workspace: process.cwd(), sessionId: 'fold-hands-on-proof', lane: 'main' })
const context = () => ({
  owner,
  abortController: new AbortController(),
  readFileState: createFileStateCacheWithSizeLimit(20),
  loadedNestedMemoryPaths: new Set<string>(),
  setAppState: () => {},
  getAppState: () => ({ toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, mcp: { tools: [], clients: [], commands: [], resources: {} } }),
  options: { tools: [], mcpClients: [], commands: [], agentDefinitions: { activeAgents: [] }, engineModel: MODEL, thinkingConfig: { type: 'disabled' }, isNonInteractiveSession: true },
}) as never
const cacheOf = (ctx: unknown, messages: Message[]) => ({ systemPrompt: ['fixture'] as never, userContext: {}, systemContext: {}, toolUseContext: ctx as never, forkContextMessages: messages })
const fold = (messages: Message[]) => {
  const ctx = context()
  return foldConversation(messages, ctx, cacheOf(ctx, []), true, undefined, true)
}
type Folded = Awaited<ReturnType<typeof fold>>
const wireOf = (rows: readonly Message[]): string => j(normalizeMessagesForAPI([...rows] as never, []))
const times = (haystack: string, needle: string): number => haystack.split(j(needle).slice(1, -1)).length - 1
function handsOn(label: string, result: Folded, source: Message[], where = HANDS_ON): void {
  const post = buildPostFoldMessages(result)
  const kept = result.messagesToKeep ?? []
  const wire = wireOf(post)
  const asks = asksOf(source)
  const keptAsks = new Set(asksOf(kept))
  check(`${label}: the boundary and the summary head what is handed on, with no row between them`, post[0] === result.boundaryMarker && post[1] === result.summaryMessages[0] && Object.keys(result).every(key => key !== 'operatorMessages'), j(post.slice(0, 4).map(row => row.type)), where)
  check(`${label}: no row is a list of the operator's messages: every attachment handed on is a kind this build knows and sends, or is kept for the transcript alone`, post.every(row => row.type !== 'attachment' || !/operator/.test(row.attachment.type)), j(post.flatMap(row => (row.type === 'attachment' ? [row.attachment.type] : []))), where)
  check(`${label}: in the request an ask rides once when its round is kept (${keptAsks.size} of ${asks.length}) and not at all when it was folded`, asks.length > keptAsks.size && asks.every(ask => times(wire, ask) === (keptAsks.has(ask) ? 1 : 0)), j(asks.map(ask => times(wire, ask))), where)
  check(`${label}: the request's first user text is the summary, and the words "verbatim and newest first" and "operator-message" are nowhere in it`, !wire.includes('verbatim and newest first') && !wire.includes('<operator-message') && /The context window turned over/.test(wire.slice(0, 400)), wire.slice(0, 160), where)
}

try {
  section('H1 a full fold, and a second fold over what it handed on')
  const one = stretch(12, 'one')
  const first = await fold([...one])
  handsOn('fold 1', first, one)
  const two = stretch(12, 'two')
  const second = await fold([...buildPostFoldMessages(first), ...two])
  handsOn('fold 2', second, [...one, ...two])
  const foldedByFirst = asksOf(one).filter(ask => !asksOf(first.messagesToKeep ?? []).includes(ask))
  check(`fold 2: the ${foldedByFirst.length} asks fold 1 summarised do not come back`, foldedByFirst.length > 0 && foldedByFirst.every(ask => times(wireOf(buildPostFoldMessages(second)), ask) === 0), j(foldedByFirst.map(ask => times(wireOf(buildPostFoldMessages(second)), ask))), HANDS_ON)

  section('H2 a partial fold, both directions')
  for (const direction of ['from', 'up_to'] as const) {
    const input = stretch(8, direction === 'from' ? 'late' : 'early')
    const ctx = context()
    const partial = await partialFoldConversation([...input], 16, ctx, cacheOf(ctx, input), undefined, direction)
    handsOn(`partial ${direction}`, partial, input, `${HANDS_ON}; the partial fold is partialFoldConversation in src/engine/compaction/fold/partialFold.ts`)
  }

  section('H3 the manual projection counts no block: asks that will be folded do not weigh on what it says the fold lands at')
  {
    const project = async (messages: Message[]) => {
      const ctx = context()
      return projectManualFold(messages, ctx, cacheOf(ctx, messages) as never, undefined)
    }
    const plain = [...stretch(4, 'head'), ...stretch(8, 'tail')]
    const wordy = [...stretch(4, 'head', 16_000), ...stretch(8, 'tail')]
    const [a, b] = [await project(plain), await project(wordy)]
    const askWeight = roughTokenCountEstimationForMessages(wordy.slice(0, 16)) - roughTokenCountEstimationForMessages(plain.slice(0, 16))
    check(`four asks ${askWeight} tokens heavier, all in the part to be folded: the context before grows by them and the projected landing does not`, a !== null && b !== null && a.kept === b.kept && b.before - a.before > askWeight * 0.9 && Math.abs(b.after - a.after) < askWeight / 20, j({ plain: a, wordy: b, askWeight }), 'projectManualFold in src/engine/compaction/fold/projection.ts must measure the boundary, the summary and the kept rounds, and nothing of the folded asks')
    const landed = await fold(wordy)
    check('the fold of that conversation lands where the projection said, give or take the summary\'s own length', b !== null && Math.abs((landed.truePostFoldTokenCount ?? Infinity) - b.after) < 2_000, j({ projected: b?.after, landed: landed.truePostFoldTokenCount }), 'projectManualFold (src/engine/compaction/fold/projection.ts) and foldConversation (src/engine/compaction/foldConversation.ts) must count the same rows')
  }

  section('H4 a transcript an older build wrote, holding its list of operator messages between the fold line and the summary')
  {
    const OLD_KIND = 'compact_operator_messages'
    const OLD_WORDS = 'OLDER-BUILD-LIST: an ask carried word for word by 1.1.3'
    const sessionId = randomUUID()
    const cwd = join(home, 'work')
    mkdirSync(cwd, { recursive: true })
    const line = createFoldBoundaryMessage('auto', 180_000)
    const olderRow = createAttachmentMessage({ type: OLD_KIND, messages: [{ ordinal: 2, text: OLD_WORDS }, { ordinal: 1, text: `${OLD_WORDS} (the first)` }], omitted: 0 } as never)
    const summary = createUserMessage({ content: 'The context window turned over; this session carries on from an earlier stretch of the same conversation. The summary below holds the earlier portion.\n\nSummary:\nthe notes were read.', isCompactSummary: true, isVisibleInTranscriptOnly: true })
    const later = stretch(6, 'later', 0, 400)
    const written: Message[] = [line, olderRow as Message, summary, ...later]
    let parentUuid: string | null = null
    const entries = written.map(row => {
      const entry = { ...row, timestamp: row.timestamp ?? stamp(), parentUuid, cwd, sessionId, version: '1.1.3', isSidechain: false }
      parentUuid = row.uuid
      return entry
    })
    const file = join(home, `${sessionId}.jsonl`)
    writeFileSync(file, encodeSeedTranscript(entries as never, sessionId, stamp()))
    _resetTranscriptReaderForTesting()
    const read = await readTranscriptChainSince(file, null)
    const loaded = [...read.rows] as unknown as Message[]
    check('the file loads without a refusal and holds every row it was written with, the older row among them', read.view.refusal === null && loaded.length === written.length && loaded.some(row => row.type === 'attachment' && (row.attachment as { type: string }).type === OLD_KIND), `${String(read.view.refusal)} ${loaded.length} of ${written.length}`, OLDER_ROW)
    process.chdir(cwd)
    state.setOriginalCwd(cwd)
    state.setCwdState(cwd)
    state.setProjectRoot(cwd)
    _resetTranscriptReaderForTesting()
    const resumed = await loadConversationForResume(sessionId, file)
    const rows = (resumed?.messages ?? []) as Message[]
    process.chdir(home)
    check('a resume by path opens the session with the later rounds in order', resumed?.sessionId === sessionId && j(asksOf(rows)) === j(asksOf(later)), `${rows.length} rows of ${String(resumed?.sessionId)}`, 'loadConversationForResume in src/sessions/resume/conversationRecovery.ts')
    const olderLoaded = loaded.find(row => row.type === 'attachment' && (row.attachment as { type: string }).type === OLD_KIND)
    check('the older row sends nothing: no request built from the loaded or the resumed rows holds a word of it', olderLoaded !== undefined && olderLoaded.type === 'attachment' && normalizeAttachmentForAPI(olderLoaded.attachment).length === 0 && !wireOf(loaded).includes('OLDER-BUILD-LIST') && !wireOf(rows).includes('OLDER-BUILD-LIST') && wireOf(loaded).includes('later ask 05'), `${times(wireOf(loaded), 'OLDER-BUILD-LIST')} in the loaded request, ${times(wireOf(rows), 'OLDER-BUILD-LIST')} in the resumed one`, OLDER_ROW)
    check('it weighs nothing in the count of the context and is no operator turn', roughTokenCountEstimationForMessages(loaded) === roughTokenCountEstimationForMessages(loaded.filter(row => row !== olderLoaded)) && countOperatorTurns(loaded) === countOperatorTurns(later), `${roughTokenCountEstimationForMessages(loaded)} against ${roughTokenCountEstimationForMessages(loaded.filter(row => row !== olderLoaded))}`, OLDER_ROW)
    const [withRow, without] = [await frameOf(loaded, 100), await frameOf(loaded.filter(row => row !== olderLoaded), 100)]
    check('the screen paints the same frame with the row as without it: the fold line, the summary card and the later rounds, and no word of the list', withRow === without && withRow.includes('Context compacted automatically') && withRow.includes('later reply 05') && !withRow.includes('OLDER-BUILD-LIST'), withRow.slice(0, 300), OLDER_ROW)
    check('the row is not written again: a kind that sends nothing is no transcript row for this build', olderLoaded !== undefined && chain.isTranscribable(olderLoaded) === false && chain.isTranscribable(summary) === true, String(olderLoaded !== undefined && chain.isTranscribable(olderLoaded)), 'isTranscribable in src/sessions/transcripts/chain.ts')
    {
      type Linked = Message & { parentUuid: string | null; isSidechain: boolean }
      const link = (message: Message, parent: string | null): Linked => ({ ...message, parentUuid: parent, isSidechain: false })
      const [u1, a1, u2, a2, u3, a3] = [user('before the fold, one'), assistant([{ type: 'text', text: 'answered one' }], 'end_turn'), user('before the fold, two'), assistant([{ type: 'text', text: 'answered two' }], 'end_turn'), user('after the fold'), assistant([{ type: 'text', text: 'answered after the fold' }], 'end_turn')]
      const foldLine = createFoldBoundaryMessage('auto', 5_000)
      const row = createAttachmentMessage({ type: OLD_KIND, messages: [{ ordinal: 1, text: 'before the fold, one' }], omitted: 0 } as never) as Message
      const card = createUserMessage({ content: 'Summary:\nthe folded stretch', isCompactSummary: true, isVisibleInTranscriptOnly: true })
      foldLine.compactMetadata.preservedSegment = { headUuid: u2.uuid, anchorUuid: card.uuid, tailUuid: a2.uuid }
      const named = new Map<string, string>([[foldLine.uuid, 'fold line'], [row.uuid, 'older row'], [card.uuid, 'summary'], [u1.uuid, 'u1'], [a1.uuid, 'a1'], [u2.uuid, 'u2'], [a2.uuid, 'a2'], [u3.uuid, 'u3'], [a3.uuid, 'a3']])
      const rebuilt = (linked: Linked[]): string[] => {
        const map = new Map(linked.map(each => [each.uuid as never, each as never]))
        chain.applyPreservedSegmentRelinks(map as never)
        return (chain.buildConversationChain(map as never, map.get(a3.uuid as never) as never) as unknown as Message[]).map(each => named.get(each.uuid) ?? each.type)
      }
      const older = rebuilt([link(u1, null), link(a1, u1.uuid), link(u2, a1.uuid), link(a2, u2.uuid), link(foldLine, null), link(row, foldLine.uuid), link(card, row.uuid), link(u3, card.uuid), link(a3, u3.uuid)])
      const now = rebuilt([link(u1, null), link(a1, u1.uuid), link(u2, a1.uuid), link(a2, u2.uuid), link(foldLine, null), link(card, foldLine.uuid), link(u3, card.uuid), link(a3, u3.uuid)])
      check('the chain of a reloaded fold is the fold line, the summary, the kept rounds and the later turn, the folded head pruned: as this build writes it, and with the older row between the line and the summary', j(now) === j(['fold line', 'summary', 'u2', 'a2', 'u3', 'a3']) && j(older) === j(['fold line', 'older row', 'summary', 'u2', 'a2', 'u3', 'a3']), j({ now, older }), 'applyPreservedSegmentRelinks and buildConversationChain in src/sessions/transcripts/chain.ts')
    }
    const next = await fold([...loaded, ...stretch(12, 'next')])
    const post = buildPostFoldMessages(next)
    check('the session runs on: its next fold lands, hands on no row of that kind and no word of the list', (next.truePostFoldTokenCount ?? 0) > 0 && !post.some(row => row.type === 'attachment' && (row.attachment as { type: string }).type === OLD_KIND) && !wireOf(post).includes('OLDER-BUILD-LIST'), j(post.flatMap(row => (row.type === 'attachment' ? [(row.attachment as { type: string }).type] : []))), HANDS_ON)
  }
} finally {
  await api.close()
  process.chdir(tmpdir())
  rmSync(home, { recursive: true, force: true })
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} fold hands on no block (${checks} checks, ${failures} failures)`)
process.exit(failures ? 1 : 0)
