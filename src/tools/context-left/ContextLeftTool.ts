import { z } from 'zod/v4'

import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import type { ContextFillView } from '../../engine/context-window/contextFill.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { CONTEXT_LEFT_TOOL_META } from '../kit/meta/contextLeft.js'
import { CONTEXT_LEFT_TOOL_NAME } from '../kit/names/contextLeft.js'
import { CONTEXT_LEFT_MAX_RESULT_CHARS } from './constants.js'
import { CONTEXT_LEFT_DESCRIPTION, CONTEXT_LEFT_PROMPT, CONTEXT_LEFT_SEARCH_HINT } from './prompt.js'

const inputSchema = lazySchema(() => z.strictObject({}))
type InputSchema = ReturnType<typeof inputSchema>

export interface ContextLeftOutput {
  usedTokens: number | null
  usedPct: number | null
  fillSource: ContextFillView['fillSource']
  window: number
  windowSource: ContextFillView['windowSource']
  windowPinned: boolean
  windowReason?: string
  compactAtPct: number | null
  leftUntilCompactPct: number | null
  leftUntilCompactTokens: number | null
  text: string
}

export const ContextLeftTool = listedTool({
  name: CONTEXT_LEFT_TOOL_NAME,
  searchHint: CONTEXT_LEFT_SEARCH_HINT,
  shouldDefer: true,
  maxResultSizeChars: CONTEXT_LEFT_MAX_RESULT_CHARS,
  capability: {
    intents: [
      'ask how full the context window is',
      'check the tokens left before the fold',
      'budget a large read or edit against the context window',
    ],
    units: ['resource-inspection'],
    class: 'observation',
    cancellation: 'not-applicable',
    latency: 'fast',
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  isReadOnly: CONTEXT_LEFT_TOOL_META.isReadOnly,
  isConcurrencySafe() {
    return true
  },
  async checkPermissions(input) {
    return { behavior: 'allow' as const, updatedInput: input }
  },
  async description() {
    return CONTEXT_LEFT_DESCRIPTION
  },
  async prompt() {
    return CONTEXT_LEFT_PROMPT
  },
  userFacingName: CONTEXT_LEFT_TOOL_META.userFacingName,
  getActivityDescription: CONTEXT_LEFT_TOOL_META.getActivityDescription,
  extractSearchText(output: ContextLeftOutput) {
    return typeof output?.text === 'string' ? output.text : ''
  },
  mapToolResultToToolResultBlockParam(output: ContextLeftOutput, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: output.text,
    }
  },
} satisfies ListedToolDef<InputSchema, ContextLeftOutput>)
