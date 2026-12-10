import { z } from 'zod/v4'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { stringInputField, type Tool, type ToolUseContext } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { POWERSHELL_TOOL_NAME } from '../kit/names/powershell.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { getPlatform } from '../../platform/environment/platform.js'
import { getTaskOutputPath } from '../../engine/task-framework/diskOutput.js'
import { buildLargeToolResultMessage, buildPersistedPreview, PREVIEW_SIZE_CHARS } from '../../engine/tool-dispatch/toolResultStorage.js'
import { describeTimeout, getPrompt } from './prompt.js'
import { describeCommandDescription, describeMaxOutputChars, describeRunInBackground } from '../shell/prompt.js'
import { powershellToolHasPermission } from './powershellPermissions.js'
import { POWERSHELL_TOOL_META } from '../kit/meta/powershell.js'
import { buildImageToolResult } from '../../platform/shell/shellOutput.js'
import { maxOutputCharsField, refuseMaxOutputChars } from '../shell/maxOutputChars.js'
import type { PowerShellProgress } from '../kit/toolProgress.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { existsSync } from 'node:fs'
import { controlCharacterPathRefusal } from '../../platform/files/path.js'
import { join } from 'node:path'
import { pinnedGitBash } from '../../platform/files/windowsPaths.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'


const SLEEP_THRESHOLD_SECONDS = 2

function detectBlockedSleepPattern(command: string): string | null {
  const trimmed = command.trim()
  const firstStatement = (trimmed.split(/[;|&\r\n]/)[0] ?? '').trim()
  const match = firstStatement.match(/^(?:start-sleep|sleep)(?:\s+(?:-s(?:econds)?)?\s*)?(\d+(?:\.\d+)?)\s*$/i)
  if (!match) return null
  const seconds = parseFloat(match[1] as string)
  if (seconds < SLEEP_THRESHOLD_SECONDS) return null
  const remainder = trimmed.slice(firstStatement.length).trim()
  return remainder
    ? `A leading Start-Sleep of ${seconds}s (followed by "${remainder}") was blocked.`
    : `A standalone Start-Sleep of ${seconds}s was blocked.`
}

const detectSleep = detectBlockedSleepPattern
const PERSIST_THRESHOLD_CHARS = 30_000
export const BACKGROUND_TASKS_DISABLED = false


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


const SLEEP_REFUSAL_HINT = 'Blocked: use the Monitor tool with an until-loop to wait for a condition (Monitor runs bash), or run_in_background to wait on a command you already started. Do not chain shorter sleeps to defeat this block.'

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
  checkPermissions(input: PowerShellToolInput, context: ToolUseContext) {
    return powershellToolHasPermission(input, context)
  },
  async validateInput(input: PowerShellToolInput) {
    const cwdRefusal = controlCharacterPathRefusal(input.cwd)
    if (cwdRefusal !== null) {
      return { result: false, message: cwdRefusal, errorCode: 1 }
    }
    if (sleepGatePreconditions(input)) {
      const blocked = detectSleep(input.command)
      if (blocked !== null) {
        return { result: false, message: `${blocked}\n${SLEEP_REFUSAL_HINT}`, errorCode: 10 }
      }
    }
    const maxOutputRefusal = refuseMaxOutputChars(input.max_output_chars)
    if (maxOutputRefusal !== undefined) {
      return { result: false, message: maxOutputRefusal, errorCode: 2 }
    }
    return { result: true }
  },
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

function sleepGatePreconditions(input: PowerShellToolInput): boolean {
  if (BACKGROUND_TASKS_DISABLED || input.run_in_background) return false
  return isGitBashAvailable()
}

let gitBashProbe: { key: string; available: boolean } | null = null

function isGitBashAvailable(): boolean {
  if (getPlatform() !== 'windows') return true
  const probeKey = `${hostEnv().PATH ?? ''}\u0000${flagEnv('MERCURY_GIT_BASH_PATH') ?? ''}`
  if (gitBashProbe !== null && gitBashProbe.key === probeKey) {
    return gitBashProbe.available
  }
  const available = scanForGitBash()
  gitBashProbe = { key: probeKey, available }
  return available
}

function scanForGitBash(): boolean {
  if (pinnedGitBash() !== null) return true
  const dirs = (hostEnv().PATH ?? '').split(';').filter(Boolean)
  const candidates = [
    ...dirs.map(d => join(d, 'git.exe')),
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
  ]
  for (const gitExe of candidates) {
    try {
      if (existsSync(gitExe)) {
        const bash = join(gitExe.replace(/cmd[\\/]git\.exe$/i, ''), 'bin', 'bash.exe')
        if (existsSync(bash)) return true
      }
    } catch (error) { passedOver(error) }
  }
  return false
}
