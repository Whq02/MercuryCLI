import type { Tools } from '../../../../tools/kit/tool.js'
import type {
  AssistantMessage,
  Message,
} from '../../../../engine/message-shapes/message.js'
import type { Options } from '../../anthropic/streamCore.js'
import { type EffortWireFact } from '../../../effort/effortStamp.js'
import { isTurnOwningQuerySource } from '../../../effort/effort.js'
import { thinkingOffWireEffort } from '../compatWire.js'
import { nearestSupportedWireEffort } from '../../../facts/pins/gptPins.js'
import { normalizeModelStringForAPI } from '../../../catalogue/engineModel.js'
import type { renderGenericInstructionsByLifetime } from '../../../../engine/system-prompt/behaviourContract.js'
import type { SystemPrompt } from '../../../../engine/system-prompt/systemPromptType.js'
import type { ThinkingConfig } from '../../../effort/thinking.js'
import { type ToolDeclarationRowBuilder } from '../../zai/zaiCodec.js'
import { effortVocabularyFor, modelReceivesImageBlocks } from '../../../facts/capabilities.js'
import { imageRefusalOf } from '../../../../integrations/desktop/desktopSession.js'
import { compatModelImageReading } from '../compatProbe.js'
import {
  type CompatChatRequest,
  type CompatDeferralFacts,
  type CompatFault,
  type CompatLivenessReading,
  type CompatStreamEvent,
  type CompatStreamOptions,
  type CompatUsage,
} from '../compatChatClient.js'

export type CompatLaneId =
  | 'moonshot'
  | 'deepseek'
  | 'xai'
  | 'meta'
  | 'openai-compat'
  | 'openrouter'
  | 'gemini'
  | 'huggingface'
  | 'local'
  | 'mistral'
  | 'nous'
  | 'zen'
  | 'minimax'
  | 'together'
  | 'cohere'
  | 'groq'
  | 'melious'
  | 'orcarouter'
  | 'cerebras'
  | 'fireworks'
  | 'qwen'
  | 'devin'
  | 'bedrock'

export function imagesSupportedForCompatModel(model: string): boolean {
  const reading = compatModelImageReading(model)
  return reading !== undefined ? reading.supported : modelReceivesImageBlocks(model) && imageRefusalOf(model) === null
}

export function compatDispatchModelId(model: string): string {
  return normalizeModelStringForAPI(model.trim())
}

export interface CompatCredential {
  apiKey?: string
  requestUrl?: string
  accountIdentity?: string
  note?: string
}

export function credentialNotes(credential: CompatCredential, messages: readonly Message[], querySource: string | undefined): string[] {
  const note = credential.note
  if (note === undefined || !isTurnOwningQuerySource(querySource)) return []
  const said = messages.some(message => message.type === 'assistant' && message.message.content.some(block => block.type === 'text' && block.text.includes(note)))
  return said ? [] : [note]
}

export type CompatWirePrompt = {
  system: Array<{ text: string }>
  toolSchemas: Array<{ name: string; description?: string; input_schema?: unknown }>
  effortValue: string | null
}

export interface CompatPrefixDiscipline {
  volatileSystem: 'latest-turn'
  toolSchemaKeys: 'sorted'
  wirePrompt(request: CompatChatRequest, deferral: CompatDeferralFacts | undefined): CompatWirePrompt
}

export type CompatPromptSections = ReturnType<typeof renderGenericInstructionsByLifetime>

export interface CompatLaneProfile {
  lane: CompatLaneId
  dialect?: string
  prefixDiscipline?(wire: { model: string; url: string }): CompatPrefixDiscipline | undefined
  prefillTokensPerSecond?(): Promise<number | undefined>
  liveness?(pinnedSlot: number | undefined): Promise<CompatLivenessReading>
  streamTransport?(options: CompatStreamOptions, messages: readonly Message[], sections: CompatPromptSections): {
    events: AsyncGenerator<CompatStreamEvent>
    settle?(messages: readonly AssistantMessage[]): void
  } | undefined
  effortOnWire?(extra: Record<string, unknown>): EffortWireFact
  usageForSettlement?(usage: CompatUsage): CompatUsage
  policyFaultNote?(fault: CompatFault, extra: Record<string, unknown> | undefined): string | undefined
  classifyFault?(fault: CompatFault): NonNullable<AssistantMessage['error']> | undefined
  recordsSignInRefusal?(fault: CompatFault): boolean
  takesOverOnOutage?(outage: NonNullable<CompatFault['outage']>): Promise<boolean>
  leadingNotes?: readonly string[]
  providerLabel: string
  resolveCredential(): CompatCredential | undefined | Promise<CompatCredential | undefined>
  credentialHint: string
  authRemedy?: string
  reconnectDoor?: string
  billingRemedy?: string
  recoverCredential?(): Promise<CompatCredential | undefined | null>
  requestUrl(): string
  wrapFetch?(fetchImpl: typeof fetch): typeof fetch
  wireModelId(modelId: string): string
  requestFitRefusal?(estimate: { requestBytes: number; estTokens: number; toolCount: number; wireModel: string }): string | undefined
  servedWindowTokens?(): number | undefined
  requestByteCeiling?: number
  onResponseHeaders?(headers: Headers, status?: number): void
  onCredentialRefused?(fault: Pick<CompatFault, 'status' | 'code' | 'message'>): void
  extraHeaders?(conversationKey: string | undefined, sessionKey: string): Record<string, string> | undefined
  omitsToolChoice?: boolean
  engine?: string
  toolCapabilityRefusal?(wireModel: string): string | undefined
  toolsInPrompt?(wireModel: string): boolean
  outputCeiling?(modelId: string): number | undefined
  buildExtras(args: {
    wireModel: string
    effortValue: string | undefined
    thinkingEnabled: boolean
    maxOutputTokensOverride: number | undefined
    conversationKey?: string
    cacheDomainKey?: string
    crewmate?: boolean
  }): Record<string, unknown>
  keepsReasoningHistory?(wireModel: string, thinkingEnabled?: boolean): boolean
  keepsReasoningOnContinuations?(wireModel: string): boolean
  replaysReasoningDetails?: true
  reasoningAs?: 'thinking-chunks'
  keepsReasoningThroughEdits?(wireModel: string): boolean
  neverSends?: readonly string[]
  noteServedModel?(requested: string, served: string, credential: CompatCredential): void
  toolDeclarationRow?: ToolDeclarationRowBuilder
}

export interface CompatCallModelParams {
  messages: Message[]
  systemPrompt: SystemPrompt
  thinkingConfig: ThinkingConfig
  tools: Tools
  signal: AbortSignal
  options: Options
}

export function laneExtrasWithOperatorEffort(
  profile: Pick<CompatLaneProfile, 'lane' | 'buildExtras'>,
  effortView: ReturnType<typeof effortVocabularyFor>,
  args: Parameters<CompatLaneProfile['buildExtras']>[0],
): Record<string, unknown> {
  const operatorEffort =
    effortView.kind === 'provider' && effortView.source === 'operator' && effortView.vocabulary.length > 0
      ? !args.thinkingEnabled && effortView.thinkingGated
        ? thinkingOffWireEffort(effortView.vocabulary)
        : args.effortValue !== undefined
          ? effortView.vocabulary.includes(args.effortValue)
            ? args.effortValue
            : nearestSupportedWireEffort(args.effortValue, effortView.vocabulary)
          : undefined
      : undefined
  const builtExtras = profile.buildExtras(args)
  return profile.lane !== 'openai-compat' && operatorEffort !== undefined && builtExtras.reasoning_effort === undefined && builtExtras.reasoning === undefined
    ? { ...builtExtras, reasoning_effort: operatorEffort }
    : builtExtras
}
