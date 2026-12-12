import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import {
  compatChatCallModel,
  type CompatLaneProfile,
} from '../openaicompat/compatChatCallModel.js'
import { buildMoonshotExtras } from '../openaicompat/compatWire.js'
import { toolDeclarationRowAsTools } from '../zai/zaiCodec.js'
import { KIMI_PRESERVED_THINKING_MODELS, kimiDisplayPin } from '../../facts/pins/kimiPins.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import {
  moonshotChatCompletionsUrl,
  moonshotDispatchSource,
  recordMoonshotServedModel,
  refreshMoonshotTokens,
  resolveMoonshotDispatchCredential,
} from './moonshotAccounts.js'
import { qualifyMoonshotModel } from './moonshotCatalogue.js'
import { normalizeModelStringForAPI } from '../../catalogue/engineModel.js'
import { createAssistantAPIErrorMessage } from '../../../engine/messages/messages.js'
import { withDeadline } from '../../../platform/async/deadline.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { refreshKimiManagedUsage } from './moonshotUsageState.js'

const moonshotLaneProfile: CompatLaneProfile = {
  lane: 'moonshot',
  providerLabel: 'Moonshot',
  resolveCredential: () => resolveMoonshotDispatchCredential(),
  get credentialHint(): string {
    const failure = providerKeyCommandFailure('moonshot')
    return failure ? `the configured ${failure.message} — no Kimi sign-in or Moonshot API key detected.` : 'no Kimi sign-in or Moonshot API key detected — /logins moonshot signs in with a device code or stores a key; MOONSHOT_API_KEY works too.'
  },
  authRemedy:
    'sign in again at /logins moonshot, or set a valid MOONSHOT_API_KEY / store a new key there (the Moonshot console issues them).',
  billingRemedy:
    'the Moonshot balance is exhausted — top up the account, then retry; /model picks another model meanwhile.',
  recoverCredential: async () => {
    if (moonshotDispatchSource() !== 'kimi-oauth') {
      if (!configuredProviderKeyCommand('moonshot')) return null
      const fresh = recoverProviderKeyCommand('moonshot')
      return fresh ? resolveMoonshotDispatchCredential() : undefined
    }
    const fresh = await refreshMoonshotTokens()
    if (!fresh) return undefined
    return resolveMoonshotDispatchCredential()
  },
  requestUrl: () => moonshotChatCompletionsUrl(),
  wireModelId: modelId => modelId,
  onResponseHeaders: () => {
    if (moonshotDispatchSource() === 'kimi-oauth') void refreshKimiManagedUsage()
  },
  buildExtras: buildMoonshotExtras,
  keepsReasoningHistory: wireModel => KIMI_PRESERVED_THINKING_MODELS.has(wireModel),
  noteServedModel: (requested, served, credential) => {
    recordMoonshotServedModel(requested, served, { identity: credential.accountIdentity })
  },
  toolDeclarationRow: toolDeclarationRowAsTools,
}

const retirementNotices = new Set<string>()

export async function* moonshotCallModel(params: CallModelParams): CallModelStream {
  if (params.signal.aborted) return
  if (moonshotDispatchSource() !== undefined) {
    const asked = normalizeModelStringForAPI(params.options.model)
    const qualification = await withDeadline(qualifyMoonshotModel(asked), Infinity, () => null, { signal: params.signal, onAbort: () => null })
    if (qualification === null || params.signal.aborted) return
    if (qualification.kind === 'refused') {
      yield createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${qualification.message}` })
      return
    }
    if (qualification.kind === 'degraded') {
      yield* compatChatCallModel({ ...moonshotLaneProfile, leadingNotes: [qualification.note] }, params)
      return
    }
    const served = qualification.modelId
    const retirement = kimiDisplayPin(served)?.retirement
    const notice = retirement && !retirementNotices.has(served) ? `Kimi lists ${retirement} for retirement of ${served}. Use /model to choose a newer model.` : undefined
    if (notice) retirementNotices.add(served)
    if (notice || served !== asked) {
      yield* compatChatCallModel({ ...moonshotLaneProfile, wireModelId: () => served, ...(notice ? { leadingNotes: [notice] } : {}) }, params)
      return
    }
  }
  yield* compatChatCallModel(moonshotLaneProfile, params)
}
