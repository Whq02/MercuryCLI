import type { Tool, Tools } from '../kit/tool.js'
import { cutPart, describeBashNotReadOnly, type NotReadOnly } from '../shell/readOnlyValidation.js'
import { BASH_TOOL_NAME } from '../kit/names/bash.js'
import { ENTER_WORKTREE_TOOL_NAME } from '../enter-worktree/constants.js'
import { EXIT_WORKTREE_TOOL_NAME } from '../exit-worktree/constants.js'
import { SEND_MESSAGE_TOOL_NAME } from '../kit/names/sendMessage.js'
import { RESUME_CREWMATE_TOOL_NAME } from '../kit/names/resumeCrewmate.js'
import { SKILL_TOOL_NAME } from '../kit/names/skill.js'
import { CREWMATE_TOOL_NAME, MERCURY_SCOUT_AGENT_TYPE } from '../kit/names/crewmate.js'
import { CREW_BOARD_TOOL_NAME } from '../kit/names/crewBoard.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const SCOUT_SHELL_REFUSAL_TAIL = 'Read-only commands do run here, with pipes, 2>&1 and input redirects (< file) — for example wc, grep, head, tail and sort — and Read, Grep and Glob read files.'

function scoutShellRefusal(reason: NotReadOnly): string {
  const stem = `${MERCURY_SCOUT_AGENT_TYPE} is read-only:`
  const sentence = (): string => {
    switch (reason.kind) {
      case 'not-on-list':
        return `\`${reason.word}\` is not a command Mercury can verify as read-only, so no form of it runs in this shell.`
      case 'form':
        return `\`${reason.part}\` is not a read-only form of \`${reason.word}\`, so it does not run in this shell.`
      case 'writes':
        return `the command writes to \`${reason.target}\`, so it does not run in this shell.`
      case 'screen':
        return `the command could not be verified as read-only — ${reason.detail ?? ''}`
      case 'unparseable':
        return 'the command could not be parsed, so it cannot be verified as read-only.'
      case 'simulated-edit':
        return 'a shell call that carries a simulated sed edit does not run here.'
      case 'git-guard':
        return `${(reason.detail ?? '').replace(/\.$/, '')}.`
    }
  }
  return `${stem} ${sentence()} ${SCOUT_SHELL_REFUSAL_TAIL}`
}

export const SCOUT_TOOLS_DESCRIPTION = 'read-only — Read, Glob, Grep, a read-only shell, the crew board, and every other tool only in the form that reads'

const SCOUT_DENIED_TOOLS: ReadonlySet<string> = new Set([CREWMATE_TOOL_NAME, SEND_MESSAGE_TOOL_NAME, RESUME_CREWMATE_TOOL_NAME, ENTER_WORKTREE_TOOL_NAME, EXIT_WORKTREE_TOOL_NAME])

function scoutToolRefusal(toolName: string): string {
  return `${MERCURY_SCOUT_AGENT_TYPE} is read-only: ${toolName} would write or change state here, so the call is refused.`
}

function readsOnly(tool: Tool, input: Record<string, unknown>): boolean {
  try {
    return tool.isReadOnly(input) === true
  } catch (error) {
    passedOver(error)
    return false
  }
}

async function shellNotReadOnly(input: Record<string, unknown>): Promise<NotReadOnly> {
  const command = typeof input.command === 'string' ? input.command : ''
  const part = cutPart(command)
  try {
    return (await describeBashNotReadOnly(command)) ?? { kind: 'screen', part, detail: 'the shell tool did not classify it as read-only.' }
  } catch {
    return { kind: 'unparseable', part }
  }
}

export async function scoutRefusal(tool: Tool, input: Record<string, unknown>, atCall = false): Promise<string | null> {
  if (SCOUT_DENIED_TOOLS.has(tool.name)) return scoutToolRefusal(tool.name)
  if (tool.name === BASH_TOOL_NAME) {
    if (input._simulatedSedEdit !== undefined) {
      return scoutShellRefusal({ kind: 'simulated-edit', part: cutPart(typeof input.command === 'string' ? input.command : '') })
    }
    await tool.prepare?.(input)
    if (readsOnly(tool, input)) return null
    if (atCall && await (await import('./reviewerPolicy.js')).hardenedGitRead(tool, input)) return null
    return scoutShellRefusal(await shellNotReadOnly(input))
  }
  if (tool.name === SKILL_TOOL_NAME || tool.name === CREW_BOARD_TOOL_NAME) return null
  return readsOnly(tool, input) ? null : scoutToolRefusal(tool.name)
}

function scoutOffersTool(tool: Tool): boolean {
  if (SCOUT_DENIED_TOOLS.has(tool.name)) return false
  if (tool.name === BASH_TOOL_NAME || tool.name === SKILL_TOOL_NAME || tool.name === CREW_BOARD_TOOL_NAME) return true
  return readsOnly(tool, {})
}

export function restrictScoutTools(tools: Tools): Tools {
  return tools.filter(scoutOffersTool).map(tool => ({
    ...tool,
    async call(...args: Parameters<Tool['call']>) {
      const refusal = await scoutRefusal(tool, args[0], true)
      if (refusal !== null) throw new Error(refusal)
      return tool.call(...args)
    },
  }))
}
