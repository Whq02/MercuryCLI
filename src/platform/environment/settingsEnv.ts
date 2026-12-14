import { flagEnv } from '../substrate/flagRegistry.js'
import { clearCACertsCache } from '../network/caCerts.js'
import { isEnvTruthy } from './envUtils.js'
import { isOwnSourceEnvVar, isProviderManagedEnvVar, SAFE_ENV_VARS } from './managedEnvVars.js'
import { clearMTLSCache } from '../network/mtls.js'
import { clearProxyCache, configureGlobalAgents } from '../network/proxy.js'
import { isSettingSourceEnabled, type SettingSource } from '../settings/settingSources.js'
import { getInitialSettings, getSettingsForSource } from '../settings/settings.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { hostEnv } from './hostEnv.js'
import { logForDebugging } from '../logs/debugLog.js'

type EnvObject = Record<string, string>


const TUNNEL_PROTECTED_KEYS = [
  'MERCURY_API_UNIX_SOCKET',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'MERCURY_OAUTH_TOKEN',
] as const

function filterTunnelProtected(env: EnvObject): EnvObject {
  if (flagEnv('MERCURY_API_UNIX_SOCKET') === undefined) return env
  const out: EnvObject = { ...env }
  for (const key of TUNNEL_PROTECTED_KEYS) delete out[key]
  return out
}

function filterProviderManaged(env: EnvObject): EnvObject {
  if (!isEnvTruthy(flagEnv('MERCURY_PROVIDER_MANAGED_BY_HOST'))) return env
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isProviderManagedEnvVar(key)))
}

function applyFiltered(env: EnvObject | undefined): void {
  if (!env) return
  const filtered = filterProviderManaged(filterTunnelProtected(env))
  for (const [key, value] of Object.entries(filtered)) {
    hostEnv()[key] = value
  }
}


const TRUSTED_SOURCES_BEFORE_POLICY: readonly SettingSource[] = ['userSettings', 'flagSettings']

export function applySafeConfigEnvironmentVariables(): void {
  for (const source of TRUSTED_SOURCES_BEFORE_POLICY) {
    if (isSettingSourceEnabled(source)) applyFiltered(getSettingsForSource(source)?.environment?.values)
  }
  applyFiltered(getSettingsForSource('policySettings')?.environment?.values)
  const values: EnvObject = getInitialSettings().environment?.values ?? {}
  applyFiltered(Object.fromEntries(Object.entries(values).filter(([key]) => SAFE_ENV_VARS.has(key.toUpperCase()))))
}


export function settingsEnvironmentValues(): EnvObject {
  const values: EnvObject = Object.fromEntries(Object.entries(getInitialSettings().environment?.values ?? {}).filter(([key]) => !isOwnSourceEnvVar(key)))
  for (const source of [...TRUSTED_SOURCES_BEFORE_POLICY.filter(source => isSettingSourceEnabled(source)), 'policySettings' as const]) {
    for (const [key, value] of Object.entries(getSettingsForSource(source)?.environment?.values ?? {})) {
      if (isOwnSourceEnvVar(key)) values[key] = value
    }
  }
  return values
}

export function applyConfigEnvironmentVariables(): void {
  applyFiltered(settingsEnvironmentValues())
  clearCACertsCache()
  clearMTLSCache()
  clearProxyCache()
  configureGlobalAgents()
}

export async function applyStartupConfigEnvironment(): Promise<void> {
  applySafeConfigEnvironmentVariables()
  try {
    const { checkHasTrustDialogAccepted } = await import('../config/trust.js')
    if (checkHasTrustDialogAccepted()) applyConfigEnvironmentVariables()
  } catch (error) {
    logForDebugging(`trusted env application skipped: ${String(error)}`)
  }
}

export function configEnvironmentIsApplied(): boolean {
  const env = subprocessEnv()
  return Object.entries(settingsEnvironmentValues()).every(([key, value]) => env[key] === String(value))
}

export function applyMergedConfigEnv(): void {
  for (const [key, value] of Object.entries(settingsEnvironmentValues())) {
    hostEnv()[key] = String(value)
  }
}
