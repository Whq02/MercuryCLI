import { catalogueState, EMPTY_CATALOGUE } from '../catalogueBody.js'
import { readCatalogueIfPending } from '../catalogueOnDemand.js'
import type { ValidateModelResult } from './result.js'

export async function validateGeminiModel(trimmed: string): Promise<ValidateModelResult> {
  const { resolveGeminiAccount } = await import(
    '../gemini/geminiAccounts.js'
  )
  const account = resolveGeminiAccount()
  if (!account) {
    return {
      valid: false,
      error: 'Gemini is unavailable — no account (/logins adds Gemini: API key, or Google OAuth with your own client).',
    }
  }
  await readCatalogueIfPending('gemini')
  const { getCachedGeminiCatalogue, geminiGenerateModels, geminiListedModel } = await import('../gemini/geminiCatalogue.js')
  const { qualifiedWireId } = await import('../routeLaw.js')
  const served = geminiGenerateModels(getCachedGeminiCatalogue(account.kind))
  if (served.length > 0 && !geminiListedModel(qualifiedWireId(trimmed))) {
    return { valid: false, error: `Model "${trimmed}" is not served by your ${account.label} — /model lists what it serves.` }
  }
  return { valid: true }
}

export async function validateZaiModel(): Promise<ValidateModelResult> {
  const { resolveZaiApiKey } = await import('../providerDiscovery.js')
  if (!resolveZaiApiKey()) {
    return { valid: false, error: 'Z.AI is unavailable — no API key (/logins zai, or set ZAI_API_KEY).' }
  }
  await readCatalogueIfPending('zai')
  const { getCachedZaiCatalogue } = await import('../zai/zaiCatalogue.js')
  if (catalogueState(getCachedZaiCatalogue()) === 'empty') return { valid: false, error: EMPTY_CATALOGUE }
  return { valid: true }
}

export async function validateOrcarouterModel(): Promise<ValidateModelResult> {
  const { resolveOrcarouterAccount } = await import('../orcarouter/orcarouterAccounts.js')
  return resolveOrcarouterAccount() ? { valid: true } : { valid: false, error: 'OrcaRouter is unavailable — /logins orcarouter connects an account, or set ORCAROUTER_API_KEY.' }
}

export async function validateDeepseekModel(): Promise<ValidateModelResult> {
  const { resolveDeepseekApiKey } = await import(
    '../deepseek/deepseekAccounts.js'
  )
  if (!resolveDeepseekApiKey()) {
    return {
      valid: false,
      error: 'DeepSeek is unavailable — no API key (/logins deepseek, or set DEEPSEEK_API_KEY).',
    }
  }
  await readCatalogueIfPending('deepseek')
  const { getCachedDeepseekCatalogue } = await import('../deepseek/deepseekCatalogue.js')
  if (catalogueState(getCachedDeepseekCatalogue()) === 'empty') return { valid: false, error: EMPTY_CATALOGUE }
  return { valid: true }
}

export async function validateBedrockModel(trimmed: string): Promise<ValidateModelResult> {
  const { resolveBedrockAccount } = await import('../bedrock/bedrockAccounts.js')
  if (!resolveBedrockAccount()) return { valid: false, error: 'Amazon Bedrock is unavailable — no API key (/logins bedrock, or set AWS_BEARER_TOKEN_BEDROCK).' }
  const { BEDROCK_DISPLAY_PINS, bedrockDisplayPin, bedrockQualifiedId } = await import('../../facts/pins/bedrockPins.js')
  if (!bedrockDisplayPin(trimmed)) return { valid: false, error: 'Model "' + trimmed + '" is not on the Amazon Bedrock list, which holds ' + BEDROCK_DISPLAY_PINS.map(pin => bedrockQualifiedId(pin.id)).join(' and ') + '.' }
  return { valid: true }
}

export async function validateCompatModel(trimmed: string): Promise<ValidateModelResult> {
  const { compatModelRefusal } = await import('../openaicompat/compatAccounts.js')
  const error = compatModelRefusal(trimmed)
  return error ? { valid: false, error } : { valid: true }
}
