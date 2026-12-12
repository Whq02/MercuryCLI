import { startImmediate } from '../../../platform/async/timers.js'
import type { ChatFacts } from '../seam.js'
import type { LastLine } from '../wire/directory.ts'
import { wordsOf } from '../wire/session.ts'
import { createProjection, type Logged } from './entries.js'
import { readTranscript } from './records.js'

const SLICE_BYTES = 1024 * 1024
const TEXTS_KEPT = 256

export type ChatLog = {
  head(): number
  entry(n: number): Logged | undefined
  facts(): ChatFacts
  turn(): string | null
  holdsText(message: string, block: number): boolean
  read(): Promise<number>
  watchedBy(count: number): boolean
}

function breathe(): Promise<void> {
  return new Promise(resolve => startImmediate(resolve))
}

export function openChatLog(session: string, transcript: string): ChatLog {
  const projection = createProjection(session)
  const entries: Logged[] = []
  let offset = 0
  let last: LastLine | null = null
  let unread = 0
  let watchers = 0
  let caughtUp = false
  let reading: Promise<number> | null = null
  let again = false
  const texts = new Set<string>()
  const textKey = (message: string, block: number): string => `${block} ${message}`

  const note = (logged: Logged): void => {
    const entry = logged.entry
    if (entry.is === 'prompt') {
      last = { from: 'you', text: wordsOf(entry.prompt), at: entry.prompt.sent_at }
      return
    }
    if (entry.is !== 'row' || entry.row.type !== 'text' || entry.row.parent_call_id !== undefined) return
    last = { from: 'mercury', text: entry.row.text, at: logged.at }
    texts.add(textKey(entry.row.message_id, entry.row.block))
    if (texts.size > TEXTS_KEPT) texts.delete(texts.values().next().value!)
    if (caughtUp && watchers === 0) unread += 1
  }

  const readAll = async (): Promise<number> => {
    const before = entries.length
    do {
      again = false
      for (;;) {
        const read = readTranscript(transcript, offset, SLICE_BYTES)
        offset = read.next
        for (const record of read.records) {
          for (const entered of projection.take(record)) {
            const logged = { n: entries.length + 1, at: entered.at, entry: entered.entry }
            entries.push(logged)
            note(logged)
          }
        }
        if (!read.more) break
        await breathe()
      }
    } while (again)
    caughtUp = true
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
    watchedBy(count) {
      watchers = count
      if (count === 0 || unread === 0) return false
      unread = 0
      return true
    },
  }
}
