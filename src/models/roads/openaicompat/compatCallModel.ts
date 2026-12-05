import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import { stripCompatModelPrefix } from '../routeLaw.js'
import { getSessionId } from '../../../boot/process-state/processState.js'
import { processOwnerForLane } from '../../../engine/run-owner/resolveOwner.js'
import { noteCompatPrefixCache } from './compatPrefixCache.js'
import type { CompatUsage } from './compatChatClient.js'
import { captureSignInRequest, observeSignInResponse } from '../signInRefusal.js'
import { createAssistantAPIErrorMessage } from '../../../engine/messages/messages.js'
import { compatKeyEnvName, compatModelEndpoint, compatModelRefusal } from './compatAccounts.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import { compatResponsesTransport } from './compatResponsesTransport.js'
import { keepHeadersWithinOrigin } from './compatRedirect.js'
import { withoutSentSecrets } from './compatRefusalText.js'
import { signInTurn, wiredSignIn } from '../../sign-in/slot/road.js'
import { withdrawnChoiceWords, withdrawnRequestFamily } from '../providerUsage.js'
import { defaultProviderWord } from '../../facts/defaultProviderRung.js'
import { assignLlamacppSlot, invalidateLlamacppTotalSlots, readSelfHostedLiveness, resolveLlamacppTotalSlots } from './compatProbe.js'
import { readCompatPrefillSpeed } from './compatPrefill.js'
import { buildHostedExtras, buildLocalExtras, buildMoonshotExtras } from './compatWire.js'
import { compatModelEfforts } from './compatEffort.js'
import { cachedCompatCatalogue, refreshCompatCatalogues } from './compatCatalogue.js'
import { compatToolSupportRefusal } from './compatRefusals.js'
import { isKimiK3WireModel } from './kimiReplay.js'
import { readHostRecord } from '../../hosting/store.js'
import { hostLinkChatCause } from '../../hosting/reliability.js'
import { NetworkOutageError } from '../../../engine/requests/reconnectLadder.js'
import { apiErrorDetailOf } from '../../../engine/message-shapes/systemMessages.js'
import { hostEngineDeadChatWords } from '../../../commands/llmhost/words.js'
import {
  compatChatCallModel,
  compatLaneLiveProofState,
  type CompatLaneProfile,
} from './compatChatCallModel.js'
import {
  compatChatCompletionsUrl,
  resolveCompatApiKey,
} from './compatAccounts.js'
import { buildCompatSlotExtras } from './compatWire.js'
import { getMaxOutputTokensForModel } from '../anthropic/streamCore.js'
import { localServerKind } from '../localPromptProfile.js'
import { tensorFoldOutputCeiling } from '../local/localCallModel.js'
import { noteTensorFoldTurn } from '../local/tensorfoldUsage.js'
import { toolDeclarationRowInResult } from '../zai/zaiCodec.js'
import { getContextWindowForModel, getModelMaxOutputTokens } from '../../facts/capabilities.js'
import { hostNeedsReasoningBack, hostReplyCeiling, hostRequestFacts, shapeHostExtras } from './hostRequest.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { hostWaking } from '../../hosting/wake.js'

export const compatSlotLaneProfile: CompatLaneProfile = {
  lane: 'openai-compat',
  providerLabel: 'Custom endpoint',
  resolveCredential: () => {
    if (compatChatCompletionsUrl() === undefined) return undefined
    const key = resolveCompatApiKey()
    if (!key && providerKeyCommandFailure('compat:default')) return undefined
    return key ? { apiKey: key.key } : {}
  },
  recoverCredential: async () => {
    if (!configuredProviderKeyCommand('compat:default')) return null
    const fresh = recoverProviderKeyCommand('compat:default')
    return fresh ? { apiKey: fresh } : undefined
  },
  get credentialHint(): string {
    const failure = providerKeyCommandFailure('compat:default')
    return failure ? `the configured ${failure.message} — no credential was sent.` : 'the OpenAI-compatible endpoint slot is not configured — set MERCURY_COMPAT_BASE_URL (and MERCURY_COMPAT_API_KEY if the endpoint needs one).'
  },
  authRemedy:
    'set MERCURY_COMPAT_API_KEY to the key this endpoint expects; a keyless endpoint needs neither.',
  requestUrl: () => {
    const url = compatChatCompletionsUrl()
    if (url === undefined) {
      throw new Error('compat slot unconfigured — resolveCredential refuses before this point')
    }
    return url
  },
  wireModelId: modelId => stripCompatModelPrefix(modelId),
  buildExtras: buildCompatSlotExtras,
}

export function compatSlotLiveProofState(): { at: number; model: string } | null {
  return compatLaneLiveProofState('openai-compat')
}

export async function* compatCallModel(params: CallModelParams): CallModelStream {
  if (params.signal.aborted) return
  let resolved: ReturnType<typeof compatModelEndpoint>
  try { resolved = compatModelEndpoint(params.options.model) } catch (error) {
    yield createAssistantAPIErrorMessage({ content: String(error instanceof Error ? error.message : error), error: 'invalid_request' })
    return
  }
  if (!resolved) {
    yield* compatChatCallModel(compatSlotLaneProfile, params)
    return
  }
  const refusal = compatModelRefusal(params.options.model)
  if (refusal) {
    yield createAssistantAPIErrorMessage({ content: refusal, error: 'invalid_request' })
    return
  }
  const withdrawn = withdrawnRequestFamily(params.options.model)
  if (withdrawn !== undefined) {
    yield createAssistantAPIErrorMessage({ content: `${withdrawnChoiceWords(params.options.model, params.options.model)}: /model or /defaultprovider ${defaultProviderWord(withdrawn)} picks it again (--model on a headless run).`, error: 'invalid_request' })
    return
  }
  const { endpoint, wireId } = resolved
  await refreshCompatCatalogues({ name: endpoint.name, signal: params.signal })
  if (params.signal.aborted) return
  const signIn = endpoint.builtIn ? wiredSignIn(endpoint.name) : undefined
  const signedIn = signIn === undefined ? undefined : signInTurn(signIn, wireId, params.signal)
  const dialect = signedIn?.dialect ?? endpoint.dialect ?? 'chat-completions'
  const facts = hostRequestFacts(endpoint)
  const preservedReasoning = dialect === 'vllm' || dialect === 'sglang' || dialect === 'llamacpp' || ['kimi-k3', 'moonshotai/kimi-k3'].includes(wireId.toLowerCase()) || hostNeedsReasoningBack(facts, wireId)
  const tensorFold = localServerKind(params.options.model) === 'tensorfold'
  let observation: ReturnType<typeof captureSignInRequest>
  let totalSlots: number | undefined
  let idSlot: number | undefined
  let lastUsage: CompatUsage | undefined
  let slotReads = 0
  const profile: CompatLaneProfile = {
    ...compatSlotLaneProfile,
    dialect,
    prefillTokensPerSecond: () => readCompatPrefillSpeed(endpoint, wireId, { key: resolveCompatApiKey(hostEnv(), endpoint.name)?.key, signal: params.signal }),
    providerLabel: endpoint.label,
    keepsReasoningHistory: () => preservedReasoning,
    keepsReasoningOnContinuations: () => preservedReasoning,
    ...(endpoint.named ? { authRemedy: signedIn?.remedy ?? `/logins compat/${endpoint.name} replaces this endpoint's key; ${compatKeyEnvName(endpoint.name)} takes precedence when set.`, reconnectDoor: `/logins compat/${endpoint.name}` } : {}),
    resolveCredential: async () => {
      const key = signedIn === undefined ? resolveCompatApiKey(hostEnv(), endpoint.name) : await signedIn.token().then(token => (token === undefined ? undefined : { key: token }))
      if (!key && (signedIn !== undefined || providerKeyCommandFailure(`compat:${endpoint.name}`))) return undefined
      if (endpoint.named) observation = captureSignInRequest(`compat-${endpoint.name}`, key?.key)
      if (dialect === 'llamacpp') {
        if (slotReads > 0) invalidateLlamacppTotalSlots(endpoint)
        slotReads += 1
        totalSlots = await resolveLlamacppTotalSlots(endpoint, { key: key?.key, signal: params.signal, model: wireId })
        idSlot = totalSlots === undefined ? undefined : await assignLlamacppSlot(endpoint, String(processOwnerForLane(params.options.agentId)), totalSlots, params.options.agentId !== undefined)
      }
      return key ? { apiKey: key.key } : {}
    },
    recoverCredential: async () => {
      if (signedIn !== undefined) return signedIn.recover()
      if (!configuredProviderKeyCommand(`compat:${endpoint.name}`)) return null
      const fresh = recoverProviderKeyCommand(`compat:${endpoint.name}`)
      return fresh ? { apiKey: fresh } : undefined
    },
    get credentialHint(): string {
      if (signedIn !== undefined) return signedIn.refusal()
      const failure = providerKeyCommandFailure(`compat:${endpoint.name}`)
      return failure ? `the configured ${failure.message} — no credential was sent.` : compatSlotLaneProfile.credentialHint
    },
    requestUrl: () => `${signedIn?.baseUrl() ?? endpoint.baseUrl}/chat/completions`,
    wireModelId: () => wireId,
    toolCapabilityRefusal: () => cachedCompatCatalogue(endpoint)?.capabilities?.[wireId]?.tools === false ? compatToolSupportRefusal(dialect, wireId) : undefined,
    ...(endpoint.named || dialect === 'llamacpp'
      ? {
          onResponseHeaders: (_headers: Headers, status?: number) => {
            if (endpoint.named) observeSignInResponse(observation, status)
            if (dialect === 'llamacpp' && status !== undefined && status >= 500) invalidateLlamacppTotalSlots(endpoint)
          },
        }
      : {}),
    ...(dialect !== 'chat-completions' && dialect !== 'responses'
      ? {
          liveness: (pinnedSlot: number | undefined) =>
            readSelfHostedLiveness(endpoint, dialect, pinnedSlot, {
              key: resolveCompatApiKey(hostEnv(), endpoint.name)?.key,
              signal: params.signal,
              model: wireId,
            }),
        }
      : {}),
    extraHeaders: () => ({ ...endpoint.headers, ...(endpoint.sessionAffinityHeader ? { [endpoint.sessionAffinityHeader]: getSessionId() } : {}) }),
    wrapFetch: signedIn?.wrapFetch ?? (send => keepHeadersWithinOrigin(withoutSentSecrets(send))),
    ...(dialect === 'responses' || signedIn !== undefined
      ? {
          streamTransport: (options, messages) => {
            const standard = dialect === 'responses' ? () => compatResponsesTransport(options, messages, `${endpoint.name}:${endpoint.baseUrl}${signedIn?.replayScope ?? ''}`) : undefined
            return signedIn === undefined ? standard?.() : signedIn.transport(options, messages, standard)
          },
        }
      : {}),
    ...(dialect === 'ollama' ? { omitsToolChoice: true, outputCeiling: (modelId: string) => getMaxOutputTokensForModel(modelId) } : {}),
    ...(dialect !== 'chat-completions' && dialect !== 'responses' ? { engine: dialect } : {}),
    ...(dialect === 'vllm' || dialect === 'sglang' || dialect === 'ollama' || dialect === 'lmstudio' ? { toolDeclarationRow: toolDeclarationRowInResult } : {}),
    usageForSettlement: usage => { lastUsage = usage; return usage },
    ...(facts?.needsReasoningBack ? { keepsReasoningThroughEdits: (model: string) => hostNeedsReasoningBack(facts, model) } : {}),
    ...(facts?.needsReplyCap ? { outputCeiling: (modelId: string) => Math.min(getModelMaxOutputTokens(modelId).default, hostReplyCeiling(facts, wireId) ?? Infinity) } : {}),
    ...(facts?.neverSend ? { neverSends: facts.neverSend } : {}),
    buildExtras: args => {
      if (tensorFold) return buildLocalExtras({ ...args, server: 'tensorfold', acceptsEffort: compatModelEfforts(params.options.model).length > 0 })
      const cache = dialect === 'llamacpp' ? { cache_prompt: true, ...(idSlot !== undefined ? { id_slot: idSlot } : {}) } : {}
      if (dialect !== 'responses' && isKimiK3WireModel(wireId)) return shapeHostExtras(facts, wireId, dialect, { ...buildCompatSlotExtras(args), ...cache, reasoning_effort: buildMoonshotExtras({ ...args, wireModel: 'kimi-k3', effortValue: args.effortValue ?? 'max' }).reasoning_effort, ...(dialect === 'sglang' ? { chat_template_kwargs: { clear_thinking: false } } : {}) })
      return shapeHostExtras(facts, wireId, dialect, { ...buildHostedExtras({ ...args, dialect, vocabulary: compatModelEfforts(params.options.model), ...(idSlot !== undefined ? { idSlot } : {}) }), ...cache })
    },
    ...(tensorFold
      ? {
          outputCeiling: (modelId: string) => tensorFoldOutputCeiling({ id: wireId, server: 'tensorfold', baseUrl: endpoint.baseUrl, contextWindow: { tokens: getContextWindowForModel(modelId), source: 'served' } }),
          toolDeclarationRow: toolDeclarationRowInResult,
          noteRuntime: (reading: Parameters<NonNullable<CompatLaneProfile['noteRuntime']>>[0]) => { noteTensorFoldTurn({ model: reading.served ?? wireId, baseUrl: endpoint.baseUrl, usage: reading.usage, runtime: reading.runtime }) },
        }
      : {}),
  }
  const deadEngineWords = (): string | undefined => {
    if (!endpoint.hostPodId) return undefined
    try {
      const record = readHostRecord(endpoint.hostPodId)
      return record?.engineDeath && record.jobState !== 'ready' ? hostEngineDeadChatWords({ id: record.id, vendor: record.vendor, price: record.price, engineDeath: record.engineDeath }) : undefined
    } catch (error) { passedOver(error); return undefined }
  }
  const deadBefore = deadEngineWords()
  if (deadBefore !== undefined) {
    yield createAssistantAPIErrorMessage({ content: deadBefore, error: 'server_error', errorDetails: 'host-engine-dead' })
    return
  }
  const waking = await hostWaking(endpoint, resolveCompatApiKey(hostEnv(), endpoint.name)?.key, params.signal)
  if (waking) {
    params.options.onWait?.(waking.wait)
    const woke = await waking.awake(params.signal)
    params.options.onWait?.(null)
    if (!woke && !params.signal.aborted) yield createAssistantAPIErrorMessage({ content: waking.lateWords, error: 'server_error', errorDetails: 'host-waking' })
    if (!woke) return
  }
  const startedAt = performance.now()
  for await (const event of compatChatCallModel(profile, params)) {
    if (event.type === 'system' && event.subtype === 'api_error' && (event.error as { networkOutage?: true }).networkOutage === true) {
      const dead = deadEngineWords()
      if (dead !== undefined) {
        yield createAssistantAPIErrorMessage({ content: dead, error: 'server_error', errorDetails: 'host-engine-dead' })
        return
      }
      if (endpoint.hostPodId && event.error instanceof NetworkOutageError) {
        try {
          const record = readHostRecord(endpoint.hostPodId)
          if (record) {
            event.error = new NetworkOutageError({ ...event.error.outage, cause: hostLinkChatCause({ ...record, vendor: record.vendor ?? 'runpod' }, event.error.outage.cause) }, event.error.cause)
            event.errorDetail = apiErrorDetailOf(event.error)
          }
        } catch (error) { passedOver(error) }
      }
    }
    if (event.type === 'assistant' && !event.isApiErrorMessage && event.message.stop_reason) noteCompatPrefixCache(endpoint, wireId, lastUsage)
    if (endpoint.name.startsWith('box-') && event.type === 'assistant' && !event.isApiErrorMessage && event.message.stop_reason) {
      try {
        const { noteBoxTurn } = await import('../../hosting/boxService.js')
        noteBoxTurn(endpoint.name, endpoint.baseUrl, wireId, event.message.usage.output_tokens, performance.now() - startedAt)
      } catch (error) { passedOver(error) }
    }
    yield event
  }
}
