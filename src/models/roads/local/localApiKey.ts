import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { readStoredLocalApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { resolveProviderKeyCommand } from '../providerKeyCommand.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export function resolveLocalApiKey(
  env: Record<string, string | undefined> = hostEnv(),
): { key: string; source: 'env' | 'stored' } | undefined {
  const envKey = flagEnv('MERCURY_LOCAL_API_KEY', env)?.trim()
  if (envKey) return { key: envKey, source: 'env' }
  const fromCommand = resolveProviderKeyCommand('local')
  if (fromCommand) return { key: fromCommand, source: 'stored' }
  const stored = readStoredLocalApiKey()
  return stored ? { key: stored, source: 'stored' } : undefined
}
