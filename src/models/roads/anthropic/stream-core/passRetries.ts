import { APIConnectionTimeoutError, APIError } from '../../../../engine/request-parts/sdkErrors.js'
import type { AnthropicMessageParams as BetaMessageStreamParams } from '../anthropicWire.js'
import { randomUUID } from 'crypto'
import { logForDebugging } from 'src/platform/logs/debugLog.js'
import { isFirstPartyAnthropicBaseUrl } from 'src/models/facts/providers.js'
import { noteRunPhase } from 'src/platform/logs/runPhases.js'
import type { ThinkingConfig } from 'src/models/effort/thinking.js'
import { noteRequestOnWire } from '../prefixLedger.js'
import type {
  Message,
  SystemAPIErrorMessage,
} from '../../../../engine/message-shapes/message.js'
import { isTurnOwningQuerySource } from '../../../effort/effort.js'
import { isRecord } from '../../../../platform/primitives/isRecord.js'
import { getPublicModelDisplayName } from '../../../catalogue/engineModel.js'
import { anthropicLimitVerdict } from '../anthropicLimits.js'
import { refreshProviderUsage } from '../../providerUsage.js'
import { CLIENT_REQUEST_ID_HEADER, getAnthropicClient } from '../anthropicClientFactory.js'
import { isAnthropicSignInRoad } from '../signInRoad.js'
import { recordPromptState } from '../../../../engine/requests/promptCacheBreakDetection.js'
import { withRetry } from '../../../../engine/requests/withRetry.js'
import type { HeldBusyRetryWait } from '../../busyRetry.js'
import {
  coldPrefixOf,
  estimateRequestTokens,
  firstByteBudgetMs,
  firstByteTimeoutLine,
  retryReasonWords,
  streamActivityFetchOptions,
  streamIdleTimeoutMsForRoute,
  type RequestWaitV1,
} from '../../streamIdleBudget.js'
import type { Options } from '../streamCore.js'
import { isFirstByteTimeout } from './nonStreaming.js'
import type { CallState, StreamPass } from './callState.js'
import type { wireParamsFor } from './wireParams.js'
import { noteMessageEffortRefusal } from '../messageEffort.js'
import { carriesStrictTool, noteStrictAccepted, noteStrictResend, strictResendOwed } from '../strictTools.js'
import { fateOfRefusal } from '../../requestGate.js'
import { noteThinkingSummariesRefused, thinkingSummaryRefusedBy } from '../thinkingDisplay.js'
import { errorMessage } from '../../../../platform/errors/errors.js'
import type { AnthropicStream } from '../anthropicStream.js'

type PassRetryInputs = {
  messages: Message[]
  thinkingConfig: ThinkingConfig
  signal: AbortSignal
  options: Options
  paramsFromContext: ReturnType<typeof wireParamsFor>
  captureModelRequest: (params: BetaMessageStreamParams) => void
  rosterOwnerKey: string
  heldWaitDoor: ((wait: HeldBusyRetryWait) => void) | undefined
}

export function streamPassRetries(
  call: CallState,
  pass: StreamPass,
  {
    messages,
    thinkingConfig,
    signal,
    options,
    paramsFromContext,
    captureModelRequest,
    rosterOwnerKey,
    heldWaitDoor,
  }: PassRetryInputs,
): AsyncGenerator<SystemAPIErrorMessage, AnthropicStream> {
  return withRetry(
    () =>
      getAnthropicClient({
        maxRetries: 0,
        fetchOverride: options.fetchOverride,
        source: options.querySource,
      }),
    async (client, attempt, retryContext) => {
      if (attempt > 1 || anthropicLimitVerdict().status === 'rejected') {
        await refreshProviderUsage('anthropic', { force: true, reason: 'operator' })
      }
      const firstParty = isFirstPartyAnthropicBaseUrl()
      const mayResend = async (refused: unknown): Promise<boolean> => {
        const gate = options.requestGate
        if (gate === undefined) return true
        gate.ended(fateOfRefusal(refused instanceof APIError ? refused.status : undefined, false))
        return gate.another()
      }
      const send = async (plain: boolean, summaries: boolean): Promise<AnthropicStream> => {
        call.start = Date.now()
        const params = paramsFromContext(retryContext, plain, summaries)
        const flagged = carriesStrictTool(params.tools)
        captureModelRequest(params)
        recordPromptState({
          system: Array.isArray(params.system)
            ? params.system
            : typeof params.system === 'string'
              ? [{ text: params.system }]
              : [],
          toolSchemas: params.tools ?? [],
          querySource: options.querySource,
          model: options.model,
          agentId: options.agentId,
          ownerKey: options.ownerKey,
          betas: params.betas ?? [],
          effortValue: params.output_config?.effort ?? undefined,
          lane: 'anthropic',
          callReference: options.callReference,
        })
        call.maxOutputTokens = params.max_tokens

        const promptTokens = estimateRequestTokens(
          {
            system: params.system,
            tools: params.tools,
            messages: params.messages,
          },
          options.model,
        )
        const cold = coldPrefixOf(messages, options.model)
        const budgetMs = firstByteBudgetMs({
          cold,
          promptTokens,
          idleMs: streamIdleTimeoutMsForRoute('anthropic'),
        })
        const sinceMs = Date.now()
        const wait: Extract<RequestWaitV1, { kind: 'first-byte' }> = {
          kind: 'first-byte',
          cold,
          promptTokens,
          model: getPublicModelDisplayName(retryContext.model) ?? retryContext.model,
          budgetMs,
          sinceMs,
          attempt,
        }
        pass.transportSawByte = false
        pass.firstByte.wait = wait
        options.onWait?.(wait)

        if (!options.agentId) {
          noteRunPhase('dispatch')
        }

        const clientRequestId = firstParty ? randomUUID() : undefined
        call.clientRequestId = clientRequestId

        try {
          const {
            data: streamData,
            response,
            request_id,
          } = await client.beta.messages
            .create(
              {
                ...params,
                stream: true,
              },
              {
                signal,
                timeout: budgetMs,
                fetchOptions: streamActivityFetchOptions(() => {
                  pass.transportSawByte = true
                  pass.noteTransportActivity?.()
                }),
                ...(clientRequestId !== undefined
                  ? { headers: { [CLIENT_REQUEST_ID_HEADER]: clientRequestId } }
                  : {}),
              },
            )
            .withResponse()
          options.onWait?.(null)
          call.streamResponse = response
          call.streamRequestId = request_id
          if (isTurnOwningQuerySource(options.querySource)) {
            noteRequestOnWire(rosterOwnerKey)
          }
          noteStrictAccepted(options.strictTool, flagged, firstParty)
          return streamData
        } catch (error) {
          if (isFirstByteTimeout(error) && !signal.aborted) {
            const requestDeadline =
              isRecord(error) && error.requestDeadline === true
            const elapsedMs = requestDeadline
              ? budgetMs
              : Math.min(budgetMs, Math.max(0, Date.now() - wait.sinceMs))
            const line = firstByteTimeoutLine(wait, elapsedMs)
            logForDebugging(`first-byte budget fired: ${line}`, { level: 'warn' })
            throw new APIConnectionTimeoutError({
              message: line,
              ...(requestDeadline ? { requestDeadline: true } : {}),
            })
          }
          if (!signal.aborted && thinkingSummaryRefusedBy(params.thinking, error) && await mayResend(error)) {
            logForDebugging(
              `thinking summaries: the request that asked for them was refused (${errorMessage(error)}); it goes out once more without the display field`,
              { level: 'warn' },
            )
            const stream = await send(plain, false)
            noteThinkingSummariesRefused()
            return stream
          }
          const asked = options.strictTool
          if (!signal.aborted && strictResendOwed(asked, flagged, error, firstParty) && await mayResend(error)) {
            logForDebugging(
              `strict tool arguments: the request that carried the flag was refused (${errorMessage(error)}); it goes out once more without the flag and its header`,
              { level: 'warn' },
            )
            let stream: AnthropicStream
            try {
              stream = await send(true, summaries)
            } catch (second) {
              noteStrictResend(asked, options.model, error, { accepted: false, error: second })
              throw second
            }
            noteStrictResend(asked, options.model, error, { accepted: true })
            return stream
          }
          noteMessageEffortRefusal(options.model, params.messages, error)
          throw error
        }
      }
      return await send(false, true)
    },
    {
      model: options.model,
      fallbackModel: options.fallbackModel,
      thinkingConfig,
      signal,
      querySource: options.querySource,
      ...(heldWaitDoor !== undefined ? { onHeldWait: heldWaitDoor } : {}),
      ...(options.requestGate !== undefined ? { gate: options.requestGate } : {}),
      clock: call.waitClock,
      healClientContract: isAnthropicSignInRoad(),
    },
  )
}

export function retryWaitOf(notice: SystemAPIErrorMessage): RequestWaitV1 {
  return {
    kind: 'retry',
    attempt: notice.retryAttempt,
    of: notice.maxRetries,
    reason: retryReasonWords(notice.errorDetail?.status ?? (notice.error as { status?: number | null } | undefined)?.status, notice.error?.message),
    delayMs: notice.retryInMs,
    sinceMs: Date.now(),
  }
}
