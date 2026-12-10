import { z } from 'zod/v4'
import { advisorEnabled } from '../../models/advisor/advisorSettings.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { ASK_ADVISOR_TOOL_META } from '../kit/meta/askAdvisor.js'
import { ASK_ADVISOR_TOOL_NAME } from '../kit/names/askAdvisor.js'
import { ASK_ADVISOR_MAX_RESULT_CHARS, ASK_ADVISOR_SEARCH_HINT } from './constants.js'
import { ASK_ADVISOR_DESCRIPTION, ASK_ADVISOR_PROMPT } from './prompt.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    question: z.string().min(1).describe('The one question for the advisor, with the facts it turns on: what you tried, what you saw, what you expected.'),
  }),
)
export type InputSchema = ReturnType<typeof inputSchema>

export interface AskAdvisorOutput {
  status: 'ok' | 'refused'
  text: string
  model?: string
}

export const AskAdvisorTool = listedTool({
  name: ASK_ADVISOR_TOOL_NAME,
  searchHint: ASK_ADVISOR_SEARCH_HINT,
  shouldDefer: true,
  maxResultSizeChars: ASK_ADVISOR_MAX_RESULT_CHARS,
  capability: {
    intents: [
      'ask a second model for advice when stuck',
      'get another reading of the conversation before committing to a road',
      'check what you may be missing against a model that has read the whole thread',
    ],
    units: ['resource-inspection'],
    class: 'observation',
    cancellation: 'cooperative',
    latency: 'interactive',
    conditions: ['Advisor on in /config with a model pinned in /submodels; the main chat alone, never crewmates; the advisor keeps its own memory beside the transcript'],
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  isEnabled() {
    return advisorEnabled()
  },
  isReadOnly: ASK_ADVISOR_TOOL_META.isReadOnly,
  isConcurrencySafe() {
    return true
  },
  isOpenWorld() {
    return true
  },
  interruptBehavior() {
    return 'cancel' as const
  },
  async checkPermissions(input) {
    return { behavior: 'allow' as const, updatedInput: input }
  },
  async description() {
    return ASK_ADVISOR_DESCRIPTION
  },
  async prompt() {
    return ASK_ADVISOR_PROMPT
  },
  userFacingName: ASK_ADVISOR_TOOL_META.userFacingName,
  getActivityDescription: ASK_ADVISOR_TOOL_META.getActivityDescription,
  extractSearchText(output: AskAdvisorOutput) {
    return typeof output?.text === 'string' ? output.text : ''
  },
  mapToolResultToToolResultBlockParam(output: AskAdvisorOutput, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: output.text,
    }
  },
} satisfies ListedToolDef<InputSchema, AskAdvisorOutput>)
