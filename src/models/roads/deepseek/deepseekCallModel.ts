import { getCachedDeepseekCatalogue, deepseekLiveModel } from './deepseekCatalogue.js'
import { apiErrorMessage } from '../openaicompat/chat-call-model/faults.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { readCatalogueIfPending } from '../catalogueOnDemand.js'
import { catalogueState, EMPTY_CATALOGUE } from '../catalogueBody.js'
import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import {
  compatChatCallModel,
  type CompatLaneProfile,
} from '../openaicompat/compatChatCallModel.js'
import { buildDeepseekExtras } from '../openaicompat/compatWire.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import { deepseekChatCompletionsUrl, resolveDeepseekApiKey } from './deepseekAccounts.js'
import { deepseekCurrentModelId, deepseekEfforts } from '../../facts/pins/deepseekPins.js'

const deepseekLaneProfile: CompatLaneProfile = {
  lane: 'deepseek',
  providerLabel: 'DeepSeek',
  resolveCredential: () => {
    const key = resolveDeepseekApiKey()
    return key ? { apiKey: key.key } : undefined
  },
  recoverCredential: async () => {
    if (!configuredProviderKeyCommand('deepseek')) return null
    const fresh = recoverProviderKeyCommand('deepseek')
    return fresh ? { apiKey: fresh } : undefined
  },
  get credentialHint(): string {
    const failure = providerKeyCommandFailure('deepseek')
    return failure ? `the configured ${failure.message} — no DeepSeek API key detected.` : 'no DeepSeek API key detected — /logins deepseek stores one; DEEPSEEK_API_KEY works too.'
  },
  authRemedy:
    'set a valid DEEPSEEK_API_KEY, or store a new key via /logins deepseek (platform.deepseek.com issues them).',
  billingRemedy:
    'the DeepSeek balance is exhausted — top up the account, then retry; /model picks another model meanwhile.',
  requestUrl: () => deepseekChatCompletionsUrl(),
  wireModelId: modelId => deepseekCurrentModelId(modelId),
  buildExtras: args => buildDeepseekExtras(args, deepseekEfforts(args.wireModel, deepseekLiveModel(args.wireModel)?.efforts)),
  keepsReasoningHistory: (_wireModel, thinkingEnabled) => thinkingEnabled === true,
}

export async function* deepseekCallModel(params: CallModelParams): CallModelStream {
  await readCatalogueIfPending('deepseek', { signal: params.signal })
  if (params.signal.aborted) return
  if (catalogueState(getCachedDeepseekCatalogue()) === 'empty') {
    yield apiErrorMessage(`${API_ERROR_MESSAGE_PREFIX}: ${EMPTY_CATALOGUE}`)
    return
  }
  yield* compatChatCallModel(deepseekLaneProfile, params)
}
