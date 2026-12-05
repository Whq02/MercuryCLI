import { passedOver } from '../../../platform/errors/passedOver.js'
import type { SignInKeeper } from './signIn.js'

const MOST_ENTRIES = 32
const MOST_BYTES = 64 * 1024 * 1024

interface Held {
  value: unknown
  bytes: number
  drop?: () => void
}

export function keeper(): SignInKeeper & { empty(): void } {
  const held = new Map<string, Held>()
  let bytes = 0
  const out = (key: string): void => {
    const entry = held.get(key)
    if (entry === undefined) return
    held.delete(key)
    bytes -= entry.bytes
    try {
      entry.drop?.()
    } catch (error) {
      passedOver(error)
    }
  }
  return {
    take: <T>(key: string): T | undefined => {
      const entry = held.get(key)
      if (entry === undefined) return undefined
      held.delete(key)
      held.set(key, entry)
      return entry.value as T
    },
    keep: (key, value, how) => {
      out(key)
      const weight = how?.bytes !== undefined && how.bytes > 0 ? how.bytes : 0
      held.set(key, { value, bytes: weight, ...(how?.drop !== undefined ? { drop: how.drop } : {}) })
      bytes += weight
      while (held.size > MOST_ENTRIES) out(held.keys().next().value!)
      for (const [name, entry] of held) {
        if (bytes <= MOST_BYTES) break
        if (entry.bytes > 0) out(name)
      }
    },
    drop: out,
    empty: () => {
      for (const key of [...held.keys()]) out(key)
    },
  }
}
