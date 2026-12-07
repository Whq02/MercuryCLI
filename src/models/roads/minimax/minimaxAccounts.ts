import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { readStoredMinimaxApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

export const MINIMAX_ENV_KEY = 'MINIMAX_API_KEY'

const road = compatRoadAccounts({
  lane: 'minimax', baseFlag: 'MERCURY_MINIMAX_API_BASE', baseUrl: 'https://api.minimax.io/v1',
  envKeys: [MINIMAX_ENV_KEY], readStored: readStoredMinimaxApiKey, storedLabel: 'MiniMax API key (stored, auth-scoped)',
})

export const minimaxApiBase = road.apiBase
export const minimaxChatCompletionsUrl = road.chatCompletionsUrl
export const minimaxEnvKey = road.envKey
export const resolveMinimaxApiKey = road.resolveApiKey
export const resolveMinimaxAccount = road.resolveAccount

export function minimaxPlanRemainsUrl(env: NodeJS.ProcessEnv = hostEnv()): string {
  return `${(flagEnv('MERCURY_MINIMAX_API_BASE', env)?.trim() || 'https://www.minimax.io/v1').replace(/\/+$/, '')}/token_plan/remains`
}
