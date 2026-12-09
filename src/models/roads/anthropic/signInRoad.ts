import { isClaudeAISubscriber } from '../../sign-in/credentials/auth.js'

export function isAnthropicSignInRoad(explicitApiKey?: string): boolean {
  return explicitApiKey === undefined && isClaudeAISubscriber()
}
