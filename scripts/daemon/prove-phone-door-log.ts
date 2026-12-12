#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { appendFileSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'
import { createProjection, type Logged } from '../../src/daemon/phone-door/chat/entries.ts'
import { openChatLog } from '../../src/daemon/phone-door/chat/log.ts'
import { readTranscript } from '../../src/daemon/phone-door/chat/records.ts'
import { createWatches } from '../../src/daemon/phone-door/chat/watch.ts'
import type { Connection } from '../../src/daemon/phone-door/seam.ts'
import type { ChatId } from '../../src/daemon/phone-door/wire/directory.ts'
import { machineFrame, type MachineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import type { DeviceId } from '../../src/daemon/phone-door/wire/pairing.ts'
import { faultText, readJson } from '../../src/daemon/phone-door/wire/shape.ts'

const HINT = 'a chat\'s log is made in src/daemon/phone-door/chat: records.ts reads the transcript, entries.ts turns each stored record into entries, log.ts numbers them'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const SESSION = '72c97c92-f2e1-44c8-be22-6160efd22b89'
const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const P3 = '33333333-3333-4333-8333-333333333333'
const P4 = '44444444-4444-4444-8444-444444444444'
const T1 = 'e447b00b-1f6f-4803-801a-b08471d224c6'
const T2 = 'c492ac31-35ec-4ba1-9611-c37d873375ed'
const LONG = Array.from({ length: 900 }, (_, line) => `line ${line} of a long tool output`).join('\n')
const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }

let clock = Date.UTC(2026, 11, 12, 6, 0, 0)
const tick = (): string => new Date((clock += 7)).toISOString()
const uuid = (n: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const queue = (operation: string, id: string, content?: string): Record<string, unknown> => ({ type: 'queue-operation', operation, timestamp: tick(), sessionId: SESSION, commandUuid: id, mode: 'prompt', sentAt: new Date(clock).toISOString(), ...(content === undefined ? {} : { content }) })
const said = (n: number, id: string, text: string, stop: string | null, more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'assistant', uuid: uuid(n), timestamp: tick(), sessionId: SESSION, message: { id, model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop, usage: USAGE }, ...more })

const settledLater = said(3, 'msg_2', 'FIRST-DONE.', null, { inReplyTo: [{ uuid: P2, at: '2026-12-12T06:00:00.063Z' }] })
const ROWS: Array<Record<string, unknown>> = [
  { type: 'model', model: 'claude-opus-4-8', sessionId: SESSION },
  queue('enqueue', P1, 'write it'),
  queue('dequeue', P1),
  { type: 'turn-start', sessionId: SESSION, turnId: T1, timestamp: tick() },
  { type: 'user', uuid: P1, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: 'write it' } },
  { type: 'attachment', uuid: uuid(90), timestamp: tick(), sessionId: SESSION, attachment: { type: 'user_context' } },
  said(1, 'msg_1', 'Writing.', null),
  { type: 'assistant', uuid: uuid(2), timestamp: tick(), sessionId: SESSION, message: { id: 'msg_1', model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: '/tmp/held.txt', content: 'held\n' } }], stop_reason: 'tool_use', usage: USAGE } },
  queue('enqueue', P2, 'a line sent mid-turn'),
  queue('enqueue', P3, 'a line taken back'),
  queue('pop', P3, 'a line taken back'),
  { type: 'user', uuid: uuid(10), timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: LONG }] } },
  queue('remove', P2),
  { type: 'attachment', uuid: uuid(91), timestamp: tick(), sessionId: SESSION, attachment: { type: 'queued_command' } },
  settledLater,
  { ...settledLater, message: { ...(settledLater.message as object), stop_reason: 'end_turn' } },
  { type: 'turn-end', sessionId: SESSION, turnId: T1, status: 'completed', timestamp: tick() },
  { type: 'system', subtype: 'compact_boundary', uuid: uuid(20), timestamp: tick(), sessionId: SESSION, content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 4321 } },
  { type: 'user', uuid: uuid(21), timestamp: tick(), sessionId: SESSION, isCompactSummary: true, message: { role: 'user', content: 'A summary of what came before.' } },
  queue('enqueue', P4, '/model'),
  queue('dequeue', P4),
  { type: 'turn-start', sessionId: SESSION, turnId: T2, timestamp: tick() },
  { type: 'user', uuid: uuid(30), timestamp: tick(), sessionId: SESSION, isMeta: true, message: { role: 'user', content: '<local-command-caveat>not a request</local-command-caveat>' } },
  { type: 'user', uuid: uuid(31), timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: 'The /model command needs the foreground session.' } },
  { type: 'turn-end', sessionId: SESSION, turnId: T2, status: 'refused', timestamp: tick() },
  { type: 'last-prompt', lastPrompt: 'write it', sessionId: SESSION },
]

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-log-')))
try {
  const whole = encodeSeedTranscript(ROWS, SESSION)
  const file = join(scratch, `${SESSION}.jsonl`)
  writeFileSync(file, whole)

  const project = (path: string, budget: number): Logged[] => {
    const projection = createProjection(SESSION)
    const logged: Logged[] = []
    let offset = 0
    for (;;) {
      const read = readTranscript(path, offset, budget)
      offset = read.next
      for (const record of read.records) logged.push(...projection.take(record))
      if (!read.more) return logged
    }
  }
  const first = project(file, Infinity)
  const shape = first.map(logged => (logged.entry.is === 'row' ? `${logged.entry.row.type}${'state' in logged.entry.row ? `:${logged.entry.row.state}` : ''}` : logged.entry.is))
  const expected = ['queued', 'prompt', 'turn:started', 'text', 'tool_call', 'step', 'queued', 'queued', 'withdrawn', 'tool_result', 'prompt', 'text', 'step', 'outcome', 'compaction:ended', 'queued', 'prompt', 'turn:started', 'outcome']
  check('each stored record gives the entries the wire names for it, in the transcript\'s order', j(shape) === j(expected), `${j(shape)} where ${j(expected)} was expected`)
  check('the numbers run from 1 with no hole, and a row\'s seq is its entry\'s number', first.every((logged, at) => logged.n === at + 1 && (logged.entry.is !== 'row' || logged.entry.row.seq === logged.n)), j(first.map(logged => logged.n)))

  const entry = (n: number): Logged['entry'] | undefined => first[n - 1]?.entry
  const promptIds = first.flatMap(logged => (logged.entry.is === 'queued' || logged.entry.is === 'prompt' ? [`${logged.entry.is}:${logged.entry.prompt.id}`] : logged.entry.is === 'withdrawn' ? [`withdrawn:${logged.entry.id}:${logged.entry.why}`] : []))
  check('a line comes back under the id it was sent with: queued then prompt when a turn takes it, at its start or in its middle, and withdrawn when it is taken back', j(promptIds) === j([`queued:${P1}`, `prompt:${P1}`, `queued:${P2}`, `queued:${P3}`, `withdrawn:${P3}:taken_back`, `prompt:${P2}`, `queued:${P4}`, `prompt:${P4}`]), j(promptIds))
  const turn = entry(3)
  check('a turn\'s start names the turn, the lines it took and the model the session is on', turn?.is === 'row' && turn.row.type === 'turn' && turn.row.turn_id === T1 && j(turn.row.message_ids) === j([P1]) && turn.row.model === 'claude-opus-4-8', j(turn))
  const text = entry(12)
  const steps = first.filter(logged => logged.entry.is === 'row' && logged.entry.row.type === 'step')
  check('a message written twice, first open and then with its stop reason, is one text row and one step', text?.is === 'row' && text.row.type === 'text' && text.row.text === 'FIRST-DONE.' && j(text.row.in_reply_to) === j([{ id: P2, at: '2026-12-12T06:00:00.063Z' }]) && steps.length === 2 && first.filter(logged => logged.entry.is === 'row' && logged.entry.row.type === 'text').length === 2, j(first.filter(logged => logged.entry.is === 'row' && (logged.entry.row.type === 'text' || logged.entry.row.type === 'step'))))
  const call = entry(5)
  check('a call keeps its block\'s place in its message', call?.is === 'row' && call.row.type === 'tool_call' && call.row.block === 1 && call.row.call_id === 'toolu_1' && call.row.tool === 'Write', j(call))
  const result = entry(10)
  check('a long tool output is cut as the runner cuts a cell\'s, and the call it answers is named', result?.is === 'row' && result.row.type === 'tool_result' && result.row.call_id === 'toolu_1' && result.row.status === 'ok' && result.row.output.length < LONG.length / 4 && result.row.output.startsWith('line 0 of a long tool output'), result?.is === 'row' && result.row.type === 'tool_result' ? `${result.row.output.length} of ${LONG.length} characters` : j(result))
  const ended = entry(14)
  check('a turn\'s end is its outcome: the stored status, the steps and usage of its records, the last stop reason', ended?.is === 'row' && ended.row.type === 'outcome' && ended.row.turn_id === T1 && ended.row.status === 'completed' && ended.row.steps === 2 && ended.row.stop === 'end_turn' && ended.row.usage.input_tokens === 26 && ended.row.usage.output_tokens === 10, j(ended))
  const refused = entry(19)
  check('a refused command\'s outcome carries the words the session stored for it', refused?.is === 'row' && refused.row.type === 'outcome' && refused.row.status === 'refused' && refused.row.error?.message === 'The /model command needs the foreground session.', j(refused))
  const fold = entry(15)
  check('a compaction is one row and takes no number from what came before it', fold?.is === 'row' && fold.row.type === 'compaction' && fold.row.state === 'ended' && fold.row.trigger === 'auto' && fold.row.tokens_before === 4321, j(fold))

  const unread = first.flatMap(logged => {
    const read = readJson(machineFrame, j({ kind: 'entry', chat: `1.${SESSION}`, n: logged.n, at: logged.at, entry: logged.entry }), 'frame')
    return read.ok ? [] : [`${logged.n}: ${faultText(read.fault)}`]
  })
  check('every entry, sent as a frame, is read by the wire\'s own reader', unread.length === 0, unread.join(' | '))

  check('read a record at a time, the log is the same entries under the same numbers', j(project(file, 1)) === j(first), j(project(file, 1).map(logged => logged.n)))

  const growing = join(scratch, 'growing.jsonl')
  writeFileSync(growing, '')
  const log = openChatLog(SESSION, growing)
  const bytes = Buffer.from(whole, 'utf8')
  let drifted = ''
  for (let at = 0; at < bytes.length; at += 211) {
    appendFileSync(growing, bytes.subarray(at, at + 211))
    await log.read()
    for (let n = 1; n <= log.head(); n++) {
      if (drifted === '' && j(log.entry(n)) !== j(first[n - 1])) drifted = `entry ${n} after ${Math.min(at + 211, bytes.length)} bytes: ${j(log.entry(n))} where ${j(first[n - 1])} stands`
    }
  }
  check('followed as it grows, cut anywhere in a line, the log never renumbers an entry and ends as the whole read does', drifted === '' && log.head() === first.length, drifted || `${log.head()} entries where ${first.length} stand`)
  const facts = log.facts()
  check('a log knows its head, its last line and who said it, and counts what Mercury said while nobody watched', facts.head === first.length && facts.last?.from === 'you' && facts.last.text === '/model' && facts.unread === 2, j(facts))
  check('a watcher\'s arrival clears what was unread', log.watchedBy(1) && log.facts().unread === 0, j(log.facts()))

  const CHAT = `1.${SESSION}` as ChatId
  const live = join(scratch, 'live.jsonl')
  const half = whole.split('\n').slice(0, 14).join('\n') + '\n'
  writeFileSync(live, half)
  const changed: string[] = []
  let listed = true
  const watches = createWatches({
    place: chat => (listed && chat.session === SESSION ? { transcript: live, workspace: scratch } : null),
    chatChanged: chat => void changed.push(chat.session),
  })
  type Told = { frames: MachineFrame[]; close: () => void; phone: Connection }
  const phone = (device: string): Told => {
    const frames: MachineFrame[] = []
    const closing: Array<() => void> = []
    return {
      frames,
      close: () => closing.forEach(then => then()),
      phone: { device: device as DeviceId, life: device, tell: frame => void frames.push(frame), backlog: () => 0, refuse: () => {}, onClose: then => void closing.push(then) },
    }
  }
  const until = async (held: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + 10_000
    while (!held() && Date.now() < deadline) await Bun.sleep(10)
    return held()
  }
  const numbers = (told: Told): number[] => told.frames.flatMap(frame => (frame.kind === 'entry' ? [frame.n] : []))
  const watching = (told: Told): number[] => told.frames.flatMap(frame => (frame.kind === 'watching' ? [frame.head] : []))
  const entries = (told: Told): Array<{ n: number; entry: Logged['entry'] }> => told.frames.flatMap(frame => (frame.kind === 'entry' ? [{ n: frame.n, entry: frame.entry }] : []))
  const halfHead = project(live, Infinity).length

  const one = phone('one')
  watches.watch(one.phone, { kind: 'watch', chat: CHAT, after: 0 })
  await until(() => watching(one).length === 1)
  check('a watch from 0 is answered with every entry in order and then watching, whose head is the last number', j(numbers(one)) === j(Array.from({ length: halfHead }, (_, at) => at + 1)) && j(watching(one)) === j([halfHead]) && one.frames.at(-1)?.kind === 'watching', `${j(numbers(one))} then watching ${j(watching(one))}, head ${halfHead}`)
  check('what a chat\'s log holds is what the directory is told of it', j(watches.facts({ profile: 1, session: SESSION })?.head) === j(halfHead), j(watches.facts({ profile: 1, session: SESSION })))

  const two = phone('two')
  watches.watch(two.phone, { kind: 'watch', chat: CHAT, after: halfHead - 3 })
  await until(() => watching(two).length === 1)
  check('a phone that comes back with the last number it holds is sent exactly what it missed', j(numbers(two)) === j([halfHead - 2, halfHead - 1, halfHead]) && j(watching(two)) === j([halfHead]), `${j(numbers(two))} then watching ${j(watching(two))}`)
  const same = entries(two).every(told => j(told.entry) === j(entries(one).find(held => held.n === told.n)?.entry))
  check('and each is the entry the first phone holds under that number', same, j(two.frames))

  appendFileSync(live, whole.slice(half.length))
  await until(() => numbers(one).at(-1) === first.length && numbers(two).at(-1) === first.length)
  check('what the session logs next reaches every watcher as the next numbers, and the directory is told the chat moved', j(numbers(one)) === j(first.map(logged => logged.n)) && numbers(two).at(-1) === first.length && j(entries(one).map(told => told.entry)) === j(first.map(logged => logged.entry)) && changed.includes(SESSION), `${j(numbers(one))} · ${j(numbers(two))} · changed ${j(changed)}`)

  watches.unwatch(two.phone)
  const three = phone('three')
  watches.watch(three.phone, { kind: 'watch', chat: `1.${P1}` as ChatId, after: 0 })
  watches.watch(three.phone, { kind: 'watch', chat: CHAT, after: first.length + 5 })
  await until(() => three.frames.length === 2)
  check('a chat that is not listed, and a number the log never reached, are answered gone and nothing else', j(three.frames) === j([{ kind: 'gone', chat: `1.${P1}` }, { kind: 'gone', chat: CHAT }]), j(three.frames))

  const before = two.frames.length
  listed = false
  watches.left({ profile: 1, session: SESSION })
  check('a chat that leaves the listing tells its watchers gone, and a phone that had left it nothing', one.frames.at(-1)?.kind === 'gone' && two.frames.length === before && watches.facts({ profile: 1, session: SESSION }) === null, `${j(one.frames.at(-1))} · ${two.frames.length - before} frames to the phone that left`)
  one.close()
  watches.end()
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-log: ALL LAWS HOLD' : `\nprove-phone-door-log: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
