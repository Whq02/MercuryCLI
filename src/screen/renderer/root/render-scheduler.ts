import { FRAME_INTERVAL_MS } from '../constants.js'
import { startMicrotask, startTimeout, stopTimeout } from '../../../platform/async/timers.js'

export class RenderScheduler {
  private windowOpenedAt = -Infinity
  private trailingTimer: ReturnType<typeof setTimeout> | null = null
  private drainTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly paint: () => void) {}

  private queuedPaint: object | null = null

  private invoke = (): void => {
    if (this.queuedPaint !== null) return
    this.windowOpenedAt = Date.now()
    const ticket = {}
    this.queuedPaint = ticket
    startMicrotask(() => {
      if (this.queuedPaint !== ticket) return
      this.queuedPaint = null
      this.paint()
    })
  }

  requestFrame = (): void => {
    const now = Date.now()
    if (this.queuedPaint !== null) return
    if (now - this.windowOpenedAt >= FRAME_INTERVAL_MS) {
      if (this.trailingTimer !== null) {
        stopTimeout(this.trailingTimer)
        this.trailingTimer = null
      }
      this.invoke()
      return
    }
    const dueAt = this.windowOpenedAt + FRAME_INTERVAL_MS
    if (this.trailingTimer === null) {
      this.trailingTimer = startTimeout(() => {
        this.trailingTimer = null
        this.invoke()
      }, Math.max(1, dueAt - now))
    }
  }

  requestDrain(): void {
    if (this.drainTimer !== null) return
    this.drainTimer = startTimeout(() => {
      this.drainTimer = null
      this.paint()
    }, FRAME_INTERVAL_MS >> 2)
  }

  onRenderEntry(): void {
    this.queuedPaint = null
    if (this.drainTimer !== null) {
      stopTimeout(this.drainTimer)
      this.drainTimer = null
    }
  }

  cancel(): void {
    if (this.trailingTimer !== null) {
      stopTimeout(this.trailingTimer)
      this.trailingTimer = null
    }
    this.onRenderEntry()
  }

}
