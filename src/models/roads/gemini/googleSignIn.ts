import { join } from 'node:path'
import { displayConfigHome } from '../../../platform/environment/envUtils.js'
import { getSettingsForSource } from '../../../platform/settings/settings.js'
import { isSettingSourceEnabled } from '../../../platform/settings/settingSources.js'

const GOOGLE_SIGN_IN_SETTING = 'credentials.googleSignInAtOwnRisk'

export function googleSignInOn(): boolean {
  return (['userSettings', 'localSettings'] as const).some(source => getSettingsForSource(source)?.credentials?.googleSignInAtOwnRisk === true && isSettingSourceEnabled(source))
}

export function googleSignInOffWords(): string {
  return `Sign in with Google is off: Google's terms do not permit a third-party tool to use it. To turn it on at your own risk, set ${GOOGLE_SIGN_IN_SETTING} to true in ${join(displayConfigHome(), 'settings.json')}. A Gemini API key works today.`
}
