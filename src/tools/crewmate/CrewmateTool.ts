import { evaluateLaunchAuthority } from '../../daemon/switchboard/launchAuthority.js'
import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { CREWMATE_TOOL_NAME } from '../kit/names/crewmate.js'
import { CREWMATE_TOOL_META } from '../kit/meta/crewmate.js'
import { agentRosterOf, withoutAgentRoster } from './agentRoster.js'
import type { CrewmatePromptOptions } from './prompt.js'
import { type Progress, type CrewmateToolInput, inputSchema, outputSchema, type CrewmateToolOutput } from './call/schema.js'
import { crewmateToolResultBlock } from './call/resultBlock.js'

export type { Progress, CrewmateToolInput, CrewmateToolOutput } from './call/schema.js'

const RESULT_SIZE_CAP = 100_000


type InputSchema = ReturnType<typeof inputSchema>
type OutputSchema = ReturnType<typeof outputSchema>

const CREWMATE_DESCRIPTION =
  'Delegate a task to a crewmate: a new crewmate that handles complex, multi-step work on its own'

const CREWMATE_WIRE_DESCRIPTION =
  'Launch an independent crewmate from a task brief and return its report. The child does not inherit this conversation; its session-owned processes end with it.'

export const CrewmateTool = listedTool({
  name: CREWMATE_TOOL_NAME,
  maxResultSizeChars: RESULT_SIZE_CAP,
  searchHint: 'delegate a bounded task to an independent agent and receive its report',
  searchKeywords: [
    'swarm',
    'agents',
    'seats',
    'team',
    'launch',
    'wave',
    'delegate',
    'crew',
    'subagent',
  ],
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return CREWMATE_DESCRIPTION
  },
  wireDescription(fullPrompt: string): string {
    const roster = agentRosterOf(fullPrompt)
    return roster ? `${CREWMATE_WIRE_DESCRIPTION}\n\n${roster}` : CREWMATE_WIRE_DESCRIPTION
  },
  manualText(fullPrompt: string): string {
    return withoutAgentRoster(fullPrompt)
  },
  async prompt(options: CrewmatePromptOptions) {
    return (await import('./prompt.js')).crewmatePrompt(options)
  },
  isEnabled() {
    return evaluateLaunchAuthority('subagents').allowed
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly: CREWMATE_TOOL_META.isReadOnly,
  checkPermissions: listedCheck(CREWMATE_TOOL_NAME, 'checkPermissions'),
  getActivityDescription: CREWMATE_TOOL_META.getActivityDescription,
  extractSearchText(output: CrewmateToolOutput): string {
    if (output.status === 'async_launched' || !Array.isArray(output.content)) return ''
    return output.content
      .map(block => block.text)
      .filter(text => text.length > 0)
      .join('\n')
  },
  userFacingName: CREWMATE_TOOL_META.userFacingName,
  mapToolResultToToolResultBlockParam(output: CrewmateToolOutput, toolUseID: string) {
    return crewmateToolResultBlock(output, toolUseID)
  },
} satisfies ListedToolDef<InputSchema, CrewmateToolOutput, Progress>)
