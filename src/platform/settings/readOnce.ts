import { holdGlobalConfigEndpoints } from './compatEndpoints.js'
import { getInitialSettings, getSettingsForSource } from './settings.js'
import { holdSettingsCache } from './settingsCache.js'
import { SETTING_SOURCES } from './settingSources.js'

export function readSettingsOnceForThisProcess(): void {
  getInitialSettings()
  for (const source of SETTING_SOURCES) getSettingsForSource(source)
  holdSettingsCache()
  holdGlobalConfigEndpoints()
}
