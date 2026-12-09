import { useContext, useRef, useState } from 'react'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { useTimer } from '../effects/effects.js'
import { ClockContext } from '../renderer/elements/ClockContext.js'
import { useAnimationValue } from '../renderer/bindings/use-animation-value.js'
import { stringWidth } from '../renderer/stringWidth.js'
import type { DOMElement } from '../themedRenderer.js'
import type { SpinnerMode } from './spinnerMode.js'

const SHIMMER_FRAME_MS = 48
const SHIMMER_ROLL_DURATION_MS = 1_920
const SHIMMER_ROLL_INTERVAL_MS = SHIMMER_ROLL_DURATION_MS * 10
const SHIMMER_IDLE_INDEX = -10_000
export const SHIMMER_BAND_RADIUS = 4

const MAX_CELLS_PER_FRAME = 0.9

function shimmerRollDurationMs(width: number): number {
  if (width <= 0) return SHIMMER_ROLL_DURATION_MS
  const travel = width - 1 + SHIMMER_BAND_RADIUS * 2
  const minMs = Math.ceil((travel * (Math.PI / 2) * SHIMMER_FRAME_MS) / MAX_CELLS_PER_FRAME)
  const raw = Math.max(SHIMMER_ROLL_DURATION_MS, minMs)
  const pair = SHIMMER_FRAME_MS * 2
  const aligned = Math.ceil(raw / pair) * pair
  return Math.min(SHIMMER_ROLL_INTERVAL_MS - SHIMMER_FRAME_MS, aligned)
}

function shimmerStateAt(
  elapsedMs: number,
  durationMs: number,
): { rolling: true; rollElapsedMs: number } | { rolling: false; waitMs: number } {
  if (elapsedMs < SHIMMER_ROLL_INTERVAL_MS) {
    return { rolling: false, waitMs: SHIMMER_ROLL_INTERVAL_MS - elapsedMs }
  }
  const cycleElapsed = (elapsedMs - SHIMMER_ROLL_INTERVAL_MS) % SHIMMER_ROLL_INTERVAL_MS
  if (cycleElapsed < durationMs) {
    return { rolling: true, rollElapsedMs: cycleElapsed }
  }
  return { rolling: false, waitMs: SHIMMER_ROLL_INTERVAL_MS - cycleElapsed }
}

function shimmerCenterAt(
  rollElapsedMs: number,
  width: number,
  requesting: boolean,
  durationMs: number,
): number {
  const u = Math.min(1, Math.max(0, rollElapsedMs / durationMs))
  const eased = (1 - Math.cos(u * Math.PI)) / 2
  const left = -SHIMMER_BAND_RADIUS
  const right = Math.max(0, width - 1) + SHIMMER_BAND_RADIUS
  return requesting ? left + eased * (right - left) : right - eased * (right - left)
}

export function useShimmerAnimation(
  mode: SpinnerMode,
  message: string,
  isStalled: boolean,
  reducedMotion = false,
  waitKey?: number,
): [(element: DOMElement | null) => void, number] {
  const clock = useContext(ClockContext)

  const originRef = useRef<number | null>(null)
  const waitKeyRef = useRef(waitKey)
  if (originRef.current === null || !Object.is(waitKeyRef.current, waitKey)) {
    originRef.current = clock ? clock.now() : 0
    waitKeyRef.current = waitKey
  }

  const width = stringWidth(message)
  const requesting = mode === 'requesting'
  const durationMs = shimmerRollDurationMs(width)
  const disabled = !clock || isStalled || reducedMotion || width === 0

  const [wakeAttempt, setWakeAttempt] = useState(0)
  const durationRef = useRef(durationMs)
  durationRef.current = durationMs

  const now = clock ? clock.now() : 0
  const elapsed = Math.max(0, now - originRef.current)
  const state = disabled
    ? ({ rolling: false, waitMs: SHIMMER_ROLL_INTERVAL_MS } as const)
    : shimmerStateAt(elapsed, durationMs)
  const rolling = state.rolling

  useTimer(() => {
    if (disabled || rolling || !clock) return undefined
    const check = shimmerStateAt(Math.max(0, clock.now() - originRef.current!), durationRef.current)
    if (check.rolling) {
      setWakeAttempt(n => n + 1)
      return undefined
    }
    const handle = startTimeout(() => {
      setWakeAttempt(n => n + 1)
    }, Math.max(1, Math.ceil(check.waitMs)))
    return () => stopTimeout(handle)
  }, [disabled, rolling, clock, waitKey, wakeAttempt])

  const [viewportRef] = useAnimationValue(rolling ? SHIMMER_FRAME_MS : null, t => t)

  let index = SHIMMER_IDLE_INDEX
  if (rolling) {
    const rollStart = now - state.rollElapsedMs
    const bucketNow = Math.floor(now / SHIMMER_FRAME_MS) * SHIMMER_FRAME_MS
    const sampledRollElapsed = Math.max(0, bucketNow - rollStart)
    index = shimmerCenterAt(sampledRollElapsed, width, requesting, durationMs)
  }

  return [viewportRef, index]
}
