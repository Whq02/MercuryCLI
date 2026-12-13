import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { isFirstPartyAnthropicBaseUrl } from '../facts/providers.js'
import { classifyModelRoute, type CallModelRoute } from './idSpaces.js'
import { readGatewayProbeVerdict } from './deferralProbe.js'
import { parseGptModelId } from '../facts/pins/gptPins.js'
import { kimiSupportsDynamicToolLoading } from '../facts/pins/kimiPins.js'
import { deepseekCurrentModelId } from '../facts/pins/deepseekPins.js'
import { localAppendsToolDefinitions } from './localPromptProfile.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { geminiKeyInteractionsRoad } from './gemini/geminiAccounts.js'
import { thinkingCarryRides } from './anthropic/thinkingPolicy.js'

export type DeferralWireForm =
  | 'block'
  | 'text'
  | 'text-late'
  | 'text-append'
  | 'openrouter-native'
  | 'gemini-native'

type DeferralWireCapability = DeferralWireForm | 'gateway-evidence'

const DEFERRAL_WIRE_CAPABILITY: Readonly<Record<CallModelRoute, DeferralWireCapability>> = {
  anthropic: 'gateway-evidence',
  openai: 'text',
  zai: 'text',
  moonshot: 'text-append',
  deepseek: 'text-append',
  xai: 'text',
  meta: 'text',
  'openai-compat': 'text',
  openrouter: 'openrouter-native',
  gemini: 'text',
  huggingface: 'text',
  local: 'text-append',
  mistral: 'text',
  nous: 'text',
  zen: 'text',
  minimax: 'text',
  together: 'text',
  cohere: 'text',
  groq: 'text',
  melious: 'text',
  orcarouter: 'text',
  cerebras: 'text',
  fireworks: 'text',
  qwen: 'text',
  devin: 'text',
  bedrock: 'text',
}

export interface DeferralWireReads {
  localThinkingOff?: boolean
  firstPartyBaseUrl?: () => boolean
  env?: Record<string, string | undefined>
  probeVerdict?: (host: string) => DeferralWireForm | undefined
}

export interface DeferralWireVerdict {
  form: DeferralWireForm
  why:
    | 'first-party-contract'
    | 'route-table'
    | 'gateway-asserted'
    | 'gateway-probed-block'
    | 'gateway-probed-text'
    | 'gateway-unprobed'
    | 'model-without-dynamic-tools'
    | 'no-route'
    | 'self-hosted-engine'
}

export function gatewayHost(env: Record<string, string | undefined> = hostEnv()): string | null {
  const baseUrl = env.ANTHROPIC_BASE_URL
  if (!baseUrl) return null
  try {
    const host = new URL(baseUrl).host
    return host === 'api.anthropic.com' ? null : host
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function homeLaneWireForm(reads: DeferralWireReads = {}): DeferralWireVerdict {
  const env = reads.env ?? hostEnv()
  const firstParty = reads.firstPartyBaseUrl ? reads.firstPartyBaseUrl() : isFirstPartyAnthropicBaseUrl()
  if (firstParty) return { form: 'block', why: 'first-party-contract' }
  const asserted = flagEnv('MERCURY_TOOL_SEARCH', env)
  if (asserted !== undefined && asserted !== '') return { form: 'block', why: 'gateway-asserted' }
  const host = gatewayHost(env)
  if (host === null) return { form: 'text', why: 'gateway-unprobed' }
  const verdict = reads.probeVerdict ? reads.probeVerdict(host) : readGatewayProbeVerdict(host)
  if (verdict === 'block') return { form: 'block', why: 'gateway-probed-block' }
  if (verdict === 'text') return { form: 'text', why: 'gateway-probed-text' }
  return { form: 'text', why: 'gateway-unprobed' }
}

export function deferralWireFormFor(model: string, reads: DeferralWireReads = {}): DeferralWireVerdict {
  const verdict = classifyModelRoute(model, reads.env)
  if (verdict.kind === 'absence') return { form: 'text', why: 'no-route' }
  if (verdict.kind === 'unrecognised') return homeLaneWireForm(reads)
  const capability = DEFERRAL_WIRE_CAPABILITY[verdict.route]
  if (capability === 'gateway-evidence') return homeLaneWireForm(reads)
  if (verdict.route === 'openai') {
    const gpt = parseGptModelId(model)
    if (gpt && (gpt.major > 5 || (gpt.major === 5 && gpt.minor >= 4))) return { form: 'text-late', why: 'route-table' }
  }
  if (verdict.route === 'gemini' && geminiKeyInteractionsRoad(model, reads.env) !== undefined) return { form: 'gemini-native', why: 'first-party-contract' }
  if (capability === 'text-append' && !textAppendAccepted(verdict.route, model, reads)) {
    return { form: 'text', why: 'model-without-dynamic-tools' }
  }
  if (verdict.route === 'openai-compat') {
    const endpoint = compatEndpointOf(model, reads.env)
    if (endpoint?.dialect === 'llamacpp') return { form: 'text', why: 'model-without-dynamic-tools' }
    if (endpoint !== undefined && (endpoint.hostPodId !== undefined || (endpoint.dialect !== undefined && SELF_HOSTED_DIALECTS.has(endpoint.dialect)))) return { form: 'text-append', why: 'self-hosted-engine' }
  }
  return { form: capability, why: 'route-table' }
}

function textAppendAccepted(route: CallModelRoute, model: string, reads: DeferralWireReads): boolean {
  if (route === 'deepseek') return deepseekCurrentModelId(model.trim().toLowerCase()) === 'deepseek-flash'
  if (route === 'local') return localAppendsToolDefinitions(model, reads.localThinkingOff === true)
  return route === 'moonshot' ? kimiSupportsDynamicToolLoading(model) : true
}

const SELF_HOSTED_DIALECTS: ReadonlySet<string> = new Set(['vllm', 'sglang', 'llamacpp', 'ollama', 'lmstudio'])

function compatEndpointOf(model: string, env?: Record<string, string | undefined>): { hostPodId?: string; dialect?: string } | undefined {
  try {
    const { compatModelEndpoint } = require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')
    return compatModelEndpoint(model, env as NodeJS.ProcessEnv | undefined)?.endpoint
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function compatEndpointIsSelfHosted(model: string, env?: Record<string, string | undefined>): boolean {
  const endpoint = compatEndpointOf(model, env)
  return endpoint !== undefined && (endpoint.hostPodId !== undefined || (endpoint.dialect !== undefined && SELF_HOSTED_DIALECTS.has(endpoint.dialect)))
}

export function toolReferenceWireAccepted(reads: DeferralWireReads = {}): boolean {
  return homeLaneWireForm(reads).form === 'block'
}

const SERVER_SEARCH_FORMS: ReadonlySet<DeferralWireForm> = new Set<DeferralWireForm>(['openrouter-native', 'gemini-native'])

export function deferralSearchIsServerSide(form: DeferralWireForm): boolean {
  return SERVER_SEARCH_FORMS.has(form)
}

const FOLD_KEEPS_DEFERRED_FORMS: ReadonlySet<DeferralWireForm> = new Set<DeferralWireForm>(['block', 'gemini-native'])

export function deferralSurvivesFold(form: DeferralWireForm): boolean {
  return FOLD_KEEPS_DEFERRED_FORMS.has(form)
}

export function supportsToolDeferral(model: string, form: DeferralWireForm = deferralWireFormFor(model).form): boolean {
  if (form !== 'text') return true
  const verdict = classifyModelRoute(model)
  if (verdict.kind === 'absence') return false
  return (verdict.kind === 'route' && verdict.route !== 'anthropic') || !thinkingCarryRides()
}
