import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import type { ChatFacts } from '../seam.js'
import type { ChatId, LastLine } from '../wire/directory.ts'

const KNOWN = 'facts.json'

export type Known = ChatFacts & { readonly seen: number }

export type KnownFacts = {
  of(chat: ChatId): Known | undefined
  keep(chat: ChatId, known: Known): void
  drop(chat: ChatId): void
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

function lastOf(value: unknown): LastLine | null | undefined {
  if (value === null) return null
  const line = value as Partial<LastLine> | undefined
  return typeof line === 'object' && (line.from === 'you' || line.from === 'mercury') && typeof line.text === 'string' && typeof line.at === 'string' ? { from: line.from, text: line.text, at: line.at } : undefined
}

function knownOf(value: unknown): Known | undefined {
  const read = value as Partial<Record<keyof Known, unknown>> | null
  if (typeof read !== 'object' || read === null || !count(read.seen) || !count(read.head) || !count(read.unread)) return undefined
  const last = lastOf(read.last)
  return last === undefined ? undefined : { seen: read.seen, head: read.head, unread: read.unread, last }
}

function readKnown(path: string): Map<string, Known> {
  try {
    const read = JSON.parse(readFileSync(path, 'utf8')) as unknown
    const entries = typeof read === 'object' && read !== null ? Object.entries(read) : []
    return new Map(entries.flatMap(([chat, value]) => {
      const known = knownOf(value)
      return known === undefined ? [] : [[chat, known] as const]
    }))
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return new Map()
  }
}

export function knownFacts(folder: string): KnownFacts {
  const path = join(folder, 'chat', KNOWN)
  const known = readKnown(path)
  let written = JSON.stringify(Object.fromEntries(known))

  const publish = (): void => {
    const text = JSON.stringify(Object.fromEntries(known))
    if (text === written) return
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      publishAtomicSync(path, `${text}\n`, { mode: 0o600 })
      written = text
    } catch (error) {
      passedOver(error)
    }
  }

  return {
    of: chat => known.get(chat),
    keep(chat, facts) {
      known.set(chat, facts)
      publish()
    },
    drop(chat) {
      if (known.delete(chat)) publish()
    },
  }
}
