import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import type { ChatId } from '../wire/directory.ts'

const KNOWN = 'facts.json'

export type Known = { readonly mark: number; readonly head: number; readonly unread: number }

export type KnownFacts = {
  readonly since: string
  of(chat: ChatId): Known | undefined
  keep(chat: ChatId, known: Known): void
  drop(chat: ChatId): void
}

type Kept = { readonly since: string; readonly chats: ReadonlyMap<string, Known> }

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

function knownOf(value: unknown): Known | undefined {
  const read = value as Partial<Record<keyof Known, unknown>> | null
  return typeof read === 'object' && read !== null && count(read.mark) && count(read.head) && count(read.unread) ? { mark: read.mark, head: read.head, unread: read.unread } : undefined
}

function readKept(path: string): Kept | null {
  try {
    const read = JSON.parse(readFileSync(path, 'utf8')) as { since?: unknown; chats?: unknown }
    if (typeof read.since !== 'string' || Number.isNaN(Date.parse(read.since))) return null
    const entries = typeof read.chats === 'object' && read.chats !== null ? Object.entries(read.chats) : []
    return {
      since: read.since,
      chats: new Map(entries.flatMap(([chat, value]) => {
        const known = knownOf(value)
        return known === undefined ? [] : [[chat, known] as const]
      })),
    }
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

  const publish = (): void => {
    const onDisk = readKept(path)
    for (const [chat, facts] of known) {
      const there = onDisk?.chats.get(chat)
      if (there !== undefined && there.mark > facts.mark) known.set(chat, { ...facts, mark: there.mark })
    }
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      publishAtomicSync(path, `${JSON.stringify({ since: onDisk?.since ?? since, chats: Object.fromEntries(known) })}\n`, { mode: 0o600 })
    } catch (error) {
      passedOver(error)
    }
  }

  if (found === null) publish()

  return {
    since,
    of: chat => known.get(chat),
    keep(chat, facts) {
      const was = known.get(chat)
      const kept = was === undefined || was.mark <= facts.mark ? facts : { ...facts, mark: was.mark }
      if (was !== undefined && was.mark === kept.mark && was.head === kept.head && was.unread === kept.unread) return
      known.set(chat, kept)
      publish()
    },
    drop(chat) {
      if (known.delete(chat)) publish()
    },
  }
}
