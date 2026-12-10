import { z } from 'zod/v4'
import type { ToolEffectOutcome, ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { controlCharacterPathRefusal } from '../../platform/files/path.js'
import { structureEnabled, STRUCTURE_SELECTS } from '../engines/structure/contracts.js'
import { getPreview } from '../engines/structure/store.js'
import * as path from 'node:path'

import { STRUCTURE_TOOL_META } from '../kit/meta/structure.js'
import { STRUCTURE_TOOL_NAME } from '../kit/names/structure.js'

const OPS = ['query', 'preview', 'apply', 'explain'] as const
const ACTIONS = ['replace', 'rename', 'remove', 'replace-import', 'replace-callee', 'set-value', 'insert-before', 'insert-after'] as const
const SELECT_LANE_EXTS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx']

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS),
    select: z.enum(STRUCTURE_SELECTS).optional().describe('query: node kind'),
    name: z.string().optional().describe('query: exact name or * glob'),
    callee: z.string().optional().describe('query call: dotted callee glob'),
    module: z.string().optional().describe('query import/export: module glob'),
    value: z.string().optional().describe('query string: literal substring'),
    within: z.string().optional().describe('query: ancestor kind or kind:name'),
    files: z.array(z.string()).optional().describe('query: project-relative globs (.js/.jsx/.mjs/.cjs/.ts/.mts/.cts/.tsx only)'),
    limit: z.number().optional().describe('query: max matches (default 50, max 200)'),
    queryId: z.string().optional().describe('preview/explain: sq-… id (default latest)'),
    matchIds: z.array(z.string()).optional().describe('preview: match subset (default all)'),
    replacement: z.string().optional().describe('preview replace/insert-before/insert-after: new text ($TEXT in replace is the original node; inserts land on their own line at the node boundary)'),
    to: z.string().optional().describe('preview rename/replace-callee: new name/callee (rename changes the token, not every symbol reference)'),
    newModule: z.string().optional().describe('preview replace-import: module specifier'),
    newValue: z.string().optional().describe('preview set-value: property value text'),
    previewId: z.string().optional().describe('apply: sp-… preview id'),
    matchId: z.string().optional().describe('explain: sm-… match id for AST ancestry'),
    action: z.enum(ACTIONS).optional().describe('preview: transform'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type ChangeViewData = {
  state: 'proposed' | 'applied'
  action: string
  files: {
    file: string
    hunks: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }[]
    omittedHunks?: number
    changedLines: number
  }[]
  matchCount?: number
  diagnostics?: { planned: number } | { clean: number; failed: number }
  refs: string[]
}

export type Output = {
  op: Input['op']
  result: string
  outcome: ToolEffectOutcome
  changedPaths?: string[]
  changeView?: ChangeViewData
}

export function changeViewSearchText(view: ChangeViewData): string {
  const parts: string[] = []
  for (const f of view.files) {
    parts.push(f.file)
    for (const hunk of f.hunks) {
      for (const line of hunk.lines) {
        parts.push(/^[+\- ]/.test(line) ? line.slice(1) : line)
      }
    }
  }
  return parts.join('\n')
}

export const StructureTool = listedTool({
  name: STRUCTURE_TOOL_NAME,
  searchHint: 'query JavaScript and TypeScript syntax and preview structural edits',
  searchKeywords: ['JS', 'TS', 'AST', 'node kind', 'previewed codemod', 'imports', 'calls', 'declarations', 'renames', 'import swaps'],
  capability: {
    intents: [
      'find JS/TS calls by dotted callee',
      'query declarations imports or exports by shape',
      'transform matching call expressions',
      'rewrite an import specifier everywhere',
      'rename a syntactic construct where lsp rename is unsuitable',
      'set a property value across JS/TS files',
    ],
    units: ['structural-mutation', 'code-intelligence'],
    class: 'mutation',
    operations: ['query', 'preview', 'apply', 'explain'],
    transaction: { kind: 'structure.apply', receipts: true },
    evidence: ['change', 'check'],
    resources: ['structure', 'receipt'],
    preview: true,
    cancellation: 'cooperative',
    latency: 'interactive',
    gate: 'MERCURY_STRUCTURE',
    conditions: ['a typescript compiler facility (workspace package or the vendored copy)'],
  },
  maxResultSizeChars: 60_000,
  async description() {
    return 'Structural source queries and previewed multi-file codemods over JS/TS/JSX/TSX'
  },
  async prompt() {
    return 'Query JS/TS/JSX/TSX syntax by node kind and preview targeted codemods. Queries return match ids; previews return plans without writing. Apply checks unchanged sources and valid syntax before writing atomically.'
  },
  userFacingName: STRUCTURE_TOOL_META.userFacingName,
  shouldDefer: true,
  straightQuoteInputs: ['name', 'callee', 'module', 'within', 'files', 'to', 'newModule'],
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isEnabled() {
    return structureEnabled()
  },
  isConcurrencySafe(input: Input) {
    return input?.op === 'query' || input?.op === 'explain'
  },
  isReadOnly: STRUCTURE_TOOL_META.isReadOnly,
  async checkPermissions(input: Input, context: ToolUseContext) {
    if (input.op !== 'apply') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    const preview = input.previewId ? getPreview(ownerFromToolUseContext(context), input.previewId) : undefined
    const leased = preview === undefined ? null : leaseDenialForWrite(preview.files.map(file => path.join(preview.root, file.file)))
    if (leased !== null) return leased
    const message = `Structure apply${input.previewId ? ` ${input.previewId}` : ''} (writes the previewed multi-file transformation)`
    return { behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } }
  },
  async validateInput(input: Input, context: ToolUseContext) {
    for (const file of input.files ?? []) {
      const pathRefusal = controlCharacterPathRefusal(file)
      if (pathRefusal !== null) return { result: false as const, message: pathRefusal, errorCode: 1 }
    }
    if (!structureEnabled()) {
      return { result: false as const, message: 'the structural plane is disabled (MERCURY_STRUCTURE=0)', errorCode: 1 }
    }
    if (input.op === 'query' && !input.select) {
      return { result: false as const, message: `query requires select: ${STRUCTURE_SELECTS.join(' · ')}`, errorCode: 1 }
    }
    if (input.op === 'query' && input.files?.length && input.files.every(glob => {
      const extension = /(\.[A-Za-z0-9]+)$/.exec(glob)?.[1]?.toLowerCase()
      return extension !== undefined && !SELECT_LANE_EXTS.includes(extension)
    })) {
      const searchOffered = context.options.tools.some(tool => tool.name === 'AstSearch')
      return {
        result: false as const,
        message: `Structure reads only .js .jsx .mjs .cjs .ts .mts .cts .tsx files, and every files glob here ends in another extension (${input.files.join(', ')})${searchOffered ? '. For another language call AstSearch with lang; a symbol by name is its declaration: {"pattern": "def process_order($$$ARGS): $$$BODY", "lang": "python"}.' : '; this session offers no structural search for other languages.'}`,
        errorCode: 1,
      }
    }
    if (input.op === 'preview' && !input.action) {
      return { result: false as const, message: 'preview requires action: replace · rename · remove · insert-before · insert-after · replace-import · replace-callee · set-value', errorCode: 1 }
    }
    if (input.op === 'apply' && !input.previewId) {
      return { result: false as const, message: 'apply requires previewId — the sp-… id a preview returned', errorCode: 1 }
    }
    if (input.op === 'explain' && !input.matchId) {
      return { result: false as const, message: 'explain requires matchId — an sm-… id from a query result', errorCode: 1 }
    }
    return { result: true as const }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  extractSearchText({ result, changeView }) {
    return changeView ? `${result}\n${changeViewSearchText(changeView)}` : result
  },
})
