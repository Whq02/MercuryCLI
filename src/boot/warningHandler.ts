import { logForDebugging } from '../platform/logs/debugLog.js'
import { passedOver } from '../platform/errors/passedOver.js'

const MAX_TRACKED_WARNING_KEYS = 1000

const warningCounts = new Map<string, number>()
let registeredListener: ((warning: Error) => void) | null = null

function isDevelopmentMode(): boolean {
  return process.env.NODE_ENV === 'development'
}

const INTERNAL_WARNING_PATTERNS: RegExp[] = [
  /MaxListenersExceededWarning.*AbortSignal/,
  /MaxListenersExceededWarning.*EventTarget/,
]

function handleWarning(warning: Error): void {
  try {
    const key = `${warning.name}:${warning.message.slice(0, 50)}`
    const existing = warningCounts.get(key)
    if (existing !== undefined || warningCounts.size < MAX_TRACKED_WARNING_KEYS) {
      warningCounts.set(key, (existing ?? 0) + 1)
    }
    const combined = `${warning.name} ${warning.message}`
    const isInternal = INTERNAL_WARNING_PATTERNS.some(pattern => pattern.test(combined))
    logForDebugging(`${isInternal ? '[internal warning]' : '[warning]'} ${warning.name}: ${warning.message}`, { level: 'warn' })
  } catch (error) {
    passedOver(error)
  }
}

export function initializeWarningHandler(): void {
  if (registeredListener !== null && process.listeners('warning').includes(registeredListener)) return
  if (!isDevelopmentMode()) process.removeAllListeners('warning')
  process.on('warning', handleWarning)
  registeredListener = handleWarning
}
