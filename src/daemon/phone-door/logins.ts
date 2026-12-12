import { recentSignIns } from '../../models/catalogue/computedDefault.js'
import { renderModelName } from '../../models/catalogue/engineModel.js'
import { isModelAllowed } from '../../models/catalogue/modelAllowlist.js'
import { providerFamilyOfSetting } from '../../models/catalogue/modelTransition.js'
import { PROVIDER_ID_SPACES } from '../../models/roads/idSpaces.js'
import { buildProviderSnapshot } from '../../models/roads/modelRegistry.js'
import { providerDisplayName } from '../../models/roads/routeLaw.js'
import { readModelListFacts } from '../../models/roads/typedModelIds.js'
import { isClaudeAISubscriber } from '../../models/sign-in/credentials/auth.js'
import { refreshSignInReads } from '../session-seat/signInView.js'
import type { Login, LoginId, Offered } from './wire/directory.ts'

function settingOf(family: string, id: string): string | null {
  if (providerFamilyOfSetting(id) === family) return id
  const prefix = PROVIDER_ID_SPACES.find(space => space.route === family)?.qualifiedPrefix
  return prefix !== undefined && providerFamilyOfSetting(prefix + id) === family ? prefix + id : null
}

export function loginsOfThisHome(): Login[] {
  refreshSignInReads()
  const known = new Map<string, readonly string[]>(readModelListFacts().map(fact => [fact.family, fact.list.kind === 'list' ? fact.list.ids : fact.typed]))
  const signedInWith = new Map<string, string>(buildProviderSnapshot().providers.map(provider => [provider.id, provider.description.account.kind]))
  const bySignIn = (family: string): boolean => (family === 'anthropic' ? isClaudeAISubscriber() : ['chatgpt-login', 'provider-oauth'].includes(signedInWith.get(family) ?? ''))
  return recentSignIns().map(signIn => ({
    id: signIn.family as LoginId,
    provider: providerDisplayName(signIn.family),
    by: bySignIn(signIn.family) ? 'oauth' : 'api_key',
    windows: [],
    models: (known.get(signIn.family) ?? []).flatMap((id): Offered[] => {
      const setting = settingOf(signIn.family, id)
      return setting !== null && isModelAllowed(setting) ? [{ id: setting, name: renderModelName(setting) }] : []
    }),
  }))
}
