import { createHash } from 'node:crypto'
import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import { normalizeModelStringForAPI } from '../../catalogue/engineModel.js'
import { createAssistantAPIErrorMessage } from '../../../engine/messages/messages.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { readCatalogueIfPending } from '../catalogueOnDemand.js'
import { modelNotOfferedByCatalogue } from '../catalogueAdmission.js'
import { compatChatCallModel, type CompatLaneProfile } from '../openaicompat/compatChatCallModel.js'
import type { LaneExtrasArgs } from '../openaicompat/compatWire.js'
import { mistralChatCompletionsUrl, resolveMistralAccount, resolveMistralApiKey } from './mistralAccounts.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import { getCachedMistralCatalogue, mistralListedModel, mistralModelFacts, newestMistralModel } from './mistralCatalogue.js'
import { isMistralChatModelId, mistralDisplayPin } from '../../facts/pins/mistralPins.js'
import { nearestSupportedWireEffort } from '../../facts/pins/gptPins.js'

function buildMistralExtras(args: LaneExtrasArgs, outputFormat?: CallModelParams['options']['outputFormat']): Record<string, unknown> {
  const facts = mistralModelFacts(args.wireModel)
  const asked = args.effortValue ?? 'high'
  const levels = facts.efforts.filter(level => level !== 'none')
  const effort = args.thinkingEnabled
    ? levels.includes(asked) ? asked : nearestSupportedWireEffort(asked, levels) ?? asked
    : facts.efforts.includes('none') ? 'none' : facts.efforts[0]
  return {
    ...(args.conversationKey !== undefined ? { prompt_cache_key: createHash('sha256').update(args.conversationKey).digest('hex') } : {}),
    ...(outputFormat ? { response_format: { type: 'json_schema', json_schema: { name: 'response', schema: outputFormat.schema } } } : {}),
    ...(facts.reasoning === true && facts.efforts.length > 0 ? { reasoning_effort: effort } : {}),
    ...(args.maxOutputTokensOverride !== undefined ? { max_tokens: args.maxOutputTokensOverride } : {}),
  }
}

const mistralLaneProfile: CompatLaneProfile = {
  lane: 'mistral', providerLabel: 'Mistral',
  resolveCredential: () => {
    const key = resolveMistralApiKey()
    return key ? { apiKey: key.key } : undefined
  },
  recoverCredential: async () => {
    if (!configuredProviderKeyCommand('mistral')) return null
    const fresh = recoverProviderKeyCommand('mistral')
    return fresh ? { apiKey: fresh } : undefined
  },
  get credentialHint(): string {
    const failure = providerKeyCommandFailure('mistral')
    return failure ? `the configured ${failure.message} — no Mistral API key detected.` : 'no Mistral API key detected — /logins mistral stores one; MISTRAL_API_KEY works too.'
  },
  authRemedy: 'set a valid MISTRAL_API_KEY, or /logins mistral stores a new key from console.mistral.ai/api-keys.',
  billingRemedy: 'the included monthly usage or the spend limit is exhausted — check admin.mistral.ai/subscription (pay-as-you-go is a switch there), then retry; /model picks another model meanwhile.',
  requestUrl: () => mistralChatCompletionsUrl(),
  wireModelId: model => model,
  toolCapabilityRefusal: model => mistralModelFacts(model).tools === false ? `Mistral model '${model}' does not support tool calls.` : undefined,
  buildExtras: buildMistralExtras,
  keepsReasoningHistory: model => mistralModelFacts(model).reasoning === true,
  reasoningAs: 'thinking-chunks',
}

const retirementNotices = new Set<string>()

export async function* mistralCallModel(params: CallModelParams): CallModelStream {
  if (params.signal.aborted) return
  const account = resolveMistralAccount()
  if (!account) {
    yield* compatChatCallModel(mistralLaneProfile, params)
    return
  }
  await readCatalogueIfPending('mistral', { signal: params.signal })
  if (params.signal.aborted) return
  const snapshot = getCachedMistralCatalogue()
  const asked = normalizeModelStringForAPI(params.options.model)
  const model = asked.trim().toLowerCase() === 'mistral' ? newestMistralModel() : mistralListedModel(snapshot, asked)?.id ?? asked
  let refusal: string | undefined
  const credentialRefused = snapshot?.lastError?.includes('refused the credential') === true
  if (credentialRefused) refusal = `${snapshot!.lastError} — /logins mistral replaces the key.`
  else if (!model) refusal = "Mistral cannot resolve 'mistral' until the account's live list serves a chat model; /model refreshes the list."
  else if (!isMistralChatModelId(model)) refusal = `Mistral model '${model}' is not on the chat-completions road; embedding, OCR, moderation and audio endpoints are not supported here.`
  else if (snapshot && snapshot.fetchedAtMs > 0 && !mistralListedModel(snapshot, model)) {
    refusal = modelNotOfferedByCatalogue(model, account.label, snapshot.models.map(row => row.id))
  }
  if (refusal) {
    yield createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${refusal}`, error: credentialRefused ? 'authentication_failed' : 'invalid_request' })
    return
  }
  const pin = mistralDisplayPin(model!)
  const notes: string[] = []
  if (snapshot?.lastError || !snapshot?.fetchedAtMs) notes.push(`Mistral model list unavailable — the named id '${model}' is sent for the provider to decide.`)
  if (pin?.retirement && !retirementNotices.has(pin.id)) {
    notes.push(`Mistral lists ${pin.retirement} for retirement of ${pin.id}. Use /model to choose a newer model.`)
    retirementNotices.add(pin.id)
  }
  yield* compatChatCallModel({
    ...mistralLaneProfile, ...(notes.length ? { leadingNotes: notes } : {}), wireModelId: () => model!,
    buildExtras: args => buildMistralExtras(args, params.options.outputFormat),
  }, { ...params, options: { ...params.options, model: model! } })
}
