import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import { createAssistantAPIErrorMessage } from '../../../engine/messages/messages.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { readCatalogueIfPending } from '../catalogueOnDemand.js'
import { modelNotOfferedByCatalogue } from '../catalogueAdmission.js'
import { signInExpiredOnKeyLine } from '../credentialWall.js'
import { compatChatCallModel, compatLaneLiveProofState, type CompatLaneProfile } from '../openaicompat/compatChatCallModel.js'
import type { LaneExtrasArgs } from '../openaicompat/compatWire.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import { getSessionId } from '../../../boot/process-state/processState.js'
import { DEVIN_ENV_KEY, DEVIN_SIGN_IN_EXPIRED_WORDS, devinServerBase, markDevinSignInExpired, readDevinSignIn, resolveDevinAccount, resolveDevinCredential } from './devinAccounts.js'
import { devinListedModel, getCachedDevinCatalogue } from './devinCatalogue.js'
import { devinWireId } from '../../facts/pins/devinPins.js'
import { DEVIN_CUT_STREAM_POLICY, devinChatUrl, devinRefusesCredential, streamDevinChat } from './devinClient.js'

const DEVIN_OUTPUT_TOKENS = 64_000
const DEVIN_LIST_BOUND_MS = 20_000
const DEVIN_AUTH_REMEDY = `sign in again with /logins devin, or set a valid ${DEVIN_ENV_KEY}.`

function buildDevinExtras(args: LaneExtrasArgs): Record<string, unknown> {
  return args.maxOutputTokensOverride !== undefined ? { max_tokens: args.maxOutputTokensOverride } : {}
}

const devinLaneProfile: CompatLaneProfile = {
  lane: 'devin',
  providerLabel: 'Devin',
  resolveCredential: () => {
    const credential = resolveDevinCredential()
    if (!credential) return undefined
    const onStoredKey = credential.source === 'stored' && readDevinSignIn()?.expiredMessage !== undefined
    return { apiKey: credential.token, ...(onStoredKey ? { note: signInExpiredOnKeyLine('devin') } : {}) }
  },
  recoverCredential: async () => {
    if (!configuredProviderKeyCommand('devin')) return null
    const fresh = recoverProviderKeyCommand('devin')
    return fresh ? { apiKey: fresh } : undefined
  },
  get credentialHint(): string {
    const failure = providerKeyCommandFailure('devin')
    if (failure) return `the configured ${failure.message} — no Devin credential detected.`
    return readDevinSignIn()?.expiredMessage !== undefined ? `Devin ${DEVIN_SIGN_IN_EXPIRED_WORDS}.` : `no Devin sign-in or API key detected — /logins devin signs in; ${DEVIN_ENV_KEY} works too.`
  },
  authRemedy: DEVIN_AUTH_REMEDY,
  billingRemedy: 'the Devin plan has no quota left for this model — check the plan at app.devin.ai, then retry; /model picks another model meanwhile.',
  requestUrl: () => devinChatUrl(devinServerBase()),
  wireModelId: devinWireId,
  omitsToolChoice: true,
  partialFaultPolicy: DEVIN_CUT_STREAM_POLICY,
  buildExtras: buildDevinExtras,
  outputCeiling: model => devinListedModel(getCachedDevinCatalogue(), model)?.maxOutputTokens || undefined,
  recordsSignInRefusal: fault => devinRefusesCredential(fault.code),
  onCredentialRefused: fault => {
    const credential = resolveDevinCredential()
    if (credential?.source === 'sign-in' && devinRefusesCredential(fault.code)) markDevinSignInExpired(credential.token, `Devin refused the sign-in (${fault.message})`)
  },
}

export function devinLiveProofState(): { at: number; model: string } | null {
  return compatLaneLiveProofState('devin')
}

export async function* devinCallModel(params: CallModelParams): CallModelStream {
  if (params.signal.aborted) return
  const account = resolveDevinAccount()
  if (!account) {
    yield* compatChatCallModel(devinLaneProfile, params)
    return
  }
  await readCatalogueIfPending('devin', { signal: params.signal, boundMs: DEVIN_LIST_BOUND_MS })
  if (params.signal.aborted) return
  const snapshot = getCachedDevinCatalogue()
  const wire = devinWireId(params.options.model)
  const listed = devinListedModel(snapshot, wire)
  const refusedNow = account.kind === 'sign-in' ? readDevinSignIn()?.expiredMessage : snapshot?.credentialRefused ? snapshot.lastError : undefined
  const refusal = refusedNow !== undefined
    ? `${refusedNow} — ${DEVIN_AUTH_REMEDY}`
    : wire === ''
      ? `'${params.options.model.trim()}' names no model inside the devin/ namespace — /model lists the live Devin rows.`
      : snapshot && snapshot.fetchedAtMs > 0 && !listed
        ? modelNotOfferedByCatalogue(wire, account.label, snapshot.models.map(row => row.uid))
        : undefined
  if (refusal) {
    yield createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${refusal}`, error: refusedNow !== undefined ? 'authentication_failed' : 'invalid_request' })
    return
  }
  const cascadeId = `${getSessionId()}:${params.options.ownerKey ?? params.options.agentId ?? 'main'}`
  yield* compatChatCallModel({
    ...devinLaneProfile,
    wireModelId: () => listed?.uid ?? wire,
    ...(snapshot?.fetchedAtMs ? {} : { leadingNotes: [`Devin model list unavailable — the named id '${wire}' is sent for Devin to decide.`] }),
    streamTransport: options => ({
      events: streamDevinChat({
        ...options,
        turn: {
          cascadeId,
          maxOutputTokens: typeof options.request.extra?.max_tokens === 'number' ? options.request.extra.max_tokens : listed?.maxOutputTokens || DEVIN_OUTPUT_TOKENS,
          disableParallelToolCalls: listed !== undefined && !listed.parallelToolCalls,
        },
      }),
    }),
  }, params)
}
