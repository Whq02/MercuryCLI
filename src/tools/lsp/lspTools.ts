import { z } from 'zod/v4'
import type { Tool } from '../kit/tool.js'
import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { isLspToolMounted } from '../../integrations/lsp/lspFacts.js'
import { getCwd } from '../../platform/files/cwd.js'
import { changeViewSearchText } from '../structure/StructureTool.js'
import type { MercuryLspOpOutput } from './mercuryOps.js'
import { LSP_DESCRIPTIONS, LSP_SEARCH_HINTS, LSP_TOOL_NAMES, type LspToolName } from '../kit/names/lsp.js'
import { LSP_TOOL_METAS } from '../kit/meta/lsp.js'
import { LSP_INPUT_JSON_SCHEMAS, lspInputSchema, type LspInput } from './schemas.js'

type LspChangeView = NonNullable<MercuryLspOpOutput['changeView']>
export type Output = {
  operation: string
  result: string
  filePath: string
  oldName?: string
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
  operation: z.string(), result: z.string(), filePath: z.string(), oldName: z.string().optional(),
  resultCount: z.number().optional(), fileCount: z.number().optional(), applied: z.boolean().optional(),
  outcome: z.enum(['succeeded', 'failed', 'no-change', 'indeterminate']).optional(),
  changeView: z.object({
    state: z.enum(['proposed', 'applied']), action: z.string(),
    files: z.array(z.object({ file: z.string(), hunks: z.array(z.object({ oldStart: z.number(), oldLines: z.number(), newStart: z.number(), newLines: z.number(), lines: z.array(z.string()) })), omittedHunks: z.number().optional(), changedLines: z.number() })), refs: z.array(z.string()),
  }).optional(),
  edits: z.array(z.object({ file: z.string(), range: z.object({ start: z.object({ line: z.number(), character: z.number() }), end: z.object({ line: z.number(), character: z.number() }) }), before: z.string(), after: z.string() })).optional(),
  omittedEdits: z.number().optional(), plan: z.string().optional(),
})

const STRAIGHT_QUOTES: Record<LspToolName, string[]> = { LspRead: ['filePath', 'query', 'paths'], LspRename: ['filePath', 'newName'], LspMoveSymbol: ['filePath', 'targetPath'], LspMoveFile: ['filePath', 'newPath'], LspCodeAction: ['filePath'], LspFormat: ['filePath'], LspRequest: ['filePath'] }

function makeLspTool(name: LspToolName): Tool {
  const meta = LSP_TOOL_METAS[name]
  const tool: Tool = listedTool({
    name, isLsp: true, shouldDefer: true,
    ...(name === 'LspRead' ? { keepEmptyInputs: ['filePath', 'paths'] } : {}),
    straightQuoteInputs: STRAIGHT_QUOTES[name], maxResultSizeChars: 100_000,
    inputSchema: lspInputSchema(name), inputJSONSchema: LSP_INPUT_JSON_SCHEMAS[name], outputSchema,
    searchHint: LSP_SEARCH_HINTS[name],
    isEnabled: isLspToolMounted,
    isReadOnly: meta.isReadOnly,
    isConcurrencySafe: (input: LspInput) => meta.isReadOnly(input),
    userFacingName: meta.userFacingName,
    getToolUseSummary: meta.getToolUseSummary,
    getActivityDescription: meta.getActivityDescription,
    getPath: (input?: LspInput) => input?.filePath || getCwd(),
    description: async () => LSP_DESCRIPTIONS[name],
    prompt: async () => LSP_DESCRIPTIONS[name],
    checkPermissions: listedCheck(name, 'checkPermissions'),
    validateInput: listedCheck(name, 'validateInput'),
    mapToolResultToToolResultBlockParam: (data: Output, toolUseID: string) => ({ tool_use_id: toolUseID, type: 'tool_result' as const, content: data.result }),
    extractSearchText: (data: Output) => data.changeView ? `${data.result}\n${changeViewSearchText(data.changeView)}` : data.result,
  } satisfies ListedToolDef)
  return tool
}

export const LSP_TOOL_BY_NAME = Object.fromEntries(LSP_TOOL_NAMES.map(name => [name, makeLspTool(name)])) as Record<LspToolName, Tool>
export const LSP_TOOLS = LSP_TOOL_NAMES.map(name => LSP_TOOL_BY_NAME[name])
