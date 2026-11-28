#!/usr/bin/env bun
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import type { FoldMetadata, Message, RenderableMessage } from '../../src/engine/message-shapes/message.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'kept-prompt-')))
Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
Object.assign(process.env, { MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
delete process.env.NODE_ENV
delete process.env.MERCURY_TRANSCRIPT_READER
delete process.env.MERCURY_TURN_RECEIPT

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { FIRE_REPLY, FIRE_WORDS, LONG_TURN_PROMPT, LONG_TURN_REPLY, TWO_FOLDS, answer, ask, composedRowsOf, driveFoldScene, frameOf, longTurn, scheduledFire, screenRowsOf } = await import('./foldScenes.ts')
const { loadConversationForResume } = await import('../../src/sessions/resume/conversationRecovery.ts')
const { _resetTranscriptReaderForTesting } = await import('../../src/sessions/transcripts/transcriptReader.ts')
const { requestConversationPlan } = await import('../../src/engine/messages/apiPlan.ts')
const { countOperatorTurns } = await import('../../src/engine/message-shapes/operatorTurns.ts')
const { foldedWorkOf } = await import('../../src/engine/compaction/foldConversation.ts')
const { createAssistantMessage, createUserInterruptionMessage, createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createFoldBoundaryMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
const { deriveTranscriptRows, foldWorkerRecord, mergeFoldedMessages } = await import('../../src/screen/concourse/workerTranscriptFold.ts')
const { openWorkerTranscript } = await import('../../src/screen/concourse-model/workerTranscript.ts')
const { isNavigableMessage } = await import('../../src/screen/messages/messageActions.tsx')
const { formatClock } = await import('../../src/engine/message-shapes/replyAddress.ts')

const HINT = "the fold stamps the operator prompt a half-kept turn was opened by on that turn's receipt (foldedTurnReceipts in src/screen/cockpit/turnReceipt.ts, reached through foldedWorkOf in src/engine/compaction/fold/foldResult.ts), and the transcript's composition lays it back above the turn's first kept row as a row of its own kind (injectFoldedPrompts, called beside injectTurnReceipts in src/screen/messages-list/transcript.ts)"
const counts = { checks: 0, failures: 0 }
function check(label: string, ok: boolean, detail = ''): void {
  counts.checks++
  if (!ok) counts.failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail}; `}${HINT}`}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}
const j = (value: unknown): string => JSON.stringify(value)

type Receipt = NonNullable<FoldMetadata['work']>['receipts'][number] & { prompt?: { timestamp: string; text: string } }
type Composed = RenderableMessage | { type: 'folded_prompt'; uuid: string; timestamp: string; text: string }
type Reading = { file: string; loaded: Message[]; shown: Message[]; composed: Composed[]; frame: string; plan: string; prompts: Receipt[] }
const MIRROR_CAP = 500

function textOf(row: Composed | Message): string {
  if (row.type === 'folded_prompt') return row.text
  if (row.type !== 'user' && row.type !== 'assistant') return ''
  const content = row.message.content
  return typeof content === 'string' ? content : content.map(block => (block.type === 'text' ? block.text : block.type)).join('')
}
const shape = (rows: ReadonlyArray<Composed | Message>): string => j(rows.map(row => `${row.type}${textOf(row) === '' ? '' : `:${textOf(row).slice(0, 24)}`}`))
const squashed = (frame: string): string[] => frame.split('\n').filter(line => line.trim() !== '')
const once = (frame: string, words: string): boolean => frame.split(words).length === 2
const sorted = (rows: readonly Message[]): string => j(rows.map(row => row.uuid).sort())
const others = (rows: readonly Composed[]): string => j(rows.filter(row => row.type !== 'folded_prompt').map(row => (row.type === 'turn_receipt' ? row : [row.type, row.uuid])))

function mirrorListOf(file: string, cap: number): Message[] {
  let list: Message[] = []
  let seq = 0
  openWorkerTranscript(file, (records, rewound) => {
    function* folded(): Generator<Message> {
      for (const record of records) {
        const message = foldWorkerRecord(record, `attach-e${seq++}`)
        if (message !== null) yield message
      }
    }
    list = mergeFoldedMessages(rewound ? [] : list, folded(), cap)
  }, cap)
  return list
}
const mirrorOf = (file: string, cap: number): Composed[] => deriveTranscriptRows(mirrorListOf(file, cap), []).collapsed as Composed[]

function kept(file: string, label: string): string {
  const dir = join(home, 'marks', label)
  mkdirSync(dir, { recursive: true })
  const parts = join(dirname(file), basename(file, '.jsonl'))
  if (existsSync(parts)) cpSync(parts, join(dir, basename(file, '.jsonl')), { recursive: true })
  cpSync(file, join(dir, basename(file)))
  return join(dir, basename(file))
}

function asWrittenBefore(file: string, label: string): string {
  const twin = kept(file, `${label} as 1.1.1 wrote it`)
  writeFileSync(twin, readFileSync(twin, 'utf8').split('\n').map(line => {
    if (!line.includes('"prompt"')) return line
    const record = JSON.parse(line) as { payload?: { fields?: { compactMetadata?: FoldMetadata } } }
    for (const receipt of (record.payload?.fields?.compactMetadata?.work?.receipts ?? []) as Receipt[]) delete receipt.prompt
    return JSON.stringify(record)
  }).join('\n'))
  return twin
}

async function read(file: string, sid: string): Promise<Reading> {
  const { loaded, shown } = await screenRowsOf(file, sid)
  const composed = (await composedRowsOf(shown)).collapsed as Composed[]
  _resetTranscriptReaderForTesting()
  const resumed = await loadConversationForResume(sid, file)
  const boundary = loaded.find(row => row.type === 'system' && row.subtype === 'compact_boundary')
  const receipts = (boundary?.type === 'system' && boundary.subtype === 'compact_boundary' ? boundary.compactMetadata.work?.receipts ?? [] : []) as Receipt[]
  return { file, loaded, shown, composed, frame: await frameOf(shown, 100), plan: j(requestConversationPlan(resumed?.messages ?? [], [], 'anthropic').messages.map(row => [row.type, row.message.content])), prompts: receipts.filter(receipt => receipt.prompt !== undefined) }
}

type Mark = { now: Reading; before: Reading }
async function scene<M extends string>(label: string, drive: Parameters<typeof driveFoldScene<M>>[1]): Promise<Map<M, Mark>> {
  const files = new Map<M, { file: string; sid: string }>()
  await driveFoldScene(home, drive, async (mark, file, sid) => {
    files.set(mark, { file: kept(file, `${label} ${mark}`), sid })
  })
  const marks = new Map<M, Mark>()
  for (const [mark, { file, sid }] of files) marks.set(mark, { now: await read(file, sid), before: await read(asWrittenBefore(file, `${label} ${mark}`), sid) })
  return marks
}

function paintedOnce(label: string, mark: Mark, prompt: string, firstKept: string, receiptWords?: string): void {
  const { now, before } = mark
  const row = now.composed.filter(each => each.type === 'folded_prompt')
  const at = now.composed.findIndex(each => each.type === 'folded_prompt')
  const frame = now.frame
  check(`${label}: the fold's receipt for the turn carries its prompt, the words and the time`, now.prompts.length === 1 && now.prompts[0]!.prompt!.text === prompt && Number.isFinite(Date.parse(now.prompts[0]!.prompt!.timestamp)), `${now.prompts.length} receipts carry a prompt: ${j(now.prompts.map(receipt => receipt.prompt))}`)
  check(`${label}: the composition holds one row for it, of its own kind, directly above the turn's first kept row`, row.length === 1 && textOf(row[0]!) === prompt && at > 0 && textOf(now.composed[at + 1]!).length > 0 && !now.composed.slice(0, at).some(each => each.type === 'assistant'), shape(now.composed.slice(0, 6)))
  check(`${label}: the frame paints the prompt once, under the summary card and above the answer it got`, once(frame, `❯ ${prompt}`) && frame.includes(`❯ ${prompt}`) && frame.includes('messages summarized') && frame.indexOf(`❯ ${prompt}`) > frame.indexOf('messages summarized') && frame.indexOf(`❯ ${prompt}`) < frame.indexOf(firstKept), `❯ ${prompt} at ${frame.indexOf(`❯ ${prompt}`)}, the summary card at ${frame.indexOf('messages summarized')}, ${firstKept} at ${frame.indexOf(firstKept)}`)
  const clock = formatClock(now.prompts[0]?.prompt?.timestamp)
  check(`${label}: the prompt's line carries the clock of the moment it was sent, as a prompt's row does`, clock !== null && (frame.split('\n').find(line => line.includes(`❯ ${prompt}`)) ?? '').includes(`${clock} `), `the clock ${String(clock)}; the line ${j(frame.split('\n').find(line => line.includes(`❯ ${prompt}`)) ?? null)}`)
  check(`${label}: nothing else on the screen moves: every other row, every receipt whole and every other painted line are what a fold line without the prompt gives`, others(now.composed) === others(before.composed) && j(squashed(frame).filter(line => !line.includes(`❯ ${prompt}`))) === j(squashed(before.frame)), `${now.composed.length} rows against ${before.composed.length}`)
  const whole = mirrorListOf(now.file, MIRROR_CAP)
  const mirrored = mirrorOf(now.file, MIRROR_CAP)
  check(`${label}: the Session Manager's mirror reads the whole file, so it holds the turn's own prompt and lays no second one`, mirrored.filter(each => textOf(each) === prompt).length === 1 && !mirrored.some(each => each.type === 'folded_prompt') && whole.some(each => each.type === 'system' && each.subtype === 'compact_boundary'), shape(mirrored.filter(each => textOf(each) === prompt || each.type === 'folded_prompt')))
  const cut = mirrorOf(now.file, whole.length - whole.findIndex(each => textOf(each) === prompt) - 1)
  check(`${label}: the mirror's list cut by its cap inside that turn lays none either: there the kept rows stand before the fold line, in the middle of the turn`, !cut.some(each => each.type === 'folded_prompt' || textOf(each) === prompt) && cut.some(each => each.type === 'system' && each.subtype === 'compact_boundary'), shape(cut.slice(0, 8)))
  check(`${label}: the row is the painter's alone: the screen's row list holds the loaded rows and no other, its count of operator turns and the request a resume builds are what they were, and the cursor that edits and rewinds cannot land on it`, sorted(now.shown) === sorted(now.loaded) && countOperatorTurns(now.shown) === countOperatorTurns(before.shown) && !now.shown.some(each => textOf(each) === prompt) && now.plan === before.plan && now.plan.length > 2 && row.every(each => !isNavigableMessage(each as RenderableMessage)), `${countOperatorTurns(now.shown)} operator turns against ${countOperatorTurns(before.shown)}; the plans ${now.plan === before.plan ? 'agree' : 'differ'}`)
  check(`${label}: a fold line without the prompt (as 1.1.0 and 1.1.1 write it) paints as it did: no prompt row`, !before.composed.some(each => each.type === 'folded_prompt') && !before.frame.includes(`❯ ${prompt}`) && before.frame.includes(firstKept), shape(before.composed.slice(0, 6)))
  if (receiptWords !== undefined) check(`${label}: the turn's receipt reads the same with the prompt above it`, once(frame, receiptWords) && once(before.frame, receiptWords), `${frame.split(receiptWords).length - 1} in the frame, ${before.frame.split(receiptWords).length - 1} without the prompt`)
}

try {
  section('two folds over plain turns: each fold takes the prompt of the first answer it keeps')
  const plain = await scene('plain', TWO_FOLDS)
  const first = plain.get('after the first fold')!
  const second = plain.get('after the second fold')!
  check('control: after the first fold the kept part begins with a reply, and no loaded row is its prompt', first.now.loaded[3]?.type === 'assistant' && textOf(first.now.loaded[3]!).startsWith(answer(2)) && !first.now.loaded.some(row => textOf(row) === ask(2)), shape(first.now.loaded.slice(0, 5)))
  paintedOnce('after the first fold', first, ask(2), answer(2))
  paintedOnce('after the second fold', second, ask(4), answer(4))
  check("after the second fold the first fold's prompt is painted no more", !second.now.frame.includes(ask(2)) && !second.now.frame.includes(answer(2)), `ask 02 at ${second.now.frame.indexOf(ask(2))}`)
  console.log(`FRAME after the first fold\n${first.now.frame}`)

  section('one long turn across two folds: the second fold carries the prompt the first one took')
  const long = await scene('long', longTurn(home))
  paintedOnce('a turn of thirteen reads, after the first fold', long.get('after the first fold')!, LONG_TURN_PROMPT, LONG_TURN_REPLY, '13 reads')
  paintedOnce('the same turn, after the second fold', long.get('after the second fold')!, LONG_TURN_PROMPT, LONG_TURN_REPLY, '13 reads')
  console.log(`FRAME of the long turn after the second fold\n${long.get('after the second fold')!.now.frame}`)

  section('a turn no operator opened: the screen is as it was, and never another turn\'s prompt')
  const fired = (await scene('fired', scheduledFire(home))).get('after the fold')!
  check('control: the kept part begins inside the turn a scheduled fire opened', fired.now.loaded[3]?.type === 'assistant' && fired.now.frame.includes(FIRE_REPLY) && !fired.now.loaded.some(row => textOf(row) === FIRE_WORDS || textOf(row) === ask(1)), shape(fired.now.loaded.slice(0, 6)))
  check('no receipt carries a prompt and no prompt row is composed', fired.now.prompts.length === 0 && !fired.now.composed.some(each => each.type === 'folded_prompt'), j(fired.now.prompts.map(receipt => receipt.prompt)))
  check("the frame holds neither the fire's words nor the earlier operator prompt, and is the frame of a fold line without the field", !fired.now.frame.includes(FIRE_WORDS) && !fired.now.frame.includes(ask(1)) && fired.now.frame === fired.before.frame, `the fire's words at ${fired.now.frame.indexOf(FIRE_WORDS)}, ask 01 at ${fired.now.frame.indexOf(ask(1))}`)

  section('at the function: what the fold stamps for the shapes a scene cannot reach')
  const stamped = <T extends Message>(row: T, tick: number): T => ({ ...row, timestamp: new Date(Date.UTC(2026, 0, 1, 10, 0, tick)).toISOString() })
  const reply = (text: string, tick: number) => stamped(createAssistantMessage({ content: text }), tick)
  const prompt = (text: string, tick: number) => stamped(createUserMessage({ content: text }), tick)
  const summaryRow = createUserMessage({ content: 'the summary', isCompactSummary: true })
  const promptsOf = (messages: Message[], keep: Message[]): Array<Receipt['prompt']> => (foldedWorkOf(messages, keep, summaryRow.uuid).receipts as Receipt[]).flatMap(receipt => (receipt.prompt === undefined ? [] : [receipt.prompt]))
  {
    const [p1, a1, p2, a2] = [prompt('FIRST-PROMPT', 1), reply('FIRST-REPLY', 2), prompt('SECOND-PROMPT', 3), reply('SECOND-REPLY', 4)]
    check('a kept part that begins at a prompt carries none', promptsOf([p1, a1, p2, a2], [p2, a2]).length === 0, j(promptsOf([p1, a1, p2, a2], [p2, a2])))
    check('a kept part that begins at the reply carries that reply\'s prompt and no other', j(promptsOf([p1, a1, p2, a2], [a2])) === j([{ timestamp: p2.timestamp, text: 'SECOND-PROMPT' }]), j(promptsOf([p1, a1, p2, a2], [a2])))
    const cut = stamped(createUserInterruptionMessage({ toolUse: false }), 5)
    const woken = reply('WORK-AFTER-THE-CUT', 6)
    check('a turn the interruption line opened carries none: the line is not a prompt', promptsOf([p1, a1, cut, woken], [woken]).length === 0, j(promptsOf([p1, a1, cut, woken], [woken])))
    const echo = prompt('<command-message>review</command-message><command-name>/review</command-name>', 5)
    check('a turn a command opened carries none', promptsOf([p1, a1, echo, woken], [woken]).length === 0, j(promptsOf([p1, a1, echo, woken], [woken])))
    const zero = { scratchpadEdits: 0, fileEdits: 0, adds: 0, dels: 0, reads: 0, searches: 0, fetches: 0, commands: 0, browser: 0, agents: 0, delegatedTokens: 0, delegatedCostUSD: 0, delegatedUnpriced: 0, tools: {} }
    const earlier = (carried: Receipt['prompt']): Message[] => {
      const line = stamped(createFoldBoundaryMessage('manual', 50_000), 2)
      line.compactMetadata.work = { receipts: [{ beforeUuid: a1.uuid, anchorUuid: p1.uuid, counts: zero, ...(carried === undefined ? {} : { prompt: carried }) } as Receipt], recap: { turns: 0, toolCounts: [], files: [], toolFailures: 0, failedToolUseIds: [] } }
      return [line, stamped(createUserMessage({ content: 'the earlier stretch', isCompactSummary: true }), 2), a1, p2, a2]
    }
    check('a turn that began before an earlier fold keeps the prompt that fold stamped', j(promptsOf(earlier({ timestamp: p1.timestamp, text: 'FIRST-PROMPT' }), [a1, p2, a2])) === j([{ timestamp: p1.timestamp, text: 'FIRST-PROMPT' }]), j(promptsOf(earlier({ timestamp: p1.timestamp, text: 'FIRST-PROMPT' }), [a1, p2, a2])))
    check('and carries none where that fold stamped none (a fold 1.1.1 made): nothing is invented', promptsOf(earlier(undefined), [a1, p2, a2]).length === 0, j(promptsOf(earlier(undefined), [a1, p2, a2])))
    const line = stamped(createFoldBoundaryMessage('manual', 50_000), 5)
    line.compactMetadata.work = { receipts: [{ beforeUuid: a2.uuid, anchorUuid: p2.uuid, counts: zero, prompt: { timestamp: p2.timestamp, text: 'SECOND-PROMPT' } } as Receipt], recap: { turns: 0, toolCounts: [], files: [], toolFailures: 0, failedToolUseIds: [] } }
    const laid = async (rows: Message[]): Promise<string[]> => ((await composedRowsOf(rows)).collapsed as Composed[]).filter(row => row.type !== 'turn_receipt').map(row => `${row.type}:${textOf(row)}`)
    check('control: a list that begins at the fold line gets the row directly above the first kept row', j((await laid([line, summaryRow, a2])).slice(-2)) === j(['folded_prompt:SECOND-PROMPT', 'assistant:SECOND-REPLY']), j(await laid([line, summaryRow, a2])))
    check('a list that also holds the rows from before the fold line gets none: the prompt is there in its own row', !(await laid([p1, a1, p2, line, summaryRow, a2])).some(row => row.startsWith('folded_prompt')), j(await laid([p1, a1, p2, line, summaryRow, a2])))
    check('a list that holds the kept row before the fold line gets none: that row is not the head of what the fold kept there', !(await laid([a2, line, summaryRow])).some(row => row.startsWith('folded_prompt')), j(await laid([a2, line, summaryRow])))
  }
} finally {
  removeScratch(home)
}

console.log(counts.failures === 0 ? `\nA KEPT ANSWER KEEPS ITS PROMPT: ${counts.checks} checks hold` : `\n${counts.failures} of ${counts.checks} CHECKS FAILED`)
process.exit(counts.failures === 0 ? 0 : 1)
