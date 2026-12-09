import { hostEnv, withFrozenEnv } from '../environment/hostEnv.js'
import { withFrozenGlobalConfigEndpoints } from './compatEndpoints.js'
import { getInitialSettings, getSettingsForSource } from './settings.js'
import { withFrozenSettingsCache } from './settingsCache.js'
import { SETTING_SOURCES } from './settingSources.js'

export function withFrozenSettings<T>(fn: () => T): T {
  getInitialSettings()
  for (const source of SETTING_SOURCES) getSettingsForSource(source)
  return withFrozenEnv({ ...hostEnv() }, () =>
    withFrozenSettingsCache(() =>
      withFrozenGlobalConfigEndpoints(fn),
    ),
  )
}
