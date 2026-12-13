import type { DesktopDriver } from '../../integrations/desktop/driver.js'
import { BAR_REPORT_MS, barTookKeyAt } from '../../integrations/desktop/companionPresence.js'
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
  operatorOnly: boolean
  keyAt?: number
  before: number
  after: number
  at: number
}

async function readIdle(driver: DesktopDriver): Promise<IdleReading> {
  const before = performance.now()
  let idle: number | null = null
  let operatorOnly = false
  let keyAt: number | undefined
  try {
    const value = await driver.keyboardIdleMs?.() ?? null
    const delivered = value !== null && typeof value === 'object' && 'operatorIdleMs' in value
    operatorOnly = delivered
    const ms = value === null || typeof value === 'number' ? value : delivered ? value.operatorIdleMs : value.idleMs
    idle = ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null
    if (value !== null && typeof value === 'object' && 'keyAt' in value && Number.isFinite(value.keyAt)) keyAt = value.keyAt
    idleUnread = null
  } catch (error) {
    const reason = errorMessage(error)
    if (idleUnread !== reason) logForDebugging(`computer: the keyboard's idle time could not be read (${reason}), so only typing in this window holds an act`, { level: 'warn' })
    idleUnread = reason
  }
  return { idle, operatorOnly, keyAt, before, after: performance.now(), at: Date.now() }
}

function operatorQuietMs({ idle, before, after }: IdleReading, own: OwnKeyPost | null): number | null {
  if (idle === null || own === null || after - idle > own.until) return idle
  return own.quietBefore + (before - own.readAt)
}

interface TypingReading {
  typing: boolean
  key: number | null
}

async function readTyping(driver: DesktopDriver, ownKeys?: OwnKeys): Promise<TypingReading> {
  const reading = await readIdle(driver)
  if (isTypingActive()) return { typing: true, key: null }
  if (reading.operatorOnly) return { typing: reading.idle !== null && reading.idle < OPERATOR_QUIET_MS, key: null }
  const key = reading.idle === null ? null : reading.keyAt ?? reading.at - reading.idle
  if (key === null || barTookKeyAt(key, reading.at)) return { typing: false, key: null }
  const quiet = operatorQuietMs(reading, ownKeys?.last ?? null)
  if (quiet === null || quiet >= OPERATOR_QUIET_MS) return { typing: false, key: null }
  return { typing: true, key: quiet === reading.idle ? key : null }
}

export async function waitForOperatorPause(driver: DesktopDriver, signal: AbortSignal, ownKeys?: OwnKeys): Promise<boolean> {
  const asked = Date.now()
  let unclaimed: number[] = []
  let operatorFrom: number | null = null
  let operatorLast = Number.NEGATIVE_INFINITY
  return pollUntil(
    async () => {
      const reading = await readTyping(driver, ownKeys)
      if (signal.aborted) return false
      const now = Date.now()
      if (reading.typing && reading.key === null) operatorFrom ??= now
      if (reading.key !== null) unclaimed.push(reading.key)
      unclaimed = unclaimed.filter(key => !barTookKeyAt(key, now))
      for (const key of unclaimed.filter(key => now - key > BAR_REPORT_MS)) {
        operatorFrom = Math.min(operatorFrom ?? now, Math.max(key, asked))
        operatorLast = Math.max(operatorLast, key)
      }
      unclaimed = unclaimed.filter(key => now - key <= BAR_REPORT_MS)
      if (!reading.typing && unclaimed.length === 0 && now - operatorLast >= OPERATOR_QUIET_MS) return true
      return operatorFrom !== null && now - operatorFrom >= OPERATOR_PAUSE_CAP_MS ? false : undefined
    },
    100,
    Number.POSITIVE_INFINITY,
    () => false,
    { signal, onAbort: () => false },
  )
}

export async function postOwnKeys<T>(driver: DesktopDriver, ownKeys: OwnKeys, oneKeyPost: boolean, post: () => Promise<T>): Promise<T> {
  const reading = oneKeyPost ? await readIdle(driver) : null
  const quietBefore = reading === null || reading.operatorOnly ? null : operatorQuietMs(reading, ownKeys.last)
  const started = performance.now()
  if (ownKeys.last !== null) ownKeys.last.until = Math.min(ownKeys.last.until, started)
  const answer = await post()
  const posted = performance.now()
  if (reading !== null && quietBefore !== null) ownKeys.last = { readAt: reading.after, until: posted + (posted - started), quietBefore }
  return answer
}
