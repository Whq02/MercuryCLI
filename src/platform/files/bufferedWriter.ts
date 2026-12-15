import { startTimeout, stopTimeout } from '../async/timers.js'

export type BufferedWriter = {
  write(content: string): void
  flush(): void
  dispose(): void
}

export function createBufferedWriter(options: {
  writeFn: (content: string) => void
  flushIntervalMs?: number
  maxBufferSize?: number
  immediateMode?: boolean
}): BufferedWriter {
  const { writeFn, flushIntervalMs = 1000, maxBufferSize = 100, immediateMode = false } = options
  const live: string[] = []
  const pending: string[] = []
  let delay: ReturnType<typeof startTimeout> | undefined
  let drainScheduled = false

  function takeLive(): string {
    const text = live.join('')
    live.length = 0
    return text
  }

  function drainPending(): void {
    if (!pending.length) return
    const text = pending.join('')
    pending.length = 0
    writeFn(text)
  }

  function stopDelay(): void {
    if (delay === undefined) return
    stopTimeout(delay)
    delay = undefined
  }

  function flush(): void {
    drainPending()
    stopDelay()
    if (live.length) writeFn(takeLive())
  }

  return {
    write(content) {
      if (immediateMode) {
        writeFn(content)
        return
      }
      live.push(content)
      if (delay === undefined) delay = startTimeout(flush, flushIntervalMs)
      if (live.length >= maxBufferSize) {
        pending.push(takeLive())
        stopDelay()
        if (!drainScheduled) {
          drainScheduled = true
          startTimeout(() => {
            drainScheduled = false
            drainPending()
          }, 0)
        }
      }
    },
    flush,
    dispose: flush,
  }
}
