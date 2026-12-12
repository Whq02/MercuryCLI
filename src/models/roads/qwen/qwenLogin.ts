import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { getUserAgent } from '../requestHeaders.js'
import { quietBodyJson, serviceWordsOf } from '../catalogueBody.js'
import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { writeStoredQwenApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { QWEN_BASE_OVERRIDE_ENV, QWEN_CONSOLES, qwenBaseOverride, qwenBaseOverrideSkipped, qwenConsoleOfBase, qwenConsoleWords, qwenEndpointLabelOf, qwenEndpointWhere, qwenListAnswersEveryCaller, qwenEnvKey, rememberQwenBoundBase, type QwenConsole } from './qwenAccounts.js'
import { fetchQwenLiveModels, forgetQwenCatalogue, probeQwenEndpoints, qwenPinRows, QwenCatalogueHttpError } from './qwenCatalogue.js'
import { qwenDisplayName } from '../../facts/pins/qwenPins.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

const QWEN_CODING_PLAN_FALLBACK_MODEL = 'qwen3.5-plus'

async function authenticateQwenCodingKey(opts: { baseUrl: string; key: string; model: string | undefined; fetchImpl?: typeof fetch; env: NodeJS.ProcessEnv }): Promise<void> {
  const label = qwenEndpointWhere(opts.baseUrl, opts.env)
  let response: Response
  try {
    response = await fetchWithProviderDeadline(opts.fetchImpl ?? getApiFetch(), 'qwen', 15_000, `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${opts.key}`, 'user-agent': getUserAgent() },
      body: JSON.stringify({ model: opts.model ?? QWEN_CODING_PLAN_FALLBACK_MODEL, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false }),
      ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
  } catch (error) {
    throw new Error(`${label} chat endpoint could not be reached (${error instanceof Error ? error.message : String(error)})`)
  }
  if (response.ok || response.status === 429) return
  throw new QwenCatalogueHttpError(response.status, label, 'chat', serviceWordsOf(await quietBodyJson(response)), opts.key)
}

async function listForSignIn(opts: Parameters<typeof fetchQwenLiveModels>[0]) {
  const result = await fetchQwenLiveModels(opts)
  const env = opts.env ?? hostEnv()
  if (qwenListAnswersEveryCaller(opts.baseUrl, env)) {
    await authenticateQwenCodingKey({ ...opts, env, model: result.models[0]?.id })
  }
  return result
}

interface QwenKeyLoginOutcome {
  ok: boolean
  stored: boolean
  receipt: string
}

const QWEN_KEY_PAGE_WORDS = 'qwencloud.com (API Keys) or modelstudio.alibabacloud.com (API-KEY, in the region the key is for)'
const qwenKeyReceiptTail = (origin: QwenConsole | undefined): string => `Text models only; the key is bound to the region and plan it was minted in, so requests ride that endpoint alone. Usage and balance are shown in the ${qwenConsoleWords(origin)} console (no endpoint states them to an API key).`
export const QWEN_KEY_KINDS_LINE = 'A QwenCloud (qwencloud.com) or Model Studio API key (pay-as-you-go or Token Plan), or a QwenCloud Token Plan or Coding Plan key (sk-sp-…): each binds to the endpoint that accepts it.'
export const QWEN_KEY_KINDS_SHORT = 'Model Studio, QwenCloud or Coding Plan (sk-sp-…) key'

function hostOf(baseUrl: string): string {
  return baseUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')
}

export async function storeQwenApiKeyLogin(key: string, io?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv }): Promise<QwenKeyLoginOutcome> {
  key = key.trim()
  if (!key) return { ok: false, stored: false, receipt: `Paste a non-empty ${QWEN_CONSOLES} API key.` }
  const env = io?.env ?? hostEnv()
  const fetchImpl = io?.fetchImpl ? { fetchImpl: io.fetchImpl } : {}
  const safe = (message: string): string => message.split(key).join('[redacted]')
  let note: string
  let boundBase: string | undefined
  const override = qwenBaseOverride(env)
  if (override !== undefined) {
    try {
      const result = await listForSignIn({ baseUrl: override, key, env, ...fetchImpl })
      boundBase = override
      note = `bound to ${qwenEndpointLabelOf(override, env)} (${hostOf(override)}, from ${QWEN_BASE_OVERRIDE_ENV}) · ${result.models.length} text ${result.models.length === 1 ? 'model' : 'models'} listed${result.otherLines > 0 ? ` (${result.otherLines} non-text rows set aside)` : ''}`
    } catch (error) {
      if (error instanceof QwenCatalogueHttpError && (error.status === 401 || error.status === 403)) {
        return { ok: false, stored: false, receipt: `${safe(error.message)} — nothing stored; ${QWEN_BASE_OVERRIDE_ENV} names ${hostOf(override)}, which is not the endpoint this key was minted for.` }
      }
      note = `UNVERIFIED — the model list at ${hostOf(override)} could not confirm the key (${safe(errorMessageWithCause(error))})`
    }
  } else {
    const probe = await probeQwenEndpoints({ key, env, ...fetchImpl }, listForSignIn)
    if (probe.kind === 'refused') return { ok: false, stored: false, receipt: `No ${QWEN_CONSOLES} endpoint accepted this key — nothing stored; ${probe.words}. Keys are made at ${QWEN_KEY_PAGE_WORDS}.` }
    if (probe.kind === 'bound') {
      boundBase = probe.baseUrl
      note = probe.endpoint.plan === 'coding-plan'
        ? `bound to ${probe.endpoint.label} (${hostOf(probe.baseUrl)}) · the plan's ${qwenPinRows(env, 'coding-plan').length} documented models, ${qwenDisplayName(qwenPinRows(env, 'coding-plan')[0]?.id ?? '')} first (the endpoint's own model list answers every caller and is not the plan's)`
        : `bound to ${probe.endpoint.label} (${hostOf(probe.baseUrl)}) · ${probe.models.length} text ${probe.models.length === 1 ? 'model' : 'models'} listed${probe.otherLines > 0 ? ` (${probe.otherLines} non-text rows set aside)` : ''}`
    } else {
      note = `UNVERIFIED — no endpoint confirmed the key: ${safe(probe.words)}; the first turn probes the endpoints again`
    }
  }
  try {
    writeStoredQwenApiKey(key, boundBase)
    if (boundBase !== undefined) rememberQwenBoundBase(key, boundBase)
    forgetQwenCatalogue()
  } catch (error) {
    return { ok: false, stored: false, receipt: `Could not store the key: ${safe(errorMessageWithCause(error))}` }
  }
  const ambient = qwenEnvKey(env)
  const shadow = ambient ? ` NOTE: ${ambient.name} is set and wins over this stored key.` : ''
  const skipped = qwenBaseOverrideSkipped(env)
  const unused = skipped !== undefined ? ` NOTE: ${QWEN_BASE_OVERRIDE_ENV} is not a usable URL (${skipped}), so it is not used and requests go to the endpoint above; fix or unset it.` : ''
  const origin = qwenConsoleOfBase(boundBase, env)
  return { ok: true, stored: true, receipt: `${qwenConsoleWords(origin)} API key stored (auth-scoped, mode 600) · ${note}. ${qwenKeyReceiptTail(origin)}${shadow}${unused}` }
}
