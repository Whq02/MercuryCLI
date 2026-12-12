import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { isProcessAlive } from './ownerWatch.js'

export const CLIENT_PRESENCE_BEAT_MS = 10_000
const CLIENT_PRESENCE_STALE_MS = 3 * CLIENT_PRESENCE_BEAT_MS

export type ClientPresenceKind = 'screen' | 'client'

export function clientPresenceKindOf(raw: unknown): ClientPresenceKind | undefined {
  return raw === 'screen' || raw === 'client' ? raw : undefined
}
export type ClientPresenceVerdict = 'attached' | 'absent' | 'unknown'

interface ClientPresenceRow {
  pid: number
  kind: ClientPresenceKind
  seenAt: number
}

const rows = new Map<number, ClientPresenceRow>()
const waitingToKnow: Array<(now: number) => boolean> = []
let tableSince = Date.now()
let everNoted = false
let nextLook: NodeJS.Timeout | null = null

function lookAgainIn(ms: number | null): void {
  if (nextLook !== null) stopTimeout(nextLook)
  nextLook = ms === null ? null : startTimeout(() => clientPresenceLooksAgain(), ms)
  nextLook?.unref()
}

export function clientPresenceLooksAgain(now: number = Date.now()): void {
  const unknownFor = everNoted ? 0 : tableSince + CLIENT_PRESENCE_STALE_MS - now
  if (unknownFor > 0) return lookAgainIn(waitingToKnow.length > 0 ? unknownFor : null)
  const unjudged = waitingToKnow.splice(0).filter(judged => !judged(now))
  waitingToKnow.push(...unjudged)
  lookAgainIn(waitingToKnow.length > 0 ? CLIENT_PRESENCE_BEAT_MS : null)
}

export function whenClientPresenceIsKnown(judged: (now: number) => boolean, now: number = Date.now()): void {
  waitingToKnow.push(judged)
  clientPresenceLooksAgain(now)
}

export function noteClientPresence(pid: number, kind: ClientPresenceKind, now: number = Date.now()): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  rows.set(pid, { pid, kind, seenAt: now })
  if (everNoted) return
  everNoted = true
  clientPresenceLooksAgain(now)
}

function liveClients(now: number = Date.now(), alive: (pid: number) => boolean = isProcessAlive): ClientPresenceRow[] {
  const live: ClientPresenceRow[] = []
  for (const row of [...rows.values()]) {
    if (now - row.seenAt > CLIENT_PRESENCE_STALE_MS || !alive(row.pid)) {
      rows.delete(row.pid)
      continue
    }
    live.push(row)
  }
  return live
}

export function clientPresenceVerdict(now: number = Date.now(), alive: (pid: number) => boolean = isProcessAlive): ClientPresenceVerdict {
  if (liveClients(now, alive).length > 0) return 'attached'
  if (!everNoted && now - tableSince < CLIENT_PRESENCE_STALE_MS) return 'unknown'
  return 'absent'
}
