import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type { CanUseToolFn, Tool, ToolUseContext } from '../../kit/tool.js'
import { BASH_TOOL_NAME } from '../../kit/names/bash.js'
import { unwrapToolUseError } from '../../../engine/message-shapes/rejectionText.js'

export type CheckResult = { code: number | null; output: string; incomplete?: string }

export async function checkCommand(command: string, cwd: string, context: ToolUseContext, canUseTool: CanUseToolFn): Promise<CheckResult> {
  const { createAssistantMessage } = await import('../../../engine/message-shapes/factories.js')
  const { runToolUse } = await import('../../../engine/tool-dispatch/toolExecution.js')
  if (typeof canUseTool !== 'function') return { code: null, output: '', incomplete: 'Bash permissions are unavailable.' }
  const id = `project-check-${randomUUID()}`
  const block = { type: 'tool_use' as const, id, name: BASH_TOOL_NAME, input: { command, cwd } }
  const parent = createAssistantMessage({ content: [block], isVirtual: true })
  const tools = context.options.tools.map((tool): Tool => tool.name !== BASH_TOOL_NAME ? tool : {
    ...tool,
    async call(input, ...rest) {
      if (input.command !== command || input.cwd !== cwd || input._simulatedSedEdit !== undefined || input.run_in_background || input.inherit_session_env) {
        throw new Error('The command changed during approval. No project check was started.')
      }
      return tool.call(input, ...rest)
    },
  })
  let refusal = 'Bash did not return a check result.'
  let result: CheckResult | undefined
  for await (const update of runToolUse(block, parent, canUseTool, { ...context, options: { ...context.options, tools } })) {
    const message = update.message
    if (message.type !== 'user' || !Array.isArray(message.message.content)) continue
    for (const part of message.message.content) {
      if (part.type !== 'tool_result' || part.tool_use_id !== id) continue
      if (typeof part.content === 'string') refusal = unwrapToolUseError(part.content)
      if (!update.shellRun) continue
      const data = message.toolUseResult
      const { code } = update.shellRun
      let output = update.shellRun.output ?? refusal
      if (typeof data === 'object' && data !== null && 'stdout' in data && typeof data.stdout === 'string') {
        output = data.stdout
        if ('persistedOutputPath' in data && typeof data.persistedOutputPath === 'string') {
          const path = data.persistedOutputPath
          if ((await stat(path)).size <= 8_388_608) output = await readFile(path, 'utf8')
          else result = { code, output, incomplete: `Full output: ${path}` }
        }
      }
      const saved = /^Full output saved to: [^\r\n]+/m.exec(output)?.[0]
      const incomplete = code === null ? refusal : saved
      result ??= { code, output, ...(incomplete ? { incomplete } : {}) }
    }
  }
  context.abortController.signal.throwIfAborted()
  return result ?? { code: null, output: '', incomplete: refusal }
}
