import { stat } from 'node:fs/promises'
import { resolve as resolvePath, relative } from 'node:path'
import { z } from 'zod/v4'
import type { Tool, ToolUseContext } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { getLspServerManager, isLspToolMounted } from '../../integrations/lsp/serverManagerLifecycle.js'
import { lspCallKey, lspCallRefusal, lspCallSituation } from '../../integrations/lsp/failureLedger.js'
import { retryTimeWords } from '../../integrations/lsp/failureWords.js'
import { mercuryLspWriteOpsEnabled } from '../../integrations/lsp/mercuryLsp.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { controlCharacterPathRefusal, expandPath } from '../../platform/files/path.js'
import { checkReadPermissionForTool, checkWritePermissionForTool, leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { changeViewSearchText } from '../structure/StructureTool.js'
import type { MercuryLspOpOutput } from './mercuryOps.js'
import { LSP_DESCRIPTIONS, LSP_SEARCH_HINTS, LSP_TOOL_NAMES, type LspToolName } from '../kit/names/lsp.js'
import { LSP_TOOL_METAS, lspWrites } from '../kit/meta/lsp.js'
import { LSP_INPUT_JSON_SCHEMAS, lspInputSchema, readArguments, readArgumentError, type LspInput } from './schemas.js'

type LspChangeView = NonNullable<MercuryLspOpOutput['changeView']>
export type Output = {
  operation: string
  result: string
  filePath: string
  resultCount?: number
  fileCount?: number
  applied?: boolean
  outcome?: 'succeeded' | 'failed' | 'no-change' | 'indeterminate'
  changeView?: LspChangeView
  edits?: NonNullable<MercuryLspOpOutput['edits']>
  omittedEdits?: number
  plan?: string
}

const outputSchema = z.object({
  operation: z.string(), result: z.string(), filePath: z.string(),
  resultCount: z.number().optional(), fileCount: z.number().optional(), applied: z.boolean().optional(),
  outcome: z.enum(['succeeded', 'failed', 'no-change', 'indeterminate']).optional(),
  changeView: z.object({
    state: z.enum(['proposed', 'applied']), action: z.string(),
    files: z.array(z.object({ file: z.string(), hunks: z.array(z.object({ oldStart: z.number(), oldLines: z.number(), newStart: z.number(), newLines: z.number(), lines: z.array(z.string()) })), omittedHunks: z.number().optional(), changedLines: z.number() })), refs: z.array(z.string()),
  }).optional(),
  edits: z.array(z.object({ file: z.string(), range: z.object({ start: z.object({ line: z.number(), character: z.number() }), end: z.object({ line: z.number(), character: z.number() }) }), before: z.string(), after: z.string() })).optional(),
  omittedEdits: z.number().optional(), plan: z.string().optional(),
})

export function callTargets(input: LspInput): string[] {
  return [...new Set([input.filePath, ...(input.paths ?? []), input.targetPath, input.newPath].filter((path): path is string => !!path).map(path => expandPath(path)))]
}

export function refusalSubject(input: LspInput): string {
  const paths = callTargets(input).map(path => relative(getCwd(), path) || path)
  if (!paths.length) return 'a language server restarts'
  return `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''} changes or a language server restarts`
}

export function refusalWords(name: LspToolName, input: LspInput, refused: { count: number; summary: string; retryAt: number }): string {
  const what = name === 'LspRead' ? input.operation : name
  const meanwhile = name === 'LspRead' ? 'answer it with Read or Grep, or fix the cause above.' : 'make the change with Edit, or fix the cause above.'
  return `Not tried: this ${what} call failed ${refused.count} times in a row with nothing it depends on changed (last: ${refused.summary}). It will be sent again once ${refusalSubject(input)}, or after ${retryTimeWords(refused.retryAt)}. Until then, ${meanwhile}`
}

async function validateInput(name: LspToolName, input: LspInput) {
  const refuse = (message: string, errorCode = 3) => ({ result: false as const, message, errorCode })
  for (const path of [input.filePath, ...(input.paths ?? []), input.targetPath, input.newPath]) {
    const pathRefusal = controlCharacterPathRefusal(path)
    if (pathRefusal !== null) return refuse(pathRefusal, 1)
  }
  if (name === 'LspRead') {
    const error = readArgumentError(input)
    if (error) return refuse(error)
  }
  if (name === 'LspFormat') {
    if ((input.line === undefined) !== (input.endLine === undefined)) return refuse('LspFormat formats lines line through endLine: give both, or neither to format the whole file. Nothing was sent to a language server.')
    if (input.line !== undefined && input.endLine! < input.line) return refuse(`endLine (${input.endLine}) comes before line (${input.line}); the range is line through endLine. Nothing was sent to a language server.`)
    if (input.organizeImports === true && input.line !== undefined) return refuse('organizeImports works on the whole file; drop line and endLine. Nothing was sent to a language server.')
  }
  const filePath = input.filePath
  if (filePath) {
    if (name === 'LspMoveFile' && resolvePath(expandPath(filePath)) === resolvePath(expandPath(input.newPath ?? ''))) return refuse('newPath is the same path as filePath; give the new location. Nothing was moved.')
    if (!filePath.startsWith('\\\\') && !filePath.startsWith('//')) {
      try {
        const stats = await stat(expandPath(filePath))
        const directoryAllowed = name === 'LspMoveFile' || (name === 'LspRead' && input.operation === 'diagnostics')
        if (stats.isDirectory() && !directoryAllowed) return refuse(`${filePath} is a directory; ${name === 'LspRead' ? input.operation : name} reads one file. Nothing was sent to a language server.`, 2)
        if (!stats.isFile() && !stats.isDirectory()) return refuse(`${filePath} is not a regular file. Nothing was sent to a language server.`, 2)
      } catch (err) {
        if (isENOENT(err)) {
          if (name === 'LspMoveFile') return refuse(`${filePath} does not exist; LspMoveFile moves an existing file or directory. Nothing was moved.`, 1)
          return refuse(name === 'LspRead' ? `${filePath} does not exist. ${input.operation} needs an existing file; Glob finds a file by name. Nothing was sent to a language server.` : `${filePath} does not exist. ${name} needs the file it works on; Glob finds a file by name. Nothing was sent to a language server.`, 1)
        }
        return refuse(`Cannot access ${filePath}: ${err instanceof Error ? err.message : String(err)}. Nothing was sent to a language server.`, 4)
      }
    }
  }
  const key = lspCallKey(name === 'LspRead' ? input.operation ?? '' : name, input)
  const situation = await lspCallSituation(callTargets(input), getLspServerManager())
  const refused = lspCallRefusal(key, situation)
  return refused ? refuse(refusalWords(name, input, refused)) : { result: true as const }
}

const STRAIGHT_QUOTES: Record<LspToolName, string[]> = { LspRead: ['filePath', 'query', 'paths'], LspRename: ['filePath', 'newName'], LspMoveSymbol: ['filePath', 'targetPath'], LspMoveFile: ['filePath', 'newPath'], LspCodeAction: ['filePath'], LspFormat: ['filePath'], LspRequest: ['filePath'] }

export function scopedLspInput(name: LspToolName, input: LspInput): LspInput {
  return name === 'LspRead' ? readArguments(input) : input
}

function makeLspTool(name: LspToolName): Tool {
  const scoped = (input: LspInput): LspInput => scopedLspInput(name, input)
  const writes = (input?: LspInput): boolean => lspWrites(name, input)
  const meta = LSP_TOOL_METAS[name]
  const tool: Tool = listedTool({
    name, isLsp: true, shouldDefer: true,
    straightQuoteInputs: STRAIGHT_QUOTES[name], maxResultSizeChars: 100_000,
    inputSchema: lspInputSchema(name), inputJSONSchema: LSP_INPUT_JSON_SCHEMAS[name], outputSchema,
    searchHint: LSP_SEARCH_HINTS[name],
    isEnabled: isLspToolMounted,
    isReadOnly: meta.isReadOnly,
    isConcurrencySafe: (input: LspInput) => !writes(input),
    userFacingName: meta.userFacingName,
    getToolUseSummary: meta.getToolUseSummary,
    getActivityDescription: meta.getActivityDescription,
    getPath: (input?: LspInput) => input?.filePath || getCwd(),
    description: async () => LSP_DESCRIPTIONS[name],
    prompt: async () => LSP_DESCRIPTIONS[name],
    async checkPermissions(input: LspInput, context: ToolUseContext) {
      const permissionContext = context.getAppState().toolPermissionContext
      if (writes(input) && !mercuryLspWriteOpsEnabled()) return {
        behavior: 'deny' as const,
        message: `${name} writes are disabled (MERCURY_LSP is off).`,
        decisionReason: { type: 'other' as const, reason: 'Language-service writes disabled by configuration' },
      }
      if (writes(input)) return leaseDenialForWrite(callTargets(input)) ?? checkWritePermissionForTool(tool, input, permissionContext)
      const own = scoped(input)
      const paths = name === 'LspRead' ? [own.filePath, ...(own.paths ?? [])].filter((path): path is string => !!path) : [own.filePath || getCwd()]
      const checks = await Promise.all((paths.length ? [...new Set(paths)] : [getCwd()]).map(filePath => checkReadPermissionForTool(tool, { filePath }, permissionContext)))
      const denied = checks.find(check => check.behavior === 'deny')
      if (denied) return denied
      const asks = checks.filter(check => check.behavior === 'ask')
      if (asks.length) return { ...asks[0]!, message: asks.map(check => check.message).join('\n') }
      return { behavior: 'allow' as const, updatedInput: input }
    },
    validateInput: async (input: LspInput) => validateInput(name, scoped(input)),
    mapToolResultToToolResultBlockParam: (data: Output, toolUseID: string) => ({ tool_use_id: toolUseID, type: 'tool_result' as const, content: data.result }),
    extractSearchText: (data: Output) => data.changeView ? `${data.result}\n${changeViewSearchText(data.changeView)}` : data.result,
  } satisfies ListedToolDef)
  return tool
}

export const LSP_TOOL_BY_NAME = Object.fromEntries(LSP_TOOL_NAMES.map(name => [name, makeLspTool(name)])) as Record<LspToolName, Tool>
export const LSP_TOOLS = LSP_TOOL_NAMES.map(name => LSP_TOOL_BY_NAME[name])
