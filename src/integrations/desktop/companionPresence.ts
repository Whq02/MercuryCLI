import { COMPANION_KEY_MATCH_MS } from './companionWire.js'

const BAR_KEYS_KEPT_MS = 5000
export const BAR_REPORT_MS = 1000

class BarKeys {
  #times: number[] = []

  note(took: readonly number[], now: number): void {
    const timely = took.filter(at => at <= now + COMPANION_KEY_MATCH_MS && now - at <= BAR_REPORT_MS)
    this.#times = [...this.#kept(now), ...timely]
  }

  took(at: number, now: number): boolean {
    this.#times = this.#kept(now)
    return this.#times.some(time => Math.abs(time - at) <= COMPANION_KEY_MATCH_MS)
  }

  #kept(now: number): number[] {
    return this.#times.filter(time => now - time <= BAR_KEYS_KEPT_MS)
  }
}

const barKeys = new BarKeys()

export function noteBarKeys(took: readonly number[], now: number = Date.now()): void {
  barKeys.note(took, now)
}

export function barTookKeyAt(at: number, now: number = Date.now()): boolean {
  return barKeys.took(at, now)
}
