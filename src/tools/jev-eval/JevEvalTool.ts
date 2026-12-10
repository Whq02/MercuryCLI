import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { jevKeyPresence } from '../../models/jev/jevKey.js'
import { readJevSettings } from '../../models/jev/jevSetting.js'
import { jevAgentIdentity } from '../../models/jev/jevStatus.js'
import { JEV_EVAL_TOOL_META } from '../kit/meta/jevEval.js'
import { JEV_EVAL_TOOL_NAME } from '../kit/names/jevEval.js'
import { JEV_EVAL_MAX_RESULT_CHARS } from './constants.js'
import { type JevEvalInputSchema, jevEvalInputSchema } from './jevEvalSchema.js'
import { JEV_EVAL_DESCRIPTION, JEV_EVAL_PROMPT, JEV_EVAL_SEARCH_HINT } from './prompt.js'

export interface JevEvalOutput {
  status: string
  text: string
}

export function jevEvalEnabled(): boolean {
  const settings = readJevSettings()
  if (!settings.enabled) return false
  if (!jevKeyPresence().present) return false
  return settings.subagents || jevAgentIdentity() === undefined
}

export const JevEvalTool = listedTool({
  name: JEV_EVAL_TOOL_NAME,
  searchHint: JEV_EVAL_SEARCH_HINT,
  shouldDefer: true,
  maxResultSizeChars: JEV_EVAL_MAX_RESULT_CHARS,
  capability: {
    intents: [
      'rank hypotheses against the evidence with a second opinion',
      'get a probability on a yes/no judgement',
      'make a qualitative call after the numbers are measured',
      'check a proposal against recorded rulings',
    ],
    units: ['web-access'],
    class: 'observation',
    cancellation: 'cooperative',
    latency: 'interactive',
    conditions: ['JEV on: official key in /jev or OpenRouter key in /logins; crewmates on by default, off by choice in /jev'],
  },
  get inputSchema(): JevEvalInputSchema {
    return jevEvalInputSchema()
  },
  isEnabled() {
    return jevEvalEnabled()
  },
  isReadOnly: JEV_EVAL_TOOL_META.isReadOnly,
  isConcurrencySafe() {
    return true
  },
  isOpenWorld() {
    return true
  },
  interruptBehavior() {
    return 'cancel' as const
  },
  checkPermissions: listedCheck(JEV_EVAL_TOOL_NAME, 'checkPermissions'),
  async description() {
    return JEV_EVAL_DESCRIPTION
  },
  async prompt() {
    return JEV_EVAL_PROMPT
  },
  userFacingName: JEV_EVAL_TOOL_META.userFacingName,
  getActivityDescription: JEV_EVAL_TOOL_META.getActivityDescription,
  mapToolResultToToolResultBlockParam(output: JevEvalOutput, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: output.text,
    }
  },
} satisfies ListedToolDef<JevEvalInputSchema, JevEvalOutput>)
