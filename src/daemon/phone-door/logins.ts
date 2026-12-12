import { recentSignIns } from '../../models/catalogue/computedDefault.js'
import { getModelOptions, isProviderActionRow } from '../../models/catalogue/modelOptions.js'
import { providerFamilyOfSetting } from '../../models/catalogue/modelTransition.js'
import { buildProviderSnapshot } from '../../models/roads/modelRegistry.js'
import { providerDisplayName } from '../../models/roads/routeLaw.js'
import { isClaudeAISubscriber } from '../../models/sign-in/credentials/auth.js'
import { refreshSignInReads } from '../session-seat/signInView.js'
import type { Login, LoginId, Offered } from './wire/directory.ts'

export function loginsOfThisHome(): Login[] {
  refreshSignInReads()
  const offered = new Map<string, Offered[]>()
  for (const option of getModelOptions()) {
    if (option.unavailable !== undefined || isProviderActionRow(option.value)) continue
    const family = providerFamilyOfSetting(option.value)
    offered.set(family, [...(offered.get(family) ?? []), { id: option.value, name: option.label }])
  }
  const signedInWith = new Map<string, string>(buildProviderSnapshot().providers.map(provider => [provider.id, provider.description.account.kind]))
  const bySignIn = (family: string): boolean => (family === 'anthropic' ? isClaudeAISubscriber() : ['chatgpt-login', 'provider-oauth'].includes(signedInWith.get(family) ?? ''))
  return recentSignIns().map(signIn => ({
    id: signIn.family as LoginId,
    provider: providerDisplayName(signIn.family),
    by: bySignIn(signIn.family) ? 'oauth' : 'api_key',
    windows: [],
    models: offered.get(signIn.family) ?? [],
  }))
}
