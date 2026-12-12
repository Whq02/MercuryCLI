import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { whichSync } from '../../../platform/processes/which.js'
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

function platformNames(): { os: Set<string>; arch: Set<string> } | undefined {
  try {
    let root = hostEnv().GOROOT
    if (!root) {
      const go = whichSync('go')
      if (!go) return undefined
      root = dirname(dirname(realpathSync(go)))
    }
    if (!isAbsolute(root)) return undefined
    let source: string
    try { source = readFileSync(join(root, 'src', 'internal', 'syslist', 'syslist.go'), 'utf8') }
    catch { source = readFileSync(join(root, 'src', 'go', 'build', 'syslist.go'), 'utf8') }
    function entries(table: RegExp): Set<string> {
      const body = table.exec(source)?.[1] ?? ''
      return new Set([...body.matchAll(/"([a-z0-9]+)"\s*:\s*true\b/g)].map(m => m[1]!))
    }
    const os = entries(/var\s+knownOS\s*=\s*map\[string\]bool\s*\{([^}]*)\}/i)
    const arch = entries(/var\s+knownArch\s*=\s*map\[string\]bool\s*\{([^}]*)\}/i)
    if (os.size && arch.size) return { os, arch }
  } catch {
    return undefined
  }
  return undefined
}

function filenameSuffix(path: string, names?: ReturnType<typeof platformNames>): string {
  const stem = basename(path).split('.', 1)[0]!.replace(/_test$/, '')
  const tail = stem.split('_').slice(1).slice(-2)
  if (!names) return tail.map(word => `_${word}`).join('')
  const last = tail.at(-1) ?? ''
  const prior = tail.at(-2) ?? ''
  if (names.os.has(prior) && names.arch.has(last)) return `_${prior}_${last}`
  return names.os.has(last) || names.arch.has(last) ? `_${last}` : ''
}

export function goFile(source: string, target: string, range: LspRangeLike) {
  if (dirname(source) !== dirname(target) || !/^[^_.].*\.go$/.test(basename(target)) || source.endsWith('_test.go') !== target.endsWith('_test.go')) {
    throw new Error('gopls moves declarations to a new .go file in the same directory and package; keep the same _test.go status')
  }
  const names = filenameSuffix(source) === filenameSuffix(target) ? undefined : platformNames()
  const suffix = filenameSuffix(source, names)
  if (suffix !== filenameSuffix(target, names)) throw new Error(`a different filename suffix can change the Go build; use a name such as helper${suffix}${source.endsWith('_test.go') ? '_test' : ''}.go`)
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
