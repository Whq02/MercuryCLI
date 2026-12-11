import { useSyncExternalStore } from 'react'
import { useTimer } from '../effects/effects.js'
import { fetchPrStatus, type PrReviewState, type PrStatus } from '../../platform/git/ghPrStatus.js'
import { headPlace, subscribeGitChanges } from '../../platform/git/gitFilesystem.js'
import { getLastInteractionTime } from '../../boot/process-state/processState.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export const PR_STATUS_POLL_MS = 60000
export const PR_STATUS_IDLE_STOP_MS = 3600000
export const PR_STATUS_SLOW_MS = 4000

type PrStatusState = {
  number: number | null
  url: string | null
  reviewState: PrReviewState | null
}

const EMPTY: PrStatusState = {
  number: null,
  url: null,
  reviewState: null,
}

type PrStatusPacing = {
  status: () => PrStatusState
  wait: () => number | null
  follow: (heard: () => void) => () => void
  arrive: () => Promise<void>
  ask: () => Promise<boolean>
}

export function prStatusPacing(
  fetch: () => Promise<PrStatus | null>,
  now: () => number,
  lastInteraction: () => number,
  place: () => Promise<string>,
): PrStatusPacing {
  let status = EMPTY
  let askedFor: string | null = null
  let askedAt: number | null = null
  let inFlight = false
  let interactionSeen = lastInteraction()
  let off = false
  const followers = new Set<() => void>()
  const tell = (): void => {
    for (const heard of followers) heard()
  }
  const wait = (): number | null => {
    if (off) return null
    return askedAt === null ? 0 : Math.max(0, PR_STATUS_POLL_MS - (now() - askedAt))
  }
  const arrive = async (): Promise<void> => {
    const here = await place()
    if (here === askedFor) return
    askedFor = here
    if (status === EMPTY && askedAt === null) return
    if (!inFlight) askedAt = null
    status = EMPTY
    tell()
  }
  return {
    status: () => status,
    wait,
    follow: heard => {
      followers.add(heard)
      return () => {
        followers.delete(heard)
      }
    },
    arrive,
    ask: async () => {
      await arrive()
      if (wait() !== 0) return !off
      const interaction = lastInteraction()
      if (interaction === interactionSeen && now() - interaction >= PR_STATUS_IDLE_STOP_MS) return false
      interactionSeen = interaction
      const startedAt = now()
      const here = askedFor
      askedAt = startedAt
      inFlight = true
      const found = await fetch().finally(() => {
        inFlight = false
      })
      if (now() - startedAt > PR_STATUS_SLOW_MS) {
        off = true
        return false
      }
      await arrive()
      if (askedFor !== here) {
        askedAt = null
        tell()
        return true
      }
      if (status.number !== (found?.number ?? null) || status.reviewState !== (found?.reviewState ?? null)) {
        status = found === null ? EMPTY : { number: found.number, url: found.url, reviewState: found.reviewState }
        tell()
      }
      return true
    },
  }
}

const pacing = prStatusPacing(fetchPrStatus, Date.now, getLastInteractionTime, headPlace)

subscribeGitChanges(signal => {
  if (signal === 'head' || signal === 'reground') void pacing.arrive().catch(passedOver)
})

export function usePrStatus(
  isLoading: boolean,
  enabled = true,
): PrStatusState {
  useTimer(signal => {
    if (!enabled) return

    let timer: NodeJS.Timeout | null = null

    const arm = (): void => {
      if (timer !== null) stopTimeout(timer)
      timer = null
      const wait = pacing.wait()
      if (signal.aborted || wait === null) return
      timer = startTimeout(() => {
        timer = null
        void pacing.ask().then(again => {
          if (again) arm()
        }, passedOver)
      }, wait)
      timer.unref?.()
    }

    const leave = pacing.follow(arm)
    void pacing.arrive().then(arm, passedOver)

    return () => {
      leave()
      if (timer !== null) stopTimeout(timer)
    }
  }, [enabled, isLoading])

  return useSyncExternalStore(pacing.follow, pacing.status)
}
