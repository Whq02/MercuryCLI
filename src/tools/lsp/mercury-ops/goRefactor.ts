import { basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeWorkspaceEdit, type LspRangeLike, type WorkspaceEditLike } from '../../../integrations/lsp/workspaceEditApply.js'
import { uriToFilePath } from './shared.js'
import type { WireCodeAction } from './codeActions.js'

export function goSelection(action: WireCodeAction, intent: string): boolean {
  switch (intent) {
    case 'extractVariable': return action.kind === 'refactor.extract.variable'
    case 'extractMethod': return action.kind === 'refactor.extract.method'
    case 'extractFunction': return action.kind === 'refactor.extract.function'
    case 'inline': return action.kind === 'refactor.inline.call' || action.kind === 'refactor.inline.variable'
    case 'removeParameter': return action.kind === 'refactor.rewrite.removeUnusedParam'
    case 'moveParameterLeft': return action.kind === 'refactor.rewrite.moveParamLeft'
    case 'moveParameterRight': return action.kind === 'refactor.rewrite.moveParamRight'
    case 'moveSymbol': return action.kind === 'refactor.extract.toNewFile'
    default: return false
  }
}

export function goFile(source: string, target: string, range: LspRangeLike) {
  if (dirname(source) !== dirname(target) || !/^[^_.].*\.go$/.test(basename(target)) || source.endsWith('_test.go') !== target.endsWith('_test.go')) {
    throw new Error('gopls moves declarations to a new .go file in the same directory and package; keep the same _test.go status')
  }
  const transform = async (edit: WorkspaceEditLike): Promise<WorkspaceEditLike> => {
    const normalized = normalizeWorkspaceEdit(edit, { allowCreate: true })
    if (!normalized.ok) throw new Error(normalized.reason)
    const original = normalized.files.find(file => !file.create && uriToFilePath(file.uri) === source)
    const created = normalized.files.find(file => file.create && dirname(uriToFilePath(file.uri)) === dirname(source))
    if (normalized.files.length !== 2 || !original || !created?.edits.length) throw new Error('gopls did not produce a single new file in the source package')
    const uri = pathToFileURL(target).href
    return { changes: { [original.uri]: original.edits }, documentChanges: [{ kind: 'create', uri }, { textDocument: { uri, version: null }, edits: created.edits }] }
  }
  return { range, transform }
}
