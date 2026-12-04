import { getSettingsForSource } from '../../../platform/settings/settings.js'
import { isSettingSourceEnabled } from '../../../platform/settings/settingSources.js'
import type { SignIn } from './signIn.js'

export function signInOn(signIn: Pick<SignIn, 'offUnless'>): boolean {
  if (signIn.offUnless === undefined) return true
  if (!isSettingSourceEnabled('userSettings')) return false
  let held: unknown = getSettingsForSource('userSettings')
  for (const part of signIn.offUnless.split('.')) held = typeof held === 'object' && held !== null ? (held as Record<string, unknown>)[part] : undefined
  return held === true
}
