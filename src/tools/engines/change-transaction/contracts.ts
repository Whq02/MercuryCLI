
import type { ToolEffect } from '../../kit/tool.js'
import type { OwnerKey } from '../../../engine/run-owner/ownerKey.js'

export const CHANGE_CONTRACT_VERSION = 1

export interface ChangeIntent {
  source: string
  operation: string
  targetPaths: string[]
  expectedAnchor?: string
  targetVersions?: { path: string; version: string }[]
}

export interface ChangeReceipt {
  version: typeof CHANGE_CONTRACT_VERSION
  seq: number
  id: string
  owner: OwnerKey
  toolName: string
  toolUseId: string | undefined
  startedAt: number
  completedAt: number
  intent: ChangeIntent
  effect: ToolEffect
}

const MUTATION_OPERATION_PREFIXES = [
  'file.',
  'notebook.',
  'lsp.rename',
  'lsp.codeAction',
  'lsp.pathRename',
  'lsp.moveSymbol',
  'lsp.fixDiagnostic',
  'lsp.formatDocument',
  'lsp.formatRange',
  'lsp.organizeImports',
  'structure.apply',
  'git.commit',
  'git.stage',
  'git.restore',
  'git.resolve',
] as const

function isMutationOperation(operation: string): boolean {
  return MUTATION_OPERATION_PREFIXES.some(p => operation.startsWith(p))
}

export function isReceiptShaped(effect: ToolEffect): boolean {
  return effect.changedPaths.length > 0 || isMutationOperation(effect.operation)
}

export { changeTransactionEnabled } from '../../../platform/text/lineAnchors.js'
