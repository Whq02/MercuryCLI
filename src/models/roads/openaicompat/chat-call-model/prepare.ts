import { processOwnerForLane } from '../../../../engine/run-owner/resolveOwner.js'
import { createHash } from 'crypto'
import { sortKeysDeep } from '../../../../platform/primitives/hash.js'
import { openrouterCachesDeveloperInput } from '../../openrouter/openrouterCache.js'
import { compatToolSchemaRefusal } from '../compatToolSchemas.js'
import { getStartingCwd } from '../../../../platform/files/cwd.js'
import { mintCacheDomainKey } from '../../../../platform/cache-clock/cacheDomain.js'
import type {
  MessageParam,
} from '../../../../engine/message-shapes/wire.js'
import type { Tools } from '../../../../tools/kit/tool.js'
import type {
  AssistantMessage,
  Message,
} from '../../../../engine/message-shapes/message.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../../engine/requests/apiErrorRows.js'
import { estimateRequestTokens } from '../../streamIdleBudget.js'
import { fitOutputTokensForRequest, outputFitWords } from '../../../../engine/requests/outputFit.js'
import {
  recordPromptState,
  type CacheLane,
} from '../../../../engine/requests/promptCacheBreakDetection.js'
import type { Options } from '../../anthropic/streamCore.js'
import {
  assistantMessageToMessageParam,
  userMessageToMessageParam,
} from '../../anthropic/messageParams.js'
import { toolToAPISchema } from '../../../../engine/messages/apiSystemAndToolSchema.js'
import {
  healWalkableForWire,
} from '../../../../engine/messages/messages.js'
import { resolveEffortTruth, resolveWireRequestedEffort, type EffortValue } from '../../../effort/effort.js'
import { floorEffort } from '../../../catalogue/utilityModel.js'
import { effortStampOf, type EffortStampV1 } from '../../../effort/effortStamp.js'
import { compatEffortWireFact } from '../compatWire.js'
import { operatorModelFacts } from '../../../catalogue/modelOverrides.js'
import { logForDebugging } from '../../../../platform/logs/debugLog.js'
import {
  renderGenericInstructions,
  renderGenericInstructionsByLifetime,
  resolveBehaviourContract,
  stableBehaviourDigest,
} from '../../../../engine/system-prompt/behaviourContract.js'
import { wrapInSystemReminder } from '../../../../engine/message-shapes/text.js'
import { mapMessagesToZai, mapToolsToZai, toolDeclarationRowAsText, type ApiShapedTool, type ToolDeclarationRowBuilder } from '../../zai/zaiCodec.js'
import type { ZaiWireMessage } from '../../zai/zaiClient.js'
import { effortVocabularyFor, getModelMaxOutputTokens, modelSupportsPDF } from '../../../facts/capabilities.js'
import { compatImageRefusalWords } from '../compatProbe.js'
import {
  type CompatChatRequest,
  type CompatDeferralFacts,
} from '../compatChatClient.js'
import { renderToolDialectHistory, toolDialectSystemText } from '../../local/toolDialect.js'
import { planToolPayload, renderAdmissionRecordsAsText, type ToolPayloadPlan } from '../../toolEconomy.js'
import { retireOlderScreenshots } from '../../../../integrations/desktop/screenshotRetention.js'
import { fitImagesToRequestCap, type RequestImageFit } from '../../../../platform/images/imageResizer.js'
import { stripThinkingFromIndex } from '../../../../engine/messages/apiFilters.js'
import { withToolReferenceTurnBoundary } from '../../../../engine/messages/apiView.js'
import { fitToolResultImages } from '../../../../engine/message-shapes/imageRequestFit.js'
import { imagesSupportedForCompatModel, laneExtrasWithOperatorEffort, type CompatCallModelParams, type CompatCredential, type CompatLaneProfile, type CompatPrefixDiscipline } from './lane.js'
import { apiErrorMessage } from './faults.js'
import { settleToolChoice } from '../../toolRules.js'

export function toBridgeMessages(
  messages: Message[],
): MessageParam[] {
  const out: MessageParam[] = []
  for (const m of messages) {
    if (m.type === 'user') {
      out.push(userMessageToMessageParam(m, false, false))
    } else if (m.type === 'assistant') {
      out.push(assistantMessageToMessageParam(m, false, false))
    }
  }
  return out
}

async function buildApiShapedTools(
  tools: Tools,
  options: Options,
  model: string,
  conversationKey?: string,
  pool: Tools = tools,
  schemaKeys?: CompatPrefixDiscipline['toolSchemaKeys'],
): Promise<ApiShapedTool[]> {
  const schemas = await Promise.all(
    tools.map(tool =>
      toolToAPISchema(tool, {
        getToolPermissionContext: options.getToolPermissionContext,
        tools: pool,
        agents: options.agents,
        allowedAgentTypes: options.allowedAgentTypes,
        model,
        conversationKey,
      }),
    ),
  )
  const out: ApiShapedTool[] = []
  for (const schema of schemas) {
    const record = schema as { name?: string; description?: string; input_schema?: unknown }
    if (typeof record.name === 'string' && record.input_schema !== undefined) {
      const tool: ApiShapedTool = {
        name: record.name,
        ...(record.description ? { description: record.description } : {}),
        input_schema: schemaKeys === 'sorted' ? sortKeysDeep(record.input_schema) : record.input_schema,
      }
      out.push(tool)
    }
  }
  return out
}

async function buildToolDeclarationRows(
  plan: ToolPayloadPlan,
  pool: Tools,
  options: Options,
  model: string,
  build: ToolDeclarationRowBuilder,
  schemaKeys?: CompatPrefixDiscipline['toolSchemaKeys'],
): Promise<{ rows: ReadonlyMap<string, ZaiWireMessage>; admitted: readonly ApiShapedTool[] }> {
  const rows = new Map<string, ZaiWireMessage>()
  const admitted: ApiShapedTool[] = []
  for (const declaration of plan.admissionDeclarations) {
    const shaped = await buildApiShapedTools(declaration.tools, options, model, plan.conversationKey, pool, schemaKeys)
    if (shaped.length > 0) rows.set(declaration.toolUseId, build(mapToolsToZai(shaped)))
    admitted.push(...shaped)
  }
  return { rows, admitted }
}

type PreparedCompatTurn = {
  credential: CompatCredential
  plan: ToolPayloadPlan
  callableTools: ApiShapedTool[]
  wireModel: string
  imagesSupported: boolean
  deferral: CompatDeferralFacts | undefined
  leadingNotes: string[]
  toolsInPrompt: boolean
  mappedMessages: ReturnType<typeof mapMessagesToZai>
  preparedMessages: Message[]
  makeRequestExtra: () => Record<string, unknown>
  request: CompatChatRequest
  effortOnWire: EffortStampV1
  withEffort: (message: AssistantMessage) => AssistantMessage
}

type FittedCompatTurn = {
  sections: ReturnType<typeof renderGenericInstructionsByLifetime>
  credential: CompatCredential
  plan: ToolPayloadPlan
  apiTools: ApiShapedTool[]
  callableTools: ApiShapedTool[]
  toolDeclarations: ReadonlyMap<string, ZaiWireMessage>
  systemText: string
  sessionSystemText: string
  volatileSystemText: string
  discipline: CompatPrefixDiscipline | undefined
  wireModel: string
  cacheDomainKey: string
  imagesSupported: boolean
  leadingNotes: string[]
  deferral: CompatDeferralFacts | undefined
  effortView: ReturnType<typeof effortVocabularyFor>
  effortValue: string | undefined
  effortTruth: ReturnType<typeof resolveEffortTruth>
  thinkingEnabled: boolean
  toolsInPrompt: boolean
  fittedImages: RequestImageFit<Message>
}

function localReplyEffort(profile: CompatLaneProfile, messages: readonly Message[]) {
  if (profile.lane !== 'local' && profile.lane !== 'openai-compat') return undefined
  return messages.findLast(row => row.type === 'user')?.replyEffort
}

export async function prepareCompatTurn(
  profile: CompatLaneProfile,
  turnParams: Omit<CompatCallModelParams, 'signal'>,
  modelId: string,
  hasImage: (message: Message) => boolean,
): Promise<FittedCompatTurn | { refusal: AssistantMessage }> {
  const { messages, systemPrompt, thinkingConfig, tools, options } = turnParams
  let credential = await profile.resolveCredential()
  if (credential === undefined) {
    return { refusal: apiErrorMessage(
      `${API_ERROR_MESSAGE_PREFIX}: ${profile.credentialHint} Model '${modelId}' cannot run.`,
    ) }
  }
  const wireModel = profile.wireModelId(modelId)
  const discipline = profile.prefixDiscipline?.({ model: wireModel, url: credential.requestUrl ?? profile.requestUrl() })

  const plan = await planToolPayload({
    model: modelId,
    localThinkingOff: profile.lane === 'local' && thinkingConfig.type === 'disabled',
    tools,
    messages,
    getToolPermissionContext: options.getToolPermissionContext,
    agents: options.agents,
    latchKey: options.ownerKey ?? String(processOwnerForLane(options.agentId ?? null)),
    hasPendingMcpServers: options.hasPendingMcpServers,
    source: 'query',
  })
  const apiTools = await buildApiShapedTools(plan.roster, options, modelId, plan.conversationKey, plan.roster, discipline?.toolSchemaKeys)
  const declared = await buildToolDeclarationRows(plan, tools, options, modelId, profile.toolDeclarationRow ?? toolDeclarationRowAsText, discipline?.toolSchemaKeys)
  const schemaRefusal = [...apiTools, ...declared.admitted].map(tool => compatToolSchemaRefusal(profile.dialect, tool)).find(refusal => refusal !== undefined)
  if (schemaRefusal !== undefined) {
    return { refusal: apiErrorMessage(`${API_ERROR_MESSAGE_PREFIX}: ${schemaRefusal}`, 'invalid_request') }
  }
  const toolDeclarations = declared.rows
  const callableTools = [...apiTools, ...declared.admitted].filter(tool => !plan.isDeferredUnadmitted(tool.name))
  const contract = resolveBehaviourContract([...systemPrompt])
  const split = renderGenericInstructionsByLifetime(contract)
  const systemText = split.shared !== '' ? split.shared : renderGenericInstructions(contract)
  const latestTurn = discipline?.volatileSystem === 'latest-turn' || (profile.lane === 'openrouter' && openrouterCachesDeveloperInput(wireModel))
  const sessionSystemText =
    split.shared === ''
      ? ''
      : latestTurn
        ? split.session
        : [split.session, split.turn].filter(Boolean).join('\n\n')
  const volatileSystemText = split.shared !== '' && latestTurn ? split.turn : ''
  const cacheDomainKey = mintCacheDomainKey({
    providerScope: profile.lane,
    servedModel: wireModel,
    projectPath: getStartingCwd(),
    behaviorContractDigest: stableBehaviourDigest(contract),
    toolSchemaDigest: createHash('sha256')
      .update(JSON.stringify(apiTools.filter(tool => !plan.deferredNames.has(tool.name))))
      .digest('hex')
      .slice(0, 16),
  })
  const imagesSupported = imagesSupportedForCompatModel(modelId)
  const lastAssistant = messages.findLastIndex(message => message.type === 'assistant')
  const imageNotes = profile.lane === 'openai-compat' && !imagesSupported && messages.slice(lastAssistant + 1).some(hasImage)
    ? [`Image content was not sent to the model: ${compatImageRefusalWords(modelId) ?? `${profile.providerLabel} does not accept images for this model — /model picks one that receives images`}. The text is still available.`]
    : []
  const leadingNotes = [...(profile.leadingNotes ?? []), ...imageNotes]
  const deferral: CompatDeferralFacts | undefined = plan.enabled
    ? {
        form: plan.wireForm,
        deferredNames: plan.deferredNames,
        ...(plan.foldReloadNames?.length ? { foldReloadNames: plan.foldReloadNames } : {}),
        ...(plan.conversationKey !== undefined ? { conversationKey: plan.conversationKey } : {}),
        cacheDomainKey,
        imagesSupported,
      }
    : undefined
  const resumable = plan.wireForm === 'text' || plan.wireForm === 'text-append'
    ? messages.map(message => (message.type === 'user' ? withToolReferenceTurnBoundary(message) : message))
    : messages
  const wireMessages = renderAdmissionRecordsAsText(resumable, plan.wireForm)
  const effortView = effortVocabularyFor(modelId)
  const servedEfforts = effortView.kind === 'ladder' || effortView.kind === 'provider' ? effortView.vocabulary : []
  const floorWanted = options.effortPinned === true && options.effortValue === undefined && servedEfforts.length > 0
  const replyEffort = localReplyEffort(profile, messages)
  const askedEffort = replyEffort ?? (floorWanted ? (floorEffort(servedEfforts) as EffortValue | undefined) : options.effortValue)
  const effortContext = { agentId: options.agentId, pinned: replyEffort !== undefined || options.effortPinned === true }
  const effortValue = resolveWireRequestedEffort(modelId, askedEffort, effortContext)
  const effortTruth = resolveEffortTruth(modelId, askedEffort, effortContext)
  const thinkingEnabled = thinkingConfig.type !== 'disabled'
  const toolsInPrompt = apiTools.length > 0 && profile.toolsInPrompt?.(wireModel) === true
  if (apiTools.length > 0 && !toolsInPrompt && profile.toolCapabilityRefusal) {
    const refusal = profile.toolCapabilityRefusal(wireModel)
    if (refusal !== undefined) {
      return { refusal: apiErrorMessage(`${API_ERROR_MESSAGE_PREFIX}: ${refusal}`) }
    }
  }
  const retiredScreenshots = retireOlderScreenshots(wireMessages, undefined, undefined, options.ownerKey ?? String(processOwnerForLane(options.agentId ?? null)), { maxRequestBytes: profile.requestByteCeiling })
  const retiredMessages =
    retiredScreenshots.firstEdited === -1 || profile.keepsReasoningThroughEdits?.(wireModel) === true
      ? retiredScreenshots.messages
      : stripThinkingFromIndex(retiredScreenshots.messages, retiredScreenshots.firstEdited)
  const fittedImages = await fitImagesToRequestCap(retiredMessages, { model: modelId, owner: options.ownerKey ?? String(processOwnerForLane(options.agentId ?? null)) })
  return { sections: split, credential, plan, apiTools, callableTools, toolDeclarations, systemText, sessionSystemText, volatileSystemText, discipline, wireModel, cacheDomainKey, imagesSupported, leadingNotes, deferral, effortView, effortValue, effortTruth, thinkingEnabled, toolsInPrompt, fittedImages }
}

export function withLeadingSessionReminder(messages: ZaiWireMessage[], sessionText: string): ZaiWireMessage[] {
  if (sessionText === '') return messages
  const reminder = wrapInSystemReminder(sessionText)
  const firstUser = messages.findIndex(m => 'content' in m && m.role === 'user')
  if (firstUser === -1) {
    const insertAt = messages[0]?.role === 'system' ? 1 : 0
    return [...messages.slice(0, insertAt), { role: 'user', content: reminder }, ...messages.slice(insertAt)]
  }
  const target = messages[firstUser]!
  if (!('content' in target)) return messages
  const content =
    typeof target.content === 'string'
      ? `${reminder}\n\n${target.content}`
      : Array.isArray(target.content)
        ? [{ type: 'text' as const, text: reminder }, ...target.content]
        : reminder
  return messages.map((m, i) => (i === firstUser ? { ...target, content } : m))
}

function withSecondSystemMessage(messages: ZaiWireMessage[], sessionText: string): ZaiWireMessage[] {
  if (sessionText === '') return messages
  const insertAt = messages[0]?.role === 'system' ? 1 : 0
  return [...messages.slice(0, insertAt), { role: 'system', content: sessionText }, ...messages.slice(insertAt)]
}

const OUTPUT_LIMIT_FIELDS = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'] as const

function withinAllowance(extra: Record<string, unknown>, allowance: number): Record<string, unknown> {
  const carried = OUTPUT_LIMIT_FIELDS.filter(field => typeof extra[field] === 'number')
  if (carried.length === 0) return { ...extra, max_completion_tokens: allowance }
  return { ...extra, ...Object.fromEntries(carried.map(field => [field, Math.min(extra[field] as number, allowance)])) }
}

export function openCompatTurn(
  profile: CompatLaneProfile,
  turnParams: Omit<CompatCallModelParams, 'signal'>,
  modelId: string,
  fitted: FittedCompatTurn,
): PreparedCompatTurn | { refusal: AssistantMessage } {
  const { messages, options } = turnParams
  const { credential, plan, apiTools, callableTools, toolDeclarations, systemText, sessionSystemText, volatileSystemText, discipline, wireModel, cacheDomainKey, imagesSupported, leadingNotes, deferral, effortView, effortValue, effortTruth, thinkingEnabled, toolsInPrompt, fittedImages } = fitted
  const latestTurnSystem: ZaiWireMessage[] = volatileSystemText === '' ? [] : [{ role: 'user', content: wrapInSystemReminder(volatileSystemText) }]
  const wireMessagesForBridge =
    fittedImages.firstEdited === -1 || profile.keepsReasoningThroughEdits?.(wireModel) === true
      ? fittedImages.messages
      : stripThinkingFromIndex(fittedImages.messages, fittedImages.firstEdited)
  let preparedMessages = healWalkableForWire(wireMessagesForBridge)
  const statedMaxOut = operatorModelFacts(modelId)?.maxOutputTokens !== undefined ? getModelMaxOutputTokens(modelId).default : undefined
  const laneOut = options.maxOutputTokensOverride !== undefined
    ? (statedMaxOut !== undefined && localReplyEffort(profile, messages) === undefined ? Math.max(options.maxOutputTokensOverride, statedMaxOut) : options.maxOutputTokensOverride)
    : statedMaxOut ?? profile.outputCeiling?.(modelId)
  const allowance = options.outputAllowance
  const askedOut = allowance === undefined ? laneOut : Math.min(laneOut ?? allowance, allowance)
  const outputFit = askedOut === undefined
    ? undefined
    : fitOutputTokensForRequest({ asked: askedOut, messages, model: modelId, fixed: [systemText, sessionSystemText, ...latestTurnSystem, apiTools] })
  if (outputFit?.clamped === true) logForDebugging(outputFitWords(outputFit, modelId))
  const fittedOutputOverride = outputFit?.tokens
  const wireTools = mapToolsToZai(apiTools)
  const attachSession =
    profile.lane === 'openrouter' || profile.lane === 'orcarouter'
      ? withSecondSystemMessage
      : withLeadingSessionReminder
  const mapForRequest = (rows: Message[]) => [...attachSession(mapMessagesToZai(toolsInPrompt ? toolDialectSystemText(systemText, wireTools) : systemText, toBridgeMessages(rows), {
    keepReasoningHistory: profile.keepsReasoningHistory?.(wireModel, thinkingEnabled) ?? false,
    keepReasoningAfterLastUser: profile.keepsReasoningOnContinuations?.(wireModel) ?? false,
    ...(profile.reasoningAs !== undefined ? { reasoningAs: profile.reasoningAs } : {}),
    imagesSupported,
    pdfSupported: (profile.lane === 'gemini' || profile.lane === 'mistral') && modelSupportsPDF(modelId),
    pdfFormat: profile.lane === 'mistral' ? 'document_url' : 'file',
    ...(toolDeclarations.size > 0 ? { toolDeclarations } : {}),
  }), sessionSystemText), ...latestTurnSystem]
  const servedWindow = profile.servedWindowTokens?.()
  if (servedWindow !== undefined) {
    preparedMessages = fitToolResultImages(preparedMessages, rows => {
      const mapped = mapForRequest(rows)
      return estimateRequestTokens({ messages: toolsInPrompt ? renderToolDialectHistory(mapped) : mapped, tools: toolsInPrompt ? [] : wireTools }, modelId) <= servedWindow
    }).messages
  }
  const mappedMessages = mapForRequest(preparedMessages)
  const slotKey = plan.conversationKey ?? cacheDomainKey
  const makeRequestExtra = (): Record<string, unknown> => {
    const extra = {
      ...laneExtrasWithOperatorEffort(profile, effortView, {
        wireModel,
        effortValue,
        thinkingEnabled,
        maxOutputTokensOverride: fittedOutputOverride,
        conversationKey: slotKey,
        cacheDomainKey,
        crewmate: options.agentId !== undefined,
      }),
      ...(profile.lane === 'openai-compat' || profile.lane === 'openrouter' ? { prompt_cache_key: cacheDomainKey } : {}),
    }
    const withheld = profile.neverSends
    const sent = withheld === undefined ? extra : Object.fromEntries(Object.entries(extra).filter(([name]) => !withheld.includes(name)))
    return allowance === undefined ? sent : withinAllowance(sent, Math.min(fittedOutputOverride ?? allowance, allowance))
  }
  const toolChoice = settleToolChoice<CompatChatRequest['tool_choice']>({
    route: profile.lane,
    ask: options.toolChoice,
    facts: { model: wireModel, thinking: thinkingEnabled, ...(profile.engine !== undefined ? { engine: profile.engine } : {}) },
    shapes: { auto: 'auto', none: 'none', named: (named, allowedTools) => ({ named, allowedTools }) },
    ...(profile.omitsToolChoice || toolsInPrompt || apiTools.length === 0 ? { cannotCarry: `${profile.providerLabel} carries no tool choice on this road` } : {}),
    report: options.onToolChoiceSettled,
  })
  const separateToolTemplate = profile.lane === 'local' && (profile.engine === 'llamacpp' || profile.engine === 'mercury') && !toolsInPrompt && toolDeclarations.size > 0
  const extra = makeRequestExtra()
  if (separateToolTemplate) extra.chat_template_kwargs = { ...(extra.chat_template_kwargs as Record<string, unknown> | undefined), tools: wireTools }
  const request: CompatChatRequest = {
    model: wireModel,
    messages: toolsInPrompt ? renderToolDialectHistory(mappedMessages) : mappedMessages,
    ...(apiTools.length > 0 && !toolsInPrompt
      ? {
          tools: separateToolTemplate ? mapToolsToZai(callableTools) : wireTools,
          ...(profile.omitsToolChoice ? {} : { tool_choice: toolChoice }),
        }
      : {}),
    extra,
  }
  const effortFact =
    profile.effortOnWire?.(request.extra ?? {}) ??
    compatEffortWireFact(request.extra ?? {}, {
      thinkingGated: effortView.kind === 'provider' && effortView.thinkingGated,
      thinkingEnabled,
      supported: effortTruth.supportsEffort,
    })
  const effortOnWire: EffortStampV1 = effortStampOf(effortTruth.requested, effortFact)
  const withEffort = (message: AssistantMessage): AssistantMessage => ({ ...message, effort: effortOnWire })

  if (profile.requestFitRefusal) {
    const requestBytes = JSON.stringify(request).length
    const fitRefusal = profile.requestFitRefusal({
      requestBytes,
      estTokens: estimateRequestTokens(separateToolTemplate ? { ...request, tools: wireTools } : request, modelId),
      toolCount: apiTools.length,
      wireModel,
    })
    if (fitRefusal !== undefined) {
      return { refusal: apiErrorMessage(`${API_ERROR_MESSAGE_PREFIX}: ${fitRefusal}`) }
    }
  }

  recordPromptState({
    system: [{ text: systemText }],
    toolSchemas: apiTools,
    querySource: options.querySource,
    model: modelId,
    agentId: options.agentId,
    ownerKey: options.ownerKey,
    ...(effortValue ? { effortValue } : {}),
    lane: profile.lane satisfies CacheLane,
    callReference: options.callReference,
    ...discipline?.wirePrompt(request, deferral),
  })
  return { credential, plan, callableTools, wireModel, imagesSupported, deferral, leadingNotes, toolsInPrompt, mappedMessages, preparedMessages, makeRequestExtra, request, effortOnWire, withEffort }
}
