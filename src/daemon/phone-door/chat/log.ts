import { statSync } from 'node:fs'
import type { SessionAskSettlementV1 } from '../../../engine/connector/seatProjections.js'
import { startImmediate } from '../../../platform/async/timers.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import type { ChatFacts, LiveAsk } from '../seam.js'
import type { LastLine } from '../wire/directory.ts'
import type { Within } from '../wire/frames.ts'
import type { DeviceId } from '../wire/pairing.ts'
import { entry as entryShape, wordsOf, type AskId, type Entry, type SentPrompt, type Settler, type WholeRow } from '../wire/session.ts'
import { createProjection, type Logged, MISSING_INPUT, promptAgain, type PromptPlace, replyAgain, type ReplyPlace, type Said, wordsAloneOf } from './entries.js'
import { addWholeLine, wholeLinesOf } from './journal.js'
import type { Known, LastPlace, ReadThrough } from './known.js'
import { readTranscript, recordAt } from './records.js'

const SLICE_BYTES = 1024 * 1024
const TEXTS_KEPT = 256
const LEAST_AT_MOST = 1000
const BY_PHONE = 'phone:'

export type AsksHeard = { readonly open: readonly LiveAsk[]; readonly settled: readonly SessionAskSettlementV1[]; readonly unwaited: ReadonlySet<string> }

export type WindowStart = { readonly first: number; readonly within?: Within }

export type LineFate = { readonly fate: 'waits' | 'taken_back'; readonly text: string } | { readonly fate: 'taken' | 'lost' }

export type ChatLog = {
  head(): number
  entry(n: number): Logged | undefined
  facts(mark: number): ChatFacts | null
  kept(mark: number): Known | null
  baseline(): number
  rebased(seen: ReplyPlace | null): number
  turn(): string | null
  openAsk(requestId: string): Logged | undefined
  missingInput(requestId: string): string | undefined
  holdsText(message: string, block: number): boolean
  window(least: number, waiting: ReadonlySet<string>): WindowStart
  page(before: number, least: number): WindowStart
  read(): Promise<number>
  asked(heard: AsksHeard): number
  fromItsTranscript(): boolean
  readThrough(): ReadSpan | null
  line(id: string): LineFate | null
  begunBy(): string | null | undefined
}

export type ReadSpan = { readonly from: number; readonly to: number }

export type Reading = { readonly whole: boolean; readonly since: string; readonly known?: Known }

type Placed = { readonly after: number; readonly at: string; readonly entry: Entry }

type Stat = { readonly size: number; readonly ino: number; readonly mtime: number }

type Spoken = { readonly line: LastLine; readonly said: Said }

type Turn = { readonly taken: Promise<void>; readonly take: () => void }

const TAKEN: LineFate = { fate: 'taken' }
const LOST: LineFate = { fate: 'lost' }
const turnsAsked = { followed: [] as Turn[], firstReads: [] as Turn[] }
let turnsRunning = false

function nextTurn(): void {
  const next = turnsAsked.followed.shift() ?? turnsAsked.firstReads.shift()
  if (next === undefined) {
    turnsRunning = false
    return
  }
  startImmediate(nextTurn)
  next.take()
}

function sliceTurn(followed: boolean, goesOn: boolean): Turn {
  let take = (): void => {}
  const turn: Turn = { taken: new Promise(resolve => (take = resolve)), take: () => take() }
  if (followed) turnsAsked.followed.push(turn)
  else if (goesOn) turnsAsked.firstReads.unshift(turn)
  else turnsAsked.firstReads.push(turn)
  if (!turnsRunning) {
    turnsRunning = true
    startImmediate(nextTurn)
  }
  return turn
}

function ahead(turn: Turn): void {
  const at = turnsAsked.firstReads.indexOf(turn)
  if (at < 0) return
  turnsAsked.firstReads.splice(at, 1)
  turnsAsked.followed.push(turn)
}

function statOf(path: string): Stat | null {
  try {
    const { size, ino, mtimeMs } = statSync(path)
    return { size, ino, mtime: mtimeMs }
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return null
  }
}

function sameStat(one: Stat | null, other: Stat | null): boolean {
  return one !== null && other !== null && one.size === other.size && one.ino === other.ino && one.mtime === other.mtime
}

function youSaid(prompt: SentPrompt, said: PromptPlace): Spoken {
  return { line: { from: 'you', text: wordsOf(prompt), at: prompt.sent_at }, said }
}

function mercurySaid(text: string, at: string, said: ReplyPlace): Spoken {
  return { line: { from: 'mercury', text, at }, said }
}

function later(place: ReplyPlace, than: ReplyPlace): boolean {
  return place.record > than.record || (place.record === than.record && place.reply > than.reply)
}

function placedOf(line: string): Placed | null {
  try {
    const row = JSON.parse(line) as { after?: unknown; at?: unknown; entry?: unknown }
    const read = entryShape(row.entry, 'entry')
    return read.ok && (read.value.is === 'ask' || read.value.is === 'settled') && typeof row.after === 'number' && typeof row.at === 'string' ? { after: row.after, at: row.at, entry: read.value } : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function placedIn(order: string): Placed[] {
  let lines: string[] = []
  try {
    lines = wholeLinesOf(order)
  } catch (error) {
    passedOver(error)
  }
  return lines.flatMap(line => {
    const placed = placedOf(line)
    return placed === null ? [] : [placed]
  })
}

function countAtMost(ascending: readonly number[], limit: number): number {
  let low = 0
  let high = ascending.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (ascending[middle]! <= limit) low = middle + 1
    else high = middle
  }
  return low
}

function lastAtMost(ascending: readonly number[], limit: number): number {
  return ascending[countAtMost(ascending, limit) - 1] ?? 0
}

function settledEntry(ask: string, how: SessionAskSettlementV1 | undefined): Entry {
  const device = how?.how === 'answered' && how.by?.startsWith(BY_PHONE) === true ? how.by.slice(BY_PHONE.length) : ''
  const by: Settler = how === undefined || how.how === 'withdrawn' ? { kind: 'turn_end' } : how.how === 'expired' ? { kind: 'timeout' } : device === '' ? { kind: 'terminal' } : { kind: 'phone', device: device as DeviceId }
  return {
    is: 'settled',
    ask: ask as AskId,
    by,
    answer: how?.allow === true ? { outcome: 'allow' } : { outcome: 'deny', ...(how?.message === undefined ? {} : { message: how.message }) },
  }
}

function shaped(entry: Entry): Entry {
  const read = entryShape(entry, 'entry')
  return read.ok ? read.value : entry
}

function keptOnDisk(entry: Entry): Entry {
  if (entry.is === 'ask') {
    const { kind, tool_use_id, tool_name, agent_id } = entry.request
    return { ...entry, request: { kind, tool_use_id, tool_name, input: {}, ...(agent_id === undefined ? {} : { agent_id }) } }
  }
  if (entry.is === 'settled') return { ...entry, answer: { outcome: entry.answer.outcome } }
  return entry
}

export function openChatLog(session: string, transcript: string, order: string, heardNow: () => AsksHeard, readAs: Reading): ChatLog {
  const projection = createProjection(session)
  const since = Date.parse(readAs.since)
  const entries: Logged[] = []
  let journalRead: Placed[] | null = null
  const journal = (): Placed[] => (journalRead ??= placedIn(order))
  const openAsks = new Map<string, number>()
  const waitingLines = new Map<string, number>()
  const leadIns: number[] = []
  const turnStarts: number[] = []
  const turns: Within[] = []
  const outcomes: number[] = []
  const rested: number[] = []
  const callsOpen = new Set<string>()
  const answers: number[] = []
  const answerSaid: ReplyPlace[] = []
  const lines = new Map<string, LineFate>()
  const inputMissing = new Map<string, string>()
  const waiting = new Map<string, LiveAsk>()
  const unnamedOpen = new Set<string>()
  const unnamedKnown = new Set<string>()
  const texts = new Set<string>()
  const textKey = (message: string, block: number): string => `${block} ${message}`
  let placed = 0
  let fromTranscript = 0
  let offset = 0
  let count = 0
  let before = 0
  let last: Spoken | null = null
  let stat: Stat | null = null
  let standing: Known | null = null
  let stale = false
  let readWhole = false
  let runFrom: number | null = null
  let readFrom: number | null = null
  let active = false
  let waitsFor: Turn | null = null
  let caughtUp = false
  let reading: Promise<number> | null = null
  let again = false
  let heardEarly: AsksHeard | null = null
  let unwaited: ReadonlySet<string> = new Set()

  const turned = (n: number, at: string, row: WholeRow): void => {
    if (row.type === 'tool_call') callsOpen.add(row.call_id)
    if (row.type === 'tool_result') callsOpen.delete(row.call_id)
    if (row.type === 'outcome') outcomes.push(n)
    if (row.type === 'turn' && row.state === 'started') {
      let leadIn = n
      while (leadIn > 1 && entries[leadIn - 2]!.entry.is !== 'row') leadIn -= 1
      leadIns.push(leadIn)
      turnStarts.push(n)
      turns.push({ turn: row.turn_id, n, at })
    }
    if (row.type === 'outcome' || row.type === 'turn') callsOpen.clear()
  }

  const append = (at: string, entry: Entry, said?: Said): void => {
    count += 1
    const n = count
    if (Date.parse(at) <= since) before = n
    if (entry.is === 'prompt' && said !== undefined && 'first' in said) last = youSaid(entry.prompt, said)
    if (entry.is === 'queued') lines.set(entry.prompt.id, { fate: 'waits', text: wordsAloneOf(entry.prompt) })
    if (entry.is === 'prompt') lines.set(entry.prompt.id, TAKEN)
    if (entry.is === 'withdrawn') {
      const was = lines.get(entry.id)
      lines.set(entry.id, entry.why === 'taken_back' ? { fate: 'taken_back', text: was?.fate === 'waits' ? was.text : '' } : LOST)
    }
    const answer = said !== undefined && 'reply' in said && entry.is === 'row' && entry.row.type === 'text' && entry.row.parent_call_id === undefined
    if (answer) {
      last = mercurySaid(entry.row.text, at, said)
      answers.push(n)
      answerSaid.push(said)
    }
    if (!readAs.whole) return
    entries.push({ n, at, entry })
    if (entry.is === 'ask') openAsks.set(entry.id, n)
    if (entry.is === 'settled') openAsks.delete(entry.ask)
    if (entry.is === 'queued') waitingLines.set(entry.prompt.id, n)
    if (entry.is === 'withdrawn') waitingLines.delete(entry.id)
    if (entry.is === 'prompt') waitingLines.delete(entry.prompt.id)
    if (entry.is === 'row') turned(n, at, entry.row)
    if (callsOpen.size === 0) rested.push(n)
    if (!answer) return
    texts.add(textKey(entry.row.message_id, entry.row.block))
    if (texts.size > TEXTS_KEPT) texts.delete(texts.values().next().value!)
  }

  let heardHere: AsksHeard | null = null
  const heardOnce = (): AsksHeard => (heardHere ??= heardNow())

  const fromTheOwner = (entry: Entry): Entry => {
    if (entry.is === 'settled') {
      const told = heardOnce().settled.find(settled => settled.requestId === entry.ask)
      return told === undefined ? entry : shaped(settledEntry(entry.ask, told))
    }
    if (entry.is !== 'ask') return entry
    const input = projection.inputOf(entry.request.tool_use_id)
    if (input !== undefined) return { ...entry, request: { ...entry.request, input } }
    const live = heardOnce().open.find(ask => ask.id === entry.id)
    if (live !== undefined) return shaped({ ...entry, request: live.request })
    inputMissing.set(entry.id, entry.request.tool_name)
    return { ...entry, request: { ...entry.request, description: MISSING_INPUT } }
  }

  const place = (): void => {
    for (let line = journal()[placed]; line !== undefined && line.after <= fromTranscript; line = journal()[placed]) {
      placed += 1
      append(line.at, fromTheOwner(line.entry))
      if (line.entry.is === 'ask') {
        unnamedOpen.add(line.entry.id)
        unnamedKnown.add(line.entry.id)
      }
      if (line.entry.is === 'settled') unnamedOpen.delete(line.entry.ask)
    }
  }

  const write = (entry: Entry): boolean => {
    const line = JSON.stringify({ after: fromTranscript, at: new Date().toISOString(), entry: keptOnDisk(entry) })
    const read = placedOf(line)
    if (read === null) return false
    try {
      addWholeLine(order, line)
    } catch (error) {
      passedOver(error)
      return false
    }
    journal().push(read)
    place()
    return true
  }

  const admit = (): void => {
    for (const [id, ask] of waiting) {
      if (ask.request.agent_id === undefined && !unwaited.has(id) && !projection.holdsCall(ask.request.tool_use_id)) continue
      waiting.delete(id)
      write({ is: 'ask', id: ask.id, expires: ask.expires, request: ask.request })
    }
  }

  const asked = (heard: AsksHeard): number => {
    if (!caughtUp || standing !== null) {
      heardEarly = heard
      stale ||= standing !== null && heard.open.length > 0
      return 0
    }
    const was = count
    heardHere = heard
    unwaited = heard.unwaited
    const now = new Map(heard.open.map(ask => [ask.id as string, ask]))
    const how = (id: string): SessionAskSettlementV1 | undefined => heard.settled.find(told => told.requestId === id)
    for (const id of [...unnamedOpen]) {
      if (!now.has(id)) write(settledEntry(id, how(id)))
    }
    for (const [id, ask] of [...waiting]) {
      if (now.has(id)) continue
      waiting.delete(id)
      const told = how(id)
      if (told !== undefined && write({ is: 'ask', id: ask.id, expires: ask.expires, request: ask.request })) write(settledEntry(id, told))
    }
    for (const [id, ask] of now) {
      if (!unnamedKnown.has(id) && !waiting.has(id)) waiting.set(id, ask)
    }
    admit()
    heardHere = null
    return count - was
  }

  const spokenAgain = ({ at, said }: LastPlace): Spoken | null => {
    const record = recordAt(transcript, said.record, said.bytes)
    if (record === null) return null
    if ('first' in said) {
      const prompt = promptAgain(session, record, said, at)
      return prompt === null ? null : youSaid(prompt, said)
    }
    const text = replyAgain(record, said)
    return text === null ? null : mercurySaid(text, at, said)
  }

  const standIn = (): boolean => {
    const known = readAs.known
    const kept = known?.read ?? null
    if (known === undefined || kept === null) return false
    const now = statOf(transcript)
    if (!sameStat(now, kept) || journal().length !== kept.journal || (heardEarly ?? heardNow()).open.length > 0) return false
    const spoken = kept.last === null ? null : spokenAgain(kept.last)
    if (kept.last !== null && spoken === null) return false
    standing = known
    heardEarly = null
    stat = now
    count = known.head
    before = kept.before
    last = spoken
    return true
  }

  const through = (): ReadThrough | null => {
    if (standing !== null) return standing.read
    if (!caughtUp || !readWhole || stat === null || unnamedOpen.size > 0 || waiting.size > 0 || projection.asking()) return null
    return { ...stat, journal: journal().length, before, first: projection.firstLine(), last: last === null ? null : { at: last.line.at, said: last.said } }
  }

  const factsAt = (mark: number): ChatFacts | null => {
    if (standing === null) return caughtUp ? { head: count, last: last?.line ?? null, unread: answers.length - countAtMost(answers, mark) } : null
    if (mark === standing.mark) return { head: count, last: last?.line ?? null, unread: standing.unread }
    stale = true
    return null
  }

  const readAll = async (): Promise<number> => {
    if (standing !== null) {
      if (!stale && sameStat(statOf(transcript), stat)) return 0
      standing = null
      stale = false
      active = true
      caughtUp = false
      count = 0
      before = 0
      last = null
    }
    const turn = async (goesOn: boolean): Promise<void> => {
      waitsFor = sliceTurn(readAs.whole || caughtUp || active, goesOn)
      await waitsFor.taken
      waitsFor = null
    }
    await turn(false)
    if (!caughtUp && !readAs.whole && !active && standIn()) {
      caughtUp = true
      return count
    }
    const was = count
    heardHere = null
    do {
      again = false
      stat = statOf(transcript)
      place()
      for (;;) {
        const read = readTranscript(transcript, offset, SLICE_BYTES)
        if (runFrom === null || read.first > offset) runFrom = Math.max(offset, read.first)
        offset = read.next
        for (const record of read.records) {
          for (const entered of projection.take(record)) {
            fromTranscript += 1
            append(entered.at, entered.entry, entered.said)
            place()
          }
        }
        if (!read.more) {
          readWhole = (read.whole && runFrom === 0) || (!read.there && (readAs.known?.head ?? 0) === 0 && journal().length === 0)
          readFrom = read.ended && read.first >= runFrom ? runFrom : readWhole ? 0 : null
          break
        }
        await turn(true)
      }
    } while (again)
    if (caughtUp) admit()
    else {
      caughtUp = true
      const heard = heardEarly ?? heardNow()
      heardEarly = null
      asked(heard)
    }
    heardHere = null
    return count - was
  }

  const firstOf = (last: number, asked: number): number => {
    const least = Math.min(LEAST_AT_MOST, Math.max(1, asked))
    const near = Math.max(1, last - least + 1)
    const far = Math.max(1, last - 2 * least + 1)
    const betweenTurns = lastAtMost(leadIns, near)
    if (betweenTurns >= far) return betweenTurns
    if (far === 1) return 1
    const atRest = lastAtMost(rested, near - 1) + 1
    return atRest >= far ? atRest : near
  }

  const startAt = (first: number): WindowStart => {
    const begun = turns[countAtMost(turnStarts, first - 1) - 1]
    return begun === undefined || lastAtMost(outcomes, first - 1) > begun.n ? { first } : { first, within: begun }
  }

  return {
    window(least, waiting) {
      const open = [...openAsks.values()]
      for (const [line, n] of waitingLines) {
        if (waiting.has(line)) open.push(n)
      }
      return startAt(Math.min(firstOf(count, least), ...open))
    },
    page: (until, least) => startAt(until <= 1 ? 1 : firstOf(until - 1, least)),
    head: () => count,
    entry: n => entries[n - 1],
    facts: factsAt,
    kept(mark) {
      const facts = factsAt(mark)
      return facts === null ? null : { mark, seen: standing !== null ? standing.seen : (answerSaid[countAtMost(answers, mark) - 1] ?? null), head: facts.head, unread: facts.unread, read: through() }
    },
    baseline: () => before,
    rebased(seen) {
      let low = 0
      let high = answerSaid.length
      while (low < high) {
        const middle = (low + high) >> 1
        if (seen === null || later(answerSaid[middle]!, seen)) high = middle
        else low = middle + 1
      }
      return low < answers.length ? answers[low]! - 1 : count
    },
    turn: () => projection.turn(),
    openAsk: requestId => {
      const n = openAsks.get(requestId)
      return n === undefined ? undefined : entries[n - 1]
    },
    missingInput: requestId => projection.missingInput(requestId) ?? inputMissing.get(requestId),
    holdsText: (message, block) => texts.has(textKey(message, block)),
    read() {
      if (reading !== null) {
        again = true
        return reading
      }
      const flight = readAll().finally(() => {
        reading = null
      })
      reading = flight
      return flight
    },
    asked,
    fromItsTranscript() {
      if (caughtUp && standing === null) return true
      active = true
      stale = standing !== null
      if (waitsFor !== null) ahead(waitsFor)
      return false
    },
    readThrough: () => (caughtUp && standing === null && readFrom !== null ? { from: readFrom, to: offset } : null),
    line: id => lines.get(id) ?? null,
    begunBy: () => (caughtUp && standing === null && readWhole ? projection.firstLine() : readAs.known?.read?.first),
  }
}
