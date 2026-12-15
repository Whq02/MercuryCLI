import { logForDebugging } from '../../platform/logs/debugLog.js'

const onceSeen = new Set<string>()

export function once(message: string): void {
  if (onceSeen.has(message)) return
  onceSeen.add(message)
  logForDebugging(message, { level: 'warn' })
}
