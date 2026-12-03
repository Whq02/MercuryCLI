import type { SignInPageLook } from '../../platform/network/signInPage.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { isDarkThemeFamily } from '../theme/mercuryTokens.js'
import { resolveThemeSetting } from '../theme/systemTheme.js'
import { currentStoredThemeSetting } from '../theme/ThemeProvider.js'
import { getSessionAccent } from './sessionAccent.js'

function screenTheme(): string | null {
  try {
    return resolveThemeSetting(currentStoredThemeSetting())
  } catch (error) {
    return passedOverAs(null)(error)
  }
}

export function signInPageLook(): SignInPageLook | null {
  const theme = screenTheme()
  if (theme === null || !isDarkThemeFamily(theme)) return null
  const head = getSessionAccent()
  return { band: head.accent, bandDeep: head.accentDeep, scheme: 'dark' }
}
