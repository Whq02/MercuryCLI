import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

import { z } from 'zod/v4'

import type { Tool, ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { remoteSearchRoot } from '../../platform/remote-file-target/target.js'
import { checkReadPermissionForTool, checkUncPathPermission } from '../../permissions/rules/filesystem.js'
import { windowsPathNeedsPermission } from '../../permissions/rules/windowsPath.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { FILE_NOT_FOUND_CWD_NOTE } from '../../platform/files/file.js'
import { extractGlobBaseDirectory } from './globPattern.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { suggestPathUnderCwd } from '../../platform/files/file.js'
import { NUL_PATH_MESSAGE, controlCharacterPathRefusal, expandPath, hasNulByte } from '../../platform/files/path.js'
import { DESCRIPTION, GLOB_TOOL_NAME } from './prompt.js'
import { GLOB_TOOL_META } from '../kit/meta/glob.js'


function ignoredPathsLine(ignored: number): string {
  return `· ${ignored.toLocaleString('en-US')} ${ignored === 1 ? 'path' : 'paths'} under ignore rules not listed`
}

const inputSchema = z.strictObject({
  pattern: z.string().describe('The glob expression files must match'),
  path: z
    .string()
    .optional()
    .describe(
      'The directory to search; the current working directory when omitted.',
    ),
})

export type Input = z.infer<typeof inputSchema>

export type Output = {
  durationMs: number
  numFiles: number
  filenames: string[]
  truncated: boolean
  ignored?: number
  incomplete?: string
}

const outputSchema = z.object({
  durationMs: z.number(),
  numFiles: z.number(),
  filenames: z.array(z.string()),
  truncated: z.boolean(),
  ignored: z.number().optional(),
  incomplete: z.string().optional(),
})

export function searchRootFor(path?: string, pattern?: string): string {
  if (path) return expandPath(path)
  if (pattern && isAbsolute(pattern)) {
    const { baseDir } = extractGlobBaseDirectory(pattern)
    if (baseDir) return baseDir
  }
  return getCwd()
}

function globToolItself(): Tool {
  return GlobTool
}

export const GlobTool = listedTool({
  name: GLOB_TOOL_NAME,
  maxResultSizeChars: 100_000,
  straightQuoteInputs: ['pattern', 'path'],
  inputSchema,
  outputSchema,
  userFacingName: GLOB_TOOL_META.userFacingName,
  getToolUseSummary: GLOB_TOOL_META.getToolUseSummary,
  isReadOnly: GLOB_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return DESCRIPTION
  },
  isSearchOrReadCommand: GLOB_TOOL_META.isSearchOrReadCommand,
  getPath(input?: Partial<Input>) {
    const remote = remoteSearchRoot(input?.path, input?.pattern ?? '')
    if (remote !== null) return remote.root
    return searchRootFor(input?.path, input?.pattern)
  },
  async checkPermissions(input: Input, context: ToolUseContext) {
    const remote = remoteSearchRoot(input.path, input.pattern)
    if (remote !== null) {
      const { remotePermission } = await import('../../platform/remote-files/bridge.js')
      return remotePermission(GLOB_TOOL_NAME, remote.root, null, input, context, 'read')
    }
    const permissionContext = context.getAppState().toolPermissionContext
    if (input.path) {
      const pathUnc = checkUncPathPermission(input.path, permissionContext)
      if (pathUnc && pathUnc.behavior !== 'allow') return pathUnc
    }
    const patternUnc = checkUncPathPermission(input.pattern, permissionContext)
    if (patternUnc && patternUnc.behavior !== 'allow') return patternUnc
    const base = input.path ? expandPath(input.path) : getCwd()
    const literalTarget = expandPath(input.pattern, base)
    const literalDecision = checkReadPermissionForTool(
      { name: GLOB_TOOL_NAME, getPath: () => literalTarget },
      input,
      permissionContext,
    )
    if (literalDecision.behavior === 'deny') return literalDecision
    return checkReadPermissionForTool(globToolItself(), input, permissionContext)
  },
  async validateInput(input: Input, context: ToolUseContext) {
    if (hasNulByte(input.pattern)) {
      return { result: false, message: NUL_PATH_MESSAGE, errorCode: 1 }
    }
    const remote = remoteSearchRoot(input.path, input.pattern)
    if (remote !== null) {
      const control = controlCharacterPathRefusal(remote.root)
      if (control !== null) {
        return { result: false, message: control, errorCode: 1 }
      }
      const { remoteValidation } = await import('../../platform/remote-files/bridge.js')
      return remoteValidation(remote.root, null, 'read', 'Searching', context)
    }
    if (!input.path) {
      return { result: true }
    }
    const control = controlCharacterPathRefusal(input.path)
    if (control !== null) {
      return { result: false, message: control, errorCode: 1 }
    }
    if (windowsPathNeedsPermission(input.path)) {
      return { result: true }
    }
    const expanded = expandPath(input.path)
    try {
      const info = await stat(expanded)
      if (!info.isDirectory()) {
        return {
          result: false,
          message: `Path is not a directory: ${input.path}`,
          errorCode: 2,
        }
      }
    } catch (error) {
      if (isENOENT(error)) {
        let suggestion: string | undefined
        try {
          suggestion = await suggestPathUnderCwd(input.path)
        } catch (error) {
          passedOver(error)
        }
        const hint = suggestion ? ` Did you mean ${suggestion}?` : ''
        return {
          result: false,
          message: `Directory does not exist: ${input.path}. ${FILE_NOT_FOUND_CWD_NOTE} ${getCwd()}.${hint}`,
          errorCode: 1,
        }
      }
      throw error
    }
    return { result: true }
  },
  extractSearchText(output: Output) {
    return output.filenames.join('\n')
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    let content =
      output.filenames.length === 0
        ? 'No files found'
        : output.filenames.join('\n') +
          (output.truncated
            ? '\n(Results are truncated to a sample spread across top-level folders, each newest first. Consider using a more specific path or pattern.)'
            : '')
    if (output.ignored && output.ignored > 0) {
      content += `\n${ignoredPathsLine(output.ignored)}`
    }
    if (output.incomplete !== undefined) {
      content += `\n(INCOMPLETE SEARCH — ${output.incomplete})`
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content,
    }
  },
})
