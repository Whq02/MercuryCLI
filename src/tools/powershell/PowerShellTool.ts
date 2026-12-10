import { z } from 'zod/v4'
import { stringInputField, type Tool } from '../kit/tool.js'
import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { POWERSHELL_TOOL_NAME } from '../kit/names/powershell.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { getTaskOutputPath } from '../../engine/task-framework/diskOutput.js'
import { buildLargeToolResultMessage, buildPersistedPreview, PREVIEW_SIZE_CHARS } from '../../engine/tool-dispatch/toolResultStorage.js'
import { describeTimeout, getPrompt } from './prompt.js'
import { describeCommandDescription, describeMaxOutputChars, describeRunInBackground } from '../shell/prompt.js'
import { POWERSHELL_TOOL_META } from '../kit/meta/powershell.js'
import { buildImageToolResult } from '../../platform/shell/shellOutput.js'
import { maxOutputCharsField } from '../shell/maxOutputChars.js'
import type { PowerShellProgress } from '../kit/toolProgress.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
const PERSIST_THRESHOLD_CHARS = 30_000


function buildModelSchema() {
  return z.strictObject({
    command: z.string().describe('The PowerShell command to execute'),
    cwd: z.string().optional().describe('Run in this directory: absolute, or relative to the starting folder; the session directory stays.'),
    timeout: semanticNumber(z.number().optional()).describe(describeTimeout()),
    description: z.string().optional().describe(describeCommandDescription()),
    run_in_background: semanticBoolean(z.boolean().optional()).describe(describeRunInBackground()),
    inherit_session_env: semanticBoolean(z.boolean().optional()).describe("Hand the command the session's own MERCURY_* values; by default they are scrubbed, so a build or a proof never sees them."),
    max_output_chars: maxOutputCharsField.describe(describeMaxOutputChars()),
  })
}
const modelInputSchema = lazySchema(buildModelSchema)
type ModelInput = z.infer<ReturnType<typeof buildModelSchema>>
export type PowerShellToolInput = ModelInput

export type Out = {
  stdout: string
  stderr: string
  interrupted: boolean
  isImage?: boolean
  backgroundTaskId?: string
  backgroundedByUser?: boolean
  timeoutAutoBackgroundedAfterMs?: number
  preSpawnError?: string
  returnCodeInterpretation?: string
  persistedOutputPath?: string
  persistedOutputSize?: number
  gitOperation?: unknown
  scrubbedSessionEnv?: readonly string[]
  sessionEnvNotice?: string
  outputBudgetNotice?: string
  outputCopyNotice?: string
}



function backgroundNoticeFor(output: Out): string {
  const id = output.backgroundTaskId as string
  const outputPath = getTaskOutputPath(id)
  if (output.backgroundedByUser) return `You moved this command to the background (ID: ${id}). Output: ${outputPath}.`
  return `Running in the background (ID: ${id}). Output: ${outputPath}.`
}

export const PowerShellTool: Tool<PowerShellToolInput, Out, PowerShellProgress> = listedTool({
  name: POWERSHELL_TOOL_NAME,
  userFacingName: POWERSHELL_TOOL_META.userFacingName,
  strict: true,
  searchHint: 'Executes PowerShell commands.',
  maxResultSizeChars: PERSIST_THRESHOLD_CHARS,
  straightQuoteInputs: ['command'],
  get inputSchema() {
    return modelInputSchema()
  },
  async description(input: Partial<PowerShellToolInput> | undefined) {
    return input?.description ?? 'Run a PowerShell command'
  },
  async prompt() {
    return getPrompt()
  },
  shellCommandOf(input: unknown) {
    return stringInputField(input, 'command')
  },
  isConcurrencySafe: POWERSHELL_TOOL_META.isReadOnly,
  isReadOnly: POWERSHELL_TOOL_META.isReadOnly,
  isSearchOrReadCommand: POWERSHELL_TOOL_META.isSearchOrReadCommand,
  checkPermissions: listedCheck(POWERSHELL_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(POWERSHELL_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output: Out, toolUseID: string): ToolResultBlockParam {
    if (output.isImage) {
      const image = buildImageToolResult(output.stdout, toolUseID)
      if (image) return image
    }
    let stdout = output.stdout.replace(/^\s*\n/g, '').trimEnd()
    if (output.persistedOutputPath) {
      const { preview, hasMore } = buildPersistedPreview(stdout, output.persistedOutputPath, PREVIEW_SIZE_CHARS, output.persistedOutputSize)
      stdout = buildLargeToolResultMessage({
        filepath: output.persistedOutputPath,
        originalSize: output.persistedOutputSize ?? 0,
        isJson: false,
        preview,
        hasMore,
      })
    }
    let errorText = output.stderr.trimEnd()
    if (output.interrupted) {
      errorText += '\n<error>The command was cut short before it finished.</error>'
    }
    const backgroundNotice = output.backgroundTaskId ? backgroundNoticeFor(output) : ''
    const content = [
      stdout,
      errorText,
      output.outputBudgetNotice ?? '',
      output.outputCopyNotice ?? '',
      backgroundNotice,
      output.sessionEnvNotice ?? '',
    ]
      .filter(part => part !== '')
      .join('\n')
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content,
      is_error: output.interrupted,
    }
  },
  extractSearchText(output: Out): string {
    return output.stderr ? `${output.stdout}\n${output.stderr}` : output.stdout
  },
} satisfies ListedToolDef<ReturnType<typeof buildModelSchema>, Out, PowerShellProgress>)
