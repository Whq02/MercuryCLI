
import { knownShellCommandPrefix } from '../../../permissions/rules/shellRuleMatching.js'
import { stripLeadingSafeEnvVars } from '../../../permissions/rules/safeWrappers.js'

export function suggestedCommandPrefix(command: string): string | null {
  let current = command.trim()
  for (;;) {
    const next = stripLeadingSafeEnvVars(current).trim()
    if (next === current) break
    current = next
  }
  return knownShellCommandPrefix(current)
}
