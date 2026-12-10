import { z } from 'zod/v4'
import { stringInputField, type ToolInputJSONSchema, type ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { settleShellRecord } from '../../platform/shell/shellRecord.js'
import { bashToolAvailable } from '../../platform/shell/windowsShellRoad.js'
import { BASH_TOOL_NAME } from '../kit/names/bash.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { settleLoginFiles } from '../../platform/shell/shellExec.js'
import { describeCommandDescription, describeMaxOutputChars, describeRunInBackground, describeTimeout, getSimplePrompt } from './prompt.js'
import { prepareBashReadOnly } from './readOnlyValidation.js'
import { bashToolHasPermission } from './bashPermissions.js'
import { parseForSecurity } from '../../permissions/rules/decision/commandAnalysis.js'
import { maxOutputCharsField, refuseMaxOutputChars } from './maxOutputChars.js'
import { BASH_TOOL_META } from '../kit/meta/bash.js'
import type { ToolResultBlockParam } from '../../engine/message-shapes/wire.js'
import { controlCharacterPathRefusal } from '../../platform/files/path.js'
import { mapResultToBlock } from './resultBlock.js'
const PERSIST_THRESHOLD_CHARS = 30_000

export const BACKGROUND_TASKS_DISABLED = false


function buildModelSchema() {
  return z.strictObject({
    command: z.string().describe('The command to execute'),
    cwd: z.string().optional().describe('Run in this directory: absolute, or relative to the starting folder; the session directory stays.'),
    timeout: semanticNumber(z.number().optional()).describe(describeTimeout()),
    description: z.string().optional().describe(describeCommandDescription()),
    run_in_background: semanticBoolean(z.boolean().optional()).describe(describeRunInBackground()),
    inherit_session_env: semanticBoolean(z.boolean().optional()).describe(
      "Hand the command the session's own MERCURY_* values; by default they are scrubbed, so a build or a proof never sees them.",
    ),
    max_output_chars: maxOutputCharsField.describe(describeMaxOutputChars()),
  })
}

const modelInputSchema = lazySchema(buildModelSchema)
type ModelInput = z.infer<ReturnType<typeof buildModelSchema>>

export type BashToolInput = ModelInput & {
  _simulatedSedEdit?: { filePath: string; newContent: string; beforeBytes: string }
}


export type BackgroundLifetime = 'session' | 'turn' | 'crewmate'

export type Out = {
  stdout: string
  stderr: string
  interrupted: boolean
  code?: number
  pipelineStatus?: number[]
  isImage?: boolean
  backgroundTaskId?: string
  backgroundPid?: number
  backgroundLifetime?: BackgroundLifetime
  stopOffered?: boolean
  serviceOffered?: boolean
  sleepOffered?: boolean
  backgroundOutputIsTail?: boolean
  backgroundedByUser?: boolean
  timeoutAutoBackgroundedAfterMs?: number
  returnCodeInterpretation?: string
  exitNote?: string
  timeoutClampNotice?: string
  noOutputExpected?: boolean
  persistedOutputPath?: string
  persistedOutputSize?: number
  structuredContent?: ToolResultBlockParam['content']
  rawOutputPath?: string
  scrubbedSessionEnv?: readonly string[]
  sessionEnvNotice?: string
  outputBudgetNotice?: string
  outputCopyNotice?: string
}


async function preparePermissionMatcher(input: BashToolInput): Promise<(pattern: string) => boolean> {
  const parsed = await parseForSecurity(input.command)
  if (parsed.kind !== 'simple') {
    return () => true
  }
  const argvTexts = parsed.commands.map(command => command.argv.join(' '))
  return (pattern: string): boolean => {
    return argvTexts.some(argv => matchGlob(pattern, argv))
  }
}

function matchGlob(pattern: string, text: string): boolean {
  const body = pattern
    .split('*')
    .map(segment => segment.replace(/[.+?^${}()|[\]\\]/g, ch => `\\${ch}`))
    .join('[\\s\\S]*')
  return new RegExp(`^${body}$`).test(text)
}


const EMPTY_COMMAND_REFUSAL = 'Nothing to run: the command is empty. Pass the command to execute.'

function getBashInputJSONSchema(): ToolInputJSONSchema {
  const converted = z.toJSONSchema(modelInputSchema())
  if (!BACKGROUND_TASKS_DISABLED) return converted
  const properties = converted.properties
  if (properties === undefined) return converted
  const rest = Object.fromEntries(
    Object.entries(properties).filter(([key]) => key !== 'run_in_background'),
  )
  return { ...converted, properties: rest }
}

export const BashTool = listedTool({
  name: BASH_TOOL_NAME,
  strict: true,
  maxResultSizeChars: PERSIST_THRESHOLD_CHARS,
  straightQuoteInputs: ['command'],
  searchHint: 'Executes shell commands.',
  userFacingName: BASH_TOOL_META.userFacingName,
  isEnabled() {
    return bashToolAvailable()
  },
  get inputSchema() {
    return modelInputSchema()
  },
  get inputJSONSchema() {
    return getBashInputJSONSchema()
  },
  shellCommandOf(input) {
    return stringInputField(input, 'command')
  },
  isSearchOrReadCommand: BASH_TOOL_META.isSearchOrReadCommand,
  async prepare(input: BashToolInput) {
    await prepareBashReadOnly(input)
  },
  isReadOnly: BASH_TOOL_META.isReadOnly,
  isConcurrencySafe: BASH_TOOL_META.isReadOnly,
  async checkPermissions(input: BashToolInput, context: ToolUseContext) {
    return bashToolHasPermission(input, context.getAppState().toolPermissionContext)
  },
  preparePermissionMatcher,
  async description(input?: Partial<BashToolInput>) {
    return input?.description ?? 'Run a shell command'
  },
  async prompt(options) {
    await Promise.all([settleShellRecord(), settleLoginFiles()])
    return getSimplePrompt(new Set((options?.tools ?? []).map(tool => tool.name)))
  },
  getToolUseSummary: BASH_TOOL_META.getToolUseSummary,
  getActivityDescription: BASH_TOOL_META.getActivityDescription,
  async validateInput(input: BashToolInput) {
    const cwdRefusal = controlCharacterPathRefusal(input.cwd)
    if (cwdRefusal !== null) {
      return { result: false, message: cwdRefusal, errorCode: 1 }
    }
    if (input.command.trim() === '') {
      return { result: false, message: EMPTY_COMMAND_REFUSAL, errorCode: 1 }
    }
    const budgetRefusal = refuseMaxOutputChars(input.max_output_chars)
    if (budgetRefusal !== undefined) {
      return { result: false, message: budgetRefusal, errorCode: 2 }
    }
    return { result: true }
  },
  mapToolResultToToolResultBlockParam: mapResultToBlock,
  extractSearchText(output: Out) {
    return output.stderr ? `${output.stdout}\n${output.stderr}` : output.stdout
  },
})
