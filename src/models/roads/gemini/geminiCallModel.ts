import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import {
  compatChatCallModel,
  type CompatLaneProfile,
} from '../openaicompat/compatChatCallModel.js'
import { buildGeminiExtras } from '../openaicompat/compatWire.js'
import { createHash } from 'node:crypto'
import { geminiApiBase, geminiKeyInteractionsRoad, maskGeminiSecrets, noteGeminiAiPlanConsentNeeded, activeGeminiSource, GEMINI_PLAN_ENDED_WORDS, resolveGeminiRequestAuth } from './geminiAccounts.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import { geminiEffortVocabularyFor, geminiOutputTokenLimitFor, geminiPlanRosterKin, geminiPlanRosterKinWords, geminiPlanWireModel, getCachedGeminiCatalogue, refreshGeminiCatalogue, type GeminiPlanRosterKin } from './geminiCatalogue.js'
import { geminiLaneModelsByLastUse } from './geminiPlanQuota.js'
import { clearGeminiUsageLimit, recordGeminiRateHeaders } from './geminiUsageState.js'
import type { CompatStreamEvent } from '../openaicompat/compatChatClient.js'
import { geminiPlanStreamUrl, streamGeminiContent, type GeminiPlanWire } from './geminiClient.js'
import { geminiPlanServesClaude, type GeminiTurnItem } from './geminiCodec.js'
import { geminiAiPlanModel, GEMINI_AI_PLAN_OUTPUT_TOKENS } from './geminiAiPlanModels.js'
import { geminiKeyRoute } from '../../facts/pins/geminiPins.js'
import { noteGeminiAiPlanServed, GEMINI_AI_PLAN_PLANS_URL, geminiAiPlanModelNotServedWords, geminiAiPlanRefusalWords, recordGeminiAiPlanDailyLimit, type GeminiAiPlanRefusal } from './geminiAiPlanRefusals.js'
import { geminiInteractionsUrl, geminiKeyInteractionsUrl, streamGeminiInteractions } from './geminiInteractionsClient.js'
import { geminiAiPlanRoad, geminiSearchHints, type GeminiInteractionsTurn } from './geminiInteractionsCodec.js'
import { qualifiedWireId } from '../routeLaw.js'
import { unansweredRefusals } from '../toolCallGate.js'
import { mapMessagesToZai } from '../zai/zaiCodec.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { createAssistantAPIErrorMessage } from '../../../engine/messages/messages.js'
import { compatDispatchModelId } from '../openaicompat/compatChatCallModel.js'
import { fitOutputTokensForRequest, outputFitWords } from '../../../engine/requests/outputFit.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { withDeadline } from '../../../platform/async/deadline.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { GEMINI_IMAGE_LIMITS } from '../mediaLimits.js'
import { conversationEditKey } from '../../../engine/message-shapes/wireEdits.js'
import { processOwnerForLane } from '../../../engine/run-owner/resolveOwner.js'
import { geminiPrefixDiscipline } from './geminiPrefix.js'

function bearerFromAuthHeaders(headers: Record<string, string>): string | undefined {
  const auth = headers['authorization'] ?? headers['Authorization']
  if (auth?.startsWith('Bearer ')) return auth.slice('Bearer '.length)
  return headers['x-goog-api-key']
}

const geminiLaneProfile: CompatLaneProfile = {
  lane: 'gemini',
  providerLabel: 'Gemini',
  resolveCredential: async () => {
    const auth = await resolveGeminiRequestAuth({ sourceKind: 'api-key' })
    if (!auth) return undefined
    const bearer = bearerFromAuthHeaders(auth.headers)
    return bearer ? { apiKey: bearer } : undefined
  },
  recoverCredential: async () => {
    if (!configuredProviderKeyCommand('gemini')) return null
    const fresh = recoverProviderKeyCommand('gemini')
    return fresh ? { apiKey: fresh } : undefined
  },
  get credentialHint(): string {
    const failure = providerKeyCommandFailure('gemini')
    return failure ? `the configured ${failure.message} — no Gemini credential detected.` : 'no Gemini credential detected — /logins adds Gemini (API key, or Google OAuth with your own client).'
  },
  authRemedy:
    'set a valid GEMINI_API_KEY (or GOOGLE_API_KEY), or /logins reconnects Gemini — a fresh key, or the Google account again.',
  billingRemedy:
    'check the billing and quota of the Google Cloud project behind this key, then retry; /model picks another model meanwhile.',
  requestUrl: () => `${geminiApiBase()}/openai/chat/completions`,
  requestByteCeiling: GEMINI_IMAGE_LIMITS.maxRequestBytes,
  wireModelId: modelId => modelId,
  buildExtras: args => {
    const vocabulary = geminiEffortVocabularyFor(args.wireModel)
    return buildGeminiExtras({ ...args, acceptsEffort: vocabulary.length > 0, vocabulary })
  },
  onResponseHeaders: (headers, status) => {
    recordGeminiRateHeaders(headers)
    if (status !== undefined && status >= 200 && status < 300) clearGeminiUsageLimit()
  },
}

const GEMINI_ACCOUNT_BILLING_REMEDY =
  "the Google sign-in's quota and billing cannot be changed from here · /logins adds a Gemini API key on a project of your own; /model picks another model meanwhile."

const GEMINI_PLAN_AUTH_REMEDY =
  "the Google sign-in's token was refused · /logins → Sign in with Google signs in again; /model picks another model meanwhile."
const GEMINI_PLAN_BILLING_REMEDY =
  "the plan's quota is Google's and cannot be changed from here · /usage shows the tier Google reports and the wait Google asks for; /logins adds a Gemini API key on a project of your own; /model picks another model meanwhile."

const GEMINI_PLAN_BARE_INVALID_ARGUMENT = 'Request contains an invalid argument.'

interface GeminiPlanRefusalFacts {
  model: string
  status: number | undefined
  elapsedMs: number
  attempts: Array<'same' | 'plain'>
  wireSaid: string | undefined
}

function geminiPlanRefusalPlaceWords(facts: Pick<GeminiPlanRefusalFacts, 'status' | 'elapsedMs'>): string {
  const seconds = `${Math.max(1, Math.round(facts.elapsedMs / 1000))} s`
  return facts.status !== undefined && facts.status >= 200 && facts.status < 300
    ? `in flight at ${seconds} — the request was accepted and the refusal came while the model answered`
    : `HTTP ${facts.status ?? '?'} after ${seconds}, before any answer byte`
}

function geminiPlanInvalidArgumentWords(facts: GeminiPlanRefusalFacts): string {
  const attempts = facts.attempts.length === 1 ? 'not retried' : `retried ${facts.attempts.length === 2 ? 'once' : 'twice'} (${facts.attempts.slice(1).map(kind => (kind === 'plain' ? 'plain function calling' : 'the same shape')).join(', then ')})`
  return `${API_ERROR_MESSAGE_PREFIX}: Google refused the request on '${facts.model}' — ${geminiPlanRefusalPlaceWords(facts)} (INVALID_ARGUMENT, no detail); ${attempts}. Send again, or /model picks another roster row meanwhile.${facts.wireSaid === undefined ? '' : ` The wire said: ${facts.wireSaid}`}`
}

function geminiPlanModelMissingWords(model: string, status: number | undefined, wireSaid: string | undefined, kin: GeminiPlanRosterKin = geminiPlanRosterKin(model)): string {
  return `${API_ERROR_MESSAGE_PREFIX}: Google serves no model '${model}' to this Google sign-in${status === undefined ? '' : ` (HTTP ${status})`}${geminiPlanRosterKinWords(kin)} · /model lists the roster Google serves it; /logins → Sign in with Google reads the roster again if the plan changed.${wireSaid === undefined ? '' : ` The wire said: ${wireSaid}`}`
}

const planLastGoodBase = new Map<string, string>()

function planUuid(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function geminiPlanEnvelope(projectId: string, wireModel: string, conversation: string, step: number): Omit<GeminiPlanWire, 'bases' | 'userAgent' | 'onServedBy'> {
  const digest = createHash('sha256').update(conversation).digest('hex')
  const trajectoryId = planUuid(digest.slice(32))
  const claude = String(geminiPlanServesClaude(wireModel))
  return {
    projectId,
    requestId: `agent/${planUuid(digest)}/${Date.now()}/${trajectoryId}/${step}`,
    sessionId: `-${BigInt(`0x${digest.slice(0, 15)}`)}`,
    labels: { last_step_index: String(step - 1), trajectory_id: trajectoryId, used_claude: claude, used_claude_conservative: claude },
  }
}

function orderedGeminiPlanBases(projectId: string, bases: readonly string[]): string[] {
  const lastGood = planLastGoodBase.get(projectId)
  return lastGood !== undefined && bases.includes(lastGood) ? [lastGood, ...bases.filter(base => base !== lastGood)] : [...bases]
}

async function* geminiPlanCallModel(params: CallModelParams): CallModelStream {
  const model = compatDispatchModelId(params.options.model)
  const effort = params.options.effortValue
  const wireOf = (id: string): string => geminiPlanWireModel(qualifiedWireId(id), typeof effort === 'string' ? effort : undefined)
  const conversation = conversationEditKey(params.options.ownerKey ?? String(processOwnerForLane(params.options.agentId ?? null)), params.messages)
  let bearer: string | undefined
  let status: number | undefined
  let recovery: 'retried' | 'no-new-credential' | undefined
  let wireSaid: string | undefined
  let projectId: string | undefined
  let bases: string[] = []
  let userAgent = ''
  const credentialOf = async (forceRefresh: boolean) => {
    const auth = await resolveGeminiRequestAuth({ sourceKind: 'plan', ...(forceRefresh ? { forceRefresh: true } : {}), signal: params.signal })
    if (!auth?.plan) return undefined
    projectId = auth.plan.projectId
    bases = orderedGeminiPlanBases(auth.plan.projectId, auth.plan.bases)
    userAgent = auth.headers['user-agent'] ?? ''
    const fresh = bearerFromAuthHeaders(auth.headers)
    return fresh ? { apiKey: fresh, requestUrl: geminiPlanStreamUrl(bases[0]!, true) } : undefined
  }
  const profile: CompatLaneProfile = {
    ...geminiLaneProfile,
    credentialHint: 'no Google sign-in for Gemini — /logins → Sign in with Google.',
    authRemedy: GEMINI_PLAN_AUTH_REMEDY,
    billingRemedy: GEMINI_PLAN_BILLING_REMEDY,
    wireModelId: modelId => wireOf(modelId),
    buildExtras: args => {
      const rowVocabulary = geminiEffortVocabularyFor(args.wireModel)
      const vocabulary = rowVocabulary.length > 0 ? rowVocabulary : geminiEffortVocabularyFor(model)
      return buildGeminiExtras({ ...args, acceptsEffort: vocabulary.length > 0, vocabulary })
    },
    resolveCredential: async () => {
      const credential = await credentialOf(false)
      bearer = credential?.apiKey
      return credential
    },
    recoverCredential: async () => {
      recovery = 'no-new-credential'
      const credential = await credentialOf(true)
      if (credential && credential.apiKey !== bearer) recovery = 'retried'
      return credential
    },
    onResponseHeaders: (headers, responseStatus) => {
      status = responseStatus
      recordGeminiRateHeaders(headers)
      if (responseStatus !== undefined && responseStatus >= 200 && responseStatus < 300) clearGeminiUsageLimit()
    },
    streamTransport: (options, messages) => {
      let turn: GeminiTurnItem | undefined
      attemptStartedAt = Date.now()
      sentWire = options.request.model
      const project = projectId ?? ''
      const plan: GeminiPlanWire = {
        ...geminiPlanEnvelope(project, options.request.model, conversation, options.request.messages.filter(row => row.role === 'assistant').length + 2),
        ...(plainTools ? { toolMode: 'AUTO' as const } : {}),
        bases,
        userAgent,
        onServedBy: base => planLastGoodBase.set(project, base),
      }
      const ceiling = geminiOutputTokenLimitFor(options.request.model) ?? geminiOutputTokenLimitFor(model)
      const requested = options.request.extra?.max_tokens
      const capped = ceiling === undefined ? requested : Math.min(typeof requested === 'number' ? requested : ceiling, ceiling)
      const fit = typeof capped === 'number'
        ? fitOutputTokensForRequest({ asked: capped, messages, model, fixed: [options.request.messages.filter(row => row.role === 'system'), options.request.tools] })
        : undefined
      if (fit?.clamped === true) logForDebugging(outputFitWords(fit, model))
      const fitted = fit?.tokens ?? capped
      const request = fitted === undefined ? options.request : { ...options.request, extra: { ...options.request.extra, max_tokens: fitted } }
      const upstream = streamGeminiContent({ ...options, request, messages, plan, onTurn: item => { turn = item } })
      const answeredInSession = (): boolean => {
        const wanted = model.toLowerCase()
        const wantedWire = wireOf(model).toLowerCase()
        return geminiLaneModelsByLastUse().some(used => {
          const lower = used.toLowerCase()
          return lower === wanted || wireOf(used).toLowerCase() === wantedWire
        })
      }
      async function* observed(): AsyncGenerator<CompatStreamEvent> {
        for await (const event of upstream) {
          if (event.type === 'stream-fault') {
            wireSaid = event.fault.message ? `${event.fault.code}: ${event.fault.message}` : event.fault.code
            if (event.fault.status === 404) {
              await rosterReadBounded(true, GEMINI_PLAN_ROSTER_REREAD_MS, params.signal)
              if (wireOf(model) === sentWire && answeredInSession()) {
                yield { type: 'stream-fault', fault: { ...event.fault, retryable: true, busyLadder: true } }
                continue
              }
            }
          }
          yield event
        }
      }
      return {
        events: observed(),
        settle: minted => {
          const last = minted.at(-1)
          if (!last || !turn) return
          const content = minted.flatMap(message => message.message.content)
          const projection = JSON.stringify(mapMessagesToZai(undefined, [{ role: 'assistant', content }])[0])
          const refused = unansweredRefusals(minted).map(call => ({ id: call.id, reason: call.reason }))
          last.geminiProviderTurn = { ...turn, projection, ...(refused.length ? { refused } : {}) }
        },
      }
    },
  }
  let plainTools = false
  let attemptStartedAt = Date.now()
  let sentWire = model
  const attempts: Array<'same' | 'plain'> = []
  const lastWire = (): { said: string | undefined; seen: number | undefined; elapsedMs: number } => ({ said: wireSaid, seen: status, elapsedMs: Date.now() - attemptStartedAt })
  const rosterRead = rosterReadBounded(false, GEMINI_PLAN_ROSTER_WAIT_MS, params.signal)
  if (!getCachedGeminiCatalogue('plan')?.models.length) await rosterRead
  for (let attempt = 0; attempt < 3; attempt++) {
    status = undefined
    wireSaid = undefined
    attempts.push(plainTools ? 'plain' : 'same')
    let rerun = false
    for await (const item of compatChatCallModel(profile, params)) {
      const { said, seen, elapsedMs } = lastWire()
      if (item.type === 'assistant' && item.isApiErrorMessage && said !== undefined && said.startsWith('api-INVALID_ARGUMENT')) {
        const inFlight = seen !== undefined && seen >= 200 && seen < 300
        const bare = said.endsWith(GEMINI_PLAN_BARE_INVALID_ARGUMENT)
        if ((inFlight || bare) && attempt < 2) {
          plainTools = attempt === 1
          rerun = true
          break
        }
        yield createAssistantAPIErrorMessage({
          content: inFlight || bare
            ? geminiPlanInvalidArgumentWords({ model, status: seen, elapsedMs, attempts: [...attempts], wireSaid: said })
            : `${API_ERROR_MESSAGE_PREFIX}: Google refused the request on '${model}' — ${geminiPlanRefusalPlaceWords({ status: seen, elapsedMs })} (INVALID_ARGUMENT, with detail; not retried). The wire said: ${said}`,
          error: item.error,
          errorDetails: item.errorDetails,
          overflow: item.overflowSignal,
        })
        continue
      }
      if (item.type === 'assistant' && item.isApiErrorMessage && item.error === 'authentication_failed') {
        const refreshed = recovery === 'retried'
          ? ' The stored token was refreshed and the call retried once before this refusal.'
          : recovery === 'no-new-credential' ? ' A token refresh was attempted first and produced no new credential.' : ''
        yield createAssistantAPIErrorMessage({
          content: `${API_ERROR_MESSAGE_PREFIX}: the Google sign-in's token was refused${status === undefined ? '' : ` (HTTP ${status})`} · /logins → Sign in with Google signs in again; /model picks another model meanwhile.${refreshed}${wireSaid === undefined ? '' : ` The wire said: ${wireSaid}`}`,
          error: item.error,
          errorDetails: item.errorDetails,
        })
      } else if (item.type === 'assistant' && item.isApiErrorMessage && status === 404) {
        if (attempt === 0 && wireOf(model) !== sentWire) {
          rerun = true
          break
        }
        yield createAssistantAPIErrorMessage({
          content: geminiPlanModelMissingWords(model, status, wireSaid),
          error: item.error,
          errorDetails: item.errorDetails,
        })
      } else yield item
    }
    if (!rerun) return
  }
}

interface GeminiAiPlanIo {
  resolveAuth(opts: { forceRefresh?: boolean; signal?: AbortSignal }): Promise<{ bearer: string; baseUrl: string } | undefined>
}

const geminiAiPlanIo: GeminiAiPlanIo = {
  resolveAuth: async opts => {
    const auth = await resolveGeminiRequestAuth({ sourceKind: 'ai-plan', ...(opts.forceRefresh ? { forceRefresh: true } : {}), ...(opts.signal ? { signal: opts.signal } : {}) })
    const authorization = auth?.headers.authorization
    return auth && authorization?.startsWith('Bearer ') ? { bearer: authorization.slice('Bearer '.length), baseUrl: auth.baseUrl } : undefined
  },
}

const GEMINI_AI_PLAN_CREDENTIAL_HINT = 'no Google AI Ultra plan sign-in for Gemini — /logins → Sign in with Google (AI Ultra).'
const GEMINI_AI_PLAN_AUTH_REMEDY =
  "the Google AI Ultra plan sign-in's token was refused · /logins → Sign in with Google (AI Ultra) signs in again; /model picks another model meanwhile."
const GEMINI_AI_PLAN_BILLING_REMEDY =
  `the plan is Google's and cannot be changed from here · plans are at ${GEMINI_AI_PLAN_PLANS_URL}; /logins adds a Gemini API key meanwhile.`

async function* geminiAiPlanCallModel(params: CallModelParams, io: GeminiAiPlanIo): CallModelStream {
  const model = qualifiedWireId(compatDispatchModelId(params.options.model))
  const row = geminiAiPlanModel(model)
  if (row === undefined) {
    yield createAssistantAPIErrorMessage({ content: geminiAiPlanModelNotServedWords(model), error: 'invalid_request' })
    return
  }
  let refusal: GeminiAiPlanRefusal | undefined
  let limitedTries = 0
  const road = geminiAiPlanRoad(row.id)
  const credentialOf = async (forceRefresh: boolean) => {
    const auth = await io.resolveAuth({ ...(forceRefresh ? { forceRefresh: true } : {}), signal: params.signal })
    return auth ? { apiKey: auth.bearer, requestUrl: geminiInteractionsUrl(auth.baseUrl) } : undefined
  }
  const profile: CompatLaneProfile = {
    lane: 'gemini',
    providerLabel: 'Gemini',
    credentialHint: GEMINI_AI_PLAN_CREDENTIAL_HINT,
    authRemedy: GEMINI_AI_PLAN_AUTH_REMEDY,
    billingRemedy: GEMINI_AI_PLAN_BILLING_REMEDY,
    requestUrl: () => geminiInteractionsUrl(geminiApiBase()),
    requestByteCeiling: GEMINI_IMAGE_LIMITS.maxRequestBytes,
    prefixDiscipline: wire => geminiPrefixDiscipline(wire, road),
    wireModelId: () => row.id,
    buildExtras: args => ({
      ...buildGeminiExtras({ ...args, acceptsEffort: true, vocabulary: row.levels }),
      ...(args.thinkingEnabled ? { thinking_summaries: 'auto' } : {}),
    }),
    resolveCredential: () => credentialOf(false),
    recoverCredential: async () => (refusal === undefined || refusal.case === 'signed-out' ? credentialOf(true) : null),
    streamTransport: (options, messages) => {
      let turn: GeminiInteractionsTurn | undefined
      refusal = undefined
      const requested = options.request.extra?.max_tokens
      const fit = fitOutputTokensForRequest({
        asked: Math.min(typeof requested === 'number' ? requested : GEMINI_AI_PLAN_OUTPUT_TOKENS, GEMINI_AI_PLAN_OUTPUT_TOKENS),
        messages,
        model,
        fixed: [options.request.messages.filter(message => message.role === 'system'), options.request.tools],
      })
      if (fit.clamped) logForDebugging(outputFitWords(fit, model))
      const request = { ...options.request, extra: { ...options.request.extra, max_tokens: fit.tokens } }
      const events = streamGeminiInteractions({
        ...options,
        request,
        messages,
        road,
        onTurn: item => { turn = item },
        onRefusal: seen => {
          refusal = seen
          if (seen.case === 'limited') limitedTries++
          if (seen.case === 'daily-limit') recordGeminiAiPlanDailyLimit(row.id, seen.resetsInMs)
          if (seen.case === 'permission-off') noteGeminiAiPlanConsentNeeded()
          logForDebugging(`[gemini ai-plan] ${seen.case} · HTTP ${seen.status} · the wire said: ${maskGeminiSecrets(seen.said)}`)
        },
      })
      return {
        events,
        settle: minted => {
          const last = minted.at(-1)
          if (!last || !turn) return
          noteGeminiAiPlanServed(row.id)
          const content = minted.flatMap(message => message.message.content)
          const projection = JSON.stringify(mapMessagesToZai(undefined, [{ role: 'assistant', content }])[0])
          const refused = unansweredRefusals(minted).map(call => ({ id: call.id, reason: call.reason }))
          last.geminiProviderTurn = { ...turn, projection, ...(refused.length ? { refused } : {}) }
        },
      }
    },
  }
  for await (const item of compatChatCallModel(profile, params)) {
    const words = item.type === 'assistant' && item.isApiErrorMessage && refusal !== undefined ? geminiAiPlanRefusalWords(refusal, row.id, limitedTries) : undefined
    if (item.type === 'assistant' && words !== undefined) {
      yield createAssistantAPIErrorMessage({ content: words, error: item.error, errorDetails: item.errorDetails })
      continue
    }
    yield item
  }
}

const GEMINI_PLAN_ROSTER_WAIT_MS = 2_000
const GEMINI_PLAN_ROSTER_REREAD_MS = 5_000

async function rosterReadBounded(force: boolean, waitMs: number, signal?: AbortSignal): Promise<void> {
  const read = refreshGeminiCatalogue('plan', force ? { force: true } : undefined).then(() => undefined, passedOverAs(undefined))
  await withDeadline(read, waitMs, () => undefined, { signal, onAbort: () => undefined, unref: true })
}

function endedGoogleSignIn() {
  return createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${GEMINI_PLAN_ENDED_WORDS}`, error: 'authentication_failed' })
}

const routedModelsTold = new Set<string>()

export async function* geminiCallModel(params: CallModelParams): CallModelStream {
  const kind = activeGeminiSource()?.kind
  if (kind === 'ended-plan') {
    yield endedGoogleSignIn()
    return
  }
  if (kind === 'plan' || kind === 'ai-plan') {
    const turn = kind === 'plan' ? geminiPlanCallModel(params) : geminiAiPlanCallModel(params, geminiAiPlanIo)
    for await (const item of turn) {
      if (item.type === 'assistant' && item.isApiErrorMessage && activeGeminiSource()?.kind === 'ended-plan') {
        yield endedGoogleSignIn()
        return
      }
      yield item
    }
    return
  }
  if (kind === undefined) {
    yield* compatChatCallModel(geminiLaneProfile, params)
    return
  }
  const requested = compatDispatchModelId(params.options.model)
  const routed = kind === 'api-key' ? geminiKeyRoute(requested) : undefined
  const model = routed?.id ?? requested
  let bearer: string | undefined
  let status: number | undefined
  let recovery: 'retried' | 'no-new-credential' | undefined
  let wireSaid: string | undefined
  const eligible = geminiKeyInteractionsRoad(model)
  const keyRoad = eligible === undefined ? undefined : { ...eligible, searchHints: geminiSearchHints(params.tools) }
  const routedWords = routed && !routedModelsTold.has(requested) ? routed.notice : undefined
  if (routedWords !== undefined) routedModelsTold.add(requested)
  const nativeUrl = (base: string): string => keyRoad !== undefined ? geminiKeyInteractionsUrl(base) : `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
  const profile: CompatLaneProfile = {
    ...geminiLaneProfile,
    wireModelId: () => model,
    ...(routedWords !== undefined ? { leadingNotes: [routedWords] } : {}),
    ...(kind === 'oauth' ? { billingRemedy: GEMINI_ACCOUNT_BILLING_REMEDY } : {}),
    ...(keyRoad !== undefined ? { prefixDiscipline: (wire: { model: string; url: string }) => geminiPrefixDiscipline(wire, keyRoad) } : {}),
    resolveCredential: async () => {
      const auth = await resolveGeminiRequestAuth({ sourceKind: kind, signal: params.signal })
      if (!auth) return undefined
      bearer = bearerFromAuthHeaders(auth.headers)
      return bearer ? { apiKey: bearer, requestUrl: nativeUrl(auth.baseUrl) } : undefined
    },
    ...(kind === 'oauth'
      ? {
          recoverCredential: async () => {
            recovery = 'no-new-credential'
            const auth = await resolveGeminiRequestAuth({ sourceKind: 'oauth', forceRefresh: true, signal: params.signal })
            if (!auth) return undefined
            const fresh = bearerFromAuthHeaders(auth.headers)
            if (fresh && fresh !== bearer) recovery = 'retried'
            return fresh ? { apiKey: fresh, requestUrl: nativeUrl(auth.baseUrl) } : undefined
          },
        }
      : {
          recoverCredential: async () => {
            if (!configuredProviderKeyCommand('gemini')) return null
            const fresh = recoverProviderKeyCommand('gemini', bearer)
            return fresh ? { apiKey: fresh, requestUrl: nativeUrl(geminiApiBase()) } : undefined
          },
        }),
    onResponseHeaders: (headers, responseStatus) => {
      status = responseStatus
      recordGeminiRateHeaders(headers)
      if (responseStatus !== undefined && responseStatus >= 200 && responseStatus < 300) clearGeminiUsageLimit()
    },
    streamTransport: (options, messages) => {
      let turn: GeminiTurnItem | GeminiInteractionsTurn | undefined
      const upstream = keyRoad !== undefined
        ? streamGeminiInteractions({ ...options, messages, road: keyRoad, apiKeyHeader: true, onTurn: item => { turn = item } })
        : streamGeminiContent({ ...options, messages, ...(kind === 'api-key' ? { apiKeyHeader: true } : {}), onTurn: item => { turn = item } })
      async function* observed(): AsyncGenerator<CompatStreamEvent> {
        for await (const event of upstream) {
          if (event.type === 'stream-fault') wireSaid = event.fault.message ? `${event.fault.code}: ${event.fault.message}` : event.fault.code
          yield event
        }
      }
      return {
        events: observed(),
        settle: minted => {
          const last = minted.at(-1)
          if (!last || !turn) return
          const content = minted.flatMap(message => message.message.content)
          const projection = JSON.stringify(mapMessagesToZai(undefined, [{ role: 'assistant', content }])[0])
          const refused = unansweredRefusals(minted).map(call => ({ id: call.id, reason: call.reason }))
          last.geminiProviderTurn = { ...turn, projection, ...(refused.length ? { refused } : {}) }
        },
      }
    },
  }
  const effective = routed ? { ...params, options: { ...params.options, model } } : params
  for await (const item of compatChatCallModel(profile, effective)) {
    if (kind === 'oauth' && item.type === 'assistant' && item.isApiErrorMessage && item.error === 'authentication_failed') {
      const refreshed = recovery === 'retried'
        ? ' The stored token was refreshed and the call retried once before this refusal.'
        : recovery === 'no-new-credential' ? ' A token refresh was attempted first and produced no new credential.' : ''
      yield createAssistantAPIErrorMessage({
        content: `${API_ERROR_MESSAGE_PREFIX}: the Google account's token was refused${status === undefined ? '' : ` (HTTP ${status})`} · /logins re-connects the Google account; /model picks another model meanwhile.${refreshed}${wireSaid === undefined ? '' : ` The wire said: ${wireSaid}`}`,
        error: item.error,
        errorDetails: item.errorDetails,
      })
    } else yield item
  }
}
