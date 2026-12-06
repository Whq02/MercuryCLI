import { useRef, useState } from 'react'
import { useMount, useTimer } from '../../effects/effects.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { saveGlobalConfig, type GlobalConfig } from '../../../platform/settings/config.js'
import { formatTokens } from '../../../platform/text/format.js'

export const WINDOW_REST_MS = 20_000
let windowRestOverrideMs: number | null = null
export function setWindowRestForTests(restMs: number | null): void {
  windowRestOverrideMs = restMs
}
const WINDOW_STEP = 100_000
const WINDOW_TOP = 1_000_000

type Rested = { value: number | undefined }

export type PendingWindow = {
  held: Rested | null
  step: (value: number | undefined, saved: number | undefined) => void
  apply: () => void
  drop: () => void
}

export function windowWords(rung: number | undefined): string {
  return rung === undefined ? 'auto' : formatTokens(rung)
}

export function windowRungBeside(restsOn: number | undefined, direction: 1 | -1): number | undefined {
  if (direction > 0) {
    if (restsOn === undefined) return WINDOW_STEP
    return restsOn >= WINDOW_TOP ? restsOn : (Math.floor(restsOn / WINDOW_STEP) + 1) * WINDOW_STEP
  }
  if (restsOn === undefined || restsOn <= WINDOW_STEP) return undefined
  return Math.min(WINDOW_TOP, (Math.ceil(restsOn / WINDOW_STEP) - 1) * WINDOW_STEP)
}

export function usePendingWindow({
  writeGlobal,
  recordSet,
}: {
  writeGlobal: (mutate: (config: GlobalConfig) => GlobalConfig) => void
  recordSet: (key: string, text: string) => void
}): PendingWindow {
  const [held, setHeld] = useState<Rested | null>(null)
  const heldRef = useRef<Rested | null>(null)
  const rest = (next: Rested | null): void => {
    heldRef.current = next
    setHeld(next)
  }
  const apply = (): void => {
    const rested = heldRef.current
    if (rested === null) return
    rest(null)
    writeGlobal(config => ({ ...config, autoCompactWindow: rested.value }))
    recordSet('autoCompactWindow', `set the auto-compact window to ${windowWords(rested.value)}`)
  }
  useTimer(() => {
    if (held === null) return
    const timer = startTimeout(apply, windowRestOverrideMs ?? WINDOW_REST_MS)
    return () => stopTimeout(timer)
  }, [held])
  useMount(() => () => {
    const rested = heldRef.current
    if (rested !== null) saveGlobalConfig(config => ({ ...config, autoCompactWindow: rested.value }))
  })
  return {
    held,
    step: (value, saved) => rest(value === saved ? null : { value }),
    apply,
    drop: () => rest(null),
  }
}
