import { LSP_TOOL_NAMES, type LspToolName } from '../names/lsp.js'
import type { ToolMeta } from '../toolMeta.js'

export interface LspMetaInput {
  operation?: string
  paths?: string[]
  line?: number
  organizeImports?: boolean
  apply?: boolean
}

export function lspEngineOperation(name: LspToolName, input: LspMetaInput): string {
  switch (name) {
    case 'LspRead': return input.operation === 'diagnostics' && input.paths?.length ? 'workspaceDiagnostics' : input.operation ?? ''
    case 'LspRename': return 'rename'
    case 'LspMoveSymbol': return 'moveSymbol'
    case 'LspMoveFile': return 'pathRename'
    case 'LspCodeAction': return 'codeActions'
    case 'LspFormat': return input.organizeImports === true ? 'organizeImports' : input.line !== undefined ? 'formatRange' : 'formatDocument'
    case 'LspRequest': return 'rawRequest'
  }
}

export function lspWrites(name: LspToolName, input?: LspMetaInput): boolean {
  return name === 'LspRequest' || (name !== 'LspRead' && input?.apply === true)
}

function lspToolMeta(name: LspToolName): ToolMeta<LspMetaInput> {
  return {
    name,
    userFacingName: () => name,
    getToolUseSummary: input => name === 'LspRead' ? input?.operation ?? null : lspEngineOperation(name, input ?? {}),
    getActivityDescription: input => `Running ${name === 'LspRead' ? input?.operation ?? 'a language-server question' : name}`,
    isReadOnly: input => !lspWrites(name, input) && !(name === 'LspRead' && input?.operation === 'check'),
  }
}

export const LSP_TOOL_METAS = Object.fromEntries(
  LSP_TOOL_NAMES.map(name => [name, lspToolMeta(name)]),
) as Record<LspToolName, ToolMeta<LspMetaInput>>
