let stop: (() => void) | null = null

export function splashPlaysBeside(stopIt: (() => void) | null): void {
  stop = stopIt
}

export function splashHoldsTheTerminal(): boolean {
  return stop !== null
}

export function stopSplashBeside(): void {
  stop?.()
}
