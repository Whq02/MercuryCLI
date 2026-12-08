import type { Message } from '../../engine/message-shapes/message.js'
import type { OwnerSpend } from '../../engine/run-owner/ownerContext.js'
import type { ThinkingConfig } from '../effort/thinking.js'
import type { Options } from '../roads/anthropic/streamCore.js'
import type { CallModelStream } from '../roads/callModelContract.js'

export const RELAY_CALL_PATH = '/v1/call'
export const RELAY_BODY_LIMIT_BYTES = 256 * 1024 * 1024

type IsFunction<T> = NonNullable<T> extends (...args: never[]) => unknown ? true : false

export type RelayCarriedCallback = 'onWait' | 'onStreamActivity' | 'onStreamingFallback' | 'onToolChoiceSettled'

export type RelayCarriedOptions = {
  [Key in keyof Options as IsFunction<Options[Key]> extends true ? never : Key extends 'agents' | 'mcpTools' | 'fallbackModel' ? never : Key]: Options[Key]
}

export type NoFunctions<T> = { [Key in keyof T]: IsFunction<T[Key]> extends true ? never : T[Key] }

export type RelayCallOptions = RelayCarriedOptions & {
  mcpToolNames: string[]
  listens: RelayCarriedCallback[]
}

export type RelayToolRow = {
  name: string
  prompt: string
  wireDescription?: string
  schema: { zod: Record<string, unknown> } | { explicit: Record<string, unknown> }
  facts: Record<string, unknown>
}

export type RelayCall = {
  build: string | null
  messages: Message[]
  systemPrompt: string[]
  thinkingConfig: ThinkingConfig
  tools: RelayToolRow[]
  options: RelayCallOptions
}

export type RelayYield = CallModelStream extends AsyncGenerator<infer Row, void> ? Row : never

type RelayCallbackFrame = {
  [Name in RelayCarriedCallback]: { callback: Name; args: Parameters<NonNullable<Options[Name]>> }
}[RelayCarriedCallback]

export type RelayFrame =
  | { yield: RelayYield }
  | { revised: number; row: RelayYield }
  | RelayCallbackFrame
  | { end: true; spend: OwnerSpend[] }
  | { failed: string }

export const relayHolds = (row: RelayYield): boolean => row.type !== 'stream_event'

export type RelayRefusal = { refused: string }
