import { credentialStoreUnread, credentialsPath, getSecureStorage, removeSecureStorageField } from '../../../platform/secure-storage/index.js'
import { logError } from '../../../platform/logs/errorLog.js'
import { saveGlobalConfig } from '../../../platform/config/globalConfig.js'
import { clearScopeIdentitySnapshot, forgetScopeIdentity } from '../../sign-in/account-ledger/accountIdentity.js'
import { removeApiKeySync } from '../../sign-in/credentials/auth.js'
import { dropCredentialMemos } from '../../sign-in/lifecycle/oauthLifecycle.js'
import { noteCredentialChange, recordSignOut, recordSignOutAndAnnounce } from '../../sign-in/account-ledger/signInLedger.js'
import { PROVIDER_CREDENTIAL_ENV_VARS, endpointSignOutName } from '../../sign-in/credentials/credentialEnvSpellings.js'
import { resetUserCache } from '../../../platform/environment/user.js'
import { revokeOAuthToken } from '../../sign-in/oauth/client.js'
import type { AccountSlot, AccountSlotKind } from './shapes.js'
import { disconnectOpenaiSubscription, openaiAuthPathForDisplay, resolveOpenaiApiKey } from '../openai/openaiAccounts.js'
import { writeStoredOpenaiApiKey, writeStoredZaiApiKey, writeStoredOpenrouterApiKey, writeStoredGeminiApiKey, writeStoredMoonshotApiKey, writeStoredMetaApiKey, writeStoredZenApiKey, writeStoredMinimaxApiKey, writeStoredTogetherApiKey, writeStoredCohereApiKey, writeStoredGroqApiKey, writeStoredMeliousApiKey, writeStoredOrcarouterApiKey, writeStoredCerebrasApiKey, writeStoredDevinApiKey, writeStoredBedrockApiKey, writeStoredFireworksApiKey, writeStoredQwenApiKey, writeStoredDeepseekApiKey, writeStoredXaiApiKey, writeStoredXaiManagementApiKey, writeStoredNousApiKey, writeStoredCompatApiKey, writeStoredHuggingfaceApiKey, writeStoredLocalApiKey, writeStoredMistralApiKey, writeStoredMistralAdminApiKey, clearEveryStoredCompatKey, credentialFileUnwritten, probeCredentialJson, refuseUnreadSecretsStore, takeCredentialKeptAside } from '../../sign-in/account-ledger/providerSecrets.js'
import { disconnectOpenrouterOauthKey, openrouterAuthPathForDisplay } from '../openrouter/openrouterAccounts.js'
import { devinAuthPathForDisplay, disconnectDevinSignIn } from '../devin/devinAccounts.js'
import { disconnectGeminiAiPlan, disconnectGeminiOauth, disconnectGeminiPlan, geminiAuthPathForDisplay } from '../gemini/geminiAccounts.js'
import { GEMINI_AI_PLAN_CONNECTIONS_PAGE, GEMINI_AI_PLAN_LABEL } from '../gemini/geminiAiPlan.js'
import { disconnectMoonshotOauth, moonshotAuthPathForDisplay } from '../moonshot/moonshotAccounts.js'
import { disconnectMetaMuseCode, metaAuthPathForDisplay } from '../meta/metaAccounts.js'
import { clearStoredXaiSubscription, xaiAuthPathForDisplay } from '../xai/xaiOauth.js'
import { clearStoredNousSignin, nousAuthPathForDisplay } from '../nous/nousOauth.js'
import { disconnectHuggingfaceOauth, huggingfaceAuthPathForDisplay } from '../huggingface/huggingfaceAccounts.js'
import { signInOf, signInStoreIds, signIns } from '../../sign-in/slot/list.js'
import { forgetSignIn } from '../../sign-in/slot/store.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export function credentialStoreLeftWords(where: 'keychain' | 'file'): string {
  return where === 'keychain'
    ? 'The keychain entry of Mercury could not be removed; the sign-ins it holds are still stored here. Unlock the keychain, then try again.'
    : `${credentialsPath()} could not be removed; the sign-ins it holds are still stored here. Close what holds the file, then try again.`
}

function refuseUnreadClaudeStore(): void {
  if (getSecureStorage().read()?.claudeAiOauth !== undefined) return
  const unread = credentialStoreUnread()
  if (unread !== null) throw Object.assign(new Error(unread.warning), { code: unread.code })
}

function signOutAnthropicSlot(dir: string): { loginLeft: boolean } {
  refuseUnreadClaudeStore()
  let refreshToken: string | null = null
  try {
    const stored = getSecureStorage().read()?.claudeAiOauth?.refreshToken
    refreshToken = typeof stored === 'string' && stored.length > 0 ? stored : null
  } catch (error) {
    logError(error)
  }
  let loginLeft = false
  let removal: ReturnType<typeof removeSecureStorageField> | undefined
  try {
    removal = removeSecureStorageField('claudeAiOauth')
    loginLeft = removal.removed
  } catch (error) {
    logError(error)
  }
  if (removal !== undefined && !removal.success) {
    throw removal.kept === 0
      ? Object.assign(new Error((removal.left ?? []).map(credentialStoreLeftWords).join(' ')), { code: 'EUNKNOWN' })
      : credentialFileUnwritten(null, credentialsPath(), { code: removal.code })
  }
  try {
    saveGlobalConfig(current => ({ ...current, oauthAccount: undefined }))
  } catch (error) {
    logError(error)
  }
  clearScopeIdentitySnapshot(dir)
  forgetScopeIdentity(dir)
  dropCredentialMemos()
  noteCredentialChange()
  resetUserCache()
  try {
    const { resetLimitsForCredentialSwitch } =
      require('../anthropic/anthropicLimits.js') as typeof import('../anthropic/anthropicLimits.js')
    resetLimitsForCredentialSwitch()
  } catch (error) {
    logError(error)
  }
  if (refreshToken !== null) {
    void revokeOAuthToken(refreshToken).catch(logError)
  }
  return { loginLeft }
}

function signOutRefusalOf(error: unknown): string | null {
  if (!(error instanceof Error) || typeof (error as NodeJS.ErrnoException).code !== 'string') return null
  return `Could not sign out: ${error.message}`
}

export function executeSlotRemoval(slot: AccountSlot): { note: string; mutated: boolean; refused?: true } {
  let outcome: { note: string; mutated: boolean }
  try {
    outcome = routeSlotRemoval(slot)
  } catch (error) {
    const note = signOutRefusalOf(error)
    if (note === null) throw error
    return { note, mutated: false, refused: true }
  }
  if (outcome.mutated) afterCredentialLeft(slot)
  return outcome
}

const ACCOUNT_FILE_SIGN_OUTS: Readonly<Record<string, { path: () => string; signOuts: ReadonlyArray<() => void> }>> = {
  gemini: { path: geminiAuthPathForDisplay, signOuts: [disconnectGeminiOauth, disconnectGeminiPlan, disconnectGeminiAiPlan] },
  huggingface: { path: huggingfaceAuthPathForDisplay, signOuts: [disconnectHuggingfaceOauth] },
  moonshot: { path: moonshotAuthPathForDisplay, signOuts: [disconnectMoonshotOauth] },
  meta: { path: metaAuthPathForDisplay, signOuts: [disconnectMetaMuseCode] },
  openai: { path: openaiAuthPathForDisplay, signOuts: [disconnectOpenaiSubscription] },
  openrouter: { path: openrouterAuthPathForDisplay, signOuts: [disconnectOpenrouterOauthKey] },
  devin: { path: devinAuthPathForDisplay, signOuts: [disconnectDevinSignIn] },
  xai: { path: xaiAuthPathForDisplay, signOuts: [clearStoredXaiSubscription] },
  nous: { path: nousAuthPathForDisplay, signOuts: [clearStoredNousSignin] },
}

export function signOutAccountFileNoSlotReads(family: string): { refused: string } | { keptAside: string } | null {
  const refused: string[] = []
  const attempt = (signOut: () => void): boolean => {
    try {
      signOut()
      return true
    } catch (error) {
      const note = signOutRefusalOf(error)
      if (note === null) throw error
      refused.push(note)
      return false
    }
  }
  attempt(family === 'anthropic' ? refuseUnreadClaudeStore : refuseUnreadSecretsStore)
  const file = Object.hasOwn(ACCOUNT_FILE_SIGN_OUTS, family) ? ACCOUNT_FILE_SIGN_OUTS[family] : undefined
  const state = file === undefined ? 'absent' : probeCredentialJson(file.path()).state
  if (file !== undefined && state !== 'absent' && state !== 'ok') file.signOuts.every(attempt)
  if (refused.length > 0) return { refused: refused.join(' ') }
  const keptAside = file === undefined ? undefined : takeCredentialKeptAside(file.path())
  return keptAside === undefined ? null : { keptAside }
}

export function familiesRefusedIn(notes: readonly string[]): string[] | null {
  const families: string[] = []
  for (const note of notes) {
    const family = Object.keys(ACCOUNT_FILE_SIGN_OUTS).find(name => note.includes(ACCOUNT_FILE_SIGN_OUTS[name]!.path()))
    if (family === undefined) return null
    families.push(family)
  }
  return families
}

function signOutNameOf(slot: AccountSlot): string {
  return slot.family === 'openai-compat' ? endpointSignOutName(slot.name) : slot.family
}

function afterCredentialLeft(slot: AccountSlot): void {
  recordSignOut([signOutNameOf(slot)])
  forgetFamilyObservations(slot.family, slot.kind)
  try {
    const { clearCapHandoffForFamily } = require('../capFailover.js') as typeof import('../capFailover.js')
    clearCapHandoffForFamily(slot.family)
  } catch (error) {
    passedOver(error)
  }
}

function forgetFamilyObservations(family: string, kind: AccountSlotKind): void {
  try {
    switch (family) {
      case 'openai': {
        const { forgetOpenaiLimitSource } =
          require('../openai/openaiLimitState.js') as typeof import('../openai/openaiLimitState.js')
        forgetOpenaiLimitSource(kind === 'api-key' ? 'api-key' : 'chatgpt-subscription')
        return
      }
      case 'openrouter': {
        const { forgetOpenrouterObservedLimit } =
          require('../openrouter/openrouterUsageState.js') as typeof import('../openrouter/openrouterUsageState.js')
        forgetOpenrouterObservedLimit()
        return
      }
      case 'gemini': {
        const { forgetGeminiObservedLimit } =
          require('../gemini/geminiUsageState.js') as typeof import('../gemini/geminiUsageState.js')
        forgetGeminiObservedLimit()
        return
      }
      case 'huggingface': {
        const { forgetHuggingfaceObservedLimits } =
          require('../huggingface/huggingfaceUsageState.js') as typeof import('../huggingface/huggingfaceUsageState.js')
        forgetHuggingfaceObservedLimits()
        return
      }
      default:
        return
    }
  } catch (error) {
    passedOver(error)
  }
}

function routeSlotRemoval(slot: AccountSlot): { note: string; mutated: boolean } {
  const removal = slot.removal
  switch (removal.route) {
    case 'excluded':
    case 'owner':
    case 'settings':
      return { note: removal.note, mutated: false }
    case 'env':
      recordSignOutAndAnnounce(signOutNameOf(slot))
      return {
        note: `${removal.envVar} is set in your shell — unset it in your shell to remove; Mercury never edits your environment`,
        mutated: false,
      }
    case 'anthropic-oauth': {
      const snapshot =
        slot.scope !== undefined && (slot.scope.uuid !== undefined || slot.scope.email !== undefined)
      if (!slot.signedIn && slot.expired !== true && !snapshot) {
        forgetScopeIdentity(removal.dir)
        return { note: 'not signed in — nothing to sign out (↵ signs in)', mutated: false }
      }
      const { loginLeft } = signOutAnthropicSlot(removal.dir)
      return loginLeft
        ? {
            note: `signing out this Claude login — tokens ${slot.signedIn ? 'revoked and dropped' : 'dropped'}; the home, transcripts, and config stay (/logout stays the global verb)`,
            mutated: true,
          }
        : {
            note: 'no Claude login was stored here — the stale identity snapshot cleared; the home, transcripts, and config stay (↵ signs in)',
            mutated: true,
          }
    }
    case 'anthropic-managed-key':
      removeApiKeySync()
      return { note: 'clearing the /logins managed key (config + keychain)', mutated: true }
    case 'openai-subscription': {
      disconnectOpenaiSubscription()
      const key = resolveOpenaiApiKey()
      return {
        note: `ChatGPT subscription disconnected — tokens dropped.${key ? ` The OpenAI API key (${key.source}) still resolves as the api-key source.` : ''}`,
        mutated: true,
      }
    }
    case 'openai-stored-key':
      writeStoredOpenaiApiKey(null)
      return { note: 'stored OpenAI API key cleared from the auth-scoped store', mutated: true }
    case 'zai-stored-key':
      writeStoredZaiApiKey(null)
      return { note: 'stored Z.AI API key cleared from the auth-scoped store', mutated: true }
    case 'openrouter-oauth-key':
      disconnectOpenrouterOauthKey()
      return {
        note: 'OAuth-minted OpenRouter key dropped locally — revoke it at openrouter.ai → Settings → Keys to kill it server-side',
        mutated: true,
      }
    case 'openrouter-stored-key':
      writeStoredOpenrouterApiKey(null)
      return { note: 'stored OpenRouter API key cleared from the auth-scoped store', mutated: true }
    case 'gemini-oauth':
      disconnectGeminiOauth()
      return {
        note: 'Google OAuth tokens dropped — full revocation lives at myaccount.google.com → Security → Third-party access',
        mutated: true,
      }
    case 'gemini-plan':
      disconnectGeminiPlan()
      return {
        note: 'Google sign-in dropped — full revocation lives at myaccount.google.com → Security → Third-party access',
        mutated: true,
      }
    case 'gemini-ai-plan':
      disconnectGeminiAiPlan()
      return {
        note: `${GEMINI_AI_PLAN_LABEL} signed out on this device — Google keeps the grant until it ends; /logins gemini disconnects it, or ${GEMINI_AI_PLAN_CONNECTIONS_PAGE}`,
        mutated: true,
      }
    case 'gemini-stored-key':
      writeStoredGeminiApiKey(null)
      return { note: 'stored Gemini API key cleared from the auth-scoped store', mutated: true }
    case 'moonshot-stored-key':
      writeStoredMoonshotApiKey(null)
      return { note: 'stored Moonshot API key cleared from the auth-scoped store', mutated: true }
    case 'moonshot-oauth':
      disconnectMoonshotOauth()
      return {
        note: 'Kimi sign-in disconnected — tokens dropped (the region choice stays remembered for the next /logins moonshot).',
        mutated: true,
      }
    case 'meta-muse-code':
      disconnectMetaMuseCode()
      return { note: 'Muse Code sign-in dropped — the minted key and account token are cleared locally', mutated: true }
    case 'meta-stored-key':
      writeStoredMetaApiKey(null)
      return { note: 'stored Meta API key cleared from the auth-scoped store', mutated: true }
    case 'zen-stored-key':
      writeStoredZenApiKey(null)
      return { note: 'stored OpenCode Zen API key cleared from the auth-scoped store', mutated: true }
    case 'minimax-stored-key':
      writeStoredMinimaxApiKey(null)
      return { note: 'stored MiniMax API key cleared from the auth-scoped store', mutated: true }
    case 'together-stored-key':
      writeStoredTogetherApiKey(null)
      return { note: 'stored Together AI API key cleared from the auth-scoped store', mutated: true }
    case 'cohere-stored-key':
      writeStoredCohereApiKey(null)
      return { note: 'stored Cohere API key cleared from the auth-scoped store', mutated: true }
    case 'groq-stored-key':
      writeStoredGroqApiKey(null)
      return { note: 'stored Groq API key cleared from the auth-scoped store', mutated: true }
    case 'melious-stored-key':
      writeStoredMeliousApiKey(null)
      return { note: 'stored Melious AI API key cleared from the auth-scoped store', mutated: true }
    case 'orcarouter-stored-key':
      writeStoredOrcarouterApiKey(null)
      return { note: 'OrcaRouter API key removed', mutated: true }
    case 'cerebras-stored-key':
      writeStoredCerebrasApiKey(null)
      return { note: 'stored Cerebras API key cleared from the auth-scoped store', mutated: true }
    case 'devin-signin':
      disconnectDevinSignIn()
      return { note: 'Devin sign-in dropped from this profile', mutated: true }
    case 'devin-stored-key':
      writeStoredDevinApiKey(null)
      return { note: 'stored Devin API key cleared from the auth-scoped store', mutated: true }
    case 'bedrock-stored-key':
      writeStoredBedrockApiKey(null)
      return { note: 'stored Amazon Bedrock API key cleared from the auth-scoped store', mutated: true }
    case 'fireworks-stored-key':
      writeStoredFireworksApiKey(null)
      return { note: 'stored Fireworks API key cleared from the auth-scoped store', mutated: true }
    case 'qwen-stored-key':
      writeStoredQwenApiKey(null)
      return { note: 'stored QwenCloud or Model Studio API key and its endpoint cleared from the auth-scoped store', mutated: true }
    case 'deepseek-stored-key':
      writeStoredDeepseekApiKey(null)
      return { note: 'stored DeepSeek API key cleared from the auth-scoped store', mutated: true }
    case 'xai-oauth':
      clearStoredXaiSubscription()
      return { note: 'Grok sign-in forgotten locally; revoke the shared grant in your xAI account to end it server-side', mutated: true }
    case 'xai-stored-key':
      writeStoredXaiApiKey(null)
      return { note: 'stored xAI API key cleared from the auth-scoped store', mutated: true }
    case 'xai-management-key':
      writeStoredXaiManagementApiKey(null)
      return { note: 'stored xAI management key cleared; the inference key stays', mutated: true }
    case 'nous-stored-key':
      writeStoredNousApiKey(null)
      return { note: 'stored Nous Portal API key cleared from the auth-scoped store', mutated: true }
    case 'nous-signin':
      clearStoredNousSignin()
      return { note: 'Nous Portal sign-in forgotten locally; the Portal account page ends it server-side', mutated: true }
    case 'compat-stored-key':
      writeStoredCompatApiKey(null, removal.endpoint)
      return { note: 'stored endpoint API key cleared from the auth-scoped store', mutated: true }
    case 'sign-in':
      forgetSignIn(removal.id)
      return { note: `${signInOf(removal.id)?.label ?? removal.id} sign-in forgotten locally; its provider's account page ends it there`, mutated: true }
    case 'huggingface-oauth':
      disconnectHuggingfaceOauth()
      return {
        note: 'Hugging Face OAuth tokens dropped — revoke the grant at huggingface.co → Settings → Connected applications to kill it server-side',
        mutated: true,
      }
    case 'huggingface-stored-key':
      writeStoredHuggingfaceApiKey(null)
      return { note: 'stored Hugging Face token cleared from the auth-scoped store', mutated: true }
    case 'local-stored-key':
      writeStoredLocalApiKey(null)
      return { note: 'stored local-server key cleared from the auth-scoped store', mutated: true }
    case 'mistral-stored-key':
      writeStoredMistralApiKey(null)
      return { note: 'stored Mistral API key cleared from the auth-scoped store', mutated: true }
    case 'mistral-admin-key':
      writeStoredMistralAdminApiKey(null)
      return { note: 'stored Mistral Admin API key cleared; the inference key stays', mutated: true }
  }
}

export function signOutEveryEngineCredential(): string[] {
  const steps: Array<[AccountSlot['removal']['route'], () => void]> = [
    ['openai-subscription', disconnectOpenaiSubscription],
    ['openai-stored-key', () => writeStoredOpenaiApiKey(null)],
    ['zai-stored-key', () => writeStoredZaiApiKey(null)],
    ['openrouter-oauth-key', disconnectOpenrouterOauthKey],
    ['openrouter-stored-key', () => writeStoredOpenrouterApiKey(null)],
    ['gemini-oauth', disconnectGeminiOauth],
    ['gemini-plan', disconnectGeminiPlan],
    ['gemini-ai-plan', disconnectGeminiAiPlan],
    ['gemini-stored-key', () => writeStoredGeminiApiKey(null)],
    ['moonshot-oauth', disconnectMoonshotOauth],
    ['moonshot-stored-key', () => writeStoredMoonshotApiKey(null)],
    ['deepseek-stored-key', () => writeStoredDeepseekApiKey(null)],
    ['xai-oauth', clearStoredXaiSubscription],
    ['xai-stored-key', () => writeStoredXaiApiKey(null)],
    ['xai-management-key', () => writeStoredXaiManagementApiKey(null)],
    ['meta-muse-code', disconnectMetaMuseCode],
    ['meta-stored-key', () => writeStoredMetaApiKey(null)],
    ['zen-stored-key', () => writeStoredZenApiKey(null)],
    ['minimax-stored-key', () => writeStoredMinimaxApiKey(null)],
    ['together-stored-key', () => writeStoredTogetherApiKey(null)],
    ['cohere-stored-key', () => writeStoredCohereApiKey(null)],
    ['groq-stored-key', () => writeStoredGroqApiKey(null)],
    ['melious-stored-key', () => writeStoredMeliousApiKey(null)],
    ['orcarouter-stored-key', () => writeStoredOrcarouterApiKey(null)],
    ['cerebras-stored-key', () => writeStoredCerebrasApiKey(null)],
    ['fireworks-stored-key', () => writeStoredFireworksApiKey(null)],
    ['qwen-stored-key', () => writeStoredQwenApiKey(null)],
    ['devin-signin', disconnectDevinSignIn],
    ['devin-stored-key', () => writeStoredDevinApiKey(null)],
    ['bedrock-stored-key', () => writeStoredBedrockApiKey(null)],
    ['compat-stored-key', clearEveryStoredCompatKey],
    ['sign-in', () => signInStoreIds().forEach(forgetSignIn)],
    ['huggingface-oauth', disconnectHuggingfaceOauth],
    ['huggingface-stored-key', () => writeStoredHuggingfaceApiKey(null)],
    ['local-stored-key', () => writeStoredLocalApiKey(null)],
    ['mistral-stored-key', () => writeStoredMistralApiKey(null)],
    ['mistral-admin-key', () => writeStoredMistralAdminApiKey(null)],
    ['nous-stored-key', () => writeStoredNousApiKey(null)],
    ['nous-signin', clearStoredNousSignin],
  ]
  const refused: string[] = []
  for (const [, step] of steps) {
    try {
      step()
    } catch (error) {
      logError(error)
      const note = signOutRefusalOf(error)
      if (note !== null && !refused.includes(note)) refused.push(note)
    }
  }
  for (const [family, kind] of [
    ['openai', 'subscription'],
    ['openai', 'api-key'],
    ['openrouter', 'api-key'],
    ['gemini', 'oauth'],
    ['huggingface', 'oauth'],
  ] as const) {
    forgetFamilyObservations(family, kind)
  }
  recordSignOut([...Object.keys(PROVIDER_CREDENTIAL_ENV_VARS), ...signIns().map(signIn => endpointSignOutName(signIn.id))])
  return refused
}
