import type { CallModelParams, CallModelStream } from '../callModelContract.js'
import { createAssistantAPIErrorMessage } from '../../../engine/messages/messages.js'
import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { canonicalWireModelId } from '../routeLaw.js'
import { compatChatCallModel, compatLaneLiveProofState, type CompatLaneProfile } from '../openaicompat/compatChatCallModel.js'
import { streamCompatChat, type CompatFault, type CompatStreamEvent, type CompatStreamOptions } from '../openaicompat/compatChatClient.js'
import { thinkingOffWireEffort, type LaneExtrasArgs } from '../openaicompat/compatWire.js'
import { nearestSupportedWireEffort } from '../../facts/pins/gptPins.js'
import { sendWithCacheField } from '../cacheFieldRetry.js'
import { configuredProviderKeyCommand, providerKeyCommandFailure, recoverProviderKeyCommand } from '../providerKeyCommand.js'
import { bedrockChatCompletionsUrl, bedrockRegion, resolveBedrockApiKey, withoutKey } from './bedrockAccounts.js'
import { withdrawnChoiceWords, withdrawnRequestFamily } from '../providerUsage.js'
import { defaultProviderWord } from '../../facts/defaultProviderRung.js'
import { BEDROCK_DISPLAY_PINS, bedrockDisplayPin, bedrockQualifiedId, isBedrockModelId } from '../../facts/pins/bedrockPins.js'

type BedrockPin = (typeof BEDROCK_DISPLAY_PINS)[number]
type BedrockRefusal = 'key' | 'access' | 'region' | 'base-id' | 'quota'

const USAGE_OPTION = 'stream_options'

export function buildBedrockExtras(pin: BedrockPin, args: LaneExtrasArgs): Record<string, unknown> {
  const effort = !args.thinkingEnabled ? thinkingOffWireEffort(pin.efforts)
    : args.effortValue !== undefined ? nearestSupportedWireEffort(args.effortValue, pin.efforts) : undefined
  return {
    [USAGE_OPTION]: { include_usage: true },
    reasoning_effort: effort ?? pin.defaultEffort,
    max_completion_tokens: Math.min(pin.outputMax, Math.max(pin.outputFloor, args.maxOutputTokensOverride ?? pin.outputDefault)),
  }
}

function bedrockRefusalOf(fault: CompatFault, headers: Headers): BedrockRefusal | undefined {
  const said = [headers.get('x-amzn-errortype'), fault.code, fault.errorType, fault.wireMessage ?? fault.message].join(' ')
  if (/AccessDeniedException/i.test(said)) return 'access'
  if (fault.status === 429 || /ThrottlingException/i.test(said)) return 'quota'
  if (/model identifier is invalid/i.test(said)) return 'region'
  if (/Invocation of model ID/i.test(said)) return 'base-id'
  return fault.status === 401 || fault.status === 403 ? 'key' : undefined
}

function freshCommandKey(refused: string | undefined): string | undefined {
  return configuredProviderKeyCommand('bedrock') ? recoverProviderKeyCommand('bedrock', refused) : undefined
}

async function* bedrockEvents(options: CompatStreamOptions, seen: { refusal?: BedrockRefusal; source?: 'env' | 'stored' }): AsyncGenerator<CompatStreamEvent> {
  let apiKey = options.apiKey
  for (let renewed = false; ; renewed = true) {
    let headers = new Headers()
    let fresh: string | undefined
    for await (const event of streamCompatChat({ ...options, apiKey, onResponseHeaders: (value, status) => { headers = value; options.onResponseHeaders?.(value, status) } })) {
      if (event.type !== 'stream-fault') {
        yield event
        continue
      }
      const redact = (text: string): string => apiKey ? withoutKey(text, apiKey) : text
      const fault = { ...event.fault, message: redact(event.fault.message), ...(event.fault.wireMessage === undefined ? {} : { wireMessage: redact(event.fault.wireMessage) }) }
      seen.refusal = bedrockRefusalOf(fault, headers)
      fresh = !renewed && seen.refusal === 'key' && seen.source !== 'env' ? freshCommandKey(apiKey) : undefined
      if (fresh !== undefined) break
      yield { ...event, fault }
    }
    if (fresh === undefined) return
    apiKey = fresh
  }
}

function withoutUsageOption(body: string): string {
  const request = JSON.parse(body) as Record<string, unknown>
  delete request[USAGE_OPTION]
  return JSON.stringify(request)
}

function bedrockFetch(fetchImpl: typeof fetch): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => sendWithCacheField(
    { body: { [USAGE_OPTION]: true }, url: String(input), field: USAGE_OPTION },
    asked => fetchImpl(input, asked[USAGE_OPTION] === undefined && typeof init?.body === 'string' ? { ...init, body: withoutUsageOption(init.body) } : init),
  )) as typeof fetch
}

function bedrockRowIds(): string {
  return BEDROCK_DISPLAY_PINS.map(pin => bedrockQualifiedId(pin.id)).join(' and ')
}

function missingKeyWords(): string {
  const failure = providerKeyCommandFailure('bedrock')
  return `Amazon Bedrock has no API key${failure ? ` because the configured ${failure.message}` : ''}: enter one in Logins/Keys (/logins bedrock) or set AWS_BEARER_TOKEN_BEDROCK.`
}

function bedrockRequestKey(model: string): { key: string; source: 'env' | 'stored' } | { refusal: string } {
  const key = resolveBedrockApiKey()
  if (!key) return { refusal: missingKeyWords() }
  const family = key.source === 'env' ? withdrawnRequestFamily(model) : undefined
  return family === undefined ? key : { refusal: `${withdrawnChoiceWords(model, model)}: /model or /defaultprovider ${defaultProviderWord(family)} picks it again (--model on a headless run).` }
}

function freshKeyWords(source: 'env' | 'stored' | undefined): string {
  if (source === 'env') return 'Put a current key in AWS_BEARER_TOKEN_BEDROCK, which wins over a key stored with /logins bedrock'
  if (configuredProviderKeyCommand('bedrock')) return 'Make credentials.keyCommands.bedrock print a current key, which wins over a key stored with /logins bedrock'
  return 'Store a current key with /logins bedrock or set AWS_BEARER_TOKEN_BEDROCK'
}

function bedrockLaneProfile(pin: BedrockPin, region: string, model: string): CompatLaneProfile {
  const seen: { refusal?: BedrockRefusal; source?: 'env' | 'stored'; hint?: string } = {}
  return {
    lane: 'bedrock', providerLabel: 'Amazon Bedrock',
    resolveCredential: () => {
      const key = bedrockRequestKey(model)
      seen.source = 'refusal' in key ? undefined : key.source
      seen.hint = 'refusal' in key ? key.refusal : undefined
      return 'refusal' in key ? undefined : { apiKey: key.key }
    },
    get credentialHint(): string {
      return seen.hint ?? missingKeyWords()
    },
    get authRemedy(): string {
      return seen.refusal === 'access'
        ? 'the key is recognised but its IAM identity may not call this model: add bedrock:InvokeModel and bedrock:InvokeModelWithResponseStream on the two Amazon Ergo inference profiles and the foundation model amazon.ergo-1.0 to that identity in the AWS console, then retry.'
        : `the key is not accepted in Region ${region}: it is mistyped, expired (a short-term key lasts at most 12 hours) or was issued in another Region. ${freshKeyWords(seen.source)}, or set MERCURY_BEDROCK_REGION to the Region that issued it.`
    },
    requestUrl: () => bedrockChatCompletionsUrl(region),
    wrapFetch: bedrockFetch,
    wireModelId: () => pin.id,
    omitsToolChoice: true,
    outputCeiling: () => pin.outputDefault,
    buildExtras: args => buildBedrockExtras(pin, args),
    streamTransport: options => ({ events: bedrockEvents(options, seen) }),
    policyFaultNote: (fault, extra) => {
      const after = /[.!?]$/.test(fault.message.trim()) ? ' ' : '. '
      if (seen.refusal === 'region') return `${after}The request went to Region ${region}, which does not serve ${pin.id} to this account: set MERCURY_BEDROCK_REGION to a Region where the key has access to it (us.amazon.ergo-1.0 runs only from US Regions), or request access to the model in the Amazon Bedrock console.`
      if (seen.refusal === 'base-id') return `${after}Amazon serves this model only as ${bedrockRowIds()}: /model picks one.`
      if (seen.refusal === 'quota') return ` Amazon counts each request’s whole output limit (${Number(extra?.max_completion_tokens).toLocaleString('en-US')} tokens here) against the account’s quota: to reserve less, set models["${bedrockQualifiedId(pin.id)}"].maxOutputTokens in settings below ${pin.outputDefault.toLocaleString('en-US')} (${pin.outputFloor.toLocaleString('en-US')} at least); when this keeps happening, request a quota increase for the model from AWS.`
      return undefined
    },
  }
}

export function bedrockLiveProofState(): { at: number; model: string } | null {
  return compatLaneLiveProofState('bedrock')
}

export async function* bedrockCallModel(params: CallModelParams): CallModelStream {
  if (params.signal.aborted) return
  const refuse = (words: string, error: 'invalid_request' | 'unknown' = 'invalid_request') => createAssistantAPIErrorMessage({ content: `${API_ERROR_MESSAGE_PREFIX}: ${words}`, error })
  const verdict = canonicalWireModelId(params.options.model)
  if (!verdict.ok) {
    yield refuse(verdict.reason)
    return
  }
  const pin = isBedrockModelId(params.options.model) ? bedrockDisplayPin(verdict.wireId) : undefined
  if (pin === undefined) {
    yield refuse(`Amazon Bedrock model '${verdict.wireId}' is not on Mercury's list, which holds ${bedrockRowIds()}: /model picks one.`)
    return
  }
  const where = bedrockRegion()
  if ('refusal' in where) {
    yield refuse(where.refusal)
    return
  }
  const taken = bedrockRequestKey(params.options.model)
  if ('refusal' in taken) {
    yield refuse(taken.refusal, 'unknown')
    return
  }
  yield* compatChatCallModel(bedrockLaneProfile(pin, where.region, params.options.model), params)
}
