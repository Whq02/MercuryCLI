
export class InteractionClockOwner {
  private lastInteractionTime: number
  private dirty = false

  constructor() {
    this.lastInteractionTime = Date.now()
  }

  updateLastInteractionTime(immediate?: boolean): void {
    if (immediate) {
      this.flushInner()
    } else {
      this.dirty = true
    }
  }

  flushInteractionTime(): void {
    if (this.dirty) {
      this.flushInner()
    }
  }

  private flushInner(): void {
    this.lastInteractionTime = Date.now()
    this.dirty = false
  }

  getLastInteractionTime(): number {
    return this.lastInteractionTime
  }
}
