import { useCallback, useRef, useSyncExternalStore } from 'react'
import { formatDuration } from '../../platform/text/format.js'
import { lastClockTick, subscribeClock } from '../../platform/async/cadence.js'

const DEFAULT_CADENCE_MS = 1000

const noopSubscribe = (): (() => void) => () => {}

export function useElapsedTime(
  startTime: number,
  isRunning: boolean,
  pausedMs: number = 0,
  endTime?: number | undefined,
): string {
  const frozenAtRef = useRef<number | null>(null)
  const active = endTime === undefined && isRunning

  const subscribe = useCallback(
    (listener: () => void) => subscribeClock(DEFAULT_CADENCE_MS, listener),
    [],
  )
  const getSnapshot = useCallback(
    () => (active ? lastClockTick(DEFAULT_CADENCE_MS) : 0),
    [active],
  )
  const tickNow = useSyncExternalStore(
    active ? subscribe : noopSubscribe,
    getSnapshot,
    getSnapshot,
  )

  let now: number
  if (endTime !== undefined) {
    frozenAtRef.current = null
    now = endTime
  } else if (isRunning) {
    frozenAtRef.current = null
    now = tickNow
  } else {
    if (frozenAtRef.current === null) {
      frozenAtRef.current = Date.now()
    }
    now = frozenAtRef.current
  }

  return formatDuration(Math.max(0, now - startTime - pausedMs))
}
