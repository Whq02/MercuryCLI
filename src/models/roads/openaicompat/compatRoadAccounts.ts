import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { resolveProviderKeyCommand } from '../providerKeyCommand.js'

interface CompatRoadDescriptor<Name extends string> {
  lane: string
  baseFlag: string
  baseUrl: string
  envKeys: readonly [Name, ...Name[]]
  readStored: () => string | undefined
  storedLabel: string
}

type RoadKey = { key: string; source: 'env' | 'stored' }

export function compatRoadAccounts<const Name extends string>(road: CompatRoadDescriptor<Name>): {
  apiBase: (env?: NodeJS.ProcessEnv) => string
  chatCompletionsUrl: (env?: NodeJS.ProcessEnv) => string
  envKey: (env?: NodeJS.ProcessEnv) => { key: string; name: Name } | undefined
  resolveApiKey: (env?: NodeJS.ProcessEnv) => RoadKey | undefined
  resolveAccount: (env?: NodeJS.ProcessEnv) => { kind: 'api-key'; label: string; keySource: RoadKey['source'] } | undefined
} {
  const apiBase = (env: NodeJS.ProcessEnv = hostEnv()): string => (flagEnv(road.baseFlag, env)?.trim() || road.baseUrl).replace(/\/+$/, '')
  const envKey = (env: NodeJS.ProcessEnv = hostEnv()): { key: string; name: Name } | undefined => {
    for (const name of road.envKeys) {
      const key = env[name]?.trim()
      if (key) return { key, name }
    }
    return undefined
  }
  const resolveApiKey = (env: NodeJS.ProcessEnv = hostEnv()): RoadKey | undefined => {
    const ambient = envKey(env)
    if (ambient) return { key: ambient.key, source: 'env' }
    const stored = resolveProviderKeyCommand(road.lane) ?? road.readStored()
    return stored ? { key: stored, source: 'stored' } : undefined
  }
  return {
    apiBase,
    chatCompletionsUrl: (env = hostEnv()) => `${apiBase(env)}/chat/completions`,
    envKey,
    resolveApiKey,
    resolveAccount: (env = hostEnv()) => {
      const key = resolveApiKey(env)
      return key ? { kind: 'api-key', label: key.source === 'env' ? `${envKey(env)?.name ?? road.envKeys[0]} (env)` : road.storedLabel, keySource: key.source } : undefined
    },
  }
}
