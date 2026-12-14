import type { CallModel, CallModelParams, CallModelRequest, CallModelStream } from './callModelContract.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../engine/requests/apiErrorRows.js'
import { APIUserAbortError } from '../../engine/request-parts/sdkErrors.js'
import type { AssistantMessage, Message } from '../../engine/message-shapes/message.js'
import { createAssistantAPIErrorMessage, createSystemMessage } from '../../engine/messages/messages.js'
import { classifyModelRoute, type CallModelRoute } from './routeLaw.js'
import { LIVE_LIST_FAMILIES, type ModelRouteVerdict } from './idSpaces.js'
import { readCatalogueIfPending } from './catalogueOnDemand.js'
import { homeLaneAdmissionRefusal } from './homeLaneAdmission.js'
import { anthropicCatalogueRefusal } from './catalogueAdmission.js'
import { readStoredImageRefsForRequest } from '../../platform/images/imageStore.js'
import { withBackupVote } from '../../engine/requests/backupEngines.js'
import { CHOOSE_A_MODEL_DOOR, isChooseAModel } from '../catalogue/computedDefault.js'
import { rosterRefusal } from '../catalogue/modelAllowlist.js'
import { isAgyModel } from '../catalogue/agyModel.js'
import { armedRelay, type RelayLink } from '../agent-host/remote/relayArm.js'
import { sentOnOneCredential } from '../usage/spendCredential.js'
import { getContextWindowForModel } from '../facts/capabilities.js'
import { renderModelName } from '../catalogue/engineModel.js'
import { noteProviderStatedWindow } from './providerStatedWindow.js'
import { overflowSignalOf } from '../../engine/requests/overflowSignal.js'

const ROUTE_CALLS: Record<Exclude<CallModelRoute, 'anthropic'>, () => Promise<CallModel>> = {
  zai: async () => (await import('./zai/zaiCallModel.js')).zaiCallModel,
  openai: async () => (await import('./openai/openaiCallModel.js')).openaiCallModel,
  moonshot: async () => (await import('./moonshot/moonshotCallModel.js')).moonshotCallModel,
  deepseek: async () => (await import('./deepseek/deepseekCallModel.js')).deepseekCallModel,
  xai: async () => (await import('./xai/xaiCallModel.js')).xaiCallModel,
  meta: async () => (await import('./meta/metaCallModel.js')).metaCallModel,
  'openai-compat': async () => (await import('./openaicompat/compatCallModel.js')).compatCallModel,
  openrouter: async () => (await import('./openrouter/openrouterCallModel.js')).openrouterCallModel,
  gemini: async () => (await import('./gemini/geminiCallModel.js')).geminiCallModel,
  huggingface: async () => (await import('./huggingface/huggingfaceCallModel.js')).huggingfaceCallModel,
  local: async () => (await import('./local/localCallModel.js')).localCallModel,
  mistral: async () => (await import('./mistral/mistralCallModel.js')).mistralCallModel,
  nous: async () => (await import('./nous/nousCallModel.js')).nousCallModel,
  zen: async () => (await import('./zen/zenCallModel.js')).zenCallModel,
  minimax: async () => (await import('./minimax/minimaxCallModel.js')).minimaxCallModel,
  together: async () => (await import('./together/togetherCallModel.js')).togetherCallModel,
  cohere: async () => (await import('./cohere/cohereCallModel.js')).cohereCallModel,
  groq: async () => (await import('./groq/groqCallModel.js')).groqCallModel,
  melious: async () => (await import('./melious/meliousCallModel.js')).meliousCallModel,
  orcarouter: async () => (await import('./orcarouter/orcarouterCallModel.js')).orcarouterCallModel,
  cerebras: async () => (await import('./cerebras/cerebrasCallModel.js')).cerebrasCallModel,
  fireworks: async () => (await import('./fireworks/fireworksCallModel.js')).fireworksCallModel,
  qwen: async () => (await import('./qwen/qwenCallModel.js')).qwenCallModel,
  devin: async () => (await import('./devin/devinCallModel.js')).devinCallModel,
  bedrock: async () => (await import('./bedrock/bedrockCallModel.js')).bedrockCallModel,
}

export {
  classifyModelRoute,
  declaredRouteOf,
  type CallModelRoute,
} from './routeLaw.js'

export function settleAssistantTurn(
  settled: readonly AssistantMessage[],
  aborted: boolean,
): AssistantMessage {
  const last = settled.at(-1)
  if (!last) {
    if (aborted) throw new APIUserAbortError()
    throw new Error('No assistant message found')
  }
  if (last.isApiErrorMessage) return last
  const answered = settled.filter(m => !m.isApiErrorMessage)
  if (answered.length === 1) return last
  return {
    ...last,
    message: {
      ...last.message,
      content: answered.flatMap(m => m.message.content),
    },
  }
}

export async function routedCallModelSettled(params: CallModelRequest): Promise<AssistantMessage> {
  const settled: AssistantMessage[] = []
  for await (const message of routedCallModel(params)) {
    if (message.type === 'assistant') settled.push(message as AssistantMessage)
  }
  return settleAssistantTurn(settled, params.signal.aborted)
}

async function* homeLaneCall(params: CallModelParams): CallModelStream {
  const refusal =
    homeLaneAdmissionRefusal(params.options.model) ??
    (await anthropicCatalogueRefusal(params.options.model, { signal: params.signal }))
  if (params.signal.aborted) return
  if (refusal !== null) {
    yield createAssistantAPIErrorMessage({
      content: `${API_ERROR_MESSAGE_PREFIX}: ${refusal}`,
      error: 'invalid_request',
      failover: 'unknown-model',
    })
    return
  }
  yield* (await import('./anthropic/index.js')).anthropicCallModel(params)
}

async function classifyAfterLiveLists(model: string): Promise<ModelRouteVerdict> {
  const verdict = classifyModelRoute(model)
  if (verdict.kind !== 'unrecognised' || verdict.carrierShaped) return verdict
  await Promise.all(LIVE_LIST_FAMILIES.map(family => readCatalogueIfPending(family)))
  return classifyModelRoute(model)
}

function rosterRefusalOf(model: string): string | null {
  return classifyModelRoute(model).kind === 'absence' ? null : rosterRefusal(model)
}

export async function modelRefusalBeforeAnyRequest(model: string): Promise<string | null> {
  if (isChooseAModel(model) || armedRelay() !== undefined) return null
  const outside = rosterRefusalOf(model)
  if (outside !== null) return outside
  const verdict = await classifyAfterLiveLists(model)
  if (verdict.kind === 'absence') return null
  if (verdict.kind === 'unrecognised' || verdict.route === 'anthropic') return homeLaneAdmissionRefusal(model)
  return null
}

export async function* routedCallModel(params: CallModelRequest): CallModelStream {
  const relay = armedRelay()
  yield* withBackupVote(relay === undefined ? dispatchRoute(params, readStoredImageRefsForRequest, true) : relayedRoute(params, relay), params.options)
}

export async function* callModelForRunner(params: CallModelRequest): CallModelStream {
  yield* dispatchRoute(params, async messages => [...messages], false)
}

async function* relayedRoute(params: CallModelRequest, relay: RelayLink): CallModelStream {
  yield* (await import('../agent-host/remote/relayClient.js')).relayCallModel(params, relay)
}

async function* dispatchRoute(params: CallModelRequest, withImages: (messages: readonly Message[]) => Promise<Message[]>, stampRows: boolean): CallModelStream {
  if (isChooseAModel(params.options.model)) {
    yield createAssistantAPIErrorMessage({ content: CHOOSE_A_MODEL_DOOR, error: 'authentication_failed' })
    return
  }
  if (isAgyModel(params.options.model)) {
    yield createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: Google's agy runs this session as its own agent, so no model is asked for it and nothing was sent.`, error: 'invalid_request' })
    return
  }
  const outside = rosterRefusalOf(params.options.model)
  if (outside !== null) {
    yield createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${outside}`, error: 'invalid_request' })
    return
  }
  const verdict = await classifyAfterLiveLists(params.options.model)
  if (verdict.kind === 'absence') {
    yield createAssistantAPIErrorMessage({
      content: `${API_ERROR_MESSAGE_PREFIX}: no model id rides this call — the session's model resolves upstream (/model names one; the built-in default otherwise), and this dispatch was handed none.`,
      error: 'invalid_request',
    })
    return
  }
  const request: CallModelParams = { ...params, options: { ...params.options, conversationModel: params.options.model }, messages: await withImages(params.messages) }
  const road = verdict.kind === 'unrecognised' || verdict.route === 'anthropic' ? homeLaneCall : await ROUTE_CALLS[verdict.route]()
  yield* sentOnOneCredential(request.options.model, stampRows, withinStatedWindow(request.options.model, road(request)))
}

async function* withinStatedWindow(model: string, lane: CallModelStream): CallModelStream {
  for await (const row of lane) {
    yield row
    const overflow = row.type === 'assistant' ? overflowSignalOf(row) : null
    const limit = overflow?.source === 'provider' ? overflow.limitTokens : undefined
    if (limit === undefined) continue
    const assumed = getContextWindowForModel(model)
    if (!noteProviderStatedWindow(model, limit) || limit >= assumed) continue
    yield createSystemMessage(
      `The provider refused this request for length and stated a limit of ${limit.toLocaleString('en-US')} tokens for ${renderModelName(model)}, where ${assumed.toLocaleString('en-US')} was assumed. Mercury works within ${limit.toLocaleString('en-US')} tokens on this model and credential until it restarts; a higher plan at the provider raises it.`,
      'warning',
    )
  }
}
