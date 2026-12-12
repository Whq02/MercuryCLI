import { COMPANION_KEY_MATCH_MS } from './companionWire.js'

const BAR_KEYS_KEPT_MS = 5000

class BarKeys {
  #times: number[] = []

  note(took: readonly number[], now: number): void {
    this.#times = [...this.#times, ...took].filter(at => now - at <= BAR_KEYS_KEPT_MS)
  }

  took(at: number): boolean {
    return this.#times.some(time => Math.abs(time - at) <= COMPANION_KEY_MATCH_MS)
  }
}

const barKeys = new BarKeys()

export function noteBarKeys(took: readonly number[], now: number = Date.now()): void {
  barKeys.note(took, now)
}

export function barTookKeyAt(at: number): boolean {
  return barKeys.took(at)
}
