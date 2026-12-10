import { evaluateLaunchAuthority } from '../../daemon/switchboard/launchAuthority.js'
import type { Tool as ToolShape, ToolPermissionContext, ToolUseContext } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { getDenyRuleForAgent } from '../../permissions/rules/decision/rules.js'
import { reasonForRule, refusalWithReason, ruleSentence } from '../../permissions/rules/ruleReason.js'
import { CREWMATE_TOOL_NAME } from '../kit/names/crewmate.js'
import { CREWMATE_TOOL_META } from '../kit/meta/crewmate.js'
import { agentRosterOf, getPrompt, withoutAgentRoster } from './prompt.js'
import type { AgentDefinition } from '../../crew/agents/agentDefinition.js'
import { type Progress, type CrewmateToolInput, inputSchema, outputSchema, type CrewmateToolOutput } from './call/schema.js'
import { crewmateCwdQuestion } from './call/cwd.js'
import { crewmateToolResultBlock } from './call/resultBlock.js'
export type { Progress, CrewmateToolInput, CrewmateToolOutput } from './call/schema.js'

const RESULT_SIZE_CAP = 100_000


type InputSchema = ReturnType<typeof inputSchema>
type OutputSchema = ReturnType<typeof outputSchema>

const CREWMATE_DESCRIPTION =
  'Delegate a task to a crewmate: a new crewmate that handles complex, multi-step work on its own'

const CREWMATE_WIRE_DESCRIPTION =
  'Launch an independent crewmate from a task brief and return its report. The child does not inherit this conversation; its session-owned processes end with it.'

export function mcpServerNamesWithTools(tools: readonly ToolShape[]): string[] {
  const names = new Set<string>()
  for (const tool of tools) {
    const match = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(tool.name)
    if (match) names.add(match[1]!)
  }
  return [...names]
}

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
  async prompt({
    getToolPermissionContext,
    tools,
    agents,
    allowedAgentTypes,
  }: {
    getToolPermissionContext: () => Promise<ToolPermissionContext>
    tools: readonly ToolShape[]
    agents: AgentDefinition[]
    allowedAgentTypes?: string[]
  }) {
    const serverNames = mcpServerNamesWithTools(tools).map(name => name.toLowerCase())
    const eligible = agents.filter(agent => {
      const required = agent.requiredMcpServers
      if (!required || required.length === 0) return true
      return required.every(pattern => {
        const needle = pattern.toLowerCase()
        return serverNames.some(server => server.includes(needle))
      })
    })
    const permissionContext = await getToolPermissionContext()
    const refusals = new Map<string, string>()
    for (const agent of eligible) {
      const denyRule = getDenyRuleForAgent(permissionContext, CREWMATE_TOOL_NAME, agent.agentType)
      if (denyRule) {
        refusals.set(
          agent.agentType,
          refusalWithReason(
            ruleSentence('launching it', 'deny', denyRule),
            reasonForRule(permissionContext, denyRule),
          ),
        )
      }
    }
    const availableNames = new Set(tools.map(tool => tool.name))
    return getPrompt(
      eligible,
      allowedAgentTypes,
      availableNames,
      refusals,
    )
  },
  isEnabled() {
    return evaluateLaunchAuthority('subagents').allowed
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly: CREWMATE_TOOL_META.isReadOnly,
  async checkPermissions(input: CrewmateToolInput, context: ToolUseContext) {
    if (input.cwd) {
      const decision = crewmateCwdQuestion(input.cwd, context.getAppState().toolPermissionContext)
      if (decision !== null) return decision
    }
    return { behavior: 'allow' as const, updatedInput: input }
  },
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
