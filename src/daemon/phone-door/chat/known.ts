import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { errorMessage, isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { keepDamagedFileAsideSync } from '../../../platform/substrate/storeRecovery.js'
import type { ChatId } from '../wire/directory.ts'
import { isInstant } from '../wire/shape.ts'
import { LOG_VERSION, type ReplyPlace, type Said } from './entries.js'

const KNOWN = 'facts.json'
const VERSION_WHEN_NONE_IS_NAMED = '3'
const SINCE_IN_TEXT = /"since"\s*:\s*"([^"\\]+)"/
const CUTS_TRIED = 64
const EVERY_REPLY: ReplyPlace = { record: Number.MAX_SAFE_INTEGER, bytes: 0, reply: 0 }

export type LastPlace = { readonly at: string; readonly said: Said }

export type ReadThrough = { readonly size: number; readonly ino: number; readonly mtime: number; readonly journal: number; readonly before: number; readonly first: string | null; readonly last: LastPlace | null }

export type Known = { readonly mark: number; readonly seen: ReplyPlace | null; readonly head: number; readonly unread: number; readonly read: ReadThrough | null }

export type Moved = { readonly seen: ReplyPlace | null }

export type KnownFacts = {
  readonly since: string
  of(chat: ChatId): Known | undefined
  moved(chat: ChatId): Moved | undefined
  keep(chat: ChatId, known: Known): void
  drop(chat: ChatId): void
}

type Carried = Moved & { readonly as: unknown }

type Kept = { readonly since: string | null; readonly chats: ReadonlyMap<string, Known>; readonly moved: ReadonlyMap<string, Carried>; readonly damage: string | null }

type Fields<T> = Partial<Record<keyof T, unknown>> | null

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const fileId = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

function placeOf(value: unknown): ReplyPlace | null | undefined {
  if (value === null) return null
  const read = value as Fields<ReplyPlace>
  return typeof read === 'object' && read !== null && count(read.record) && count(read.bytes) && count(read.reply) ? { record: read.record, bytes: read.bytes, reply: read.reply } : undefined
}

function saidOf(value: unknown): Said | undefined {
  const read = value as Partial<Record<'record' | 'bytes' | 'reply' | 'first', unknown>> | null
  if (typeof read !== 'object' || read === null || !count(read.record) || !count(read.bytes)) return undefined
  if (typeof read.first === 'boolean') return { record: read.record, bytes: read.bytes, first: read.first }
  return count(read.reply) ? { record: read.record, bytes: read.bytes, reply: read.reply } : undefined
}

function lastOf(value: unknown): LastPlace | null | undefined {
  if (value === null) return null
  const read = value as Fields<LastPlace>
  if (typeof read !== 'object' || read === null || !isInstant(read.at)) return undefined
  const said = saidOf(read.said)
  return said === undefined ? undefined : { at: read.at, said }
}

function readThroughOf(value: unknown): ReadThrough | null {
  const read = value as Fields<ReadThrough>
  if (typeof read !== 'object' || read === null || !count(read.size) || !fileId(read.ino) || typeof read.mtime !== 'number' || !count(read.journal) || !count(read.before)) return null
  if (read.first !== null && typeof read.first !== 'string') return null
  const last = lastOf(read.last)
  return last === undefined ? null : { size: read.size, ino: read.ino, mtime: read.mtime, journal: read.journal, before: read.before, first: read.first, last }
}

function knownOf(value: unknown): Known | undefined {
  const read = value as (Fields<Known> & { version?: unknown }) | null
  if (typeof read !== 'object' || read === null || (read.version ?? VERSION_WHEN_NONE_IS_NAMED) !== LOG_VERSION || !count(read.mark) || !count(read.head) || !count(read.unread)) return undefined
  return { mark: read.mark, seen: placeOf(read.seen) ?? null, head: read.head, unread: read.unread, read: readThroughOf(read.read) }
}

function carriedOf(value: unknown): Carried | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const seen = placeOf((value as { seen?: unknown }).seen)
  return { seen: seen === undefined ? EVERY_REPLY : seen, as: value }
}

function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function wholePartOf(text: string): unknown {
  for (let cut = text.lastIndexOf('}'), tried = 0; cut >= 0 && tried < CUTS_TRIED; cut = text.lastIndexOf('}', cut - 1), tried++) {
    for (const closed of ['', '}', '}}']) {
      const read = jsonIn(`${text.slice(0, cut + 1)}${closed}`)
      if (read !== undefined) return read
    }
  }
  return undefined
}

function keptIn(text: string): Kept {
  const whole = jsonIn(text)
  const read = whole ?? wholePartOf(text)
  const held: { since?: unknown; chats?: unknown } = typeof read === 'object' && read !== null ? read : {}
  const named = typeof held.since === 'string' ? held.since : SINCE_IN_TEXT.exec(text)?.[1]
  const since = named !== undefined && !Number.isNaN(Date.parse(named)) ? named : null
  const listed = typeof held.chats === 'object' && held.chats !== null && !Array.isArray(held.chats)
  const chats = new Map<string, Known>()
  const moved = new Map<string, Carried>()
  let unkept = 0
  for (const [chat, value] of listed ? Object.entries(held.chats as object) : []) {
    const known = knownOf(value)
    const carried = known === undefined ? carriedOf(value) : undefined
    if (known !== undefined) chats.set(chat, known)
    else if (carried !== undefined) moved.set(chat, carried)
    else unkept += 1
  }
  const damage =
    whole === undefined ? 'it does not read as JSON'
    : since === null ? 'it does not say when the door was first on'
    : held.chats !== undefined && !listed ? 'its chats are not kept as a record'
    : unkept > 0 ? `${unkept} of its chats are not kept as a record`
    : null
  return { since, chats, moved, damage }
}

function textAt(path: string): string | Error | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    return isENOENT(error) ? null : error instanceof Error ? error : new Error(String(error))
  }
}

function keptAside(path: string, why: string, found: Kept | null): void {
  const marks = (found?.chats.size ?? 0) + (found?.moved.size ?? 0)
  const kept = `${marks} chat(s) keep their read marks${found === null || found.since === null ? ', and as the time the door was first on is lost with it, every other chat counts what it holds now as read' : ' and the time the door was first on is kept'}`
  try {
    const aside = keepDamagedFileAsideSync({ store: 'phone-door-facts', path, reason: why, by: 'rename', asideAt: stamp => `${path}.corrupt.${stamp}` })
    console.error(`[daemon] ${path}: what the phone’s door kept of the chats could not be used whole (${why}); the file is kept aside at ${aside} as it stood, ${kept}`)
  } catch (error) {
    console.error(`[daemon] ${path}: what the phone’s door kept of the chats could not be used whole (${why}) and could not be kept aside (${errorMessage(error)}); ${kept}`)
  }
}

export function knownFacts(folder: string): KnownFacts {
  const path = join(folder, 'chat', KNOWN)
  const text = textAt(path)
  const found = typeof text === 'string' ? keptIn(text) : null
  const damage = text instanceof Error ? `it could not be read: ${errorMessage(text)}` : (found?.damage ?? null)
  if (damage !== null) keptAside(path, damage, found)
  const since = found?.since ?? new Date().toISOString()
  const known = new Map(found?.chats ?? [])
  const moved = new Map(found?.moved ?? [])

  const unplaced = [...moved.values()].filter(carried => carried.seen === EVERY_REPLY).length
  if (unplaced > 0) console.error(`[daemon] the phone’s door found in ${path} the read marks of ${unplaced} chat(s) kept by another version of the log without a place in their transcripts, so each of those chats counts what it holds now as read`)

  const publish = (): void => {
    const there = textAt(path)
    const onDisk = typeof there === 'string' ? keptIn(there) : null
    for (const [chat, facts] of known) {
      const ahead = onDisk?.chats.get(chat)
      if (ahead !== undefined && ahead.mark > facts.mark) known.set(chat, { ...facts, mark: ahead.mark, seen: ahead.seen })
    }
    const chats = { ...Object.fromEntries([...moved].map(([chat, carried]) => [chat, carried.as])), ...Object.fromEntries([...known].map(([chat, facts]) => [chat, { version: LOG_VERSION, ...facts }])) }
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      publishAtomicSync(path, `${JSON.stringify({ since: onDisk?.since ?? since, chats })}\n`, { mode: 0o600 })
    } catch (error) {
      passedOver(error)
    }
  }

  if (text === null || damage !== null) publish()

  return {
    since,
    of: chat => known.get(chat),
    moved: chat => moved.get(chat),
    keep(chat, facts) {
      const was = known.get(chat)
      const kept = was === undefined || was.mark <= facts.mark ? facts : { ...facts, mark: was.mark, seen: was.seen }
      if (!moved.delete(chat) && isDeepStrictEqual(was, kept)) return
      known.set(chat, kept)
      publish()
    },
    drop(chat) {
      const dropped = known.delete(chat)
      if (moved.delete(chat) || dropped) publish()
    },
  }
}
