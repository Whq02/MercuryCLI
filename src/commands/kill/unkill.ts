import type { LocalCommandCall } from '../catalogue/command.js'
import { restoreCapability } from '../../permissions/rules/capabilityGate.js'
import { formatKills, parseKillToken, scopeLabel } from './shared.js'

export const call: LocalCommandCall = async (args, _context) => {
  const arg = (args ?? '').trim()
  if (!arg) {
    return {
      type: 'text',
      value: `${formatKills()}\n\nUsage: \`/unkill <tool>\` or \`/unkill <agent>:<tool>\` (the same token you killed).`,
      markdown: true,
    }
  }
  const { agentType, toolName } = parseKillToken(arg)
  if (!toolName) {
    return { type: 'text', value: 'Usage: `/unkill <tool>` or `/unkill <agent>:<tool>`' }
  }
  restoreCapability(agentType, toolName)
  return {
    type: 'text',
    value: `Restored \`${toolName}\` for ${scopeLabel(agentType)}.\n\n${formatKills()}`,
    markdown: true,
  }
}
