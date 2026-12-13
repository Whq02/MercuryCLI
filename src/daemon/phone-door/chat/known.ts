import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import type { ChatId } from '../wire/directory.ts'
import { isInstant } from '../wire/shape.ts'
import { LOG_VERSION, type ReplyPlace, type Said } from './entries.js'

const KNOWN = 'facts.json'
const VERSION_WHEN_NONE_IS_NAMED = '3'
const EVERY_REPLY: ReplyPlace = { record: Number.MAX_SAFE_INTEGER, bytes: 0, reply: 0 }

export type LastPlace = { readonly at: string; readonly said: Said }

export type ReadThrough = { readonly size: number; readonly ino: number; readonly mtime: number; readonly journal: number; readonly before: number; readonly last: LastPlace | null }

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

type Kept = { readonly since: string; readonly chats: ReadonlyMap<string, Known>; readonly moved: ReadonlyMap<string, Carried> }

type Fields<T> = Partial<Record<keyof T, unknown>> | null

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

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
  if (typeof read !== 'object' || read === null || !count(read.size) || !count(read.ino) || typeof read.mtime !== 'number' || !count(read.journal) || !count(read.before)) return null
  const last = lastOf(read.last)
  return last === undefined ? null : { size: read.size, ino: read.ino, mtime: read.mtime, journal: read.journal, before: read.before, last }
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

function readKept(path: string): Kept | null {
  try {
    const read = JSON.parse(readFileSync(path, 'utf8')) as { since?: unknown; chats?: unknown }
    if (typeof read.since !== 'string' || Number.isNaN(Date.parse(read.since))) return null
    const entries = typeof read.chats === 'object' && read.chats !== null ? Object.entries(read.chats) : []
    const chats = new Map<string, Known>()
    const moved = new Map<string, Carried>()
    for (const [chat, value] of entries) {
      const known = knownOf(value)
      const carried = known === undefined ? carriedOf(value) : undefined
      if (known !== undefined) chats.set(chat, known)
      else if (carried !== undefined) moved.set(chat, carried)
    }
    return { since: read.since, chats, moved }
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return null
  }
}

export function knownFacts(folder: string): KnownFacts {
  const path = join(folder, 'chat', KNOWN)
  const found = readKept(path)
  const since = found?.since ?? new Date().toISOString()
  const known = new Map(found?.chats ?? [])
  const moved = new Map(found?.moved ?? [])

  const unplaced = [...moved.values()].filter(carried => carried.seen === EVERY_REPLY).length
  if (unplaced > 0) console.error(`[daemon] the phone’s door found in ${path} the read marks of ${unplaced} chat(s) kept by another version of the log without a place in their transcripts, so each of those chats counts what it holds now as read`)

  const publish = (): void => {
    const onDisk = readKept(path)
    for (const [chat, facts] of known) {
      const there = onDisk?.chats.get(chat)
      if (there !== undefined && there.mark > facts.mark) known.set(chat, { ...facts, mark: there.mark, seen: there.seen })
    }
    const chats = { ...Object.fromEntries([...moved].map(([chat, carried]) => [chat, carried.as])), ...Object.fromEntries([...known].map(([chat, facts]) => [chat, { version: LOG_VERSION, ...facts }])) }
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      publishAtomicSync(path, `${JSON.stringify({ since: onDisk?.since ?? since, chats })}\n`, { mode: 0o600 })
    } catch (error) {
      passedOver(error)
    }
  }

  if (found === null) publish()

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
