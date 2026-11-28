import type { DesktopDriver } from '../../integrations/desktop/driver.js'
import { isTypingActive, TYPING_HOLD_MS } from '../../screen/cockpit/typingActivity.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage } from '../../platform/errors/errors.js'

const OPERATOR_QUIET_MS = TYPING_HOLD_MS
const OPERATOR_PAUSE_CAP_MS = 3000
export const OPERATOR_TYPING_REFUSAL = 'the operator is typing — nothing done; try again in a moment'

let idleUnread: string | null = null

interface OwnKeyPost {
  scope: string
  startedAt: number
  endedAt: number
  quietBefore: number
  lengthMs: number
}

let ownKeyPost: OwnKeyPost | null = null

interface IdleReading {
  idle: number | null
  before: number
  after: number
}

async function readIdle(driver: DesktopDriver): Promise<IdleReading> {
  const before = performance.now()
  let idle: number | null = null
  try {
    const value = await driver.keyboardIdleMs?.() ?? null
    idle = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
    idleUnread = null
  } catch (error) {
    const reason = errorMessage(error)
    if (idleUnread !== reason) logForDebugging(`computer: the keyboard's idle time could not be read (${reason}), so only typing in this window holds an act`, { level: 'warn' })
    idleUnread = reason
  }
  return { idle, before, after: performance.now() }
}

function operatorQuietMs(reading: IdleReading, scope: string | undefined): number | null {
  const { idle } = reading
  if (idle === null) return null
  const own = ownKeyPost
  if (own === null || !scope || own.scope !== scope) return idle
  if (reading.before - idle > own.endedAt) return idle
  if (reading.after - idle < own.startedAt) return idle
  return own.quietBefore + (reading.before - own.startedAt)
}

export async function operatorIsTyping(driver: DesktopDriver, scope?: string): Promise<boolean> {
  const quiet = operatorQuietMs(await readIdle(driver), scope)
  return isTypingActive() || (quiet !== null && quiet < OPERATOR_QUIET_MS)
}

export async function waitForOperatorPause(driver: DesktopDriver, signal: AbortSignal, scope?: string): Promise<boolean> {
  return pollUntil(
    async () => {
      const typing = await operatorIsTyping(driver, scope)
      return signal.aborted ? false : typing ? undefined : true
    },
    left => Math.min(100, left),
    OPERATOR_PAUSE_CAP_MS,
    () => false,
    { signal, onAbort: () => false },
  )
}

async function postOwnKeys<T>(driver: DesktopDriver, scope: string, backToBack: boolean, post: () => Promise<T>): Promise<T> {
  const before = await readIdle(driver)
  const quietBefore = operatorQuietMs(before, scope)
  const postedFrom = performance.now()
  try {
    return await post()
  } finally {
    const length = performance.now() - postedFrom
    let landed: number | null = null
    if (backToBack && quietBefore !== null) {
      for (const until = performance.now() + length; landed === null; ) {
        const reading = await readIdle(driver)
        if (reading.idle !== null && reading.after - reading.idle >= postedFrom) landed = reading.after - reading.idle
        else if (reading.idle === null || performance.now() >= until) break
        else await new Promise(done => setTimeout(done, 1))
      }
    }
    ownKeyPost = landed === null || quietBefore === null ? null : { scope, startedAt: before.before, endedAt: landed + length, quietBefore, lengthMs: length }
  }
}

const KEY_POSTS: ReadonlySet<PropertyKey> = new Set(['keyTap', 'typeText', 'keyDown', 'keyUp'])

export function withOwnKeyPosts(driver: DesktopDriver, scope: string): DesktopDriver {
  if (!scope || typeof driver.keyboardIdleMs !== 'function') return driver
  return new Proxy(driver, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== 'function') return value
      if (KEY_POSTS.has(key)) {
        return (...args: unknown[]) => {
          const backToBack = key !== 'typeText' || [...String(args[0] ?? '')].length <= 1
          return postOwnKeys(target, scope, backToBack, () => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args))
        }
      }
      return (value as (...a: unknown[]) => unknown).bind(target)
    },
  })
}

export function ownKeyPostForProof(): Readonly<OwnKeyPost> | null {
  return ownKeyPost
}
