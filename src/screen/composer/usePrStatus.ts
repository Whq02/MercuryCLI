import { useSyncExternalStore } from 'react'
import { useTimer } from '../effects/effects.js'
import { fetchPrStatus, type PrReviewState, type PrStatus } from '../../platform/git/ghPrStatus.js'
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
  lastUpdatedAt: number
}

const EMPTY: PrStatusState = {
  number: null,
  url: null,
  reviewState: null,
  lastUpdatedAt: 0,
}

type PrStatusPacing = {
  status: () => PrStatusState
  wait: () => number | null
  follow: (heard: () => void) => () => void
  ask: () => Promise<boolean>
}

export function prStatusPacing(fetch: () => Promise<PrStatus | null>, now: () => number, lastInteraction: () => number): PrStatusPacing {
  let status = EMPTY
  let askedAt: number | null = null
  let interactionSeen = lastInteraction()
  let off = false
  const followers = new Set<() => void>()
  const wait = (): number | null => {
    if (off) return null
    return askedAt === null ? 0 : Math.max(0, PR_STATUS_POLL_MS - (now() - askedAt))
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
    ask: async () => {
      if (wait() !== 0) return !off
      const interaction = lastInteraction()
      if (interaction === interactionSeen && now() - interaction >= PR_STATUS_IDLE_STOP_MS) return false
      interactionSeen = interaction
      const startedAt = now()
      askedAt = startedAt
      const found = await fetch()
      const endedAt = now()
      if (endedAt - startedAt > PR_STATUS_SLOW_MS) {
        off = true
        return false
      }
      if (status.number !== (found?.number ?? null) || status.reviewState !== (found?.reviewState ?? null)) {
        status = found === null ? EMPTY : { number: found.number, url: found.url, reviewState: found.reviewState, lastUpdatedAt: endedAt }
        for (const heard of followers) heard()
      }
      return true
    },
  }
}

const pacing = prStatusPacing(fetchPrStatus, Date.now, getLastInteractionTime)

export function usePrStatus(
  isLoading: boolean,
  enabled = true,
): PrStatusState {
  useTimer(signal => {
    if (!enabled) return

    let timer: NodeJS.Timeout | null = null

    const arm = (): void => {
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

    arm()

    return () => {
      if (timer !== null) stopTimeout(timer)
    }
  }, [enabled, isLoading])

  return useSyncExternalStore(pacing.follow, pacing.status)
}
