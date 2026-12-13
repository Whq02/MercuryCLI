import type { PhoneLine } from './seam.ts'

const RESTS_AFTER_LOOKS = 3

export type HoldEnd = 'idle' | 'door-closed' | 'unpaired'
export type HoldSeen = 'works' | 'rests' | 'gone' | Exclude<HoldEnd, 'idle'>

export type Settled = { readonly stopped: readonly string[]; readonly unanswered: readonly string[] }

export type HoldNeeds = {
  readonly markAsOurs: (session: string, unlessHeldElsewhere: boolean, asOfRelease: number) => boolean
  readonly unmark: (session: string) => void
  readonly seen: (session: string) => HoldSeen
  readonly beat: (look: () => void) => () => void
  readonly serially: (run: () => Promise<void>) => Promise<void>
  readonly settle: (why: HoldEnd, sessions: readonly string[]) => Promise<Settled>
  readonly releasesOfTheHome: () => number | null
  readonly countRelease: () => void
  readonly tellTheOthers: (why: Exclude<HoldEnd, 'idle'>) => number
}

export type Released = Settled & { readonly heldElsewhere: number }

type ReleasedByKeeper = () => Exclude<HoldEnd, 'idle'> | null

export type PhoneHolds = {
  line(session: string, releasedByKeeper?: ReleasedByKeeper): PhoneLine
  servingKeeper(): boolean
  begin(): (session: string) => void
  look(): Promise<void>
  release(why: Exclude<HoldEnd, 'idle'>): Promise<Released>
  end(): void
}

type Token = { readonly live: () => boolean; readonly mark: (session: string, unlessHeldElsewhere: boolean) => boolean }

export function phoneHolds(needs: HoldNeeds): PhoneHolds {
  const held = new Map<string, { rested: number; provisional?: true; releasedByKeeper?: ReleasedByKeeper }>()
  const inFlight = new Map<string, number>()
  let releases = 0
  let ended = false
  let stopBeat: (() => void) | null = null

  const token = (): Token => {
    const mine = releases
    const home = needs.releasesOfTheHome()
    const live = (): boolean => !ended && mine === releases && home !== null
    return { live, mark: (session, unlessHeldElsewhere) => home !== null && live() && needs.markAsOurs(session, unlessHeldElsewhere, home) }
  }

  const beats = (): void => {
    const wanted = held.size > 0 && !ended
    if (wanted && stopBeat === null) stopBeat = needs.beat(() => void needs.serially(look))
    if (!wanted && stopBeat !== null) {
      stopBeat()
      stopBeat = null
    }
  }

  const letGo = (why: HoldEnd, sessions: readonly string[]): Promise<Settled> => {
    for (const session of sessions) {
      held.delete(session)
      needs.unmark(session)
    }
    beats()
    return needs.settle(why, sessions)
  }

  const look = async (): Promise<void> => {
    const ends = new Map<HoldEnd, string[]>()
    for (const [session, looks] of held) {
      const release = looks.releasedByKeeper?.() ?? null
      if (release === null && inFlight.has(session)) {
        looks.rested = 0
        continue
      }
      const seen = needs.seen(session)
      if (seen === 'gone') {
        held.delete(session)
        continue
      }
      looks.rested = seen === 'rests' ? looks.rested + 1 : 0
      const why = release ?? (seen === 'works' ? null : seen === 'rests' ? (looks.rested >= RESTS_AFTER_LOOKS ? 'idle' : null) : seen)
      if (why !== null) ends.set(why, [...(ends.get(why) ?? []), session])
    }
    for (const [why, sessions] of ends) await letGo(why, sessions)
    beats()
  }

  return {
    servingKeeper: () => !ended && [...held.values()].some(hold => hold.releasedByKeeper !== undefined),
    line(session, releasedByKeeper) {
      const mine = token()
      let open = mine.live()
      if (open) {
        inFlight.set(session, (inFlight.get(session) ?? 0) + 1)
        if (!held.has(session) && mine.mark(session, true)) {
          held.set(session, { rested: 0, provisional: true, releasedByKeeper })
          if (releasedByKeeper) beats()
        }
      }
      const close = (taken: boolean): void => {
        if (!open) return
        open = false
        const others = (inFlight.get(session) ?? 1) - 1
        if (others > 0) inFlight.set(session, others)
        else inFlight.delete(session)
        if (taken && mine.live() && releasedByKeeper?.()) {
          void needs.serially(look)
        } else if (taken && mine.mark(session, false)) {
          held.set(session, { rested: 0, releasedByKeeper })
          beats()
        } else if (others === 0 && held.get(session)?.provisional) {
          held.delete(session)
          needs.unmark(session)
          beats()
        }
      }
      return { taken: () => close(true), dropped: () => close(false) }
    },
    begin() {
      const mine = token()
      return session => {
        if (!mine.mark(session, false)) return
        held.set(session, { rested: 0 })
        beats()
      }
    },
    look,
    async release(why) {
      releases += 1
      needs.countRelease()
      const heldElsewhere = needs.tellTheOthers(why)
      const sessions = [...held.keys()]
      return { ...(await letGo(why, sessions)), heldElsewhere }
    },
    end() {
      ended = true
      beats()
    },
  }
}
