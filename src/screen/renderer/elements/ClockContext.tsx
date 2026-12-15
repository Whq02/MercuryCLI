import React, { createContext, useState, useSyncExternalStore } from 'react'
import { usePublish } from '../../effects/effects.js'
import { clockPeriodMs, subscribeIdleMotion } from '../../cockpit/motionGovernor.js'
import { useTerminalFocus } from '../bindings/use-terminal-focus.js'
import { startInterval, stopInterval, type TimerHandle } from '../../../platform/async/timers.js'

type Clock = {
  now: () => number
  subscribe: (listener: () => void, keepAlive: boolean) => () => void
  setInterval: (ms: number) => void
}

const FRAME_INTERVAL_MS = 16

function createClock(intervalMs: number): Clock {
  const subscribers = new Map<() => void, boolean>()
  let period = intervalMs
  let timer: TimerHandle | undefined = undefined
  let origin: number | null = null
  let latestTickTime = 0

  const ensureOrigin = (): number => {
    if (origin === null) origin = performance.now()
    return origin
  }

  const elapsed = (): number => {
    const began = ensureOrigin()
    return performance.now() - began
  }

  const tick = (): void => {
    latestTickTime = elapsed()
    for (const listener of subscribers.keys()) {
      listener()
    }
  }

  const hasKeepAlive = (): boolean => {
    for (const keepAlive of subscribers.values()) {
      if (keepAlive) return true
    }
    return false
  }

  const settle = (): void => {
    if (timer !== undefined) {
      stopInterval(timer)
      timer = undefined
    }
    if (hasKeepAlive()) {
      ensureOrigin()
      timer = startInterval(tick, period)
    }
  }

  return {
    now() {
      if (timer !== undefined && latestTickTime !== 0) return latestTickTime
      return elapsed()
    },
    subscribe(listener, keepAlive) {
      subscribers.set(listener, keepAlive)
      settle()
      return () => {
        subscribers.delete(listener)
        settle()
      }
    },
    setInterval(ms) {
      if (ms === period) return
      period = ms
      settle()
    },
  }
}

export const ClockContext = createContext<Clock | null>(null)

function providerClockPeriodMs(focused: boolean): number {
  return clockPeriodMs(focused ? FRAME_INTERVAL_MS : FRAME_INTERVAL_MS * 2)
}

export function ClockProvider({
  children,
}: {
  children: React.ReactNode
}): React.ReactNode {
  const [clock] = useState(() => createClock(FRAME_INTERVAL_MS))
  const focused = useTerminalFocus()
  const periodMs = useSyncExternalStore(
    subscribeIdleMotion,
    () => providerClockPeriodMs(focused),
    () => providerClockPeriodMs(focused),
  )
  usePublish(() => {
    clock.setInterval(periodMs)
  }, [clock, periodMs])
  return <ClockContext.Provider value={clock}>{children}</ClockContext.Provider>
}
