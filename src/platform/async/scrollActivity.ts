import { startTimeout, stopTimeout } from './timers.js'

const SCROLL_DRAIN_IDLE_MS = 150

let drainTimer: ReturnType<typeof setTimeout> | undefined

export function markScrollActivity(): void {
  if (drainTimer) stopTimeout(drainTimer)
  drainTimer = startTimeout(() => {
    drainTimer = undefined
  }, SCROLL_DRAIN_IDLE_MS)
  drainTimer.unref?.()
}

export function getIsScrollDraining(): boolean {
  return drainTimer !== undefined
}

export async function waitForScrollIdle(): Promise<void> {
  while (getIsScrollDraining()) {
    await new Promise<void>(resolve => startTimeout(resolve, SCROLL_DRAIN_IDLE_MS).unref?.())
  }
}
