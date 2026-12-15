import { resolveBedrockApiKey } from './bedrockAccounts.js'
import type { ActiveSourceUsage, ProviderSessionSpend } from '../providerUsage.js'

export function bedrockUsageView(spend: ProviderSessionSpend): ActiveSourceUsage {
  const credentialed = resolveBedrockApiKey() !== undefined
  if (!credentialed) return { provider: 'bedrock', sourceKind: 'none', label: 'Amazon Bedrock usage', shape: 'none', windows: [], pools: [], spend, whyNot: 'not connected — /logins bedrock adds a key' }
  return { provider: 'bedrock', sourceKind: 'api-key', label: 'API usage', shape: 'api-spend', windows: [], pools: [], spend, tier: 'API billing',
    credits: { state: 'unreported', reason: 'account spend is shown in the AWS Billing console', compact: 'console only' },
    absence: 'The session ledger counts tokens and spend at Amazon’s listed prices, cached input at its own rate. Account spend and quotas are shown in the AWS console; bedrock-runtime states no balance here.' }
}
