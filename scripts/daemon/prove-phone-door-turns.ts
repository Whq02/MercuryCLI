#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import type { ProfileRpc } from '../../src/daemon/phone-door/seam.ts'
import { atMostAtOnce, type Held, turnsOf, type Weight, WEIGHTLESS } from '../../src/daemon/phone-door/turns.ts'

const HINT =
  'what a phone asks of a chat takes its turn when it is heard, before its first wait; a chat holds a bounded number of acts, a bounded weight of words and a bounded weight of pictures, each on its own; and the door’s calls into its daemon wait for a place: all in src/daemon/phone-door/turns.ts, which the chat part (src/daemon/phone-door/chat/index.ts) puts before every act and the daemon’s keeper (src/daemon/run/phoneDoor.ts) before the control socket'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const AT_ONCE = 8
const ROOMY: Held = { acts: 100_000, words: 1e12, pictures: 1e12 }
const AS_THE_DOOR: Held = { acts: 1024, words: 16 * 1024 * 1024, pictures: 22_369_664 }
const after = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

type Ran = { readonly name: string; readonly of: readonly string[]; readonly weighs: Weight; readonly taken: boolean; begun: number; ended: number }
type Lasts = { readonly ms?: number; readonly hops?: number; readonly fails?: 'rejects' | 'throws' }

function aDoor(most: Held) {
  const turn = turnsOf(most)
  const ends: Promise<void>[] = []
  const inOne = new Map<string, number>()
  let clock = 0
  let running = 0
  let mostAtOnce = 0
  let mostForOne = 0
  const takes = (name: string, of: readonly string[], lasts: Lasts = {}, weighs: Weight = WEIGHTLESS): Ran => {
    let ended = (): void => undefined
    const end = new Promise<void>(done => {
      ended = done
    })
    const ran: Ran = {
      name,
      of,
      weighs,
      begun: 0,
      ended: 0,
      taken: turn(of, weighs, () => {
        ran.begun = ++clock
        if (lasts.fails === 'throws') {
          ran.ended = ++clock
          ended()
          throw new Error(`${name} threw`)
        }
        running += 1
        mostAtOnce = Math.max(mostAtOnce, running)
        for (const key of of) {
          inOne.set(key, (inOne.get(key) ?? 0) + 1)
          mostForOne = Math.max(mostForOne, inOne.get(key) ?? 0)
        }
        return (async () => {
          for (let hop = 0; hop < (lasts.hops ?? 0); hop++) await Promise.resolve()
          if (lasts.ms !== undefined) await after(lasts.ms)
          running -= 1
          for (const key of of) inOne.set(key, (inOne.get(key) ?? 1) - 1)
          ran.ended = ++clock
          ended()
          if (lasts.fails === 'rejects') throw new Error(`${name} failed`)
        })()
      }),
    }
    if (ran.taken) ends.push(end)
    return ran
  }
  return { takes, idle: async (): Promise<void> => void (await Promise.all(ends.splice(0))), most: () => ({ atOnce: mostAtOnce, forOne: mostForOne }) }
}

const inOrder = (acts: readonly Ran[]): boolean => acts.every((act, n) => act.ended > 0 && (n === 0 || acts[n - 1]!.ended < act.begun))
const settled = async (): Promise<void> => {
  await after(1)
  await after(0)
}

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

console.log('what a phone asks of a chat takes its turn when it is heard')
{
  const door = aDoor(AS_THE_DOOR)
  const lines = Array.from({ length: 200 }, (_, n) => door.takes(`line ${n + 1}`, ['one', `line ${n + 1}`], { ms: (n * 7) % 5, hops: (200 - n) % 4 }, { words: 24, pictures: 0 }))
  const backs = Array.from({ length: 200 }, (_, n) => door.takes(`take-back ${n + 1}`, ['one'], { hops: n % 3 }))
  await door.idle()
  check(
    'with the bounds the door keeps, 200 lines of words for one chat and 200 take-backs behind them, all heard in one turn of the loop and each with a wait of its own, are all taken and run one at a time in the order heard',
    [...lines, ...backs].every(act => act.taken) && inOrder([...lines, ...backs]) && j(door.most()) === j({ atOnce: 1, forOne: 1 }),
    j({ most: door.most(), taken: [...lines, ...backs].filter(act => act.taken).length, first: lines.slice(0, 4) }),
  )
}
{
  const door = aDoor(ROOMY)
  const acts = Array.from({ length: 300 }, (_, n) => door.takes(`chat ${n % 30} line ${Math.floor(n / 30) + 1}`, [`chat ${n % 30}`], { ms: 1 + ((n * 11) % 3) }))
  await door.idle()
  check(
    'ten acts for each of thirty chats, heard together: each chat’s acts run in the order heard and never two at once, while the thirty chats run side by side',
    Array.from({ length: 30 }, (_, chat) => acts.filter(act => act.of[0] === `chat ${chat}`)).every(inOrder) && j(door.most()) === j({ atOnce: 30, forOne: 1 }),
    j({ most: door.most() }),
  )
}
{
  const door = aDoor(ROOMY)
  const long = door.takes('a long delivery', ['one'], { ms: 60 })
  const behind = door.takes('the line behind it', ['one'])
  const elsewhere = door.takes('a line for another chat', ['two'])
  await after(10)
  const meanwhile = { long: { ...long }, behind: { ...behind }, elsewhere: { ...elsewhere } }
  await door.idle()
  check(
    'while one chat’s delivery is still under way the act behind it has not begun and an act for another chat has already run; when the delivery ends the act behind it runs',
    meanwhile.long.begun > 0 && meanwhile.long.ended === 0 && meanwhile.behind.begun === 0 && meanwhile.elsewhere.ended > 0 && inOrder([long, behind]),
    j({ meanwhile, long, behind }),
  )
}
{
  const door = aDoor(ROOMY)
  const sendings = [door.takes('a line', ['chat one', 'line a'], { ms: 4 }), door.takes('the same line into another chat', ['chat two', 'line a'], { ms: 1 }), door.takes('another line of the first chat', ['chat one', 'line b'], { ms: 1 }), door.takes('a line of a third chat', ['chat three', 'line c'])]
  await after(2)
  const meanwhile = sendings.map(act => ({ ...act }))
  await door.idle()
  check(
    'an act that names a chat and a line waits for both and holds both: the same line into another chat and another line of the same chat each wait for it, and a line of a third chat does not',
    meanwhile[0]!.ended === 0 && meanwhile[1]!.begun === 0 && meanwhile[2]!.begun === 0 && meanwhile[3]!.ended > 0 && inOrder([sendings[0]!, sendings[1]!]) && inOrder([sendings[0]!, sendings[2]!]),
    j({ meanwhile, sendings }),
  )
}
{
  const door = aDoor(ROOMY)
  const acts = [door.takes('refused', ['one'], { ms: 1, fails: 'rejects' }), door.takes('threw', ['one'], { fails: 'throws' }), door.takes('the next', ['one'], { ms: 1 }), door.takes('and the one after', ['one'])]
  await door.idle()
  check('an act that fails, after a wait or before its first, gives its turn back: every act behind it runs, in order', acts.every(act => act.taken) && inOrder(acts), j(acts))
}

console.log('what one chat holds is bounded: its acts, its words and its pictures, each on its own')
{
  const door = aDoor({ acts: 4, words: 1000, pictures: 1000 })
  const flood = Array.from({ length: 10 }, (_, n) => door.takes(`flood ${n + 1}`, ['one'], { ms: 2 }))
  const both = door.takes('names the full chat and another', ['one', 'two'])
  const other = Array.from({ length: 5 }, (_, n) => door.takes(`another chat ${n + 1}`, ['two'], { ms: 1 }))
  await door.idle()
  const later = door.takes('after the flood', ['one'])
  await door.idle()
  check(
    'a chat that holds four acts at most, the one running among them: of ten heard together the first four are taken and run in order, the six behind are refused at once and never run; a refused act that also named another chat holds no place there, so that chat still takes its four; once the four have ended the chat takes an act again',
    j(flood.map(act => act.taken)) === j([true, true, true, true, false, false, false, false, false, false]) &&
      inOrder(flood.slice(0, 4)) &&
      flood.slice(4).every(act => act.begun === 0) &&
      !both.taken &&
      both.begun === 0 &&
      j(other.map(act => act.taken)) === j([true, true, true, true, false]) &&
      inOrder(other.slice(0, 4)) &&
      later.taken &&
      later.ended > 0,
    j({ flood: flood.map(act => [act.taken, act.begun, act.ended]), both, other: other.map(act => [act.taken, act.begun, act.ended]), later }),
  )
}
{
  const door = aDoor({ acts: 100, words: 100, pictures: 100 })
  const picture = (weight: number): Weight => ({ words: 0, pictures: weight })
  const words = (weight: number): Weight => ({ words: weight, pictures: 0 })
  const heard = [
    door.takes('a picture line of 40', ['one'], { ms: 20 }, picture(40)),
    door.takes('a second of 40', ['one'], { ms: 1 }, picture(40)),
    door.takes('a third of 40, over the bound', ['one'], {}, picture(40)),
    door.takes('one of 20, which fits exactly', ['one'], {}, picture(20)),
    door.takes('one of 1, over the bound', ['one'], {}, picture(1)),
    door.takes('a stop', ['one']),
    door.takes('words of 100 behind the full pictures', ['one'], {}, words(100)),
    door.takes('words of 1, over the words bound', ['one'], {}, words(1)),
    door.takes('an answer', ['one']),
    door.takes('a picture line of 40 for another chat', ['two'], {}, picture(40)),
  ]
  await door.idle()
  const alone = door.takes('one act heavier than both bounds, for a chat that holds nothing', ['one'], { ms: 20 }, { words: 5000, pictures: 5000 })
  const behindIt = [door.takes('a take-back behind it', ['one']), door.takes('a picture line of 1 behind it', ['one'], {}, picture(1)), door.takes('words of 1 behind it', ['one'], {}, words(1))]
  await door.idle()
  const afterIt = [door.takes('a picture line of 100 after it', ['one'], {}, picture(100)), door.takes('words of 100 after it', ['one'], {}, words(100))]
  await door.idle()
  const taken = heard.filter(act => act.taken)
  check(
    'a chat that holds a weight of 100 in pictures and of 100 in words: picture lines are taken while their weight fits, to the last unit, and the first that would pass it is refused at once and holds nothing; a stop and an answer weigh nothing and are taken behind full pictures; words are counted apart from pictures, taken behind full pictures and refused only past their own bound; another chat has its own bounds; everything taken runs in the order heard',
    j(heard.map(act => act.taken)) === j([true, true, false, true, false, true, true, false, true, true]) && inOrder(taken.filter(act => act.of[0] === 'one')) && heard.filter(act => !act.taken).every(act => act.begun === 0),
    j(heard.map(act => [act.name, act.taken, act.begun, act.ended])),
  )
  check(
    'a chat that holds nothing takes one act of any weight; while that act is held a take-back is still taken and any more words or pictures are refused; once it has ended the chat takes a full weight of each again',
    alone.taken && alone.ended > 0 && j(behindIt.map(act => act.taken)) === j([true, false, false]) && inOrder([alone, behindIt[0]!]) && afterIt.every(act => act.taken && act.ended > 0),
    j({ alone, behindIt: behindIt.map(act => [act.name, act.taken, act.begun, act.ended]), afterIt: afterIt.map(act => [act.taken, act.ended]) }),
  )
}
{
  const NAMES = ['chat 1', 'chat 2', 'chat 3', 'line a', 'line b']
  const most: Held = { acts: 6, words: 60, pictures: 90 }
  let broken = ''
  let drawn = 0
  let refused = 0
  for (let seed = 1; seed <= 150 && broken === ''; seed++) {
    const draw = seeded(seed)
    const pick = (below: number): number => Math.floor(draw() * below)
    const door = aDoor(most)
    const acts: Ran[] = []
    for (let burst = 0; burst < 8 && broken === ''; burst++) {
      await settled()
      for (let n = 0; n < 4 && broken === ''; n++) {
        const of = [...new Set(Array.from({ length: 1 + pick(3) }, () => NAMES[pick(NAMES.length)]!))]
        const weighs: Weight = pick(3) === 0 ? WEIGHTLESS : { words: pick(2) === 0 ? 0 : 1 + pick(40), pictures: pick(2) === 0 ? 0 : 1 + pick(60) }
        const fitsIn = (has: number, more: number, bound: number): boolean => more === 0 || has === 0 || has + more <= bound
        const expected = of.every(name => {
          const holders = acts.filter(act => act.taken && act.ended === 0 && act.of.includes(name))
          const sum = (read: (weight: Weight) => number): number => holders.reduce((total, act) => total + read(act.weighs), 0)
          return holders.length < most.acts && fitsIn(sum(weight => weight.words), weighs.words, most.words) && fitsIn(sum(weight => weight.pictures), weighs.pictures, most.pictures)
        })
        const act = door.takes(`act ${acts.length + 1}`, of, { ms: 1 + pick(4), hops: pick(4), ...(pick(10) === 0 ? { fails: 'rejects' as const } : {}) }, weighs)
        if (act.taken !== expected) broken = `seed ${seed}: ${j(act)} was ${act.taken ? 'taken' : 'refused'} where the bounds say ${expected ? 'taken' : 'refused'}`
        acts.push(act)
      }
    }
    await door.idle()
    await settled()
    drawn += acts.length
    refused += acts.filter(act => !act.taken).length
    const ranThough = acts.find(act => !act.taken && act.begun > 0)
    const unrun = acts.find(act => act.taken && act.ended === 0)
    const took = acts.filter(act => act.taken)
    const crossed = took.flatMap((later, n) => took.slice(0, n).flatMap(earlier => (earlier.of.some(name => later.of.includes(name)) && earlier.ended > later.begun ? [[earlier, later]] : [])))[0]
    if (broken !== '') continue
    if (ranThough !== undefined) broken = `seed ${seed}: ${j(ranThough)} was refused and ran`
    else if (unrun !== undefined) broken = `seed ${seed}: ${j(unrun)} was taken and never ran`
    else if (crossed !== undefined) broken = `seed ${seed}: ${j(crossed)} share a name and the later began before the earlier ended`
  }
  check(
    'drawn 150 times, each from a seed: 32 acts in bursts of four that name one to three of three chats and two lines, with weights of words and pictures of their own, each lasting a wait of its own and one in ten failing, against small bounds; every act is taken or refused exactly as the three bounds say of what its names hold at that moment, a refused act never runs, every act taken runs, and of any two taken that share a name the one heard first has ended before the other begins',
    broken === '' && drawn === 4800 && refused > 200 && refused < 4000,
    broken === '' ? j({ drawn, refused }) : broken,
  )
}

type Call = { readonly chat?: string; readonly words: string; readonly takesMs: number; readonly fails?: true }

function aDaemon() {
  const begun: string[] = []
  const inAChat = new Map<string, number>()
  let now = 0
  let mostAtOnce = 0
  let mostInOneChat = 0
  const rpc = (async (req: { clientMessageId: string; targetSessionId?: string; takesMs: number; fails?: true }) => {
    const chat = req.targetSessionId
    begun.push(req.clientMessageId)
    now += 1
    mostAtOnce = Math.max(mostAtOnce, now)
    if (chat !== undefined) {
      inAChat.set(chat, (inAChat.get(chat) ?? 0) + 1)
      mostInOneChat = Math.max(mostInOneChat, inAChat.get(chat) ?? 0)
    }
    await after(req.takesMs)
    now -= 1
    if (chat !== undefined) inAChat.set(chat, (inAChat.get(chat) ?? 1) - 1)
    if (req.fails) throw new Error(`the daemon failed on ${req.clientMessageId}`)
    return { ok: true, heard: req.clientMessageId }
  }) as unknown as ProfileRpc
  const door = atMostAtOnce(rpc, AT_ONCE)
  const says = (call: Call): Promise<string> =>
    (door({ op: 'sessionDispatch', clientMessageId: call.words, takesMs: call.takesMs, ...(call.fails ? { fails: true } : {}), ...(call.chat === undefined ? {} : { targetSessionId: call.chat }) } as never) as unknown as Promise<{ heard: string }>).then(
      answer => answer.heard,
      error => `refused: ${(error as Error).message}`,
    )
  return { says, begun, most: () => ({ atOnce: mostAtOnce, inOneChat: mostInOneChat }) }
}

console.log('what the door asks of its daemon waits for a place')
{
  const daemon = aDaemon()
  const asks = Array.from({ length: 40 }, (_, n) => ({ words: `ask ${n + 1}`, takesMs: 3 }))
  const answers = await Promise.all(asks.map(daemon.says))
  check(
    'forty calls made together: eight are out at once and never more, they reach the daemon in the order made, and each caller hears its own answer',
    daemon.most().atOnce === AT_ONCE && j(daemon.begun) === j(asks.map(ask => ask.words)) && j(answers) === j(asks.map(ask => ask.words)),
    j({ most: daemon.most(), answers: answers.slice(0, 10) }),
  )
}
{
  const daemon = aDaemon()
  const failing = Array.from({ length: AT_ONCE }, (_, n) => ({ words: `fails ${n + 1}`, takesMs: 2, fails: true as const }))
  const behind = Array.from({ length: AT_ONCE * 2 }, (_, n) => ({ words: `after ${n + 1}`, takesMs: 2 }))
  const answers = await Promise.all([...failing, ...behind].map(daemon.says))
  check(
    'a call the daemon fails is refused to its own caller and gives its place back: every call behind it is made and answered',
    j(answers) === j([...failing.map(call => `refused: the daemon failed on ${call.words}`), ...behind.map(call => call.words)]) && daemon.most().atOnce === AT_ONCE,
    j({ answers, most: daemon.most() }),
  )
}
{
  const daemon = aDaemon()
  const turn = turnsOf(ROOMY)
  const lines = Array.from({ length: 300 }, (_, n) => ({ chat: `chat ${n % 30}`, words: `chat ${n % 30} line ${Math.floor(n / 30) + 1}`, takesMs: (n * 11) % 7 }))
  const answers: string[] = []
  await Promise.all(
    lines.map(
      line =>
        new Promise<void>(answered => {
          turn([line.chat], WEIGHTLESS, async () => {
            await after((line.takesMs * 3) % 4)
            answers.push(await daemon.says(line))
            answered()
          })
        }),
    ),
  )
  const orderIn = (chat: string): string[] => daemon.begun.filter(words => words.startsWith(`${chat} `))
  check(
    'the two as the door joins them, ten lines for each of thirty chats heard together and each staged for a time of its own before its call: never more than eight calls are out at once, eight are, never two for one chat, and each chat’s lines reach the daemon in the order heard',
    answers.length === 300 && j(daemon.most()) === j({ atOnce: AT_ONCE, inOneChat: 1 }) && Array.from({ length: 30 }, (_, chat) => `chat ${chat}`).every(chat => j(orderIn(chat)) === j(Array.from({ length: 10 }, (_, n) => `${chat} line ${n + 1}`))),
    j({ most: daemon.most(), ofTheFirst: orderIn('chat 0'), answers: answers.length }),
  )
}

console.log(failures === 0 ? '\nprove-phone-door-turns: ALL LAWS HOLD' : `\nprove-phone-door-turns: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
