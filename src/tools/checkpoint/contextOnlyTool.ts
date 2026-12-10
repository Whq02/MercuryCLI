import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { jsonStringify } from '../../platform/logs/slowOperations.js'

type Confirmed = { message: string }

export function contextOnlyTraits() {
  return {
    shouldDefer: true,
    maxResultSizeChars: 10_000,
    isConcurrencySafe: (): boolean => false,
    mapToolResultToToolResultBlockParam: (output: Confirmed, toolUseID: string): ToolResultBlockParam => ({
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: jsonStringify(output),
    }),
  } as const
}

export function refusal(reason: string): Error {
  return new Error(`refused: ${reason}`)
}
