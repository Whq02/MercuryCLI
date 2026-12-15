import type { DesktopDriver, DesktopPermissions } from './driver.js'
import { resolveNativeDesktopDriver } from './nativeDriver.js'

type DesktopDriverResolution =
  | { state: 'ok'; driver: DesktopDriver; source: 'override' | 'vendored' | 'workspace' }
  | { state: 'unavailable'; note: string; remedy: string | null }

let resolved: DesktopDriverResolution | null = null

export function resolveDesktopDriver(): DesktopDriverResolution {
  if (resolved !== null) return resolved
  const native = resolveNativeDesktopDriver()
  if (native.state !== 'ok') return { state: 'unavailable', note: native.note, remedy: native.remedy }
  resolved = { state: 'ok', driver: native.driver, source: native.driver.describe().source }
  return resolved
}

let permissions: DesktopPermissions | null = null

export function rememberDesktopPermissions(answer: DesktopPermissions): void {
  permissions = answer
}

export function lastDesktopPermissions(): DesktopPermissions | null {
  return permissions
}
