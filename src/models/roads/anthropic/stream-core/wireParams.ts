import { flagEnv } from '../../../../platform/substrate/flagRegistry.js'
import type { AnthropicMessageParams as BetaMessageStreamParams, AnthropicOutputConfig as BetaOutputConfig } from '../anthropicWire.js'
import { MESSAGE_EFFORT_BETA_HEADER, STRUCTURED_OUTPUTS_BETA_HEADER } from 'src/models/roads/betaHeaders.js'
import { thinkingPrefixDigest } from '../thinkingBinding.js'
import { applyThinkingBinding } from '../thinkingPolicy.js'
import { applyThinkingDisplay } from '../thinkingDisplay.js'
import { logForDebugging } from 'src/platform/logs/debugLog.js'
import type { ThinkingConfig } from 'src/models/effort/thinking.js'
import { getContextWindowForModel, modelSupportsAdaptiveThinking, modelSupportsMessageEffort, modelSupportsThinking, modelThinkingOffIsBetweenTools } from 'src/models/facts/capabilities.js'
import { settleToolChoice } from '../../toolRules.js'
import { ANTHROPIC_IMAGE_LIMITS } from '../../mediaLimits.js'
import { getAttributionHeader } from '../../attributionHeader.js'
import { declareLawfulPrefixChange } from '../../lawfulPrefixChange.js'
import { applyInducedPrefixEdit, inducedEditApplies, judgeAndRecordPrefix, resolveInducedPrefixEdit, type WirePrefixParts } from '../prefixLedger.js'
import { withStrictTool } from '../strictTools.js'
import { cacheDiagnosticsParam } from '../cacheDiagnostics.js'
import type { Message } from '../../../../engine/message-shapes/message.js'
import { modelSupportsStructuredOutputs, modelSupportsTemperature } from '../../betas.js'
import { getMaxThinkingTokensForModel, getModelMaxOutputTokens } from '../../../../engine/compaction-window/contextFill.js'
import { isTurnOwningQuerySource, resolveAppliedEffort } from '../../../effort/effort.js'
import { validateBoundedIntEnvVar } from '../../../../platform/environment/envValidation.js'
import { normalizeModelStringForAPI } from '../../../catalogue/engineModel.js'
import { clientContractMoveOf } from '../../../../engine/requests/clientContractLearned.js'
import type { RetryContext } from '../../../../engine/requests/withRetry.js'
import { fitOutputTokensForRequest, outputFitWords } from '../../../../engine/requests/outputFit.js'
import { addCacheBreakpoints } from '../cacheAndUsage.js'
import { fitWireImages } from '../../../../engine/message-shapes/imageRequestFit.js'
import {
  configureEffortParams,
  getAPIMetadata,
  getCacheControl,
  startCacheRequest,
  getExtraBodyParams,
  getPromptCachingEnabled,
} from '../requestParams.js'
import type { Options } from '../streamCore.js'
import type { CallState, PlannedRequest } from './callState.js'
import { messageEffortRow, messageEffortSteps, withMessageEffort } from '../messageEffort.js'
type WireInputs = {
  messages: Message[]
  thinkingConfig: ThinkingConfig
  options: Options
  betas: string[]
  rosterOwnerKey: string
  planned: PlannedRequest
  effort: ReturnType<typeof resolveAppliedEffort>
}

export function wireParamsFor(call: CallState, wire: WireInputs): (context: RetryContext, plain?: boolean, summaries?: boolean) => BetaMessageStreamParams {
  let attributionLine = wire.planned.attributionLine
  let system = wire.planned.system

  return (context: RetryContext, plain = false, summaries = true): BetaMessageStreamParams => {
    const nextAttribution = getAttributionHeader(wire.planned.fingerprint)
    if (nextAttribution !== attributionLine) {
      attributionLine = nextAttribution
      system = wire.planned.systemForAttribution(nextAttribution)
    }

    const requestBetas = [...wire.betas]
    const extraBodyParams = getExtraBodyParams()
    const rawExtraOutputConfig = extraBodyParams.output_config
    const outputConfig: BetaOutputConfig =
      rawExtraOutputConfig && typeof rawExtraOutputConfig === 'object' && !Array.isArray(rawExtraOutputConfig)
        ? { ...rawExtraOutputConfig }
        : {}

    configureEffortParams(wire.effort, outputConfig, extraBodyParams, wire.options.model)

    if (wire.options.outputFormat && !Object.hasOwn(outputConfig, 'format')) {
      outputConfig.format = wire.options.outputFormat
      if (modelSupportsStructuredOutputs(wire.options.model) && !requestBetas.includes(STRUCTURED_OUTPUTS_BETA_HEADER)) {
        requestBetas.push(STRUCTURED_OUTPUTS_BETA_HEADER)
      }
    }

    const thinkingAsked = wire.thinkingConfig.type !== 'disabled'
    const thinkingEnabled = thinkingAsked && modelSupportsThinking(wire.options.model)
    const isAdaptiveThinking = modelSupportsAdaptiveThinking(wire.options.model)
    const suppliedThinkingBudget: number | undefined = wire.thinkingConfig.type === 'enabled' ? wire.thinkingConfig.budgetTokens : undefined
    const plannedThinkingBudget =
      thinkingEnabled && !isAdaptiveThinking ? (suppliedThinkingBudget ?? getMaxThinkingTokensForModel(wire.options.model)) : 0

    const askedMaxTokens =
      context.maxTokensOverride ||
      wire.options.maxOutputTokensOverride ||
      getMaxOutputTokensForModel(wire.options.model)
    const outputFit = fitOutputTokensForRequest({
      asked: askedMaxTokens,
      messages: wire.messages,
      model: wire.options.model,
      fixed: { system, tools: wire.planned.allTools },
      betas: wire.betas,
      least: plannedThinkingBudget + 1,
    })
    if (outputFit.clamped) {
      logForDebugging(outputFitWords(outputFit, wire.options.model))
    }
    const maxTokens = Math.min(outputFit.tokens, wire.options.outputAllowance ?? Infinity)

    const rawThinking: BetaMessageStreamParams['thinking'] = thinkingEnabled
      ? isAdaptiveThinking
        ? { type: 'adaptive' }
        : { budget_tokens: Math.min(plannedThinkingBudget, maxTokens - 1), type: 'enabled' }
      : undefined
    const boundThinking = applyThinkingBinding(
      applyThinkingDisplay(wire.options.model, rawThinking, requestBetas, summaries),
      requestBetas,
    )
    const betweenTools =
      wire.thinkingConfig.type === 'disabled' &&
      modelThinkingOffIsBetweenTools(wire.options.model, outputConfig)
    const thinking: BetaMessageStreamParams['thinking'] = betweenTools
      ? { type: 'between_tools' }
      : boundThinking

    const effortSteps =
      !betweenTools && modelSupportsMessageEffort(wire.options.model)
        ? messageEffortSteps(wire.options.model, wire.planned.messagesForAPI, outputConfig.effort)
        : []
    if (effortSteps.length > 0 && !requestBetas.includes(MESSAGE_EFFORT_BETA_HEADER)) {
      requestBetas.push(MESSAGE_EFFORT_BETA_HEADER)
    }

    const temperature = thinkingAsked
      ? undefined
      : modelSupportsTemperature(wire.options.model)
        ? (wire.options.temperatureOverride ?? 1)
        : undefined

    const enablePromptCaching = wire.options.enablePromptCaching ?? getPromptCachingEnabled(context.model)

    const askedToolChoice = wire.options.toolChoice
    const settledToolChoice = settleToolChoice<BetaMessageStreamParams['tool_choice']>({
      route: 'anthropic',
      ask: askedToolChoice,
      facts: { model: wire.options.model, thinking: thinkingAsked },
      shapes: {
        auto: askedToolChoice?.type === 'auto' ? askedToolChoice : undefined,
        none: { type: 'none' },
        named: name => (askedToolChoice?.type === 'tool' ? askedToolChoice : { type: 'tool', name }),
      },
      report: verdict => {
        if (!verdict.forced) logForDebugging(`forced tool_choice not sent for ${wire.options.model} (${verdict.why})`)
        wire.options.onToolChoiceSettled?.(verdict)
      },
    })

    call.cacheRequest = enablePromptCaching ? startCacheRequest(wire.rosterOwnerKey, wire.planned.turnOwning ? wire.planned.prefixKey : undefined, context.model) : undefined
    const cacheControl = getCacheControl(call.cacheRequest?.ttl)
    let wirePrefix: WirePrefixParts = {
      system: cacheControl.ttl ? system.map(block => block.cache_control ? { ...block, cache_control: cacheControl } : block) : system,
      tools: withStrictTool(wire.planned.allTools as Array<{ name?: string }>, requestBetas, wire.options.model, wire.options.strictTool, plain) as typeof wire.planned.allTools,
      messages: addCacheBreakpoints(wire.planned.messagesForAPI, enablePromptCaching, wire.options.skipCacheWrite, cacheControl),
    }
    const emitBetas = requestBetas.length > 0
    const inducedEdit = resolveInducedPrefixEdit()
    if (inducedEdit !== null && inducedEditApplies(wire.messages)) {
      wirePrefix = applyInducedPrefixEdit(wirePrefix, inducedEdit)
    }

    const wireMessages = withMessageEffort<unknown>(
      wirePrefix.messages,
      effortSteps,
      messageEffortRow,
    ) as BetaMessageStreamParams['messages']
    const baseWireMessageIds: Array<string | null> = wire.planned.messagesForAPI.map(msg =>
      msg.type === 'assistant' ? msg.message.id : null,
    )
    const wireMessageIds = withMessageEffort<string | null>(baseWireMessageIds, effortSteps, () => null)
    const diagnostics = cacheDiagnosticsParam(wireMessageIds, wire.options.querySource)

    const params: BetaMessageStreamParams = {
      model: normalizeModelStringForAPI(wire.options.model),
      messages: wireMessages,
      system: wirePrefix.system as BetaMessageStreamParams['system'],
      tools: wirePrefix.tools as BetaMessageStreamParams['tools'],
      tool_choice: settledToolChoice,
      ...(emitBetas ? { betas: requestBetas } : {}),
      metadata: getAPIMetadata(),
      max_tokens: maxTokens,
      thinking,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(diagnostics !== null ? { diagnostics } : {}),
      ...extraBodyParams,
      ...(Object.keys(outputConfig).length > 0 ? { output_config: outputConfig } : {}),
    }

    const contextWindow = getContextWindowForModel(wire.options.model)
    const imageLimits =
      contextWindow <= 200_000
        ? { ...ANTHROPIC_IMAGE_LIMITS, maxImagesPerRequest: 100 }
        : ANTHROPIC_IMAGE_LIMITS
    const fitted = fitWireImages(params, imageLimits).request

    call.sentThinkingPrefix = thinkingPrefixDigest(fitted.system, fitted.tools)
    const verdictIds = fitted.messages === wireMessages ? wireMessageIds : fitted.messages.map(() => null)
    const verdict = judgeAndRecordPrefix(
      wire.rosterOwnerKey,
      wire.planned.prefixKey,
      { system: fitted.system, tools: fitted.tools ?? [], messages: fitted.messages },
      verdictIds,
      {
        replaceRecord: isTurnOwningQuerySource(wire.options.querySource),
        sources: fitted.messages === wireMessages && wireMessages.length === wire.planned.messagesForAPI.length
          ? wire.planned.messagesForAPI
          : undefined,
      },
    )
    call.ledgerFirstDifference = verdict.mismatch
    const contractMove = clientContractMoveOf(verdict.mismatch)
    if (contractMove !== null) {
      declareLawfulPrefixChange(wire.rosterOwnerKey, contractMove)
    }

    return fitted
  }
}

export function getMaxOutputTokensForModel(model: string): number {
  const { default: defaultValue, upperLimit } = getModelMaxOutputTokens(model)
  const { effective } = validateBoundedIntEnvVar(
    'MERCURY_MAX_OUTPUT_TOKENS',
    flagEnv('MERCURY_MAX_OUTPUT_TOKENS'),
    defaultValue,
    upperLimit,
  )
  return effective
}
