import type { SignInPageLook } from '../../platform/network/signInPage.js'
import { getGlobalConfig } from '../../platform/settings/config.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { isDarkThemeFamily } from '../theme/mercuryTokens.js'
import { resolveThemeSetting } from '../theme/systemTheme.js'
import { getSessionAccent } from './sessionAccent.js'

function configuredTheme(): string | null {
  try {
    return resolveThemeSetting(getGlobalConfig().theme)
  } catch (error) {
    return passedOverAs(null)(error)
  }
}

export function signInPageLook(): SignInPageLook | null {
  const theme = configuredTheme()
  if (theme === null || !isDarkThemeFamily(theme)) return null
  const head = getSessionAccent()
  return { band: head.accent, bandDeep: head.accentDeep, scheme: 'dark' }
}
