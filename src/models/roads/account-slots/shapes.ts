import type { AccountScope } from '../../sign-in/account-ledger/scopeScan.js'
import type { ProviderFamilyPresence } from '../providerUsage.js'

export type AccountSlotKind = 'oauth' | 'subscription' | 'api-key'

export type SlotRemoval =
  | { route: 'anthropic-oauth'; dir: string }
  | { route: 'anthropic-managed-key' }
  | { route: 'openai-subscription' }
  | { route: 'openai-stored-key' }
  | { route: 'zai-stored-key' }
  | { route: 'openrouter-oauth-key' }
  | { route: 'openrouter-stored-key' }
  | { route: 'gemini-oauth' }
  | { route: 'gemini-plan' }
  | { route: 'gemini-ai-plan' }
  | { route: 'gemini-stored-key' }
  | { route: 'moonshot-stored-key' }
  | { route: 'moonshot-oauth' }
  | { route: 'deepseek-stored-key' }
  | { route: 'xai-oauth' }
  | { route: 'xai-stored-key' }
  | { route: 'xai-management-key' }
  | { route: 'meta-muse-code' }
  | { route: 'meta-stored-key' }
  | { route: 'zen-stored-key' }
  | { route: 'minimax-stored-key' }
  | { route: 'together-stored-key' }
  | { route: 'cohere-stored-key' }
  | { route: 'groq-stored-key' }
  | { route: 'melious-stored-key' }
  | { route: 'orcarouter-stored-key' }
  | { route: 'cerebras-stored-key' }
  | { route: 'fireworks-stored-key' }
  | { route: 'qwen-stored-key' }
  | { route: 'devin-signin' }
  | { route: 'devin-stored-key' }
  | { route: 'bedrock-stored-key' }
  | { route: 'compat-stored-key'; endpoint?: string }
  | { route: 'sign-in'; id: string }
  | { route: 'huggingface-oauth' }
  | { route: 'huggingface-stored-key' }
  | { route: 'local-stored-key' }
  | { route: 'mistral-stored-key' }
  | { route: 'mistral-admin-key' }
  | { route: 'nous-stored-key' }
  | { route: 'nous-signin' }
  | { route: 'env'; envVar: string }
  | { route: 'settings'; note: string }
  | { route: 'owner'; note: string }
  | { route: 'excluded'; note: string }

interface AccountSlotCommon {
  family: string
  id: string
  name: string
  kindLabel: string
  identity: string
  signInEmail?: string
  credits?: import('../providerUsage.js').UsageCreditsView
  active: boolean
  envPinned: boolean
  signedIn: boolean
  expired?: boolean
  scope?: AccountScope
  stateNote?: string
  removal: SlotRemoval
}

export type AccountSlot = AccountSlotCommon & ({ kind: 'api-key'; keyFingerprint: string } | { kind: Exclude<AccountSlotKind, 'api-key'>; keyFingerprint?: string })

export interface FamilySlotGroup {
  family: ProviderFamilyPresence
  slots: AccountSlot[]
}
