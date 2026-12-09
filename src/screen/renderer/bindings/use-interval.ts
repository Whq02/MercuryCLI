import { useContext, useRef } from 'react'
import { useClaim } from '../../effects/effects.js'
import { ClockContext } from '../elements/ClockContext.js'

export function useInterval(callback: () => void, intervalMs: number | null): void {
  const clock = useContext(ClockContext)
  const callbackRef = useRef(callback)
  callbackRef.current = callback

  useClaim(() => {
    if (!clock || intervalMs === null) return
    let lastTick = clock.now()
    return clock.subscribe(() => {
      const now = clock.now()
      if (now - lastTick >= intervalMs) {
        lastTick = now
        callbackRef.current()
      }
    }, false)
  }, [clock, intervalMs])
}
