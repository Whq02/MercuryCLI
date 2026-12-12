import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LspRangeLike, WorkspaceEditLike } from '../../../integrations/lsp/workspaceEditApply.js'
import { applyEditsToText, normalizeWorkspaceEdit } from '../../../integrations/lsp/workspaceEditApply.js'
import { rangeOf, withSyntax } from './refactorSyntax.js'
import { uriToFilePath } from './shared.js'

export async function rustModule(source: string, path: string, target: string, position: LspRangeLike['start']) {
  const file = basename(path, '.rs')
  const folder = ['lib', 'main', 'mod'].includes(file) ? dirname(path) : join(dirname(path), file)
  const name = basename(target, '.rs')
  if (target !== join(folder, `${name}.rs`) || !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) || name === '_') {
    throw new Error(`rust-analyzer extracts to a new child module, not across existing modules; use a path such as ${join(folder, 'helpers.rs')}`)
  }
  const identifier = await withSyntax('rust', `fn check() { ${name}; }`, root => {
    const statement = root.namedChildren[0]?.namedChildren.find(node => node.type === 'block')?.namedChildren[0]
    return statement?.type === 'expression_statement' && statement.namedChildren[0]?.type === 'identifier'
  })
  if (!identifier) throw new Error('choose a Rust module identifier, not a keyword')
  const decl = await withSyntax('rust', source, root => {
    const top = root.namedChildren
    const item = top.find(node => {
      const { start, end } = rangeOf(node)
      return (start.line < position.line || (start.line === position.line && start.character <= position.character)) &&
        (end.line > position.line || (end.line === position.line && end.character > position.character))
    })
    if (!item || !['function_item', 'struct_item', 'enum_item', 'const_item', 'type_item', 'trait_item', 'static_item'].includes(item.type)) {
      throw new Error('point at the declaration of a top-level function, type or constant')
    }
    for (let i = top.indexOf(item) - 1; i >= 0; i--) {
      const prior = top[i]!
      if (prior.type === 'attribute_item' || prior.text.startsWith('///') || prior.text.startsWith('/**')) throw new Error('the item has attached attributes or documentation; move them with the declaration using ChangeSet')
      if (prior.type !== 'line_comment' && prior.type !== 'block_comment') break
    }
    const symbol = item.namedChildren.find(n => n.type === 'identifier' || n.type === 'type_identifier')?.text
    const visibility = item.namedChildren.find(n => n.type === 'visibility_modifier')?.text
    if (!symbol || symbol === name || top.some(n => n.type === 'mod_item' && n.namedChildren.some(child => child.text === name))) throw new Error('choose a new child module name distinct from the declaration')
    if (visibility && visibility !== 'pub' && visibility !== 'pub(crate)') throw new Error('a scoped visibility can change meaning in a new module; use ChangeSet and check the visibility')
    return { range: rangeOf(item), symbol, visibility }
  })
  const transform = async (edit: WorkspaceEditLike): Promise<WorkspaceEditLike> => {
    const normalized = normalizeWorkspaceEdit(edit)
    if (!normalized.ok) throw new Error(normalized.reason)
    const changes: Record<string, typeof normalized.files[number]['edits']> = {}
    let body: string | undefined
    for (const f of normalized.files) {
      const edits = changes[f.uri] = f.edits
      for (const e of edits) {
        if (uriToFilePath(f.uri) === path && e.newText.startsWith('mod modname {') && e.newText.endsWith('}')) {
          if (body !== undefined || e.range.start.line !== decl.range.start.line || e.range.end.line !== decl.range.end.line) throw new Error('rust-analyzer did not isolate a single item')
          body = e.newText.slice('mod modname {'.length, -1).replace(/^\r?\n/, '').trimEnd() + '\n'
          const visibility = decl.visibility ?? 'pub(crate)'
          e.newText = `${visibility} mod ${name};` + (decl.visibility ? `\n${decl.visibility} use self::${name}::${decl.symbol};` : '')
        } else {
          e.newText = e.newText.replace(/\bmodname(?=::)/g, name)
        }
      }
    }
    if (!body) throw new Error('rust-analyzer did not return a new module; use a standalone item or ChangeSet')
    await withSyntax('rust', body, root => {
      if (!root.namedChildren.some(n => n.namedChildren.some(c => c.text === decl.symbol))) throw new Error('the new module does not contain the selected declaration')
    })
    const parent = applyEditsToText(source, normalized.files.filter(f => uriToFilePath(f.uri) === path).flatMap(f => f.edits))
    if (!parent.ok) throw new Error(parent.reason)
    await withSyntax('rust', parent.text, root => {
      if (!root.namedChildren.some(item => item.type === 'mod_item' && item.namedChildren.some(child => child.type === 'identifier' && child.text === name))) throw new Error('rust-analyzer did not produce a valid parent module declaration')
    })
    const uri = pathToFileURL(target).href
    const zero = { line: 0, character: 0 }
    return { changes, documentChanges: [{ kind: 'create', uri }, { textDocument: { uri, version: null }, edits: [{ range: { start: zero, end: zero }, newText: body }] }] }
  }
  return { range: decl.range, transform }
}
