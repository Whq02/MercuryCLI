import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { APIError, AuthenticationError, APIConnectionError, NotFoundError } from '../../engine/request-parts/sdkErrors.js'

import { getEmptyToolPermissionContext } from '../../tools/kit/tool.js'
import { anthropicCallModelSettled } from './anthropic/index.js'
import { asSystemPrompt } from '../../engine/system-prompt/systemPromptType.js'
import { createUserMessage } from '../../engine/messages/messages.js'
import { isModelAlias } from '../facts/aliases.js'
import { isModelAllowed } from '../catalogue/modelAllowlist.js'
import { isModelFromDisabledProvider, isProviderDisabled } from './disabledProviders.js'
import { routeOfFamilyWord } from '../catalogue/modelFamilies.js'
import { canonicalWireModelId, declaredRouteOf } from './routeLaw.js'
import { classifyModelRoute, LIVE_LIST_FAMILIES, recognizeModelId, unrecognisedModelIdReason, type CallModelRoute } from './idSpaces.js'
import { validateHuggingfaceModel, validateLocalModel, validateNousModel, validateOpenrouterModel, validateMoonshotModel, validateOpenaiModel } from './validate-model/catalogues.js'
import { validateGeminiModel, validateZaiModel, validateOrcarouterModel, validateDeepseekModel, validateCompatModel, validateBedrockModel } from './validate-model/credentials.js'
import { validateXaiModel, validateMetaModel, validateMistralModel, validateZenModel, validateMinimaxModel, validateQwenModel, validateTogetherModel, validateCohereModel, validateGroqModel, validateMeliousModel, validateCerebrasModel, validateDevinModel, validateFireworksModel } from './validate-model/onDemandCatalogues.js'
import type { ValidateModelResult } from './validate-model/result.js'

const validatedModels = new Set<string>()

const ROUTE_VALIDATORS: Record<Exclude<CallModelRoute, 'anthropic'>, (trimmed: string) => Promise<ValidateModelResult & { skipCache?: boolean }>> = {
  openai: validateOpenaiModel,
  zai: validateZaiModel,
  moonshot: validateMoonshotModel,
  deepseek: validateDeepseekModel,
  xai: validateXaiModel,
  meta: validateMetaModel,
  'openai-compat': validateCompatModel,
  openrouter: validateOpenrouterModel,
  gemini: validateGeminiModel,
  huggingface: validateHuggingfaceModel,
  local: validateLocalModel,
  mistral: validateMistralModel,
  nous: validateNousModel,
  zen: validateZenModel,
  minimax: validateMinimaxModel,
  together: validateTogetherModel,
  cohere: validateCohereModel,
  groq: validateGroqModel,
  melious: validateMeliousModel,
  orcarouter: validateOrcarouterModel,
  cerebras: validateCerebrasModel,
  fireworks: validateFireworksModel,
  qwen: validateQwenModel,
  devin: validateDevinModel,
  bedrock: validateBedrockModel,
}

async function validateNonAnthropicModel(
  route: Exclude<CallModelRoute, 'anthropic'>,
  trimmed: string,
): Promise<ValidateModelResult & { skipCache?: boolean }> {
  if (route !== 'openrouter') {
    const verdict = canonicalWireModelId(trimmed)
    if (!verdict.ok) return { valid: false, error: verdict.reason }
  }
  return ROUTE_VALIDATORS[route](trimmed)
}

export async function validateModel(model: string): Promise<ValidateModelResult> {
  const trimmed = model.trim()
  if (trimmed === '') {
    return { valid: false, error: 'Model name cannot be empty' }
  }
  const lowered = trimmed.toLowerCase()
  const rawRoute = routeOfFamilyWord(lowered)
  if ((rawRoute && isProviderDisabled(rawRoute)) || isModelFromDisabledProvider(trimmed)) {
    return { valid: false, error: `Model not found — ${trimmed}` }
  }
  if (!isModelAllowed(trimmed)) {
    return { valid: false, error: `Model "${trimmed}" is not in the list of available models` }
  }
  if (isModelAlias(trimmed.toLowerCase())) return { valid: true }
  if (trimmed === flagEnv('MERCURY_CUSTOM_MODEL_OPTION')) return { valid: true }
  if (validatedModels.has(trimmed)) return { valid: true }

  const early = classifyModelRoute(trimmed)
  if (early.kind === 'unrecognised' && !early.carrierShaped) {
    const { readCatalogueIfPending } = await import('./catalogueOnDemand.js')
    await Promise.all(LIVE_LIST_FAMILIES.map(family => readCatalogueIfPending(family)))
  }
  const route = declaredRouteOf(trimmed)
  if (route !== null && route !== 'anthropic') {
    const verdict = await validateNonAnthropicModel(route, trimmed)
    if (verdict.valid && !verdict.skipCache) validatedModels.add(trimmed)
    return { valid: verdict.valid, ...(verdict.error !== undefined ? { error: verdict.error } : {}) }
  }

  const { homeLaneAdmissionRefusal } = await import(
    './homeLaneAdmission.js'
  )
  const admissionRefusal = homeLaneAdmissionRefusal(trimmed)
  if (admissionRefusal !== null) return { valid: false, error: admissionRefusal }
  const recognition = recognizeModelId(trimmed)

  try {
    const answer = await anthropicCallModelSettled({
      messages: [createUserMessage({ content: 'hi' })],
      systemPrompt: asSystemPrompt([]),
      thinkingConfig: { type: 'disabled' },
      tools: [],
      signal: new AbortController().signal,
      options: {
        getToolPermissionContext: async () => getEmptyToolPermissionContext(),
        model: trimmed,
        toolChoice: undefined,
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        agents: [],
        querySource: 'model_validation',
        mcpTools: [],
        skipCacheWrite: true,
      },
    })
    if (answer.isApiErrorMessage === true) {
      const said = answer.message.content
        .map(block => (block.type === 'text' ? block.text : ''))
        .join(' ')
        .trim()
      if (/\b404\b|not found|not served|does not exist/i.test(said)) {
        return {
          valid: false,
          error: `Model not found — ${trimmed} is not served to this account (${said}). The /model picker lists the live catalogues.`,
        }
      }
      return { valid: false, error: `Unable to validate model: ${said}` }
    }
    validatedModels.add(trimmed)
    return { valid: true }
  } catch (error) {
    const mapped = mapValidationError(error)
    if (mapped === 'Model not found' && recognition.kind === 'unrecognised') {
      return {
        valid: false,
        error: `${mapped} — ${unrecognisedModelIdReason(trimmed)}, and the endpoint does not serve it either. The /model picker lists the live catalogues.`,
      }
    }
    return { valid: false, error: mapped }
  }
}

function mapValidationError(error: unknown): string {
  if (error instanceof NotFoundError) {
    return 'Model not found'
  }
  if (error instanceof APIError) {
    if (error instanceof AuthenticationError) {
      return 'Authentication failed — check your credentials'
    }
    if (error instanceof APIConnectionError) {
      return 'Network error — could not reach the API'
    }
    const body = (error as { error?: { type?: unknown } }).error
    if (
      body !== null &&
      typeof body === 'object' &&
      (body as { type?: unknown }).type === 'not_found_error' &&
      error.message.toLowerCase().includes('model')
    ) {
      return 'Model not found'
    }
    return `API error: ${error.message}`
  }
  return `Unable to validate model: ${error instanceof Error ? error.message : String(error)}`
}
