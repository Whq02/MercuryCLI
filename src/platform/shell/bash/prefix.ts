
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

export function getSimpleCommandPrefix(command: string): string | null {
  const prefix = suggestedCommandPrefix(command)
  return prefix !== null && prefix.includes(' ') ? prefix : null
}

export function getFirstWordPrefix(command: string): string | null {
  const prefix = suggestedCommandPrefix(command)
  return prefix !== null && !prefix.includes(' ') ? prefix : null
}

export async function getCompoundCommandPrefixesStatic(
  _command: string,
  _excludeSubcommand?: (subcommand: string) => boolean,
): Promise<string[]> {
  return []
}
