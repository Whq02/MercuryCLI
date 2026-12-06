#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import type { Message } from '../../src/engine/message-shapes/message.ts'
import type { SerializedMessage } from '../../src/sessions/transcripts/transcriptEntries.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'kept-commands-')))
Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
Object.assign(process.env, { MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
delete process.env.NODE_ENV
delete process.env.MERCURY_TRANSCRIPT_READER
delete process.env.MERCURY_TURN_RECEIPT

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const state = await import('../../src/boot/process-state/processState.ts')
const { KEPT_COMMAND, TWO_FOLDS, answer, ask, driveFoldScene, frameOf, screenRowsOf } = await import('./foldScenes.ts')
const { placeLocalCommandRows } = await import('../../src/engine/connector/localCommandRows.ts')
const { loadConversationForResume } = await import('../../src/sessions/resume/conversationRecovery.ts')
const { _resetTranscriptReaderForTesting } = await import('../../src/sessions/transcripts/transcriptReader.ts')
const { createAssistantMessage, createUserMessage, formatCommandInputTags } = await import('../../src/engine/message-shapes/factories.ts')
const { createCommandInputMessage, createFoldBoundaryMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
const { createAttachmentMessage } = await import('../../src/engine/attachment-shapes/attachmentMessage.ts')

const HINT = "placeLocalCommandRows in src/engine/connector/localCommandRows.ts (called from paint in src/engine/connector/daemon/transcript.ts) lifts a command's rows only among the rows behind the newest fold's own head rows: its floor must stand past the fold line and the summary, and past an attachment row an older build wrote between them"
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
const ids = (rows: readonly Message[]): string[] => rows.map(row => row.uuid)

function textOf(row: Message): string {
  if (row.type === 'system' && row.subtype === 'local_command') return row.content
  if (row.type !== 'user' && row.type !== 'assistant') return ''
  const content = row.message.content
  return typeof content === 'string' ? content : content.map(block => (block.type === 'text' ? block.text : '')).join('')
}
function nameOf(row: Message): string {
  const text = textOf(row)
  if (row.type === 'system' && row.subtype === 'compact_boundary') return 'fold line'
  if (row.type === 'user' && row.isCompactSummary === true) return 'summary'
  if (row.type === 'attachment') return row.attachment.type
  if (text.startsWith('<local-command-caveat>')) return 'caveat'
  const command = /<command-name>([^<]+)<\/command-name>/.exec(text)
  if (command !== null) return `echo ${command[1]}`
  if (text.startsWith('<local-command-stdout>')) return 'answer'
  return text === '' ? row.type : text.slice(0, 10)
}
const shape = (rows: readonly Message[]): string => j(rows.map(nameOf))
const at = (rows: readonly Message[], name: string, nth = 0): number => rows.map((row, index) => (nameOf(row) === name ? index : -1)).filter(index => index >= 0)[nth] ?? -1

type Reading = { loaded: SerializedMessage[]; shown: Message[]; file: string; sid: string }
const readings = new Map<string, Reading>()
const frames = new Map<string, string>()

try {
  section('one session through the built runner: thirteen prompts, a command with its answer on each side of the first fold, /compact twice')
  await driveFoldScene(home, TWO_FOLDS, async (mark, file, sid) => {
    readings.set(mark, { ...(await screenRowsOf(file, sid)), file, sid })
    if (mark !== 'before the second fold') frames.set(mark, await frameOf(readings.get(mark)!.shown, 100))
  })
  const first = readings.get('after the first fold')!
  const before = readings.get('before the second fold')!
  const second = readings.get('after the second fold')!

  section('the file and the loader hold every kept command where it was written')
  check('after the first fold the kept command stands behind the answer it was typed under', at(first.loaded, 'echo /advise') > at(first.loaded, answer(3)) && at(first.loaded, 'echo /advise') < at(first.loaded, ask(4)), shape(first.loaded))
  check("after the second fold the first fold's own rows stand behind the answer they were typed under", at(second.loaded, 'echo /compact') > at(second.loaded, answer(6)) && at(second.loaded, 'echo /compact') < at(second.loaded, ask(7)), shape(second.loaded))
  check('after the second fold the later kept command stands behind the answer it was typed under', at(second.loaded, 'echo /advise') > at(second.loaded, answer(8)) && at(second.loaded, 'echo /advise') < at(second.loaded, ask(9)), shape(second.loaded))

  section("the screen's row list (the daemon connector's records) after each fold")
  check('after the first fold the screen holds the loaded rows, row for row', j(ids(first.shown)) === j(ids(first.loaded)), shape(first.shown))
  check('after the second fold the screen holds the loaded rows, row for row', j(ids(second.shown)) === j(ids(second.loaded)), shape(second.shown))
  const keptIds = new Set(ids(before.shown).filter(id => ids(second.shown).includes(id)))
  check('every row the second fold keeps stands in the order it stood on the screen before that fold', keptIds.size >= 20 && j(ids(second.shown).filter(id => keptIds.has(id))) === j(ids(before.shown).filter(id => keptIds.has(id))), `${keptIds.size} kept rows, ${shape(second.shown)}`)
  check('the fold line and the summary head the screen, in that order, with no row between them', j(second.shown.slice(0, 2).map(nameOf)) === j(['fold line', 'summary']), shape(second.shown.slice(0, 6)))

  section('the mounted frame after each fold, at 100 columns')
  const firstFrame = frames.get('after the first fold')!
  const frame = frames.get('after the second fold')!
  console.log(`FRAME after the second fold\n${frame}`)
  const where = (text: string, from = 0): number => frame.indexOf(text, from)
  const headerAt = where('Conversation compacted')
  const keptAt = where(answer(4))
  check('after the first fold the kept command is painted under the answer it was typed under, once', firstFrame.indexOf(`❯ ${KEPT_COMMAND}`) > firstFrame.indexOf(answer(3)) && firstFrame.indexOf(`❯ ${KEPT_COMMAND}`) < firstFrame.indexOf(ask(4)) && firstFrame.split(`❯ ${KEPT_COMMAND}`).length === 2, `the command at ${firstFrame.indexOf(`❯ ${KEPT_COMMAND}`)}, its answer above at ${firstFrame.indexOf(answer(3))}`)
  check('no command is painted between the header and the first kept answer', headerAt >= 0 && keptAt > headerAt && !frame.slice(headerAt, keptAt).includes('❯ /'), `header at ${headerAt}, first kept answer at ${keptAt}`)
  check('the summary card is painted between the header and the first kept answer', where('messages summarized') > headerAt && where('messages summarized') < keptAt, `summary card at ${where('messages summarized')}`)
  check("the first fold's own rows are painted under the answer they were typed under", where('❯ /compact') > where(answer(6)) && where('❯ /compact') < where(ask(7)) && where('Compacted — folded') > where('❯ /compact') && where('Compacted — folded') < where(ask(7)), `❯ /compact at ${where('❯ /compact')}, ${answer(6)} at ${where(answer(6))}, ${ask(7)} at ${where(ask(7))}`)
  check('the later kept command is painted under the answer it was typed under', where(`❯ ${KEPT_COMMAND}`) > where(answer(8)) && where(`❯ ${KEPT_COMMAND}`) < where(ask(9)), `❯ ${KEPT_COMMAND} at ${where(`❯ ${KEPT_COMMAND}`)}`)
  check("the second fold's own rows close the frame, and each command is painted once", where('❯ /compact', where(ask(13))) > where(answer(13)) && frame.split('❯ /compact').length === 3 && frame.split(`❯ ${KEPT_COMMAND}`).length === 2, `${frame.split('❯ /compact').length - 1} /compact, ${frame.split(`❯ ${KEPT_COMMAND}`).length - 1} ${KEPT_COMMAND}`)

  section('a resume by path, by id and by -c reads the same rows, in the order the file holds them')
  const cwd = second.loaded[0]!.cwd
  mkdirSync(cwd, { recursive: true })
  process.chdir(cwd)
  state.setOriginalCwd(cwd)
  state.setCwdState(cwd)
  state.setProjectRoot(cwd)
  const doors: Array<[string, () => ReturnType<typeof loadConversationForResume>]> = [
    ['by path', () => loadConversationForResume(second.sid, second.file)],
    ['by id', () => loadConversationForResume(second.sid, undefined)],
    ['by -c', () => loadConversationForResume(undefined, undefined)],
  ]
  const known = new Set(ids(second.loaded))
  for (const [door, load] of doors) {
    _resetTranscriptReaderForTesting()
    const resumed = await load()
    const rows = resumed?.messages ?? []
    check(`${door}: the resumed conversation is this session and holds the loaded rows in the loaded order`, resumed?.sessionId === second.sid && j(ids(rows).filter(id => known.has(id))) === j(ids(second.loaded)), `${rows.length} rows of session ${String(resumed?.sessionId)}`)
  }
  removeScratch(cwd)

  section('at the function: a command recorded late is still lifted to the moment it was typed, among the kept rows and no higher')
  const stamped = <T extends Message>(row: T, tick: number): T => ({ ...row, timestamp: new Date(Date.UTC(2026, 0, 1, 10, 0, tick)).toISOString() })
  const line = stamped(createFoldBoundaryMessage('manual', 50_000), 30)
  const olderRow = stamped(createAttachmentMessage({ type: 'compact_operator_messages', messages: [{ ordinal: 1, text: 'an earlier prompt' }], omitted: 0 } as never), 30)
  const summary = stamped(createUserMessage({ content: 'the earlier stretch', isCompactSummary: true }), 30)
  const keptReply = stamped(createAssistantMessage({ content: 'KEPT-REPLY' }), 10)
  const laterPrompt = stamped(createUserMessage({ content: 'LATER-PROMPT' }), 14)
  const echo = stamped(createUserMessage({ content: formatCommandInputTags('late', '') }), 12)
  const answered = stamped(createCommandInputMessage('<local-command-stdout>LATE-ANSWER</local-command-stdout>'), 16)
  const carried = stamped(createUserMessage({ content: [{ type: 'text', text: '<system-reminder>\nThe note of a carried message.\n</system-reminder>' }, { type: 'text', text: 'THE-TURN-ASK' }], isMeta: true, isTurnAsk: true }), 30)
  const heads: Array<[string, Message[]]> = [['the fold line and the summary', [line, summary]], ['the fold line, the summary and the message a fold carried for the turn in flight', [line, summary, carried]], ['the head of a transcript an older build wrote, a row of a retired kind between the fold line and the summary', [line, olderRow, summary]], ['no fold at all', []]]
  for (const [label, head] of heads) {
    const placed = placeLocalCommandRows([...head, keptReply, laterPrompt, echo, answered])
    check(`behind ${label}: the late command stands between the kept reply and the later prompt`, j(ids(placed)) === j(ids([...head, keptReply, echo, answered, laterPrompt])), shape(placed))
  }
} finally {
  removeScratch(home)
}

console.log(counts.failures === 0 ? `\nKEPT COMMANDS HOLD THEIR PLACE: ${counts.checks} checks hold` : `\n${counts.failures} of ${counts.checks} CHECKS FAILED`)
process.exit(counts.failures === 0 ? 0 : 1)
