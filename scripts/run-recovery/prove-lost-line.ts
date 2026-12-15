#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { SendsPart } from '../../src/engine/connector/daemon/sends.ts'
import type { SessionFactsV1 } from '../../src/engine/connector/seatProjections.ts'
import { createAssistantMessage, createUserMessage } from '../../src/engine/message-shapes/factories.ts'
import { createCommandInputMessage } from '../../src/engine/message-shapes/systemMessages.ts'
import type { Message } from '../../src/engine/message-shapes/message.ts'
import { queueLogRows, undeliveredLines } from '../../src/engine/tasks/local-agent/launchReceipts.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'

const HINT = 'a runner that takes a session back carries the lines its log shows waiting, or writes each as lost: src/daemon/runner/resumeHydration.ts and restartCarry.ts; the log is read by undeliveredLines in src/engine/tasks/local-agent/launchReceipts.ts; the window learns of a lost line from the facts in src/engine/connector/daemon/sends.ts'
const SESSION = '0d6c1f2e-5b7a-4c3d-9e8f-1a2b3c4d5e6f'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

let clock = Date.UTC(2026, 11, 12, 14, 0, 0)
const queue = (operation: string, id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'queue-operation',
  operation,
  timestamp: new Date((clock += 5)).toISOString(),
  sessionId: SESSION,
  commandUuid: id,
  mode: 'prompt',
  ...(operation === 'enqueue' ? { content: `the words of ${id.slice(0, 8)}` } : {}),
  ...more,
})
const waiting = (rows: Array<Record<string, unknown>>): string[] => undeliveredLines(queueLogRows(encodeSeedTranscript(rows, SESSION).split('\n'))).map(row => row.uuid ?? '')

console.log('§1 what a runner that takes a session back finds waiting in its log')
const lost = waiting([queue('enqueue', A), queue('enqueue', B), queue('pop', B, { reason: 'lost' })])
check('a line written lost is no longer waiting, and the line beside it still is', j(lost) === j([A]), j(lost))
const carriedTwice = waiting([queue('enqueue', A), queue('enqueue', A)])
check('a line an older build wrote again when it carried it waits once, so it is carried once', j(carriedTwice) === j([A]), j(carriedTwice))
const carriedThenTaken = waiting([queue('enqueue', A), queue('enqueue', A), queue('dequeue', A)])
check('a line an older build wrote again when it carried it, then taken once, no longer waits and is not carried again', j(carriedThenTaken) === j([]), j(carriedThenTaken))
const takenThenSaidAgain = waiting([queue('enqueue', A), queue('dequeue', A), queue('enqueue', B)])
check('a line taken no longer waits, and one said after it does', j(takenThenSaidAgain) === j([B]), j(takenThenSaidAgain))

console.log('§2 the window is told of a line its runner did not carry')
const told: string[][] = []
const windowSends = (rows: Message[], settledDeliverySince: (sentAtMs: number) => boolean = () => false): SendsPart => new SendsPart({
  sessionId: () => SESSION,
  rows: () => rows,
  paint: () => undefined,
  factsBusy: () => false,
  settledDeliverySince,
  folding: () => false,
  wakeLive: () => undefined,
  arrivalSeqFor: () => 0,
  noticeSeqAt: () => 0,
  retireTextRowsWithRunner: () => undefined,
  noteSendDemoted: () => undefined,
  noteSendTaken: () => undefined,
  noteLanded: () => undefined,
  lostWithRunnerLine: lines => {
    told.push([...lines])
    return `lost: ${lines.join(' · ')}`
  },
})
const sends = windowSends([])
const sent = (id: string, text: string): void => sends.enlist({ clientMessageId: id, text, sentAtMs: clock, state: 'queued', mode: 'prompt', source: { text, mode: 'prompt', pastedContents: {} } })
const facts = (generation: number, queued: string[], recovered: string[] = []): SessionFactsV1 =>
  ({ schema: 1, sessionId: SESSION, atMs: (clock += 5), queueReady: true, runnerGeneration: generation, queue: queued.map(uuid => ({ uuid, value: 'words', mode: 'prompt' })), recoveredCommandIds: recovered }) as unknown as SessionFactsV1
sent(A, 'the line the runner lost')
sent(B, 'the line the runner carried')
sends.reconcileQueuedSends(facts(1, [A, B]))
const before = sends.lostLine()
sends.reconcileQueuedSends(facts(2, [], [B]))
check(
  'a new runner whose queue and carried lines do not name a waiting line: the window says that line was not taken, names it, and drops it; a line the runner carried stays',
  before === null && j(told) === j([['the line the runner lost']]) && sends.lostLine()?.text === 'lost: the line the runner lost' && sends.sendOf(A) === undefined && sends.sendOf(B)?.crossedRunner === true,
  j({ before, told, lostLine: sends.lostLine(), lostSend: sends.sendOf(A) ?? null, carriedSend: sends.sendOf(B) ?? null }),
)

console.log('§3 a completed local command stays complete when its delivery receipt arrives late')
clock = Date.now()
const command = createUserMessage({ uuid: A, content: '<command-message>codemode</command-message><command-name>/codemode</command-name>' })
const answer = createCommandInputMessage('<local-command-stdout>Code mode is on for this session.</local-command-stdout>')
type Event = 'receipt' | 'idle' | 'output'
const delivery = (order: readonly Event[], transcript: Message[], settled = false): SendsPart => {
  const rows: Message[] = []
  let settledAt: number | null = null
  const window = windowSends(rows, sentAtMs => settledAt !== null && settledAt >= sentAtMs)
  window.reconcileQueuedSends(facts(1, []))
  window.enlist({ clientMessageId: A, text: '/codemode', sentAtMs: clock, state: 'pending', mode: 'prompt' })
  for (const event of order) {
    if (event === 'receipt') window.dressSend(A, 'delivered')
    if (event === 'idle') {
      if (settled) settledAt = clock
      window.reconcileQueuedSends(facts(1, []))
    }
    if (event === 'output') rows.push(...transcript)
    if (event !== 'receipt') window.reconcileSends()
  }
  return window
}
const orders: Event[][] = [
  ['idle', 'output', 'receipt'], ['output', 'idle', 'receipt'],
  ['idle', 'receipt', 'output'], ['output', 'receipt', 'idle'],
  ['receipt', 'output', 'idle'], ['receipt', 'idle', 'output'],
]
for (const order of orders) {
  const window = delivery(order, [command, answer])
  check(`the completed command leaves no active send after ${order.join(' → ')}`, window.sendOf(A) === undefined, window.states())
}
const unanswered = delivery(['output', 'receipt'], [command])
check('the input echo alone cannot clear a delivered turn', unanswered.deliveredSinceMs() !== null, unanswered.states())
const different = delivery(['receipt', 'output'], [{ ...command, uuid: B }, answer])
check('a different command’s result cannot clear the outstanding turn', different.deliveredSinceMs() !== null, different.states())
const rejected = delivery(['output', 'receipt'], [command, createCommandInputMessage('<local-command-stderr>refused</local-command-stderr>')])
check('a command that answered with an error is also complete', rejected.sendOf(A) === undefined, rejected.states())

console.log('§4 a settled model turn stays complete even when its delivery receipt comes last')
const prompt = createUserMessage({ uuid: A, content: 'carry on from the notes' })
const reply = createAssistantMessage({ content: 'the local model carries on from the notes' })
for (const order of orders) {
  const window = delivery(order, [prompt, reply], true)
  check(`the settled turn leaves no active send after ${order.join(' → ')}`, window.sendOf(A) === undefined, window.states())
}
for (const order of orders) {
  const combined = delivery(order, [{ ...prompt, uuid: B, batchUuids: [A] }, reply], true)
  check(`the secondary prompt in a settled batch retires after ${order.join(' → ')}`, combined.sendOf(A) === undefined, combined.states())
}
for (const next of [{ ...facts(1, []), queueReady: false }, facts(2, [])]) {
  const rows: Message[] = []
  const window = windowSends(rows, () => true)
  window.reconcileQueuedSends(facts(1, []))
  window.enlist({ clientMessageId: A, text: 'carry on from the notes', sentAtMs: clock, state: 'pending', mode: 'prompt' })
  rows.push(prompt, reply)
  window.reconcileQueuedSends(next)
  window.reconcileSends()
  window.dressSend(A, 'delivered')
  check(`an unavailable or replaced runner cannot spend an old settlement: generation ${next.runnerGeneration}, ready ${next.queueReady}`, window.deliveredSinceMs() !== null, window.states())
}
const noSettlement = delivery(['idle', 'output', 'receipt'], [prompt, reply])
check('an idle snapshot alone does not establish settlement of a pending delivery', noSettlement.deliveredSinceMs() !== null, noSettlement.states())
const otherPrompt = delivery(['output', 'idle', 'receipt'], [{ ...prompt, uuid: B }, reply], true)
check('a different prompt with the same words cannot clear the delivery', otherPrompt.deliveredSinceMs() !== null, otherPrompt.states())
console.log(`\nprove-lost-line: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
