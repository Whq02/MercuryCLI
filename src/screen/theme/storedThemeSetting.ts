import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { getGlobalConfig } from '../../platform/settings/config.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'
import { DEFAULT_THEME_SETTING } from './systemTheme.js'
import {
  REACHABLE_THEME_SETTINGS,
  THEME_SETTINGS,
  type ThemeSetting,
} from './theme.js'

export function initialThemeSetting(initialState?: ThemeSetting): ThemeSetting {
  if (initialState !== undefined) return initialState
  const pin = flagEnv('MERCURY_THEME_PIN')
  if (pin !== undefined && isOneOf(THEME_SETTINGS, pin)) {
    return pin
  }
  const stored = getGlobalConfig().theme
  return isOneOf(REACHABLE_THEME_SETTINGS, stored)
    ? stored
    : DEFAULT_THEME_SETTING
}

export function currentStoredThemeSetting(): ThemeSetting {
  return initialThemeSetting()
}
