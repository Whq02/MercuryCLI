import { getAnthropicApiKey, isClaudeAISubscriber } from '../sign-in/credentials/auth.js'
import { anthropicLimitVerdict, type RateLimitType } from './anthropic/anthropicLimits.js'
import { anthropicSignInWords, anthropicWindowWords, type AnthropicWindowObservation } from './anthropicRefusal.js'
import { getGptSeatAvailability } from './openai/openaiCatalogue.js'
import { providerDisplayName } from './routeLaw.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'zai'
  | 'moonshot'
  | 'deepseek'
  | 'xai'
  | 'meta'
  | 'openai-compat'
  | 'openrouter'
  | 'gemini'
  | 'huggingface'
  | 'local'
  | 'mistral'
  | 'nous'
  | 'zen'
  | 'minimax'
  | 'together'
  | 'cohere'
  | 'groq'
  | 'melious'
  | 'orcarouter'
  | 'cerebras'
  | 'fireworks'
  | 'qwen'
  | 'devin'
  | 'bedrock'

export interface ProviderUsability {
  provider: ProviderId | 'unrecognised'
  credential: 'oauth' | 'api-key' | 'keyless' | 'none'
  limit: 'allowed' | 'allowed_warning' | 'rejected' | 'unknown'
  usable: boolean
  blockers: string[]
  limitBlocker?: string
  delegationCapped?: boolean
  limitClaim?: RateLimitType
  signInExpired?: boolean
}

export interface ProviderUsabilityReads {
  anthropicApiKey: () => string | null
  anthropicSubscriber: () => boolean
  anthropicBearerToken?: () => boolean
  anthropicLimitStatus: () => 'allowed' | 'allowed_warning' | 'rejected' | 'unknown'
  anthropicLimitObservation?: () => AnthropicWindowObservation | undefined
  anthropicSignInExpired?: () => boolean
  gptSeat: () => { state: 'ready' | 'disabled'; reason?: string; why?: string }
  zaiKeyPresent: () => boolean
  moonshotAccount?: () => { kind: 'kimi-oauth' | 'api-key' } | undefined
  deepseekKeyPresent?: () => boolean
  xaiAccount?: () => { kind: 'grok-subscription' | 'api-key' } | undefined
  xaiKeyPresent?: () => boolean
  metaAccount?: () => { kind: 'muse-code' | 'api-key' } | undefined
  metaKeyPresent?: () => boolean
  mistralKeyPresent?: () => boolean
  nousKeyPresent?: () => boolean
  nousAccount?: () => { kind: 'signin' | 'api-key'; expired?: boolean } | undefined
  nousSigninRefused?: () => string | undefined
  zenKeyPresent?: () => boolean
  minimaxKeyPresent?: () => boolean
  togetherKeyPresent?: () => boolean
  cohereKeyPresent?: () => boolean
  groqKeyPresent?: () => boolean
  meliousKeyPresent?: () => boolean
  orcarouterKeyPresent?: () => boolean
  cerebrasKeyPresent?: () => boolean
  fireworksKeyPresent?: () => boolean
  qwenKeyPresent?: () => boolean
  devinAccount?: () => { kind: 'sign-in' | 'api-key' } | undefined
  bedrockKeyPresent?: () => boolean
  compatConfigured?: () => boolean
  compatAccount?: () => { kind: 'api-key' | 'keyless' } | undefined
  huggingfaceAccount?: () => { kind: 'oauth' | 'api-key' } | undefined
  localServerPresent?: () => boolean
  localAccount?: () => { label: string; modelCount: number } | undefined
  openrouterKeyPresent?: () => boolean
  openrouterKeyRefused?: () => string | undefined
  geminiAccount?: () => { kind: 'oauth' | 'api-key' | 'plan' | 'ai-plan' } | undefined
  openaiLimitWindow?: () => { state: 'limited' | 'clear' }
  openrouterLimitWindow?: () => { state: 'limited' | 'clear' }
  geminiLimitWindow?: () => { state: 'limited' | 'clear' }
  huggingfaceLimitWindow?: () => { state: 'limited' | 'clear' }
  huggingfaceBillingState?: () => { state: 'credit-exhausted' | 'clear' }
  laneBillingState?: (
    lane: ProviderId,
  ) => { state: 'credit-exhausted'; detail: string; remedy: string } | { state: 'clear' }
  carryWords?: (lane: ProviderId) => string | undefined
}

export function anthropicLimitReads(
  clock: () => number = Date.now,
): Pick<ProviderUsabilityReads, 'anthropicLimitStatus' | 'anthropicLimitObservation'> {
  return {
    anthropicLimitStatus: () => anthropicLimitVerdict(clock()).status,
    anthropicLimitObservation: () => {
      const verdict = anthropicLimitVerdict(clock())
      if (verdict.observedAtMs === undefined || verdict.account === undefined) return undefined
      return {
        account: verdict.account,
        observedAtMs: verdict.observedAtMs,
        ...(verdict.resetsAtMs !== undefined ? { resetsAtMs: verdict.resetsAtMs } : {}),
        ...(verdict.lapsesAtMs !== undefined ? { lapsesAtMs: verdict.lapsesAtMs } : {}),
        ...(verdict.claim !== undefined ? { claim: verdict.claim } : {}),
      }
    },
  }
}

export interface ProviderUsabilityReadOptions {
  fetchCatalogues?: boolean
}

function kickAnthropicDoors(): void {
  try {
    const { kickAnthropicCatalogue } =
      require('./anthropic/anthropicCatalogue.js') as typeof import('./anthropic/anthropicCatalogue.js')
    kickAnthropicCatalogue()
  } catch (error) {
    passedOver(error)
    return
  }
}

function liveProviderUsabilityReads(opts?: ProviderUsabilityReadOptions): ProviderUsabilityReads {
  const fetchCatalogues = opts?.fetchCatalogues === true
  if (fetchCatalogues) kickAnthropicDoors()
  return {
    anthropicApiKey: () => {
      try {
        return getAnthropicApiKey()
      } catch (error) {
        passedOver(error)
        return null
      }
    },
    anthropicSubscriber: () => isClaudeAISubscriber(),
    anthropicBearerToken: () => {
      const { anthropicCredentialPresence } =
        require('./providerUsage.js') as typeof import('./providerUsage.js')
      return anthropicCredentialPresence({
        claudeSubscriber: () => false,
        anthropicApiKeyPresent: () => false,
      }).credentialed
    },
    ...anthropicLimitReads(),
    anthropicSignInExpired: () => {
      const { observedCredentialWall } =
        require('./credentialWall.js') as typeof import('./credentialWall.js')
      return observedCredentialWall('anthropic') === 'sign-in'
    },
    gptSeat: () => getGptSeatAvailability(fetchCatalogues ? { fetch: true } : undefined),
    zaiKeyPresent: () => {
      const { resolveZaiApiKey } =
        require('./providerDiscovery.js') as typeof import('./providerDiscovery.js')
      return resolveZaiApiKey() !== undefined
    },
    moonshotAccount: () => {
      const { resolveMoonshotAccount } =
        require('./moonshot/moonshotAccounts.js') as typeof import('./moonshot/moonshotAccounts.js')
      return resolveMoonshotAccount()
    },
    metaKeyPresent: () => {
      const { resolveMetaApiKey } = require('./meta/metaAccounts.js') as typeof import('./meta/metaAccounts.js')
      return resolveMetaApiKey() !== undefined
    },
    metaAccount: () => {
      const { resolveMetaAccount } = require('./meta/metaAccounts.js') as typeof import('./meta/metaAccounts.js')
      return resolveMetaAccount()
    },
    mistralKeyPresent: () => {
      const { resolveMistralApiKey } = require('./mistral/mistralAccounts.js') as typeof import('./mistral/mistralAccounts.js')
      return resolveMistralApiKey() !== undefined
    },
    nousKeyPresent: () => {
      const { resolveNousAccount } = require('./nous/nousAccounts.js') as typeof import('./nous/nousAccounts.js')
      return resolveNousAccount() !== undefined
    },
    nousAccount: () => {
      const { resolveNousAccount } = require('./nous/nousAccounts.js') as typeof import('./nous/nousAccounts.js')
      return resolveNousAccount()
    },
    nousSigninRefused: () => {
      const { nousSigninRefusal, nousSigninRefusalNote } = require('./nous/nousOauth.js') as typeof import('./nous/nousOauth.js')
      const refused = nousSigninRefusal()
      return refused === undefined ? undefined : nousSigninRefusalNote(refused)
    },
    zenKeyPresent: () => {
      const { resolveZenApiKey } = require('./zen/zenAccounts.js') as typeof import('./zen/zenAccounts.js')
      return resolveZenApiKey() !== undefined
    },
    minimaxKeyPresent: () => {
      const { resolveMinimaxApiKey } = require('./minimax/minimaxAccounts.js') as typeof import('./minimax/minimaxAccounts.js')
      return resolveMinimaxApiKey() !== undefined
    },
    togetherKeyPresent: () => {
      const { resolveTogetherApiKey } = require('./together/togetherAccounts.js') as typeof import('./together/togetherAccounts.js')
      return resolveTogetherApiKey() !== undefined
    },
    cohereKeyPresent: () => {
      const { resolveCohereApiKey } = require('./cohere/cohereAccounts.js') as typeof import('./cohere/cohereAccounts.js')
      return resolveCohereApiKey() !== undefined
    },
    groqKeyPresent: () => {
      const { resolveGroqApiKey } = require('./groq/groqAccounts.js') as typeof import('./groq/groqAccounts.js')
      return resolveGroqApiKey() !== undefined
    },
    meliousKeyPresent: () => {
      const { resolveMeliousApiKey } = require('./melious/meliousAccounts.js') as typeof import('./melious/meliousAccounts.js')
      return resolveMeliousApiKey() !== undefined
    },
    orcarouterKeyPresent: () => {
      const { resolveOrcarouterApiKey } = require('./orcarouter/orcarouterAccounts.js') as typeof import('./orcarouter/orcarouterAccounts.js')
      return resolveOrcarouterApiKey() !== undefined
    },
    cerebrasKeyPresent: () => {
      const { resolveCerebrasApiKey } = require('./cerebras/cerebrasAccounts.js') as typeof import('./cerebras/cerebrasAccounts.js')
      return resolveCerebrasApiKey() !== undefined
    },
    fireworksKeyPresent: () => {
      const { resolveFireworksApiKey } = require('./fireworks/fireworksAccounts.js') as typeof import('./fireworks/fireworksAccounts.js')
      return resolveFireworksApiKey() !== undefined
    },
    qwenKeyPresent: () => {
      const { resolveQwenAccount } = require('./qwen/qwenAccounts.js') as typeof import('./qwen/qwenAccounts.js')
      return resolveQwenAccount() !== undefined
    },
    devinAccount: () => {
      const { resolveDevinAccount } = require('./devin/devinAccounts.js') as typeof import('./devin/devinAccounts.js')
      return resolveDevinAccount()
    },
    bedrockKeyPresent: () => {
      const { resolveBedrockApiKey } = require('./bedrock/bedrockAccounts.js') as typeof import('./bedrock/bedrockAccounts.js')
      return resolveBedrockApiKey() !== undefined
    },
    deepseekKeyPresent: () => {
      const { resolveDeepseekApiKey } =
        require('./deepseek/deepseekAccounts.js') as typeof import('./deepseek/deepseekAccounts.js')
      return resolveDeepseekApiKey() !== undefined
    },
    xaiAccount: () => {
      const { resolveXaiAccount } = require('./xai/xaiAccounts.js') as typeof import('./xai/xaiAccounts.js')
      return resolveXaiAccount()
    },
    xaiKeyPresent: () => {
      const { resolveXaiCredentialSnapshot } = require('./xai/xaiAccounts.js') as typeof import('./xai/xaiAccounts.js')
      return resolveXaiCredentialSnapshot() !== undefined
    },
    compatConfigured: () => {
      const { configuredCompatEndpoints } =
        require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')
      return configuredCompatEndpoints().length > 0
    },
    compatAccount: () => {
      const { resolveCompatAccount } =
        require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')
      return resolveCompatAccount()
    },
    huggingfaceAccount: () => {
      const { resolveHuggingfaceAccount } =
        require('./huggingface/huggingfaceAccounts.js') as typeof import('./huggingface/huggingfaceAccounts.js')
      return resolveHuggingfaceAccount()
    },
    localServerPresent: () => {
      const { resolveLocalAccount } =
        require('./local/localAccounts.js') as typeof import('./local/localAccounts.js')
      return resolveLocalAccount() !== undefined
    },
    localAccount: () => {
      const { resolveLocalAccount } =
        require('./local/localAccounts.js') as typeof import('./local/localAccounts.js')
      return resolveLocalAccount()
    },
    openrouterKeyPresent: () => {
      const { resolveOpenrouterApiKey } =
        require('./openrouter/openrouterAccounts.js') as typeof import('./openrouter/openrouterAccounts.js')
      return resolveOpenrouterApiKey() !== undefined
    },
    openrouterKeyRefused: () => {
      const { openrouterKeyRefusal, openrouterRefusalNote } =
        require('./openrouter/openrouterAccounts.js') as typeof import('./openrouter/openrouterAccounts.js')
      const refused = openrouterKeyRefusal()
      return refused === undefined ? undefined : openrouterRefusalNote(refused)
    },
    geminiAccount: () => {
      const { resolveGeminiAccount } =
        require('./gemini/geminiAccounts.js') as typeof import('./gemini/geminiAccounts.js')
      return resolveGeminiAccount()
    },
    openaiLimitWindow: () => {
      const { openaiLimitWindow, noteOpenaiSourceIdentity } =
        require('./openai/openaiLimitState.js') as typeof import('./openai/openaiLimitState.js')
      const { resolveOpenaiAccount, openaiSourceIdentity } =
        require('./openai/openaiAccounts.js') as typeof import('./openai/openaiAccounts.js')
      const active = resolveOpenaiAccount()
      if (active === undefined) return { state: 'clear' }
      noteOpenaiSourceIdentity(active.kind, openaiSourceIdentity(active.kind))
      return openaiLimitWindow(active.kind)
    },
    openrouterLimitWindow: () => {
      const { openrouterLimitWindow } =
        require('./openrouter/openrouterUsageState.js') as typeof import('./openrouter/openrouterUsageState.js')
      return openrouterLimitWindow()
    },
    geminiLimitWindow: () => {
      const { geminiLimitWindow } =
        require('./gemini/geminiUsageState.js') as typeof import('./gemini/geminiUsageState.js')
      return geminiLimitWindow()
    },
    huggingfaceLimitWindow: () => {
      const { huggingfaceLimitWindow } =
        require('./huggingface/huggingfaceUsageState.js') as typeof import('./huggingface/huggingfaceUsageState.js')
      return huggingfaceLimitWindow()
    },
    huggingfaceBillingState: () => {
      const { huggingfaceBillingState } =
        require('./huggingface/huggingfaceUsageState.js') as typeof import('./huggingface/huggingfaceUsageState.js')
      return huggingfaceBillingState()
    },
    laneBillingState: lane => {
      const { laneBillingState } =
        require('./laneBillingState.js') as typeof import('./laneBillingState.js')
      return laneBillingState(lane)
    },
    carryWords: lane => {
      try {
        const { usageCarryWords, usageForProvider } =
          require('./providerUsage.js') as typeof import('./providerUsage.js')
        return usageCarryWords(usageForProvider(lane).carry)
      } catch (error) {
        passedOver(error)
        return undefined
      }
    },
  }
}

export function resolveProviderUsability(
  reads?: ProviderUsabilityReads,
  opts?: ProviderUsabilityReadOptions,
): Record<ProviderId, ProviderUsability> {
  return resolveProviderUsabilityFrom(reads ?? liveProviderUsabilityReads(opts))
}

function resolveProviderUsabilityFrom(reads: ProviderUsabilityReads): Record<ProviderId, ProviderUsability> {
  const subscriber = reads.anthropicSubscriber()
  const key = reads.anthropicApiKey()
  const bearer = reads.anthropicBearerToken?.() ?? false
  const anthropicCredential: ProviderUsability['credential'] = subscriber
    ? 'oauth'
    : key
      ? 'api-key'
      : bearer
        ? 'oauth'
        : 'none'
  const limit = anthropicCredential === 'none' ? 'unknown' : reads.anthropicLimitStatus()
  const anthropicBlockers: string[] = []
  if (anthropicCredential === 'none') {
    anthropicBlockers.push('no Anthropic credential — /logins (or ANTHROPIC_API_KEY)')
  }
  const anthropicObservation = limit === 'rejected' ? reads.anthropicLimitObservation?.() : undefined
  const anthropicWindowBlocker = limit === 'rejected' ? anthropicWindowWords(anthropicObservation, reads.carryWords?.('anthropic')) : undefined
  const anthropic: ProviderUsability = {
    provider: 'anthropic',
    credential: anthropicCredential,
    limit,
    usable: anthropicBlockers.length === 0,
    blockers: anthropicBlockers,
    ...(anthropicWindowBlocker !== undefined ? { limitBlocker: anthropicWindowBlocker } : {}),
    delegationCapped: false,
    ...(anthropicObservation?.claim !== undefined ? { limitClaim: anthropicObservation.claim } : {}),
    ...(anthropicCredential !== 'none' && reads.anthropicSignInExpired?.() === true ? { signInExpired: true } : {}),
  }

  const seat = reads.gptSeat()
  const openaiBlockers: string[] = []
  if (seat.state !== 'ready') openaiBlockers.push(seat.reason ?? 'OpenAI unavailable')
  const seatCredentialAbsent =
    seat.state !== 'ready' &&
    (seat.why === 'no-account' ||
      seat.why === 'auth-expired' ||
      (seat.why === undefined && (seat.reason ?? '').includes('no OpenAI account')))
  const openai: ProviderUsability = {
    provider: 'openai',
    credential: seatCredentialAbsent ? 'none' : 'oauth',
    limit: 'unknown',
    usable: seat.state === 'ready',
    blockers: openaiBlockers,
  }

  const zaiKey = reads.zaiKeyPresent()
  const zaiBlockers: string[] = []
  if (!zaiKey) zaiBlockers.push('no Z.AI API key — /logins zai (or ZAI_API_KEY)')
  const zai: ProviderUsability = {
    provider: 'zai',
    credential: zaiKey ? 'api-key' : 'none',
    limit: 'unknown',
    usable: zaiBlockers.length === 0,
    blockers: zaiBlockers,
  }

  const keyLane = (
    provider: ProviderId,
    present: boolean,
    blocker: string,
    credential: ProviderUsability['credential'] = 'api-key',
  ): ProviderUsability => ({
    provider,
    credential: present ? credential : 'none',
    limit: 'unknown',
    usable: present,
    blockers: present ? [] : [blocker],
  })
  const moonshotAccount = reads.moonshotAccount?.()
  const moonshot = keyLane(
    'moonshot',
    moonshotAccount !== undefined,
    'no Kimi sign-in or Moonshot API key — /logins moonshot (or MOONSHOT_API_KEY)',
    moonshotAccount?.kind === 'kimi-oauth' ? 'oauth' : 'api-key',
  )
  const metaAccount = reads.metaAccount?.()
  const meta = keyLane('meta', reads.metaKeyPresent?.() ?? metaAccount !== undefined, 'no Meta API key — /logins meta (or MODEL_API_KEY)', metaAccount?.kind === 'muse-code' ? 'oauth' : 'api-key')
  const mistral = keyLane('mistral', reads.mistralKeyPresent?.() ?? false, 'no Mistral API key — /logins mistral (or MISTRAL_API_KEY)')
  const nousAccount = reads.nousAccount?.()
  const nousPresent = keyLane('nous', reads.nousKeyPresent?.() ?? nousAccount !== undefined, 'no Nous Portal API key — /logins nous (or NOUS_API_KEY)', nousAccount?.kind === 'signin' ? 'oauth' : 'api-key')
  const nousRefused = nousAccount?.kind === 'signin' && nousPresent.credential !== 'none' ? reads.nousSigninRefused?.() ?? (nousAccount.expired ? 'Nous Portal sign-in expired — sign in again (/logins nous) or use an API key' : undefined) : undefined
  const nous: ProviderUsability = nousRefused === undefined ? nousPresent : { ...nousPresent, usable: false, blockers: [...nousPresent.blockers, nousRefused] }
  const zen = keyLane('zen', reads.zenKeyPresent?.() ?? false, 'no OpenCode Zen API key — /logins zen (or OPENCODE_API_KEY)')
  const minimax = keyLane('minimax', reads.minimaxKeyPresent?.() ?? false, 'no MiniMax API key — /logins minimax (or MINIMAX_API_KEY)')
  const together = keyLane('together', reads.togetherKeyPresent?.() ?? false, 'no Together AI API key — /logins together (or TOGETHER_API_KEY)')
  const cohere = keyLane('cohere', reads.cohereKeyPresent?.() ?? false, 'no Cohere API key — /logins cohere (or COHERE_API_KEY)')
  const groq = keyLane('groq', reads.groqKeyPresent?.() ?? false, 'no Groq API key — /logins groq (or GROQ_API_KEY)')
  const melious = keyLane('melious', reads.meliousKeyPresent?.() ?? false, 'no Melious AI API key — /logins melious (or MELIOUS_API_KEY)')
  const orcarouter = keyLane('orcarouter', reads.orcarouterKeyPresent?.() ?? false, 'no OrcaRouter API key — /logins orcarouter (or ORCAROUTER_API_KEY)')
  const cerebras = keyLane('cerebras', reads.cerebrasKeyPresent?.() ?? false, 'no Cerebras API key — /logins cerebras (or CEREBRAS_API_KEY)')
  const fireworks = keyLane('fireworks', reads.fireworksKeyPresent?.() ?? false, 'no Fireworks API key — /logins fireworks (or FIREWORKS_API_KEY)')
  const qwen = keyLane('qwen', reads.qwenKeyPresent?.() ?? false, 'no QwenCloud or Model Studio API key — /logins qwen (or DASHSCOPE_API_KEY)')
  const devinAccount = reads.devinAccount?.()
  const devin = keyLane('devin', devinAccount !== undefined, 'no Devin sign-in or API key — /logins devin (or WINDSURF_API_KEY)', devinAccount?.kind === 'sign-in' ? 'oauth' : 'api-key')
  const bedrock = keyLane('bedrock', reads.bedrockKeyPresent?.() ?? false, 'no Amazon Bedrock API key — /logins bedrock (or AWS_BEARER_TOKEN_BEDROCK)')
  const deepseek = keyLane(
    'deepseek',
    reads.deepseekKeyPresent?.() ?? false,
    'no DeepSeek API key — /logins deepseek (or DEEPSEEK_API_KEY)',
  )
  const xaiAccount = reads.xaiAccount?.()
  const xai = keyLane('xai', reads.xaiKeyPresent?.() ?? xaiAccount !== undefined, 'no Grok sign-in or xAI API key — /logins xai (or XAI_API_KEY)', xaiAccount?.kind === 'grok-subscription' ? 'oauth' : 'api-key')
  const compatAccount = reads.compatAccount?.()
  const compat = keyLane(
    'openai-compat',
    compatAccount !== undefined || (reads.compatConfigured?.() ?? false),
    'no endpoint configured — MERCURY_COMPAT_BASE_URL',
    compatAccount?.kind === 'keyless' ? 'keyless' : 'api-key',
  )

  const huggingfaceAccount = reads.huggingfaceAccount?.()
  const huggingface = keyLane(
    'huggingface',
    huggingfaceAccount !== undefined,
    'no Hugging Face credential — /logins (or HF_TOKEN)',
    huggingfaceAccount?.kind === 'oauth' ? 'oauth' : 'api-key',
  )
  const localAccount = reads.localAccount?.()
  const { LOCAL_NO_SERVER_BLOCKER } = require('./local/localAccounts.js') as typeof import('./local/localAccounts.js')
  const local = keyLane(
    'local',
    localAccount !== undefined ? localAccount.modelCount > 0 : (reads.localServerPresent?.() ?? false),
    localAccount !== undefined && localAccount.modelCount === 0 ? localAccount.label : LOCAL_NO_SERVER_BLOCKER,
    'keyless',
  )

  const openrouterPresent = keyLane(
    'openrouter',
    reads.openrouterKeyPresent?.() ?? false,
    'no OpenRouter credential — /logins (or OPENROUTER_API_KEY)',
  )
  const openrouterRefused = openrouterPresent.credential === 'none' ? undefined : reads.openrouterKeyRefused?.()
  const openrouter: ProviderUsability =
    openrouterRefused === undefined
      ? openrouterPresent
      : { ...openrouterPresent, usable: false, blockers: [...openrouterPresent.blockers, openrouterRefused] }
  const geminiAccount = reads.geminiAccount?.()
  const gemini = keyLane(
    'gemini',
    geminiAccount !== undefined,
    'no Gemini credential — /logins (or GOOGLE_API_KEY / GEMINI_API_KEY)',
    geminiAccount?.kind === 'api-key' ? 'api-key' : 'oauth',
  )

  const applyObservedLimit = (
    lane: ProviderUsability,
    window: { state: 'limited' | 'clear' } | undefined,
  ): ProviderUsability => {
    if (window?.state !== 'limited' || lane.credential === 'none') return lane
    const carry = lane.provider === 'unrecognised' ? undefined : reads.carryWords?.(lane.provider)
    const windowBlocker = `the ${lane.provider} usage window is reached — resets per /usage${carry !== undefined && carry !== '' ? ` · ${carry}` : ''}`
    return {
      ...lane,
      limit: 'rejected',
      limitBlocker: windowBlocker,
    }
  }
  const applyObservedBilling = (
    lane: ProviderUsability,
    billing: { state: 'credit-exhausted' | 'clear' } | undefined,
  ): ProviderUsability => {
    if (billing?.state !== 'credit-exhausted' || lane.credential === 'none') return lane
    return {
      ...lane,
      usable: false,
      blockers: [
        ...lane.blockers,
        'Inference Providers credits exhausted (the wire refused with 402) — top up at huggingface.co/settings/billing; a successful turn clears this',
      ],
    }
  }

  const applyLaneBilling = (lane: ProviderUsability): ProviderUsability => {
    if (lane.provider === 'unrecognised') return lane
    const billing = reads.laneBillingState?.(lane.provider)
    if (billing?.state !== 'credit-exhausted' || lane.credential === 'none') return lane
    return {
      ...lane,
      usable: false,
      blockers: [
        ...lane.blockers,
        `the ${lane.provider} wire refused the last turn for billing (${billing.detail}) — ${billing.remedy} A successful turn clears this.`,
      ],
    }
  }

  return {
    anthropic,
    openai: applyLaneBilling(applyObservedLimit(openai, reads.openaiLimitWindow?.())),
    zai: applyLaneBilling(zai),
    moonshot: applyLaneBilling(moonshot),
    deepseek: applyLaneBilling(deepseek),
    xai: applyLaneBilling(xai),
    meta: applyLaneBilling(meta),
    'openai-compat': applyLaneBilling(compat),
    openrouter: applyLaneBilling(applyObservedLimit(openrouter, reads.openrouterLimitWindow?.())),
    gemini: applyLaneBilling(applyObservedLimit(gemini, reads.geminiLimitWindow?.())),
    huggingface: applyObservedBilling(
      applyObservedLimit(huggingface, reads.huggingfaceLimitWindow?.()),
      reads.huggingfaceBillingState?.(),
    ),
    local: applyLaneBilling(local),
    mistral: applyLaneBilling(mistral),
    nous: applyLaneBilling(nous),
    zen: applyLaneBilling(zen),
    minimax: applyLaneBilling(minimax),
    together: applyLaneBilling(together),
    cohere: applyLaneBilling(cohere),
    groq: applyLaneBilling(groq),
    melious: applyLaneBilling(melious),
    orcarouter: applyLaneBilling(orcarouter),
    cerebras: applyLaneBilling(cerebras),
    fireworks: applyLaneBilling(fireworks),
    qwen: applyLaneBilling(qwen),
    devin: applyLaneBilling(devin),
    bedrock: applyLaneBilling(bedrock),
  }
}

export function nonAnthropicBootNotice(
  map: Record<ProviderId, ProviderUsability> = resolveProviderUsability(),
): string | null {
  if (map.anthropic.credential !== 'none') return null
  const usable = (Object.values(map) as ProviderUsability[])
    .filter(lane => lane.provider !== 'anthropic' && lane.usable)
    .map(lane => providerDisplayName(lane.provider))
  if (usable.length === 0) return null
  return (
    `${usable.join(', ')} ${usable.length === 1 ? 'is' : 'are'} ready: ` +
    'tools and crewmates run on the session\'s own family. ' +
    'No Anthropic credential — the Claude-account surfaces (the Anthropic usage windows) stay dormant; /logins adds one any time.'
  )
}

export function usabilityForRoute(
  route: ProviderId | 'unrecognised',
  reads?: ProviderUsabilityReads,
): ProviderUsability {
  if (route === 'unrecognised') {
    return {
      provider: 'unrecognised',
      credential: 'none',
      limit: 'unknown',
      usable: false,
      blockers: ['no provider family declares the target id — /model picks a listed row'],
    }
  }
  return resolveProviderUsability(reads)[route]
}

export function delegationDispatchBlocker(
  route: ProviderId,
  map: Record<ProviderId, ProviderUsability> = resolveProviderUsability(),
  _model?: string,
): string | null {
  const lane = map[route]
  const signInExpired = route === 'anthropic' && lane.signInExpired === true
  if (!signInExpired) return null
  const usableAlternatives = (Object.values(map) as ProviderUsability[])
    .filter(p => p.provider !== route && p.usable)
    .map(p => p.provider)
  const why = anthropicSignInWords()
  const alternatives =
    usableAlternatives.length > 0
      ? ` Providers with usage right now: ${usableAlternatives.join(', ')} — dispatch there by naming a model explicitly (the Crewmate model parameter).`
      : ' No other provider is usable right now — sign in again first.'
  return (
    `${route} cannot take delegated work right now (${why}). ` +
    `Delegated crewmates are never silently rerouted across providers.` +
    alternatives
  )
}
