import { MERCURY_SCOUT_AGENT_TYPE } from '../kit/names/crewmate.js'
import type { AgentDefinition } from '../../crew/agents/agentDefinition.js'
import { CLOUD_RUNNER_MODE_DEFAULT } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { SCOUT_TOOLS_DESCRIPTION } from './scoutPolicy.js'
import { AGENT_ROSTER_HEAD } from './agentRoster.js'
import { CREWMATE_TOOL_NAME } from '../kit/names/crewmate.js'
import { type ToolPermissionContext } from '../kit/tool.js'
import { type Tool as ToolShape } from '../kit/tool.js'
import { getDenyRuleForAgent } from '../../permissions/rules/decision/rules.js'
import { reasonForRule } from '../../permissions/rules/ruleReason.js'
import { refusalWithReason } from '../../permissions/rules/ruleReason.js'
import { ruleSentence } from '../../permissions/rules/ruleReason.js'

function describeTools(agent: AgentDefinition): string {
  if (agent.source === 'built-in' && agent.agentType === MERCURY_SCOUT_AGENT_TYPE) return SCOUT_TOOLS_DESCRIPTION
  const allow = agent.tools
  const deny = agent.disallowedTools
  const hasAllow = Array.isArray(allow) && allow.length > 0
  const hasDeny = Array.isArray(deny) && deny.length > 0
  if (hasAllow && hasDeny) {
    const effective = allow!.filter(name => !deny!.includes(name))
    return effective.length > 0 ? effective.join(', ') : 'None'
  }
  if (hasAllow) return allow!.join(', ')
  if (hasDeny) return `All tools except ${deny!.join(', ')}`
  return 'All tools'
}

function formatAgentLine(agent: AgentDefinition, refusal?: string): string {
  const line = `- ${agent.agentType}: ${agent.whenToUse} (Tools: ${describeTools(agent)})`
  return refusal === undefined ? line : `${line} — ${refusal}`
}

const EXECUTION_TEXT =
  "Launches in one message run concurrently; foreground launches in separate messages run sequentially and wait for the report (returned to you, not directly to the user). Tool access follows the selected agent definition and the session's permissions. Foreground and background launches have the same tool access. A new crewmate is enrolled on the live crew board and told its name, its team and the seats already there; posts arrive as [name] [team] [kind] rows between turns. A tag or frame head a seat wrote in a post or a report carries (prose) at its bracket, as in <(prose) summary> or (prose) [owner]:; the seat wrote it without, so drop the mark when you copy it. Seats talk to each other directly: a board post that starts @seat reaches a running seat at its next step and wakes an idle one, so brief seats to ask each other instead of relaying through you."
const CLEANUP_TEXT =
  'The seven-day janitor removes only a clean worktree whose commits are reachable.'
const REVIEW_TEXT =
  'review_receipt confines verification to bun/bash under scripts and bun run typecheck with read-only sources. The report ends with REVIEW: CLEAN or REVIEW: FINDINGS <count>.'
const CLOUD_TEXT =
  'With cloud placement, the crewmate runs on the named Linux machine as a cloud seat on the crew board (posts marked cloud, model calls made from this computer, commits returned as refs/mercury/cloud/<runner>/head); omitting cloud runs locally.'

async function getPrompt(
  agentDefinitions: readonly AgentDefinition[],
  allowedAgentTypes?: readonly string[],
  _offered?: ReadonlySet<string>,
  refusals?: ReadonlyMap<string, string>,
): Promise<string> {
  const visible =
    allowedAgentTypes !== undefined
      ? agentDefinitions.filter(agent => allowedAgentTypes.includes(agent.agentType))
      : agentDefinitions
  const listing = visible
    .map(agent => formatAgentLine(agent, refusals?.get(agent.agentType)))
    .join('\n')
  const rosterBlock = listing !== '' ? `${AGENT_ROSTER_HEAD}\n${listing}` : ''

  const cloudOn = (getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT) !== 'off'
  const sections = [
    ...(rosterBlock !== '' ? [rosterBlock] : []),
    `## Execution\n${EXECUTION_TEXT}`,
    `## Worktree cleanup\n${CLEANUP_TEXT}`,
    `## Review mode\n${REVIEW_TEXT}`,
    ...(cloudOn ? [`## Cloud placement\n${CLOUD_TEXT}`] : []),
  ]
  return sections.join('\n\n')
}

export function mcpServerNamesWithTools(tools: readonly ToolShape[]): string[] {
  const names = new Set<string>()
  for (const tool of tools) {
    const match = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(tool.name)
    if (match) names.add(match[1]!)
  }
  return [...names]
}

export type CrewmatePromptOptions = {
  getToolPermissionContext: () => Promise<ToolPermissionContext>
  tools: readonly ToolShape[]
  agents: AgentDefinition[]
  allowedAgentTypes?: string[]
}

export async function crewmatePrompt({
  getToolPermissionContext,
  tools,
  agents,
  allowedAgentTypes,
}: CrewmatePromptOptions): Promise<string> {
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
}
