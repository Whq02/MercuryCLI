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

async function validateNonAnthropicModel(
  route: Exclude<CallModelRoute, 'anthropic'>,
  trimmed: string,
): Promise<ValidateModelResult & { skipCache?: boolean }> {
  if (route !== 'openrouter') {
    const verdict = canonicalWireModelId(trimmed)
    if (!verdict.ok) return { valid: false, error: verdict.reason }
  }
  switch (route) {
    case 'openai': return validateOpenaiModel(trimmed)
    case 'zai': return validateZaiModel()
    case 'moonshot': return validateMoonshotModel(trimmed)
    case 'deepseek': return validateDeepseekModel()
    case 'xai': return validateXaiModel(trimmed)
    case 'meta': return validateMetaModel(trimmed)
    case 'openai-compat': return validateCompatModel(trimmed)
    case 'openrouter': return validateOpenrouterModel(trimmed)
    case 'gemini': return validateGeminiModel()
    case 'huggingface': return validateHuggingfaceModel(trimmed)
    case 'local': return validateLocalModel(trimmed)
    case 'mistral': return validateMistralModel(trimmed)
    case 'nous': return validateNousModel(trimmed)
    case 'zen': return validateZenModel(trimmed)
    case 'minimax': return validateMinimaxModel(trimmed)
    case 'together': return validateTogetherModel(trimmed)
    case 'cohere': return validateCohereModel(trimmed)
    case 'groq': return validateGroqModel(trimmed)
    case 'melious': return validateMeliousModel(trimmed)
    case 'orcarouter': return validateOrcarouterModel()
    case 'cerebras': return validateCerebrasModel(trimmed)
    case 'fireworks': return validateFireworksModel(trimmed)
    case 'qwen': return validateQwenModel(trimmed)
    case 'devin': return validateDevinModel(trimmed)
    case 'bedrock': return validateBedrockModel(trimmed)
  }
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
