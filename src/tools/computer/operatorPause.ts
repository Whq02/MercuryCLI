import type { DesktopDriver } from '../../integrations/desktop/driver.js'
import { barTookKeyAt } from '../../integrations/desktop/companionPresence.js'
import { isTypingActive, TYPING_HOLD_MS } from '../../boot/process-state/typingActivity.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage } from '../../platform/errors/errors.js'

const OPERATOR_QUIET_MS = TYPING_HOLD_MS
const OPERATOR_PAUSE_CAP_MS = 3000
export const OPERATOR_TYPING_REFUSAL = 'the operator is typing — nothing done; try again in a moment'

let idleUnread: string | null = null

interface OwnKeyPost {
  readAt: number
  until: number
  quietBefore: number
}

export interface OwnKeys {
  last: OwnKeyPost | null
}

interface IdleReading {
  idle: number | null
  before: number
  after: number
  at: number
}

async function readIdle(driver: DesktopDriver): Promise<IdleReading> {
  const before = performance.now()
  let idle: number | null = null
  try {
    const value = await driver.keyboardIdleMs?.() ?? null
    idle = value !== null && Number.isFinite(value) && value >= 0 ? value : null
    idleUnread = null
  } catch (error) {
    const reason = errorMessage(error)
    if (idleUnread !== reason) logForDebugging(`computer: the keyboard's idle time could not be read (${reason}), so only typing in this window holds an act`, { level: 'warn' })
    idleUnread = reason
  }
  return { idle, before, after: performance.now(), at: Date.now() }
}

function operatorQuietMs({ idle, before, after }: IdleReading, own: OwnKeyPost | null): number | null {
  if (idle === null || own === null || after - idle > own.until) return idle
  return own.quietBefore + (before - own.readAt)
}

export async function operatorIsTyping(driver: DesktopDriver, ownKeys?: OwnKeys): Promise<boolean> {
  const reading = await readIdle(driver)
  const barKeys = reading.idle !== null && barTookKeyAt(reading.at - reading.idle)
  const quiet = barKeys ? null : operatorQuietMs(reading, ownKeys?.last ?? null)
  return isTypingActive() || (quiet !== null && quiet < OPERATOR_QUIET_MS)
}

export async function waitForOperatorPause(driver: DesktopDriver, signal: AbortSignal, ownKeys?: OwnKeys): Promise<boolean> {
  return pollUntil(
    async () => {
      const typing = await operatorIsTyping(driver, ownKeys)
      return signal.aborted ? false : typing ? undefined : true
    },
    left => Math.min(100, left),
    OPERATOR_PAUSE_CAP_MS,
    () => false,
    { signal, onAbort: () => false },
  )
}

export async function postOwnKeys<T>(driver: DesktopDriver, ownKeys: OwnKeys, oneKeyPost: boolean, post: () => Promise<T>): Promise<T> {
  const reading = oneKeyPost ? await readIdle(driver) : null
  const quietBefore = reading === null ? null : operatorQuietMs(reading, ownKeys.last)
  const started = performance.now()
  if (ownKeys.last !== null) ownKeys.last.until = Math.min(ownKeys.last.until, started)
  const answer = await post()
  const posted = performance.now()
  if (reading !== null && quietBefore !== null) ownKeys.last = { readAt: reading.after, until: posted + (posted - started), quietBefore }
  return answer
}
