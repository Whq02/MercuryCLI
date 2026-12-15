import type { SlotRemoval, AccountSlot } from './shapes.js'
import { credentialFingerprint, maskedKeyTail } from '../../sign-in/account-ledger/credentialIdentity.js'
import { readStoredMistralApiKey, readStoredMistralAdminApiKey, readStoredNousApiKey, readStoredZenApiKey, readStoredMinimaxApiKey, readStoredTogetherApiKey, readStoredCohereApiKey, readStoredGroqApiKey, readStoredMeliousApiKey, readStoredOrcarouterApiKey, readStoredCerebrasApiKey, readStoredFireworksApiKey, readStoredBedrockApiKey, readStoredQwenApiKey, readStoredDeepseekApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { nousStoredTokens, readPreferredNousSource, nousSigninRefusal, NOUS_SIGNIN_EXPIRED_LINE } from '../nous/nousOauth.js'
import { qwenBoundPlanLabel } from '../qwen/qwenAccounts.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export const label = (parts: (string | undefined)[]): string => parts.filter(Boolean).join(' ')

export function keyLaneSlots(args: {
  family: string
  envVar: string
  envKey: string | undefined
  storedKey: string | undefined
  storedRemoval: SlotRemoval
}): AccountSlot[] {
  const slots: AccountSlot[] = []
  if (args.envKey) {
    slots.push({
      family: args.family,
      id: `${args.family}:env-key`,
      name: 'api-key',
      kind: 'api-key',
      keyFingerprint: credentialFingerprint(args.envKey),
      kindLabel: 'API key · env',
      identity: label([`${args.envVar} (env)`, maskedKeyTail(args.envKey)]),
      active: true,
      envPinned: true,
      signedIn: true,
      removal: { route: 'env', envVar: args.envVar },
    })
  }
  if (args.storedKey) {
    slots.push({
      family: args.family,
      id: `${args.family}:stored-key`,
      name: 'api-key',
      kind: 'api-key',
      keyFingerprint: credentialFingerprint(args.storedKey),
      kindLabel: 'API key',
      identity: label(['stored key (auth-scoped)', maskedKeyTail(args.storedKey)]),
      active: !args.envKey,
      envPinned: false,
      signedIn: true,
      ...(args.envKey ? { stateNote: 'shadowed — the environment variable wins' } : {}),
      removal: args.storedRemoval,
    })
  }
  return slots
}

export function mistralSlots(): AccountSlot[] {
  const envKey = hostEnv().MISTRAL_API_KEY?.trim() || undefined
  const storedKey = readStoredMistralApiKey()
  const slots = keyLaneSlots({ family: 'mistral', envVar: 'MISTRAL_API_KEY', envKey, storedKey, storedRemoval: { route: 'mistral-stored-key' } })
  const adminEnv = hostEnv().MISTRAL_ADMIN_API_KEY?.trim() || undefined
  const adminStored = readStoredMistralAdminApiKey()
  for (const [source, key] of [['env', adminEnv], ['stored', adminStored]] as const) {
    if (!key) continue
    slots.push({
      family: 'mistral', id: `mistral:admin-${source}`, name: 'admin', kind: 'api-key', keyFingerprint: credentialFingerprint(key),
      kindLabel: `Admin API key${source === 'env' ? ' · env' : ''}`,
      identity: source === 'env' ? 'MISTRAL_ADMIN_API_KEY (env)' : 'stored Admin API key (auth-scoped)',
      active: false, envPinned: source === 'env', signedIn: true,
      stateNote: source === 'stored' && adminEnv ? 'usage only — shadowed by MISTRAL_ADMIN_API_KEY' : 'usage only — not an inference credential',
      removal: source === 'env' ? { route: 'env', envVar: 'MISTRAL_ADMIN_API_KEY' } : { route: 'mistral-admin-key' },
    })
  }
  return slots
}

export function nousSlots(): AccountSlot[] {
  const envKey = hostEnv().NOUS_API_KEY?.trim() || undefined
  const storedKey = readStoredNousApiKey()
  const slots = keyLaneSlots({ family: 'nous', envVar: 'NOUS_API_KEY', envKey, storedKey, storedRemoval: { route: 'nous-stored-key' } })
  const signin = nousStoredTokens()
  if (signin) {
    const active = !envKey && (readPreferredNousSource() !== 'api-key' || !storedKey)
    const expired = !signin.refreshToken || nousSigninRefusal() !== undefined
    if (active) for (const slot of slots) { slot.active = false; slot.stateNote = 'Nous Portal sign-in selected' }
    slots.unshift({ family: 'nous', id: 'nous:signin', name: 'sign-in', kind: 'oauth', kindLabel: 'Nous Portal sign-in',
      identity: signin.accountId !== undefined ? `Nous Portal account ${signin.accountId}` : 'Nous Portal account', active: active && !expired, envPinned: false, signedIn: !expired,
      ...(expired ? { stateNote: NOUS_SIGNIN_EXPIRED_LINE } : {}), removal: { route: 'nous-signin' } })
  }
  return slots
}

export function zenSlots(): AccountSlot[] {
  const envKey = hostEnv().OPENCODE_API_KEY?.trim() || undefined
  const storedKey = readStoredZenApiKey()
  return keyLaneSlots({ family: 'zen', envVar: 'OPENCODE_API_KEY', envKey, storedKey, storedRemoval: { route: 'zen-stored-key' } })
}

export function minimaxSlots(): AccountSlot[] {
  const envKey = hostEnv().MINIMAX_API_KEY?.trim() || undefined
  const storedKey = readStoredMinimaxApiKey()
  return keyLaneSlots({ family: 'minimax', envVar: 'MINIMAX_API_KEY', envKey, storedKey, storedRemoval: { route: 'minimax-stored-key' } })
}

export function togetherSlots(): AccountSlot[] {
  const envKey = hostEnv().TOGETHER_API_KEY?.trim() || hostEnv().TOGETHER_AI_API_KEY?.trim() || undefined
  const storedKey = readStoredTogetherApiKey()
  return keyLaneSlots({ family: 'together', envVar: hostEnv().TOGETHER_API_KEY?.trim() ? 'TOGETHER_API_KEY' : hostEnv().TOGETHER_AI_API_KEY?.trim() ? 'TOGETHER_AI_API_KEY' : 'TOGETHER_API_KEY', envKey, storedKey, storedRemoval: { route: 'together-stored-key' } })
}

export function cohereSlots(): AccountSlot[] {
  const envKey = hostEnv().COHERE_API_KEY?.trim() || hostEnv().CO_API_KEY?.trim() || undefined
  const storedKey = readStoredCohereApiKey()
  return keyLaneSlots({ family: 'cohere', envVar: hostEnv().COHERE_API_KEY?.trim() ? 'COHERE_API_KEY' : hostEnv().CO_API_KEY?.trim() ? 'CO_API_KEY' : 'COHERE_API_KEY', envKey, storedKey, storedRemoval: { route: 'cohere-stored-key' } })
}

export function groqSlots(): AccountSlot[] {
  const envKey = hostEnv().GROQ_API_KEY?.trim() || undefined
  const storedKey = readStoredGroqApiKey()
  return keyLaneSlots({ family: 'groq', envVar: 'GROQ_API_KEY', envKey, storedKey, storedRemoval: { route: 'groq-stored-key' } })
}

export function meliousSlots(): AccountSlot[] {
  const envKey = hostEnv().MELIOUS_API_KEY?.trim() || undefined
  const storedKey = readStoredMeliousApiKey()
  return keyLaneSlots({ family: 'melious', envVar: 'MELIOUS_API_KEY', envKey, storedKey, storedRemoval: { route: 'melious-stored-key' } })
}

export function orcarouterSlots(): AccountSlot[] {
  const envKey = hostEnv().ORCAROUTER_API_KEY?.trim() || undefined
  const storedKey = readStoredOrcarouterApiKey()
  return keyLaneSlots({ family: 'orcarouter', envVar: 'ORCAROUTER_API_KEY', envKey, storedKey, storedRemoval: { route: 'orcarouter-stored-key' } })
}

export function cerebrasSlots(): AccountSlot[] {
  const envKey = hostEnv().CEREBRAS_API_KEY?.trim() || undefined
  const storedKey = readStoredCerebrasApiKey()
  return keyLaneSlots({ family: 'cerebras', envVar: 'CEREBRAS_API_KEY', envKey, storedKey, storedRemoval: { route: 'cerebras-stored-key' } })
}

export function fireworksSlots(): AccountSlot[] {
  const envKey = hostEnv().FIREWORKS_API_KEY?.trim() || undefined
  const storedKey = readStoredFireworksApiKey()
  return keyLaneSlots({ family: 'fireworks', envVar: 'FIREWORKS_API_KEY', envKey, storedKey, storedRemoval: { route: 'fireworks-stored-key' } })
}

export function bedrockSlots(): AccountSlot[] {
  const envKey = hostEnv().AWS_BEARER_TOKEN_BEDROCK?.trim() || undefined
  const storedKey = readStoredBedrockApiKey()
  return keyLaneSlots({ family: 'bedrock', envVar: 'AWS_BEARER_TOKEN_BEDROCK', envKey, storedKey, storedRemoval: { route: 'bedrock-stored-key' } })
}

export function qwenSlots(): AccountSlot[] {
  const envKey = hostEnv().DASHSCOPE_API_KEY?.trim() || undefined
  const storedKey = readStoredQwenApiKey()
  const slots = keyLaneSlots({ family: 'qwen', envVar: 'DASHSCOPE_API_KEY', envKey, storedKey, storedRemoval: { route: 'qwen-stored-key' } })
  const plan = qwenBoundPlanLabel()
  if (plan !== undefined) {
    for (const slot of slots) {
      slot.kindLabel = `${plan.kind} · ${slot.kindLabel}`
      slot.identity = label([slot.envPinned ? `DASHSCOPE_API_KEY (env, ${plan.endpoint})` : `${plan.kind} key (auth-scoped, ${plan.endpoint})`, maskedKeyTail(slot.envPinned ? envKey! : storedKey!)])
    }
  }
  return slots
}

export function deepseekSlots(): AccountSlot[] {
  const envKey = hostEnv().DEEPSEEK_API_KEY?.trim() || undefined
  const storedKey = readStoredDeepseekApiKey()
  return keyLaneSlots({
    family: 'deepseek',
    envVar: 'DEEPSEEK_API_KEY',
    envKey,
    storedKey,
    storedRemoval: { route: 'deepseek-stored-key' },
  })
}
