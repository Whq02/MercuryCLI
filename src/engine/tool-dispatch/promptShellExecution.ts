import { randomUUID } from 'node:crypto'

import { canAnswerAsks, getSessionId } from '../../boot/process-state/processState.js'
import { guardKeysOf, judgeToolCall } from '../../permissions/guards/guards.js'
import type { Tool, ToolUseContext } from '../../tools/kit/tool.js'
import { BashTool } from '../../tools/shell/BashTool.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { MalformedCommandError, ShellError } from '../../platform/errors/errors.js'
import { errorMessage } from '../../platform/errors/errors.js'
import type { FrontmatterShell } from '../../platform/text/frontmatterParser.js'
import { createAssistantMessage } from '../messages/messages.js'
import { hasPermissionsToUseTool } from '../../permissions/rules/decision/decisionDoor.js'
import { isPowerShellToolEnabled } from '../../tools/kit/shellTools.js'
import { processToolResultBlock } from './toolResultStorage.js'
import { exactOperatorAllows } from '../../permissions/rules/permissionSetup.js'

type ShellMatch = {
  fullMatch: string
  command: string
}

function findShellMatches(text: string): ShellMatch[] {
  const matches: ShellMatch[] = []
  const fencedRanges: Array<{ start: number; end: number }> = []
  const fencedRegex = /```![^\S\r\n]*\r?\n?([\s\S]*?)\r?\n?```/g
  for (const match of text.matchAll(fencedRegex)) {
    const start = match.index
    const fullMatch = match[0]
    fencedRanges.push({ start, end: start + fullMatch.length })
    matches.push({ fullMatch, command: match[1] ?? '' })
  }
  if (text.includes('!`')) {
    const inlineRegex = /(?:^|(?<=\s))!`([^`]+)`/g
    for (const match of text.matchAll(inlineRegex)) {
      const start = match.index
      const fullMatch = match[0]
      if (fencedRanges.some(range => start >= range.start && start < range.end)) continue
      matches.push({ fullMatch, command: match[1] ?? '' })
    }
  }
  return matches
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, Symbol.asyncIterator) === 'function'
  )
}

function formatShellOutput(stdout: string, stderr: string): string {
  const parts: string[] = []
  const trimmedOut = stdout.trim()
  if (trimmedOut) parts.push(trimmedOut)
  const trimmedErr = stderr.trim()
  if (trimmedErr) parts.push(`stderr:\n${trimmedErr}`)
  return parts.join('\n')
}

async function runPromptShellCommand(
  command: string,
  tool: Tool,
  context: ToolUseContext,
  slashCommandName: string,
): Promise<string | null> {
  const trimmed = command.trim()
  if (!trimmed) return null
  const input = { command: trimmed }
  try {
    const callId = randomUUID()
    const judgement = await judgeToolCall(
      guardKeysOf(getSessionId(), context.agentId),
      {
        tool: tool.name,
        input,
        callId,
        messages: context.messages,
        toolRef: tool,
        asksAnswerable:
          canAnswerAsks() &&
          context.getAppState().toolPermissionContext.shouldAvoidPermissionPrompts !== true,
        operatorAllows: exactOperatorAllows(context.getAppState().toolPermissionContext),
      },
      context.abortController.signal,
    )
    if (judgement.refused) {
      logForDebugging(
        `promptShellExecution: a guard refused ${trimmed} in ${slashCommandName}: ${judgement.reason}`,
      )
      throw new MalformedCommandError(
        `Permission check failed for the matched pattern "${trimmed}": ${judgement.reason}`,
      )
    }
    if (context.appendSystemMessage) {
      for (const note of judgement.notes) {
        context.appendSystemMessage(note)
      }
    }

    const emptyAssistant = createAssistantMessage({ content: '' })
    const permission = await hasPermissionsToUseTool(
      tool,
      input,
      context,
      emptyAssistant,
      '',
    )
    if (permission.behavior !== 'allow') {
      const reason = permission.message || 'permission denied'
      logForDebugging(
        `promptShellExecution: permission check failed for ${trimmed} in ${slashCommandName}: ${reason}`,
      )
      throw new MalformedCommandError(
        `Permission check failed for the matched pattern "${trimmed}": ${reason}`,
      )
    }

    let rawResult: unknown = await tool.call(
      input,
      context,
      hasPermissionsToUseTool,
      emptyAssistant,
    )
    if (isAsyncIterable(rawResult)) {
      let last: unknown
      for await (const item of rawResult) {
        last = item
      }
      rawResult = last
    }
    const resultData: unknown =
      typeof rawResult === 'object' && rawResult !== null && Object.hasOwn(rawResult, 'data')
        ? Reflect.get(rawResult, 'data')
        : rawResult

    const block = await processToolResultBlock(
      tool,
      resultData,
      randomUUID(),
      context.options.engineModel,
    )
    if (typeof block.content === 'string') return block.content
    const rawStdout: unknown =
      typeof resultData === 'object' && resultData !== null
        ? Reflect.get(resultData, 'stdout')
        : undefined
    const rawStderr: unknown =
      typeof resultData === 'object' && resultData !== null
        ? Reflect.get(resultData, 'stderr')
        : undefined
    const stdout = typeof rawStdout === 'string' ? rawStdout : ''
    const stderr = typeof rawStderr === 'string' ? rawStderr : ''
    return formatShellOutput(stdout, stderr)
  } catch (err) {
    if (err instanceof MalformedCommandError) throw err
    if (err instanceof ShellError) {
      if (err.interrupted) {
        throw new MalformedCommandError(
          `The command was interrupted for the matched pattern "${trimmed}"`,
        )
      }
      throw new MalformedCommandError(
        `The command failed for the matched pattern "${trimmed}":\n${formatShellOutput(err.stdout, err.stderr)}`,
      )
    }
    throw new MalformedCommandError(errorMessage(err))
  }
}

export async function executeShellCommandsInPrompt(
  text: string,
  context: ToolUseContext,
  slashCommandName: string,
  shell?: FrontmatterShell,
): Promise<string> {
  const matches = findShellMatches(text)
  if (matches.length === 0) return text

  const usePowerShell = shell === 'powershell' && isPowerShellToolEnabled()
  const tool: Tool = usePowerShell
    ? (await import('../../tools/powershell/PowerShellTool.js')).PowerShellTool
    : BashTool

  const settled = await Promise.allSettled(
    matches.map(match => runPromptShellCommand(match.command, tool, context, slashCommandName)),
  )

  for (const outcome of settled) {
    if (outcome.status === 'rejected') {
      throw outcome.reason
    }
  }

  let result = text
  for (let i = 0; i < matches.length; i++) {
    const outcome = settled[i]!
    if (outcome.status === 'fulfilled' && outcome.value !== null) {
      const replacement = outcome.value
      result = result.replace(matches[i]!.fullMatch, () => replacement)
    }
  }
  return result
}
