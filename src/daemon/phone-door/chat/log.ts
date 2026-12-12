import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SessionAskSettlementV1 } from '../../../engine/connector/seatProjections.js'
import { startImmediate } from '../../../platform/async/timers.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import type { ChatFacts, LiveAsk } from '../seam.js'
import type { LastLine } from '../wire/directory.ts'
import type { DeviceId } from '../wire/pairing.ts'
import { entry as entryShape, wordsOf, type AskId, type Entry, type Settler } from '../wire/session.ts'
import { createProjection, type Logged } from './entries.js'
import { readTranscript } from './records.js'

const SLICE_BYTES = 1024 * 1024
const TEXTS_KEPT = 256
const BY_PHONE = 'phone:'

export type AsksHeard = { readonly open: readonly LiveAsk[]; readonly settled: readonly SessionAskSettlementV1[] }

export type ChatLog = {
  head(): number
  entry(n: number): Logged | undefined
  facts(): ChatFacts
  turn(): string | null
  holdsText(message: string, block: number): boolean
  read(): Promise<number>
  asked(heard: AsksHeard): number
  watchedBy(count: number): boolean
}

type Placed = { readonly after: number; readonly at: string; readonly entry: Entry }

function breathe(): Promise<void> {
  return new Promise(resolve => startImmediate(resolve))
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
  let text = ''
  try {
    text = readFileSync(order, 'utf8')
  } catch (error) {
    passedOver(error)
  }
  return text.split('\n').flatMap(line => {
    const placed = line === '' ? null : placedOf(line)
    return placed === null ? [] : [placed]
  })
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

export function openChatLog(session: string, transcript: string, order: string, openNow: () => readonly LiveAsk[]): ChatLog {
  const projection = createProjection(session)
  const entries: Logged[] = []
  const journal = placedIn(order)
  const openAsks = new Set<string>()
  const knownAsks = new Set<string>()
  const waiting = new Map<string, LiveAsk>()
  const texts = new Set<string>()
  const textKey = (message: string, block: number): string => `${block} ${message}`
  let placed = 0
  let fromTranscript = 0
  let offset = 0
  let last: LastLine | null = null
  let unread = 0
  let watchers = 0
  let caughtUp = false
  let reading: Promise<number> | null = null
  let again = false
  let heardEarly: AsksHeard | null = null

  const append = (at: string, entry: Entry): void => {
    entries.push({ n: entries.length + 1, at, entry })
    if (entry.is === 'ask') {
      openAsks.add(entry.id)
      knownAsks.add(entry.id)
    }
    if (entry.is === 'settled') openAsks.delete(entry.ask)
    if (entry.is === 'prompt') last = { from: 'you', text: wordsOf(entry.prompt), at: entry.prompt.sent_at }
    if (entry.is !== 'row' || entry.row.type !== 'text' || entry.row.parent_call_id !== undefined) return
    last = { from: 'mercury', text: entry.row.text, at }
    texts.add(textKey(entry.row.message_id, entry.row.block))
    if (texts.size > TEXTS_KEPT) texts.delete(texts.values().next().value!)
    if (caughtUp && watchers === 0) unread += 1
  }

  const place = (): void => {
    for (let line = journal[placed]; line !== undefined && line.after <= fromTranscript; line = journal[placed]) {
      placed += 1
      append(line.at, line.entry)
    }
  }

  const write = (entry: Entry): boolean => {
    const line = JSON.stringify({ after: fromTranscript, at: new Date().toISOString(), entry })
    const read = placedOf(line)
    if (read === null) return false
    try {
      mkdirSync(dirname(order), { recursive: true, mode: 0o700 })
      appendFileSync(order, `${line}\n`, { mode: 0o600 })
    } catch (error) {
      passedOver(error)
      return false
    }
    journal.push(read)
    place()
    return true
  }

  const admit = (): void => {
    for (const [id, ask] of waiting) {
      if (ask.request.agent_id === undefined && !projection.holdsCall(ask.request.tool_use_id)) continue
      waiting.delete(id)
      write({ is: 'ask', id: ask.id, expires: ask.expires, request: ask.request })
    }
  }

  const asked = (heard: AsksHeard): number => {
    if (!caughtUp) {
      heardEarly = heard
      return 0
    }
    const before = entries.length
    const now = new Map(heard.open.map(ask => [ask.id as string, ask]))
    const how = (id: string): SessionAskSettlementV1 | undefined => heard.settled.find(told => told.requestId === id)
    for (const id of [...openAsks]) {
      if (!now.has(id)) write(settledEntry(id, how(id)))
    }
    for (const [id, ask] of [...waiting]) {
      if (now.has(id)) continue
      waiting.delete(id)
      const told = how(id)
      if (told !== undefined && write({ is: 'ask', id: ask.id, expires: ask.expires, request: ask.request })) write(settledEntry(id, told))
    }
    for (const [id, ask] of now) {
      if (!knownAsks.has(id) && !waiting.has(id)) waiting.set(id, ask)
    }
    admit()
    return entries.length - before
  }

  const readAll = async (): Promise<number> => {
    const before = entries.length
    do {
      again = false
      place()
      for (;;) {
        const read = readTranscript(transcript, offset, SLICE_BYTES)
        offset = read.next
        for (const record of read.records) {
          for (const entered of projection.take(record)) {
            fromTranscript += 1
            append(entered.at, entered.entry)
            place()
          }
        }
        if (!read.more) break
        await breathe()
      }
    } while (again)
    if (caughtUp) admit()
    else {
      caughtUp = true
      const heard = heardEarly ?? { open: openNow(), settled: [] }
      heardEarly = null
      asked(heard)
    }
    return entries.length - before
  }

  return {
    head: () => entries.length,
    entry: n => entries[n - 1],
    facts: () => ({ head: entries.length, last, unread }),
    turn: () => projection.turn(),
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
    watchedBy(count) {
      watchers = count
      if (count === 0 || unread === 0) return false
      unread = 0
      return true
    },
  }
}
