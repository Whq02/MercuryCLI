#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionAskSettlementV1 } from '../../src/engine/connector/seatProjections.ts'
import type { AsksHeard, ChatLog } from '../../src/daemon/phone-door/chat/log.ts'
import type { LiveAsk } from '../../src/daemon/phone-door/seam.ts'
import type { ChatId } from '../../src/daemon/phone-door/wire/directory.ts'
import type { DeviceId } from '../../src/daemon/phone-door/wire/pairing.ts'
import type { AskId, Entry } from '../../src/daemon/phone-door/wire/session.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'

const HINT = 'the door’s two journals, the asks a runner names none for (chat/asks/<chat>.jsonl, written in src/daemon/phone-door/chat/log.ts) and the lines phones sent (chat/lines.jsonl, src/daemon/phone-door/chat/lines.ts), are files of whole lines kept by src/daemon/phone-door/chat/journal.ts: a line an interruption cut short is cut away before the next is added, and is read by no keeper'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-journals-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { openLines } = await import('../../src/daemon/phone-door/chat/lines.ts')
const { openChatLog } = await import('../../src/daemon/phone-door/chat/log.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const SESSION = '72c97c92-f2e1-44c8-be22-6160efd22b89'
const CHAT = `1.${SESSION}` as ChatId
const TURN = 'e447b00b-1f6f-4803-801a-b08471d224c6'
const FIRST = '11111111-1111-4111-8111-111111111111'
const BEFORE_EVERY_LINE = '2026-12-12T05:00:00.000Z'
const AT = '2026-12-12T06:00:00.000Z'
const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }

const wholeLines = (file: string): boolean => {
  const text = readFileSync(file, 'utf8')
  return text.endsWith('\n') && text.split('\n').slice(0, -1).every(line => {
    try {
      JSON.parse(line)
      return true
    } catch {
      return false
    }
  })
}

try {
  console.log('§1 the journal of asks, after a keeper was interrupted while it wrote a line')
  const transcript = join(scratch, `${SESSION}.jsonl`)
  writeFileSync(
    transcript,
    encodeSeedTranscript(
      [
        { type: 'model', model: 'claude-opus-4-8', sessionId: SESSION },
        { type: 'queue-operation', operation: 'enqueue', timestamp: AT, sessionId: SESSION, commandUuid: FIRST, mode: 'prompt', sentAt: AT, content: 'check the build' },
        { type: 'queue-operation', operation: 'dequeue', timestamp: AT, sessionId: SESSION, commandUuid: FIRST, mode: 'prompt', sentAt: AT },
        { type: 'turn-start', sessionId: SESSION, turnId: TURN, timestamp: AT },
        { type: 'user', uuid: FIRST, timestamp: AT, sessionId: SESSION, message: { role: 'user', content: 'check the build' } },
        { type: 'assistant', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', timestamp: AT, sessionId: SESSION, message: { id: 'msg_1', model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'text', text: 'Checking.' }], stop_reason: null, usage: USAGE } },
      ],
      SESSION,
    ),
  )
  const order = join(scratch, 'door', 'chat', 'asks', `${CHAT}.jsonl`)
  const asked = (id: string): LiveAsk => ({ chat: CHAT, id: id as AskId, since: AT, expires: null, request: { kind: 'tool', tool_use_id: `toolu_${id}`, tool_name: 'Write', input: { file_path: '/tmp/checked.txt' } } })
  const hears = (open: readonly string[], settled: readonly SessionAskSettlementV1[] = []): AsksHeard => ({ open: open.map(asked), settled, unwaited: new Set(open) })
  const keeper = async (heard: AsksHeard): Promise<ChatLog> => {
    const log = openChatLog(SESSION, transcript, order, () => heard, { whole: true, since: BEFORE_EVERY_LINE })
    await log.read()
    return log
  }
  const numbered = (log: ChatLog): string[] =>
    Array.from({ length: log.head() }, (_, at) => log.entry(at + 1)!).flatMap(({ n, entry }) => (entry.is === 'ask' ? [`${n} ask ${entry.id}`] : entry.is === 'settled' ? [`${n} settled ${entry.ask}`] : []))

  const before = await keeper(hears(['ask-1']))
  const fromTheTranscript = before.head() - 1
  const { after } = JSON.parse(readFileSync(order, 'utf8').split('\n')[0]!) as { after: number }
  appendFileSync(order, `{"after":${after},"at":"2026-12-12T06:00:01.000Z","entry":{"is":"ask","id":"ask-cut-sh`)
  const next = await keeper(hears(['ask-1', 'ask-2']))
  next.asked(hears(['ask-1'], [{ requestId: 'ask-2', how: 'answered', at: Date.parse(AT), allow: false }]))
  const afterThat = await keeper(hears(['ask-1'], [{ requestId: 'ask-2', how: 'answered', at: Date.parse(AT), allow: false }]))
  const expected = [`${fromTheTranscript + 1} ask ask-1`, `${fromTheTranscript + 2} ask ask-2`, `${fromTheTranscript + 3} settled ask-2`]
  check('the keeper that follows the interrupted one numbers the ask it heard before, the ask it hears now and that ask’s settlement', j(numbered(next)) === j(expected), j(numbered(next)))
  check('the keeper after that reads the same entries under the same numbers', j(numbered(afterThat)) === j(expected) && afterThat.head() === next.head(), j({ next: numbered(next), afterThat: numbered(afterThat) }))
  check('the journal holds whole lines only, and nothing of the line cut short', wholeLines(order) && !readFileSync(order, 'utf8').includes('ask-cut-sh'), readFileSync(order, 'utf8'))
  appendFileSync(order, `{"after":${after},"at":"2026-12-12T06:00:02.000Z","entry":{"is":"settled","ask":"ask-1","by":{"kind":"terminal"},"answer":{"outcome":"deny"}}}`)
  const twoMore = [await keeper(hears(['ask-1'])), await keeper(hears(['ask-1']))]
  check('a line left whole but for its end, by a keeper that wrote nothing after it, is read by no later keeper', twoMore.every(log => j(numbered(log)) === j(expected)), j(twoMore.map(numbered)))

  console.log('§2 the journal of lines, after a keeper was interrupted while it wrote a line')
  const linesFile = join(scratch, 'door', 'chat', 'lines.jsonl')
  const [L1, L2, CUT] = ['aaaaaaaa-aaaa-4aaa-8aaa-000000000011', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000012', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000013']
  const queued = (id: string): Entry => ({ is: 'queued', prompt: { type: 'prompt', id, content: 'said on a phone', sent_at: AT } })
  const originOf = (lines: ReturnType<typeof openLines>, id: string): unknown => {
    const dressed = lines.dressed(queued(id))
    return dressed.is === 'queued' ? (dressed.prompt.origin ?? null) : null
  }
  mkdirSync(join(scratch, 'door', 'chat'), { recursive: true })
  openLines(linesFile).said(L1, 'phone-a' as DeviceId)
  appendFileSync(linesFile, `{"id":"${CUT}","dev`)
  openLines(linesFile).said(L2, 'phone-b' as DeviceId)
  const later = openLines(linesFile)
  check(
    'a later keeper names the phone of the line sent before the interruption and of the line sent after it, and none for the line cut short',
    j([originOf(later, L1), originOf(later, L2), originOf(later, CUT)]) === j([{ kind: 'phone', device: 'phone-a' }, { kind: 'phone', device: 'phone-b' }, null]),
    j([originOf(later, L1), originOf(later, L2), originOf(later, CUT)]),
  )
  check('the journal holds whole lines only, and nothing of the line cut short', wholeLines(linesFile) && !readFileSync(linesFile, 'utf8').includes(CUT), readFileSync(linesFile, 'utf8'))
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-journals: ALL LAWS HOLD' : `\nprove-phone-door-journals: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
