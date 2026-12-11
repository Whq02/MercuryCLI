import { catalogueTrafficVerdict } from './catalogueGate.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'

const KEYED_CATALOGUE_FAMILIES = ['openai', 'openrouter', 'gemini', 'huggingface', 'moonshot', 'xai', 'meta', 'zai', 'mistral', 'nous', 'zen', 'minimax', 'together', 'cohere', 'groq', 'orcarouter', 'melious', 'cerebras', 'fireworks', 'qwen', 'devin', 'openai-compat'] as const
export type KeyedCatalogueFamily = (typeof KEYED_CATALOGUE_FAMILIES)[number]

const CATALOGUE_READ_BOUND_MS = 5_000

export function isKeyedCatalogueFamily(family: string): family is KeyedCatalogueFamily {
  return isOneOf(KEYED_CATALOGUE_FAMILIES, family)
}

async function bounded(refresh: Promise<unknown>, boundMs: number, signal?: AbortSignal): Promise<void> {
  await withDeadline(refresh.catch(passedOverAs(null)), boundMs, () => undefined, { signal, onAbort: () => undefined, unref: true })
}

type CatalogueSnapshot = { models: readonly unknown[]; lastError?: string }
type OnDemandCatalogue = { cached: () => CatalogueSnapshot | null; refresh: (opts: { force: boolean }) => Promise<unknown> }

const CATALOGUES: Record<KeyedCatalogueFamily, () => Promise<OnDemandCatalogue | null>> = {
  'openai-compat': async () => {
    const { refreshCompatCatalogues } = await import('./openaicompat/compatCatalogue.js')
    return { cached: () => null, refresh: refreshCompatCatalogues }
  },
  openai: async () => {
    const [{ getCachedOpenaiCatalogue, refreshOpenaiCatalogue }, { resolveOpenaiAccount }] =
      await Promise.all([import('./openai/openaiCatalogue.js'), import('./openai/openaiAccounts.js')])
    const account = resolveOpenaiAccount()
    return account ? { cached: () => getCachedOpenaiCatalogue(account.kind), refresh: opts => refreshOpenaiCatalogue(account.kind, opts) } : null
  },
  openrouter: async () => {
    const [{ getCachedOpenrouterCatalogue, refreshOpenrouterCatalogue }, { resolveOpenrouterRequestAuth }] =
      await Promise.all([import('./openrouter/openrouterCatalogue.js'), import('./openrouter/openrouterAccounts.js')])
    const keySource = resolveOpenrouterRequestAuth(hostEnv())?.account.keySource
    return keySource ? { cached: () => getCachedOpenrouterCatalogue(keySource), refresh: opts => refreshOpenrouterCatalogue(keySource, opts) } : null
  },
  gemini: async () => {
    const [{ getCachedGeminiCatalogue, refreshGeminiCatalogue }, { resolveGeminiAccount }] =
      await Promise.all([import('./gemini/geminiCatalogue.js'), import('./gemini/geminiAccounts.js')])
    const sourceKind = resolveGeminiAccount(hostEnv())?.kind
    return sourceKind ? { cached: () => getCachedGeminiCatalogue(sourceKind), refresh: opts => refreshGeminiCatalogue(sourceKind, opts) } : null
  },
  huggingface: async () => {
    const [{ getCachedHuggingfaceCatalogue, refreshHuggingfaceCatalogue }, { resolveHuggingfaceAccount }] =
      await Promise.all([import('./huggingface/huggingfaceCatalogue.js'), import('./huggingface/huggingfaceAccounts.js')])
    return resolveHuggingfaceAccount(hostEnv()) ? { cached: getCachedHuggingfaceCatalogue, refresh: refreshHuggingfaceCatalogue } : null
  },
  xai: async () => {
    const { getCachedXaiCatalogue, refreshXaiCatalogue } = await import('./xai/xaiCatalogue.js')
    return { cached: getCachedXaiCatalogue, refresh: refreshXaiCatalogue }
  },
  meta: async () => {
    const { getCachedMetaCatalogue, refreshMetaCatalogue } = await import('./meta/metaCatalogue.js')
    return { cached: getCachedMetaCatalogue, refresh: refreshMetaCatalogue }
  },
  zen: async () => {
    const { getCachedZenCatalogue, refreshZenCatalogue } = await import('./zen/zenCatalogue.js')
    return { cached: getCachedZenCatalogue, refresh: refreshZenCatalogue }
  },
  minimax: async () => {
    const { getCachedMinimaxCatalogue, refreshMinimaxCatalogue } = await import('./minimax/minimaxCatalogue.js')
    return { cached: getCachedMinimaxCatalogue, refresh: refreshMinimaxCatalogue }
  },
  together: async () => {
    const { getCachedTogetherCatalogue, refreshTogetherCatalogue } = await import('./together/togetherCatalogue.js')
    return { cached: getCachedTogetherCatalogue, refresh: refreshTogetherCatalogue }
  },
  cohere: async () => {
    const { getCachedCohereCatalogue, refreshCohereCatalogue } = await import('./cohere/cohereCatalogue.js')
    return { cached: getCachedCohereCatalogue, refresh: refreshCohereCatalogue }
  },
  groq: async () => {
    const { getCachedGroqCatalogue, refreshGroqCatalogue } = await import('./groq/groqCatalogue.js')
    return { cached: getCachedGroqCatalogue, refresh: refreshGroqCatalogue }
  },
  melious: async () => {
    const { getCachedMeliousCatalogue, refreshMeliousCatalogue } = await import('./melious/meliousCatalogue.js')
    return { cached: getCachedMeliousCatalogue, refresh: refreshMeliousCatalogue }
  },
  orcarouter: async () => {
    const { getCachedOrcarouterCatalogue, refreshOrcarouterCatalogue } = await import('./orcarouter/orcarouterCatalogue.js')
    return { cached: getCachedOrcarouterCatalogue, refresh: refreshOrcarouterCatalogue }
  },
  cerebras: async () => {
    const { getCachedCerebrasCatalogue, refreshCerebrasCatalogue } = await import('./cerebras/cerebrasCatalogue.js')
    return { cached: getCachedCerebrasCatalogue, refresh: refreshCerebrasCatalogue }
  },
  fireworks: async () => {
    const { getCachedFireworksCatalogue, refreshFireworksCatalogue } = await import('./fireworks/fireworksCatalogue.js')
    return { cached: getCachedFireworksCatalogue, refresh: refreshFireworksCatalogue }
  },
  qwen: async () => {
    const { getCachedQwenCatalogue, refreshQwenCatalogue } = await import('./qwen/qwenCatalogue.js')
    return { cached: getCachedQwenCatalogue, refresh: refreshQwenCatalogue }
  },
  devin: async () => {
    const { getCachedDevinCatalogue, refreshDevinCatalogue } = await import('./devin/devinCatalogue.js')
    return { cached: getCachedDevinCatalogue, refresh: refreshDevinCatalogue }
  },
  moonshot: async () => {
    const { getCachedMoonshotCatalogue, refreshMoonshotCatalogue } = await import('./moonshot/moonshotCatalogue.js')
    return { cached: getCachedMoonshotCatalogue, refresh: refreshMoonshotCatalogue }
  },
  zai: async () => {
    const { getCachedZaiCatalogue, refreshZaiCatalogue } = await import('./zai/zaiCatalogue.js')
    return { cached: getCachedZaiCatalogue, refresh: refreshZaiCatalogue }
  },
  mistral: async () => {
    const { getCachedMistralCatalogue, refreshMistralCatalogue } = await import('./mistral/mistralCatalogue.js')
    return { cached: getCachedMistralCatalogue, refresh: refreshMistralCatalogue }
  },
  nous: async () => {
    const { getCachedNousCatalogue, refreshNousCatalogue } = await import('./nous/nousCatalogue.js')
    return { cached: getCachedNousCatalogue, refresh: refreshNousCatalogue }
  },
}

function nothingUsable(snapshot: CatalogueSnapshot | null): boolean {
  return snapshot === null || (snapshot.models.length === 0 && snapshot.lastError !== undefined)
}

async function readCatalogueBody(family: string, boundMs: number, force: boolean, signal?: AbortSignal): Promise<boolean> {
  if (!isKeyedCatalogueFamily(family)) return false
  try {
    const catalogue = await CATALOGUES[family]()
    if (catalogue === null || !catalogueTrafficVerdict(family).allowed) return false
    if (!force && !nothingUsable(catalogue.cached())) return false
    await bounded(catalogue.refresh({ force }), boundMs, signal)
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

export async function readCatalogueIfPending(family: string, opts?: { boundMs?: number; force?: boolean; signal?: AbortSignal }): Promise<boolean> {
  const signal = opts?.signal
  if (signal?.aborted) return false
  const boundMs = opts?.boundMs ?? CATALOGUE_READ_BOUND_MS
  const force = opts?.force === true
  const work = readCatalogueBody(family, boundMs, force, signal)
  if (!signal) return work
  return withDeadline(work, Infinity, () => false, { signal, onAbort: () => false })
}

export async function readCataloguesForOtherFamilies(home: string | null, opts?: { boundMs?: number }): Promise<KeyedCatalogueFamily[]> {
  const outcomes = await Promise.all(
    KEYED_CATALOGUE_FAMILIES.filter(family => family !== home).map(async family => ((await readCatalogueIfPending(family, opts)) ? family : null)),
  )
  return outcomes.filter((family): family is KeyedCatalogueFamily => family !== null)
}
