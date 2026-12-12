#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import type { ProfileRpc } from '../../src/daemon/phone-door/seam.ts'
import { inTurns } from '../../src/daemon/phone-door/turns.ts'

const HINT = 'the door’s calls into its daemon take their turn in src/daemon/phone-door/turns.ts, which the daemon’s keeper (src/daemon/run/phoneDoor.ts) puts before the control socket'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const AT_ONCE = 8

type Call = { readonly chat?: string; readonly words: string; readonly takesMs: number; readonly fails?: true; readonly as?: 'a line' | 'an act' }

function aDaemon() {
  const begun: string[] = []
  const inAChat = new Map<string, number>()
  let now = 0
  let mostAtOnce = 0
  let mostInOneChat = 0
  const rpc = (async (req: { clientMessageId: string; targetSessionId?: string; sessionId?: string; takesMs: number; fails?: true }) => {
    const chat = req.targetSessionId ?? req.sessionId
    begun.push(req.clientMessageId)
    now += 1
    mostAtOnce = Math.max(mostAtOnce, now)
    if (chat !== undefined) {
      inAChat.set(chat, (inAChat.get(chat) ?? 0) + 1)
      mostInOneChat = Math.max(mostInOneChat, inAChat.get(chat) ?? 0)
    }
    await new Promise<void>(answered => setTimeout(answered, req.takesMs))
    now -= 1
    if (chat !== undefined) inAChat.set(chat, (inAChat.get(chat) ?? 1) - 1)
    if (req.fails) throw new Error(`the daemon failed on ${req.clientMessageId}`)
    return { ok: true, heard: req.clientMessageId }
  }) as unknown as ProfileRpc
  const door = inTurns(rpc, AT_ONCE)
  const says = (call: Call): Promise<string> => {
    const to = call.chat === undefined ? {} : call.as === 'an act' ? { sessionId: call.chat } : { targetSessionId: call.chat }
    return (door({ op: 'sessionDispatch', clientMessageId: call.words, takesMs: call.takesMs, ...(call.fails ? { fails: true } : {}), ...to } as never) as unknown as Promise<{ heard: string }>).then(
      answer => answer.heard,
      error => `refused: ${(error as Error).message}`,
    )
  }
  return { says, begun, most: () => ({ atOnce: mostAtOnce, inOneChat: mostInOneChat }) }
}

console.log('what the door asks of its daemon takes its turn')
{
  const daemon = aDaemon()
  const lines = Array.from({ length: 200 }, (_, n) => ({ chat: 'one', words: `line ${n + 1}`, takesMs: (n * 7) % 5 }))
  const answers = await Promise.all(lines.map(daemon.says))
  check(
    '200 lines for one chat, all begun in one turn of the loop and each answered after a wait of its own, reach the daemon one at a time, in the order said, and each caller hears its own answer',
    j(daemon.begun) === j(lines.map(line => line.words)) && j(answers) === j(lines.map(line => line.words)) && j(daemon.most()) === j({ atOnce: 1, inOneChat: 1 }),
    j({ most: daemon.most(), begun: daemon.begun.slice(0, 12), answers: answers.slice(0, 12) }),
  )
}
{
  const daemon = aDaemon()
  const lines = Array.from({ length: 300 }, (_, n) => ({ chat: `chat ${n % 30}`, words: `chat ${n % 30} line ${Math.floor(n / 30) + 1}`, takesMs: (n * 11) % 7 }))
  await Promise.all(lines.map(daemon.says))
  const orderIn = (chat: string): string[] => daemon.begun.filter(words => words.startsWith(`${chat} `))
  check(
    'ten lines for each of thirty chats, begun together: never more than eight calls are out at once, eight are, never two for one chat, and each chat’s lines reach the daemon in the order said',
    j(daemon.most()) === j({ atOnce: AT_ONCE, inOneChat: 1 }) && Array.from({ length: 30 }, (_, chat) => `chat ${chat}`).every(chat => j(orderIn(chat)) === j(Array.from({ length: 10 }, (_, n) => `${chat} line ${n + 1}`))),
    j({ most: daemon.most(), ofTheFirst: orderIn('chat 0') }),
  )
}
{
  const daemon = aDaemon()
  const asks = Array.from({ length: 40 }, (_, n) => ({ words: `ask ${n + 1}`, takesMs: 3 }))
  const answers = await Promise.all(asks.map(daemon.says))
  check(
    'forty calls that name no chat wait only for a place: eight at once, every one answered',
    j(daemon.most()) === j({ atOnce: AT_ONCE, inOneChat: 0 }) && j(answers) === j(asks.map(ask => ask.words)),
    j({ most: daemon.most(), answers: answers.slice(0, 10) }),
  )
}
{
  const daemon = aDaemon()
  const answers = await Promise.all([
    daemon.says({ chat: 'one', words: 'said', takesMs: 6 }),
    daemon.says({ chat: 'one', words: 'taken back', takesMs: 1, as: 'an act' }),
    daemon.says({ chat: 'one', words: 'said again', takesMs: 1 }),
  ])
  check(
    'a line and an act on the same chat keep their order though the daemon names the chat differently for each: said, taken back, said again',
    j(daemon.begun) === j(['said', 'taken back', 'said again']) && j(answers) === j(['said', 'taken back', 'said again']) && daemon.most().inOneChat === 1,
    j({ begun: daemon.begun, answers, most: daemon.most() }),
  )
}
{
  const daemon = aDaemon()
  const failing = Array.from({ length: AT_ONCE }, (_, n) => ({ chat: `chat ${n}`, words: `fails ${n + 1}`, takesMs: 2, fails: true as const }))
  const after = Array.from({ length: AT_ONCE * 2 }, (_, n) => ({ chat: `chat ${n % AT_ONCE}`, words: `after ${n + 1}`, takesMs: 2 }))
  const answers = await Promise.all([...failing, ...after].map(daemon.says))
  check(
    'a call the daemon fails is refused to its own caller, gives its place back and does not stop its chat: every call behind it is made and answered',
    j(answers) === j([...failing.map(call => `refused: the daemon failed on ${call.words}`), ...after.map(call => call.words)]) && j(daemon.most()) === j({ atOnce: AT_ONCE, inOneChat: 1 }),
    j({ answers, most: daemon.most() }),
  )
}

console.log(failures === 0 ? '\nprove-phone-door-turns: ALL LAWS HOLD' : `\nprove-phone-door-turns: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
