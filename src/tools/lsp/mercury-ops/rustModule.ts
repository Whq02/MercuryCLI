import { access, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { foldDriveCase } from '../../../platform/host-os/paths.js'
import type { LspRangeLike, LspTextEditLike, WorkspaceEditLike } from '../../../integrations/lsp/workspaceEditApply.js'
import type { TSNode } from '../../../platform/grammars/grammarFacility.js'
import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import { withSyntax } from './refactorSyntax.js'
import { displayPathFor, IGNORED_WALK_DIRS, uriToFilePath } from './shared.js'
import type { OpEnv } from './types.js'

type Position = LspRangeLike['start']
type Link = { uri?: string; range?: LspRangeLike; targetUri?: string; targetRange?: LspRangeLike; targetSelectionRange?: LspRangeLike }
type Scope = string[] | 'pub'
type Segment = { name: string; visibility: string }
type DeclaredModule = Segment & { file: string; at: number }
type Edit = { start: number; end: number; text: string }
type Qualifier = { start: number; first: number; last: number; global: boolean; plain: boolean }
type Removal = { edits: Edit[]; keep?: string }
type Binding = { name?: string; path: string; at: number; removal: Removal; whole: Edit; private: boolean; within: [number, number] }
type Place = { uses: Array<[number, number]>; start: number; indent: string; parent: number; glob: boolean }
type Reference = { at: number; scope: number; inert: boolean; qualifier?: Qualifier; use?: { tail: string; visibility: string; attributes: string; binds: boolean; container: [number, number]; removal: Removal } }
type Survey = { references: Reference[]; places: Map<number, Place>; names: Map<string, string>; namesakes: number[]; place: number }
type Field = { name: string; visibility?: TSNode; at: number; start: number; end: number }

const ITEMS = ['function_item', 'struct_item', 'enum_item', 'const_item', 'type_item', 'trait_item', 'static_item']
const BINDERS = [...ITEMS, 'union_item', 'mod_item', 'macro_definition', 'extern_crate_declaration']
const IDENTIFIER = /^(?:r#)?[A-Za-z_][A-Za-z0-9_]*$/

function offsetAt(text: string, position: Position): number {
  let start = 0
  for (let line = 0; line < position.line; line++) {
    const next = text.indexOf('\n', start)
    if (next < 0) return text.length
    start = next + 1
  }
  return Math.min(start + position.character, text.length)
}

function positionAt(text: string, offset: number): Position {
  const before = text.slice(0, offset)
  return { line: before.split('\n').length - 1, character: offset - before.lastIndexOf('\n') - 1 }
}

function nodeAt(root: TSNode, offset: number): TSNode {
  let node = root
  for (;;) {
    const child = node.children.find(c => c.startIndex <= offset && offset < c.endIndex)
    if (!child) return node
    node = child
  }
}

function enclosing(node: TSNode, ...types: string[]): TSNode | undefined {
  for (let up = node.parent; up; up = up.parent) if (types.includes(up.type)) return up
  return undefined
}

const is = (a: TSNode | null | undefined, b: TSNode | null | undefined) => !!a && !!b && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type
const named = (node: TSNode) => node.namedChildren.filter(child => !child.type.endsWith('comment'))
const nameOf = (node: TSNode) => BINDERS.includes(node.type) ? node.namedChildren.find(n => n.type === 'identifier' || n.type === 'type_identifier') : undefined
const visibilityOf = (node: TSNode) => node.namedChildren.find(n => n.type === 'visibility_modifier')
const lineEnd = (text: string, offset: number) => text.indexOf('\n', offset) < 0 ? text.length : text.indexOf('\n', offset) + 1
const indentAt = (text: string, offset: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))![0]
const pathOf = (module: string[]) => ['crate', ...module].join('::')
const same = (a: Scope | undefined, b: Scope) => a !== undefined && (a === 'pub' || b === 'pub' ? a === b : a.join('::') === b.join('::'))
const covers = (outer: Scope, inner: Scope) => outer === 'pub' || (inner !== 'pub' && outer.length <= inner.length && outer.every((word, i) => inner[i] === word))
const compact = (path: string) => path.replace(/\s*::\s*/g, '::').replace(/\s+/g, ' ').trim()
const methods = (text: string) => new Set([...text.matchAll(/\.\s*((?:r#)?[A-Za-z_][A-Za-z0-9_]*)\s*(?:::\s*<[^>]*>\s*)?\(/g)].map(match => match[1]!))
const holder = (node: TSNode, ...types: string[]) => types.includes(node.type) ? node : enclosing(node, ...types)

function enclosingModules(node: TSNode | null) {
  const chain: Array<Segment & { at: number }> = []
  for (let up = node; up; up = up.parent) if (up.type === 'mod_item') {
    const name = nameOf(up)!
    chain.unshift({ name: name.text, visibility: visibilityOf(up)?.text ?? '', at: name.startIndex })
  }
  return chain
}

function moduleItem(node: TSNode | null) {
  return node && (node.parent?.type === 'source_file' || node.parent?.parent?.type === 'mod_item') ? nameOf(node) : undefined
}

function scopeOf(visibility: string, module: string[]): Scope | undefined {
  const text = visibility.trim()
  if (text === '') return module
  if (text === 'pub') return 'pub'
  const words = /^pub\s*\(\s*(?:in\s+)?([\w:\s]+?)\s*\)$/.exec(text)?.[1]?.split('::').map(word => word.trim())
  if (!words) return undefined
  const scope = words[0] === 'crate' ? [] : [...module]
  for (const word of words[0] === 'crate' ? words.slice(1) : words) {
    if (word === 'super') {
      if (!scope.length) return undefined
      scope.pop()
    } else if (word !== 'self') scope.push(word)
  }
  return scope
}

function common(a: Scope, b: Scope): Scope {
  if (a === 'pub' || b === 'pub') return 'pub'
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return a.slice(0, i)
}

function spell(scope: Scope, module: string[]): string {
  if (scope === 'pub') return 'pub'
  if (scope.length === module.length) return ''
  if (scope.length === 0) return 'pub(crate)'
  if (scope.length === module.length - 1) return 'pub(super)'
  return `pub(in ${pathOf(scope)})`
}

function reach(path: Segment[]): Scope {
  let scope: Scope = 'pub'
  path.forEach((segment, i) => {
    const parent = path.slice(0, i).map(s => s.name)
    const declared = scopeOf(segment.visibility, parent) ?? parent
    if (scope === 'pub' || (declared !== 'pub' && declared.length > scope.length)) scope = declared
  })
  return scope
}

function absolute(path: string, module: string[], local: (name: string) => boolean): string {
  const head = /^(?:(?:self|super)\s*::\s*)+/.exec(path)?.[0]
  if (head) {
    const ups = (head.match(/super/g) ?? []).length
    return ups > module.length ? path : `${pathOf(module.slice(0, module.length - ups))}::${path.slice(head.length)}`
  }
  return local(/^(?:r#)?\w+/.exec(path)?.[0] ?? '') ? `${pathOf(module)}::${path}` : path
}

function cut(text: string, start: number, end: number, pending: readonly Edit[] = []): Edit {
  const from = text.lastIndexOf('\n', start - 1) + 1
  if (text.slice(from, start).trim() !== '' || text.slice(end, lineEnd(text, end)).trim() !== '') return { start, end, text: '' }
  let to = lineEnd(text, end)
  const before = from === 0 ? '' : text.slice(text.lastIndexOf('\n', from - 2) + 1, from)
  const after = text.slice(to, lineEnd(text, to))
  if (before.trim() === '' && after.trim() === '') {
    if (to < text.length) to = lineEnd(text, to)
    else if (from > 0 && !pending.some(edit => edit.end === from)) return { start: from - before.length, end: to, text: '' }
  }
  return { start: from, end: to, text: '' }
}

function insertion(text: string, at: number, indent: string, lines: string[]): Edit {
  const previous = text.slice(text.lastIndexOf('\n', at - 2) + 1, at)
  const next = text.slice(at, lineEnd(text, at))
  const open = at === 0 || previous.trim() === '' || previous.trimEnd().endsWith('{')
  const close = at === text.length || next.trim() === '' || next.trim().startsWith('}')
  return { start: at, end: at, text: (open ? '' : '\n') + lines.map(line => line.split('\n').map(part => `${indent}${part}\n`).join('')).join('\n') + (close ? '' : '\n') }
}

function qualifierBefore(text: string, at: number): Qualifier | undefined {
  const chain = /(?:::\s*)?(?:(?:r#)?[A-Za-z_][A-Za-z0-9_]*\s*::\s*)+$/.exec(text.slice(Math.max(0, at - 400), at))?.[0]
  if (!chain) return undefined
  const start = at - chain.length
  const words = [...chain.matchAll(/(?:r#)?[A-Za-z_][A-Za-z0-9_]*/g)]
  return { start, first: start + words[0]!.index, last: start + words.at(-1)!.index, global: chain.startsWith('::'), plain: !['crate', 'self', 'super'].includes(words[0]![0]) }
}

function attributesOf(node: TSNode): TSNode[] {
  const siblings = node.parent?.children ?? []
  const found: TSNode[] = []
  for (let i = siblings.findIndex(sibling => is(sibling, node)) - 1; i >= 0 && siblings[i]!.type === 'attribute_item'; i--) found.unshift(siblings[i]!)
  return found
}

function removal(text: string, declaration: TSNode, element: TSNode): Removal {
  const start = attributesOf(declaration)[0]?.startIndex ?? declaration.startIndex
  const list = element.parent
  if (list?.type !== 'use_list') return { edits: [cut(text, start, declaration.endIndex)] }
  const members = named(list)
  if (members.length === 1) return removal(text, declaration, list.parent?.type === 'scoped_use_list' ? list.parent : list)
  const other = members.find(member => !is(member, element))!
  if (members.length === 2 && other.type !== 'self') {
    if (!is(list.parent, named(declaration).at(-1))) return { edits: [{ start: list.startIndex, end: list.endIndex, text: other.text }] }
    return { edits: [cut(text, start, declaration.endIndex)], keep: text.slice(start, list.startIndex) + other.text + text.slice(list.endIndex, declaration.endIndex) }
  }
  const tokens = list.children
  const at = tokens.findIndex(token => is(token, element))
  const after = tokens[at + 1]
  const next = tokens[at + 2]
  if (after?.type === ',' && next && next.type !== '}') return { edits: [{ start: element.startIndex, end: next.startIndex, text: '' }] }
  if (after?.type === ',') return { edits: [{ start: tokens[at - 1]!.endIndex, end: after.endIndex, text: '' }] }
  return { edits: [{ start: tokens[at - 2]!.endIndex, end: element.endIndex, text: '' }] }
}

function bindings(text: string, declaration: TSNode): Binding[] {
  const found: Binding[] = []
  const visibility = visibilityOf(declaration)?.text ?? ''
  const within: [number, number] = [declaration.startIndex, declaration.endIndex]
  const whole = cut(text, attributesOf(declaration)[0]?.startIndex ?? declaration.startIndex, declaration.endIndex)
  const add = (name: string | undefined, path: string, at: number, element: TSNode) =>
    found.push({ name, path, at, removal: removal(text, declaration, element), whole, private: visibility === '', within })
  const join = (prefix: string, path: string) => prefix ? `${prefix}::${path}` : path
  const last = (node: TSNode): TSNode => node.type === 'scoped_identifier' ? last(node.namedChildren.at(-1)!) : node
  const visit = (node: TSNode, prefix: string, before?: TSNode) => {
    if (node.type === 'use_as_clause') {
      const [path, alias] = named(node)
      add(alias!.text === '_' ? undefined : alias!.text, `${join(prefix, path!.text)} as ${alias!.text}`, last(path!).startIndex, node)
    } else if (node.type === 'scoped_use_list') {
      const path = named(node).find(child => child.type !== 'use_list')
      for (const child of named(named(node).find(c => c.type === 'use_list')!)) visit(child, join(prefix, path?.text ?? ''), path ? last(path) : before)
    } else if (node.type === 'use_list') {
      for (const child of named(node)) visit(child, prefix, before)
    } else if (node.type === 'use_wildcard') {
      add(undefined, join(prefix, node.text), node.startIndex, node)
    } else if (node.type === 'self') {
      if (before) add(before.text, prefix, before.startIndex, node)
    } else {
      add(last(node).text, join(prefix, node.text), last(node).startIndex, node)
    }
  }
  const argument = named(declaration).find(child => child.type !== 'visibility_modifier')
  if (argument) visit(argument, '')
  return found
}

function places(root: TSNode, text: string): Map<number, Place> {
  const found = new Map<number, Place>()
  const uses = (body: TSNode) => body.namedChildren.filter(n => n.type === 'use_declaration').map((n): [number, number] => [n.startIndex, lineEnd(text, n.endIndex)])
  const leading = root.namedChildren.filter((n, i) => root.namedChildren.slice(0, i + 1).every(m => m.type === 'inner_attribute_item' || /^(?:\/\/!|\/\*!)/.test(m.text)))
  found.set(-1, { uses: uses(root), start: leading.length ? lineEnd(text, leading.at(-1)!.endIndex) : 0, indent: '', parent: -1, glob: false })
  const walk = (node: TSNode) => {
    for (const child of node.namedChildren) {
      const body = child.type === 'mod_item' ? child.namedChildren.find(n => n.type === 'declaration_list') : undefined
      const first = body && named(body)[0]
      if (body) found.set(child.startIndex, { uses: uses(body), start: lineEnd(text, body.startIndex), indent: first ? indentAt(text, first.startIndex) : `${indentAt(text, child.startIndex)}    `, parent: enclosing(child, 'mod_item')?.startIndex ?? -1, glob: body.namedChildren.some(n => n.type === 'use_declaration' && /^use\s+super\s*::\s*\*\s*;$/.test(n.text)) })
      walk(child)
    }
  }
  walk(root)
  return found
}

function survey(root: TSNode, text: string, name: string, offsets: number[]): Survey {
  const references = offsets.map((at): Reference => {
    const token = nodeAt(root, at)
    const scope = enclosing(token, 'mod_item')?.startIndex ?? -1
    const inert = token.type.endsWith('comment') || !!enclosing(token, 'line_comment', 'block_comment', 'macro_definition')
    const declaration = enclosing(token, 'use_declaration')
    if (!declaration) return { at, scope, inert, qualifier: inert ? undefined : qualifierBefore(text, at) }
    let element = token
    while (element.parent && !is(element.parent, declaration) && element.parent.type !== 'use_list') element = element.parent
    const prefixes: TSNode[] = []
    for (let node: TSNode | null = token; node && !is(node, declaration); node = node.parent) {
      const holder: TSNode | null = node.parent
      if (holder?.type === 'scoped_identifier' && is(holder.namedChildren.at(-1), node) && holder.namedChildren.length > 1) prefixes.push(holder.namedChildren[0]!)
      if (holder?.type === 'use_list' && holder.parent?.type === 'scoped_use_list' && named(holder.parent).length > 1) prefixes.push(named(holder.parent)[0]!)
    }
    const lastOf = (node: TSNode): TSNode => node.namedChildren.length ? lastOf(node.namedChildren.at(-1)!) : node
    const firstOf = (node: TSNode): TSNode => node.namedChildren.length ? firstOf(node.namedChildren[0]!) : node
    const argument = named(declaration).find(child => child.type !== 'visibility_modifier')!
    const [innermost, outermost] = [prefixes[0], prefixes.at(-1)]
    const qualifier = innermost && outermost
      ? { start: firstOf(outermost).startIndex, first: firstOf(outermost).startIndex, last: lastOf(innermost).startIndex, global: argument.text.startsWith('::'), plain: !['crate', 'self', 'super'].includes(firstOf(outermost).type) }
      : undefined
    const container = declaration.parent ?? root
    return {
      at, scope, inert: false, qualifier,
      use: {
        tail: text.slice(token.startIndex, element.endIndex),
        visibility: visibilityOf(declaration)?.text ?? '',
        attributes: attributesOf(declaration).map(node => `${node.text}\n`).join(''),
        binds: bindings(text, declaration).some(binding => binding.name === name && element.startIndex <= binding.at && binding.at < element.endIndex),
        container: [container.startIndex, container.endIndex],
        removal: removal(text, declaration, element),
      },
    }
  })
  const names = new Map<string, string>()
  for (const node of root.namedChildren) {
    if (node.type === 'use_declaration') for (const binding of bindings(text, node)) {
      if (binding.name && !offsets.includes(binding.at)) names.set(binding.name, binding.path)
    } else if (nameOf(node)) names.set(nameOf(node)!.text, '')
  }
  const namesakes: number[] = []
  const walk = (node: TSNode) => {
    if ((node.type === 'identifier' || node.type === 'type_identifier') && node.text === name && !offsets.includes(node.startIndex) && !enclosing(node, 'macro_definition')) namesakes.push(node.startIndex)
    for (const child of node.namedChildren) walk(child)
  }
  walk(root)
  const top = named(root)
  const tests = top.at(-1)?.type === 'mod_item' ? top.findIndex((node, i) => i < top.length - 1 && top.slice(i, -1).every(n => n.type === 'attribute_item') && top.slice(i, -1).some(n => /^#\[cfg\(test\)\]$/.test(n.text))) : -1
  return { references, places: places(root, text), names, namesakes, place: tests >= 0 ? text.lastIndexOf('\n', top[tests]!.startIndex - 1) + 1 : text.length }
}

function macroMentions(root: TSNode, name: string, references: number[]): { calls: number[]; bodies: number[] } {
  const calls: number[] = []
  const bodies: number[] = []
  const walk = (node: TSNode, call?: TSNode) => {
    const inside = node.type === 'macro_invocation' ? node : call
    if (node.type === 'identifier' && node.text === name && enclosing(node, 'token_tree')) {
      if (enclosing(node, 'macro_definition')) bodies.push(node.startIndex)
      else if (inside && !references.includes(node.startIndex) && !calls.includes(inside.startIndex)) calls.push(inside.startIndex)
    }
    for (const child of node.namedChildren) walk(child, inside)
  }
  walk(root)
  return { calls, bodies }
}

async function rustFiles(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'target' && !IGNORED_WALK_DIRS.has(entry.name)) found.push(...await rustFiles(path))
    else if (entry.isFile() && entry.name.endsWith('.rs')) found.push(path)
  }
  return found
}

function fieldsOf(struct: TSNode): Field[] {
  const found: Field[] = []
  for (const list of struct.namedChildren) {
    if (list.type === 'field_declaration_list') for (const field of list.namedChildren.filter(n => n.type === 'field_declaration')) found.push({ name: field.namedChildren.find(n => n.type === 'field_identifier')?.text ?? '', visibility: visibilityOf(field), at: field.startIndex, start: field.startIndex, end: field.endIndex })
    if (list.type === 'ordered_field_declaration_list') {
      let pending: TSNode | undefined
      for (const child of named(list)) {
        if (child.type === 'visibility_modifier') pending = child
        else if (child.type !== 'attribute_item') {
          found.push({ name: String(found.length), visibility: pending, at: child.startIndex, start: (pending ?? child).startIndex, end: child.endIndex })
          pending = undefined
        }
      }
    }
  }
  return found
}

function inaccessibleMembers(root: TSNode, definitions: ReadonlyMap<number, boolean>, filePath: string[], source: string[], target: string[]): string[] {
  return [...definitions].flatMap(([offset, whole]) => {
    const node = nodeAt(root, offset)
    const module = [...filePath, ...enclosingModules(node.parent).map(segment => segment.name)]
    const unseen = (visibility: string) => !covers(scopeOf(visibility, module) ?? module, target)
    const declared = moduleItem(node.parent)
    if (declared && declared.startIndex === offset && !same(module, source) && unseen(visibilityOf(node.parent!)?.text ?? '')) return [pathOf([...module, declared.text])]
    const struct = holder(node, 'struct_item')
    if (struct) {
      const fields = nameOf(struct)?.startIndex === offset ? whole ? fieldsOf(struct) : [] : fieldsOf(struct).filter(field => field.start <= offset && offset < field.end)
      return fields.filter(field => unseen(field.visibility?.text ?? '')).map(field => `${nameOf(struct)?.text}.${field.name}`)
    }
    const member = holder(node, 'function_item', 'const_item', 'type_item')
    const impl = member?.parent?.type === 'declaration_list' ? member.parent.parent : undefined
    if (!member || impl?.type !== 'impl_item' || impl.children.some(child => child.type === 'for') || !unseen(visibilityOf(member)?.text ?? '')) return []
    return [`${named(impl).find(child => child.type !== 'type_parameters')?.text}::${nameOf(member)?.text}`]
  })
}

function readItem(root: TSNode, text: string, offset: number) {
  const top = root.namedChildren
  const node = top.find(n => n.startIndex <= offset && offset < n.endIndex)
  const name = node && ITEMS.includes(node.type) ? nameOf(node) : undefined
  if (!node || !name) throw new Error('point at the declaration of a top-level function, type or constant')
  let start = node.startIndex
  for (let i = top.indexOf(node) - 1; i >= 0; i--) {
    const prior = top[i]!
    if (!['attribute_item', 'line_comment', 'block_comment'].includes(prior.type) || /^(?:\/\/!|\/\*!)/.test(prior.text) || text.slice(prior.endIndex, start).split('\n').length > 2) break
    start = prior.startIndex
  }
  const modifier = (found: TSNode | undefined, at: number) => found
    ? { text: found.text, start: found.startIndex, end: found.endIndex + /^\s*/.exec(text.slice(found.endIndex))![0].length }
    : { text: '', start: at, end: at }
  const fields = node.type === 'struct_item' ? fieldsOf(node).map(field => modifier(field.visibility, field.at)) : []
  const words: Array<{ word: string; at: number; root: boolean }> = []
  const relative: Array<{ start: number; end: number; ups: number }> = []
  const macros: Array<[number, number]> = []
  const members = new Map<number, boolean>()
  const walk = (child: TSNode) => {
    if (child.type === 'macro_invocation') macros.push([child.startIndex, child.endIndex])
    if ((child.type === 'identifier' || child.type === 'type_identifier') && !is(child, name)) words.push({ word: child.text, at: child.startIndex, root: !/(?:::|(?<!\.)\.)\s*$/.test(text.slice(Math.max(start, child.startIndex - 64), child.startIndex)) })
    const last = (parent: TSNode | null) => !!parent && is(named(parent).at(-1), child)
    if (child.type === 'field_identifier' || child.type === 'shorthand_field_identifier' || (child.parent?.type === 'field_expression' && last(child.parent)) || (child.parent?.type === 'scoped_identifier' && last(child.parent))) members.set(child.startIndex, members.get(child.startIndex) ?? false)
    if (child.parent?.type === 'token_tree' && ['identifier', 'integer_literal', 'type_identifier'].includes(child.type)) {
      const constructor = /^\s*[({]/.test(text.slice(child.endIndex))
      if (constructor || /(?:\.|::)\s*$/.test(text.slice(start, child.startIndex))) members.set(child.startIndex, constructor)
    }
    const head = ['call_expression', 'struct_expression', 'tuple_struct_pattern'].includes(child.type) ? named(child)[0] : undefined
    const built = head && (head.type.startsWith('scoped') ? named(head).at(-1) : head)
    if (built && (built.type === 'identifier' || built.type === 'type_identifier')) members.set(built.startIndex, true)
    if ((child.type === 'self' || child.type === 'super') && !enclosing(child, 'visibility_modifier')) {
      const run = /^(?:self|super)(?:\s*::\s*super)*\s*::/.exec(text.slice(child.startIndex))?.[0]
      if (run && !/::\s*$/.test(text.slice(start, child.startIndex)) && !relative.some(r => r.start <= child.startIndex && child.startIndex < r.end)) relative.push({ start: child.startIndex, end: child.startIndex + run.length, ups: (run.match(/super/g) ?? []).length })
    }
    for (const grand of child.children) walk(grand)
  }
  walk(node)
  const items = new Map<string, { visibility: string; at: number }>()
  const imports: Binding[] = []
  let children = false
  for (const other of top) {
    if (other === node) continue
    if (other.type === 'use_declaration') imports.push(...bindings(text, other))
    if (other.type === 'mod_item') children ||= !other.namedChildren.some(n => n.type === 'declaration_list')
    const binder = nameOf(other)
    if (binder) items.set(binder.text, { visibility: visibilityOf(other)?.text ?? '', at: binder.startIndex })
  }
  return { start, end: node.endIndex, name: name.text, nameAt: name.startIndex, visibility: modifier(visibilityOf(node), node.startIndex), fields, words, relative, macros, members, items, imports, children }
}

export function rustMove(env: OpEnv, destination: string) {
  const sourcePath = foldDriveCase(env.absolutePath)
  const target = foldDriveCase(destination)
  const show = (file: string) => displayPathFor(env.cwd, file)
  const request = <T>(file: string, method: string, params: unknown) => env.manager.sendRequest<T>(file, method, params)
  const links = (found: Link | Link[] | null | undefined) => found == null ? [] : Array.isArray(found) ? found : [found]
  const fileOf = (link: Link | undefined) => link ? foldDriveCase(uriToFilePath(link.targetUri ?? link.uri ?? '')) : ''
  const startOf = (link: Link) => (link.targetSelectionRange ?? link.range ?? link.targetRange)!.start
  return async (snapshots: ReadonlyMap<string, string>): Promise<WorkspaceEditLike> => {
    const texts = new Map(Array.from(snapshots, ([file, text]) => [foldDriveCase(file), text] as const))
    const permissions = env.context.getAppState().toolPermissionContext
    const readable = (file: string) => {
      const { behavior } = checkReadPermissionForTool(env.tool, { filePath: file }, permissions)
      return behavior === 'allow' || (behavior === 'ask' && file === sourcePath)
    }
    const text = async (file: string) => {
      if (!readable(file)) throw new Error(`the move must read ${show(file)}, and permission to read it was not granted`)
      return texts.get(file) ?? texts.set(file, await readFile(file, 'utf8')).get(file)!
    }
    const uriOf = (file: string) => pathToFileURL(file).href
    const definition = async (file: string, offset: number) => links(await request<Link | Link[] | null>(file, 'textDocument/definition', { textDocument: { uri: uriOf(file) }, position: positionAt(await text(file), offset) }))[0]
    const whole = async (link: Link | undefined, file: string) => {
      const range = link?.targetRange ?? link?.range
      const end = positionAt(await text(file), (await text(file)).length)
      return !!range && fileOf(link) === file && range.start.line === 0 && range.start.character === 0 && range.end.line === end.line && range.end.character === end.character
    }
    const readModule = async (file: string) => {
      const path: DeclaredModule[] = []
      for (let current = file; ;) {
        const parents = links(await request<Link[] | null>(current, 'experimental/parentModule', { textDocument: { uri: uriOf(current) }, position: { line: 0, character: 0 } }))
        if (parents.length > 1) throw new Error(`${show(current)} is declared as a module in more than one place; move the item with ChangeSet`)
        const declaring = fileOf(parents[0])
        if (!declaring.endsWith('.rs')) return { root: current, path }
        const source = await text(declaring)
        const at = offsetAt(source, startOf(parents[0]!))
        const chain = await withSyntax('rust', source, root => enclosingModules(nodeAt(root, at)))
        path.unshift(...chain.map(segment => ({ ...segment, file: declaring })))
        current = declaring
      }
    }

    const modules = new Map<string, ReturnType<typeof readModule>>()
    const moduleOf = (file: string) => modules.get(file) ?? modules.set(file, readModule(file)).get(file)!
    await env.manager.getServerForFile(sourcePath)?.waitForIndex?.()
    const source = await text(sourcePath)
    const item = await withSyntax('rust', source, root => readItem(root, source, offsetAt(source, { line: (env.input.line ?? 1) - 1, character: (env.input.character ?? 1) - 1 })))
    const from = await moduleOf(sourcePath)
    const a = from.path.map(segment => segment.name)
    const fresh = await access(target).then(() => false, () => true)
    let to: { root: string; path: Segment[] }
    if (fresh) {
      const stem = basename(sourcePath, '.rs')
      const folder = ['lib', 'main', 'mod'].includes(stem) ? dirname(sourcePath) : join(dirname(sourcePath), stem)
      const name = basename(target, '.rs')
      if (target !== join(folder, `${name}.rs`) || !IDENTIFIER.test(name) || name === '_') throw new Error(`${show(target)} does not exist; name an existing module of this crate, or a new child module such as ${show(join(folder, 'helpers.rs'))}`)
      const identifier = await withSyntax('rust', `fn check() { ${name}; }`, root => {
        const statement = root.namedChildren[0]?.namedChildren.find(node => node.type === 'block')?.namedChildren[0]
        return statement?.type === 'expression_statement' && statement.namedChildren[0]?.type === 'identifier'
      }).catch(() => false)
      if (!identifier) throw new Error('choose a Rust module identifier, not a keyword')
      if (name === item.name || item.items.has(name)) throw new Error(`choose a new child module name distinct from ${item.name} and the items of ${show(sourcePath)}`)
      to = { root: from.root, path: [...from.path, { name, visibility: item.visibility.text }] }
    } else {
      await text(target)
      to = await moduleOf(target)
      if (to.root !== from.root) throw new Error(`${show(target)} is not a module of the crate that contains ${show(sourcePath)}; declare it with mod, or move across crates with ChangeSet`)
    }
    const t = to.path.map(segment => segment.name)
    const tPath = pathOf(t)
    const scope = scopeOf(item.visibility.text, a)
    if (!scope) throw new Error(`the visibility ${item.visibility.text} is not one this move can carry; use ChangeSet`)
    const seen = reach(from.path)
    const visible = scope === 'pub' ? seen : seen === 'pub' || scope.length > seen.length ? scope : seen
    if (!covers(reach(to.path), visible)) throw new Error(`${item.name} is reachable from places that cannot reach ${tPath}; widen that module's visibility first`)
    const moved = (visibility: string) => {
      const needed = common(scopeOf(visibility, a) ?? a, t)
      return same(scopeOf(visibility, t), needed) ? visibility : spell(needed, t)
    }

    const found = links(await request<Link[] | null>(sourcePath, 'textDocument/references', { textDocument: { uri: uriOf(sourcePath) }, position: positionAt(source, item.nameAt), context: { includeDeclaration: false } }))
    const byFile = new Map<string, number[]>([[sourcePath, []], ...fresh ? [] : [[target, []] as [string, number[]]]])
    for (const link of found) {
      const file = fileOf(link)
      if (file.endsWith('.rs') && link.range) byFile.set(file, [...byFile.get(file) ?? [], offsetAt(await text(file), link.range.start)])
    }
    const inItem = (at: number) => item.start <= at && at < item.end
    const unreadable: string[] = []
    const unexpanded: string[] = []
    const carried: Array<[string, Edit]> = []
    const workspace = new Set(await rustFiles(foldDriveCase(env.manager.getServerForFile(sourcePath)?.config.workspaceFolder ?? env.cwd)))
    for (const file of workspace) {
      if (!readable(file)) {
        unreadable.push(show(file))
        continue
      }
      const current = texts.get(file) ?? await readFile(file, 'utf8')
      if (!current.includes(item.name)) continue
      const { calls, bodies } = await withSyntax('rust', current, root => macroMentions(root, item.name, byFile.get(file) ?? [])).catch(() => { throw new Error(`cannot confirm the Rust syntax of ${show(file)}, which mentions ${item.name}`) })
      for (const at of calls) {
        if (!await request(file, 'rust-analyzer/expandMacro', { textDocument: { uri: uriOf(file) }, position: positionAt(current, at) })) unexpanded.push(`${show(file)}:${positionAt(current, at).line + 1}`)
      }
      if (!bodies.length || (await moduleOf(file)).root !== from.root) continue
      for (const at of bodies) {
        if (/[.$]\s*$/.test(current.slice(Math.max(0, at - 8), at))) continue
        const path = /(?<![A-Za-z0-9_])(\$?crate)((?:\s*::\s*(?:r#)?[A-Za-z_][A-Za-z0-9_]*)*)\s*::\s*$/.exec(current.slice(Math.max(0, at - 400), at))
        if (!path) throw new Error(`a macro_rules! body at ${show(file)}:${positionAt(current, at).line + 1} names ${item.name} without a $crate:: path, so the move cannot tell what it refers to; write it as $crate::${a.map(word => `${word}::`).join('')}${item.name} first`)
        if (path[2]!.split('::').map(word => word.trim()).filter(Boolean).join('::') !== a.join('::')) continue
        if (file === sourcePath && inItem(at)) throw new Error(`${item.name} defines a macro that names it; move it with ChangeSet`)
        carried.push([file, { start: at - path[0].length + path[1]!.length, end: at, text: `${t.map(word => `::${word}`).join('')}::` }])
      }
    }
    if (unreadable.length) throw new Error(`cannot check every use of ${item.name} without permission to read ${unreadable.sort().slice(0, 3).join(', ')}${unreadable.length > 3 ? ` and ${unreadable.length - 3} more file(s)` : ''}`)
    if (unexpanded.length) throw new Error(`rust-analyzer cannot expand the macro call at ${unexpanded.join(', ')}, which mentions ${item.name}, so a use there would be missed; check that rust-analyzer loads this crate and the standard library, then retry`)
    let publicPath = scope === 'pub' && seen === 'pub'
    for (let depth = a.length - 1; depth >= 0; depth--) {
      const direct = depth === a.length - 1
      if (!direct && (scope !== 'pub' || publicPath || from.path[depth + 1]!.visibility !== 'pub')) break
      const { file: declared, at } = from.path[depth]!
      const position = positionAt(await text(declared), at)
      for (const link of links(await request<Link[] | null>(declared, 'textDocument/references', { textDocument: { uri: uriOf(declared) }, position, context: { includeDeclaration: false } }))) {
        const file = fileOf(link)
        if (!file.endsWith('.rs') || !link.range) continue
        const current = await text(file)
        const end = offsetAt(current, link.range.end)
        const glob = /^\s*::\s*\*/.test(current.slice(end))
        if (!glob && (publicPath || scope !== 'pub' || /^\s*::/.test(current.slice(end)))) continue
        const route = await withSyntax('rust', current, root => {
          const declaration = enclosing(nodeAt(root, end - 1), 'use_declaration')
          if (!declaration || !visibilityOf(declaration)) return
          if (!glob && !bindings(current, declaration).some(binding => binding.at === offsetAt(current, link.range!.start))) return
          return { visibility: visibilityOf(declaration)!.text, chain: enclosingModules(declaration.parent).map(segment => segment.name) }
        })
        if (!route) continue
        if (scope === 'pub' && route.visibility === 'pub') {
          publicPath = true
          continue
        }
        if (!direct || !glob) continue
        const there = [...(await moduleOf(file)).path.map(segment => segment.name), ...route.chain]
        if (covers(scope, there)) throw new Error(`${show(file)}:${positionAt(current, end).line + 1} re-exports ${pathOf(a)} with a glob, so a path through it would lose ${item.name}; re-export ${item.name} there by name first`)
      }
    }
    const reexport = publicPath ? `pub use ${tPath}::${item.name};` : undefined
    const surveys = new Map<string, Survey>()
    for (const [file, offsets] of byFile) {
      const current = await text(file)
      surveys.set(file, await withSyntax('rust', current, root => survey(root, current, item.name, offsets)))
    }

    const edits = new Map<string, Edit[]>()
    const add = (file: string, ...list: Edit[]) => edits.set(file, [...edits.get(file) ?? [], ...list])
    for (const [file, edit] of carried) add(file, edit)
    const imports = new Map<string, Map<number, string[]>>()
    const want = (file: string, key: number, line: string) => {
      const byScope = imports.get(file) ?? imports.set(file, new Map()).get(file)!
      const lines = byScope.get(key) ?? byScope.set(key, []).get(key)!
      if (!lines.includes(line)) lines.push(line)
    }
    const within: Edit[] = []
    const external = new Set<string>()
    const rootOf = new Map<string, string>([[sourcePath, from.root]])
    for (const [file, { references }] of surveys) {
      for (const reference of references) {
        const own = file === sourcePath && inItem(reference.at)
        if (own && reference.use) throw new Error(`${item.name} imports itself; move it with ChangeSet`)
        const qualifier = reference.qualifier
        if (reference.inert || !qualifier) continue
        const last = await definition(file, qualifier.last)
        if (!(await whole(last, sourcePath))) continue
        const crate = qualifier.plain ? qualifier.first === qualifier.last ? last : await definition(file, qualifier.first) : undefined
        const outside = file !== sourcePath && await whole(crate, from.root)
        if (outside) external.add(file)
        const head = outside ? `${qualifier.global ? '::' : ''}${/^(?:r#)?\w+/.exec((await text(file)).slice(qualifier.first))![0]}${tPath.slice('crate'.length)}` : tPath
        if (reference.use) {
          add(file, ...reference.use.removal.edits)
          if (reference.use.removal.keep) want(file, reference.scope, reference.use.removal.keep)
          const home = file === target && reference.scope === -1 && reference.use.binds
          if (home && ![item.name, `${item.name} as ${item.name}`].includes(compact(reference.use.tail))) throw new Error(`${show(target)} imports ${reference.use.tail} from ${pathOf(a)}; rewrite that import by hand first`)
          if (!home) want(file, reference.scope, `${reference.use.attributes}${reference.use.visibility ? `${reference.use.visibility} ` : ''}use ${head}::${reference.use.tail};`)
        } else if (own) within.push({ start: qualifier.start, end: reference.at, text: `${head}::` })
        else add(file, { start: qualifier.start, end: reference.at, text: `${head}::` })
      }
      for (const reference of references) {
        if (reference.inert || reference.qualifier || reference.use || file === target || (file === sourcePath && inItem(reference.at))) continue
        if (references.some(other => other.use?.binds && other.use.container[0] <= reference.at && reference.at < other.use.container[1])) continue
        if (!rootOf.has(file)) rootOf.set(file, (await moduleOf(file)).root)
        if (rootOf.get(file) !== from.root) throw new Error(`${show(file)} reaches ${item.name} through a glob import from another crate; import it by name first`)
        want(file, reference.scope, file === sourcePath && reference.scope === -1 && reexport ? reexport : `use ${tPath}::${item.name};`)
      }
    }
    if (reexport) want(sourcePath, -1, reexport)
    if (external.size && (reach(to.path) !== 'pub' || scope !== 'pub')) throw new Error(`${[...external].map(show).join(', ')} use ${item.name} from another crate, but ${tPath} is not public; make it public first`)

    const hidden: string[] = []
    for (const run of item.relative) {
      if (within.some(edit => edit.start === run.start)) continue
      if (run.ups > a.length) throw new Error(`${item.name} uses a super path above the crate root`)
      const depth = a.length - run.ups
      const parent = a.slice(0, depth)
      const child = from.path[depth]
      const name = /^\s*((?:r#)?\w+)/.exec(source.slice(run.end))?.[1]
      if (child && name && !covers(parent, t)) {
        const current = await text(child.file)
        const visibility = await withSyntax('rust', current, root => {
          const declaration = enclosing(nodeAt(root, child.at), 'mod_item')
          for (const sibling of declaration?.parent?.namedChildren ?? []) {
            if (nameOf(sibling)?.text === name || (sibling.type === 'use_declaration' && bindings(current, sibling).some(binding => binding.name === name))) return visibilityOf(sibling)?.text ?? ''
          }
          return undefined
        })
        if (!covers(reach(from.path.slice(0, depth)), t) || (visibility !== undefined && !covers(scopeOf(visibility, parent) ?? parent, t))) hidden.push(pathOf([...parent, name]))
      }
      within.push({ start: run.start, end: run.end, text: `${pathOf(parent)}::` })
    }
    for (const field of [item.visibility, ...item.fields]) {
      const next = moved(field.text)
      if (next !== field.text) within.push({ start: field.start, end: field.end, text: next ? `${next} ` : '' })
    }
    const locations = new Map<number, ReturnType<typeof definition>>()
    const resolveUse = (at: number) => locations.get(at) ?? locations.set(at, definition(sourcePath, at)).get(at)!
    const qualified = new Set<number>()
    if (item.imports.some(binding => binding.path.endsWith('*'))) {
      for (const word of item.words) {
        if (!word.root || word.word === item.name || item.items.has(word.word) || item.imports.some(binding => binding.name === word.word)) continue
        const found = await resolveUse(word.at)
        const file = fileOf(found)
        if (!found || !workspace.has(file)) continue
        const current = await text(file)
        const offset = offsetAt(current, startOf(found))
        if (file === sourcePath && inItem(offset)) continue
        const origin = await moduleOf(file)
        if (origin.root !== from.root) continue
        const owner = await withSyntax('rust', current, root => {
          const declared = nodeAt(root, offset).parent
          if (!declared || moduleItem(declared)?.text !== word.word) return
          return { path: [...origin.path, ...enclosingModules(declared.parent)], visibility: visibilityOf(declared)?.text ?? '' }
        })
        if (!owner) continue
        const path = owner.path.map(segment => segment.name)
        const prefix = `${pathOf(path)}::`
        if (!covers(reach(owner.path), t) || !covers(scopeOf(owner.visibility, path) ?? path, t)) hidden.push(prefix + word.word)
        qualified.add(word.at)
        within.push({ start: word.at, end: word.at, text: prefix })
      }
    }
    let body = source.slice(item.start, item.end)
    for (const edit of [...within].sort((x, y) => y.start - x.start)) body = body.slice(0, edit.start - item.start) + edit.text + body.slice(edit.end - item.start)

    const needs: string[] = []
    const highlights = async (at: number) => links(await request<Link[] | null>(sourcePath, 'textDocument/documentHighlight', { textDocument: { uri: uriOf(sourcePath) }, position: positionAt(source, at) })).map(link => offsetAt(source, link.range!.start))
    for (const [name, declared] of item.items) {
      if (!item.words.some(word => word.word === name)) continue
      const uses = (await highlights(declared.at)).filter(inItem)
      if (!uses.length) continue
      const reachable = scopeOf(declared.visibility, a)
      if (!reachable || !covers(reachable, t)) hidden.push(name)
      else if (uses.some(at => !qualifierBefore(source, at))) needs.push(`use ${pathOf([...a, name])};`)
    }
    const definitions = new Map<string, Map<number, boolean>>()
    for (const [at, whole] of item.members) {
      const found = await resolveUse(at)
      const file = fileOf(found)
      if (!found || (file !== sourcePath && !workspace.has(file))) continue
      const offset = offsetAt(await text(file), startOf(found))
      if (file === sourcePath && inItem(offset)) continue
      const offsets = definitions.get(file) ?? definitions.set(file, new Map()).get(file)!
      offsets.set(offset, (offsets.get(offset) ?? false) || whole)
    }
    for (const [file, offsets] of definitions) {
      const origin = await moduleOf(file)
      if (origin.root !== from.root) continue
      const path = origin.path.map(segment => segment.name)
      const members = await withSyntax('rust', await text(file), root => inaccessibleMembers(root, offsets, path, a, t))
      for (const member of members) if (!hidden.includes(member)) hidden.push(member)
    }
    if (hidden.length) throw new Error(`${item.name} uses ${hidden.join(', ')}, which ${tPath} cannot see; widen ${hidden.length > 1 ? 'their' : 'its'} visibility or move ${hidden.length > 1 ? 'them' : 'it'} first`)
    if (needs.length && !covers(reach(from.path), t)) throw new Error(`${tPath} cannot name ${pathOf(a)}, which ${item.name} depends on`)
    const unused = new Map<string, Binding[]>()
    const implicit = async () => {
      for (const [start, end] of item.macros) {
        const expanded = await request<{ expansion?: string } | null>(sourcePath, 'rust-analyzer/expandMacro', { textDocument: { uri: uriOf(sourcePath) }, position: positionAt(source, start) })
        const written = methods(source.slice(start, end))
        if (!expanded?.expansion || [...methods(expanded.expansion)].some(name => !written.has(name))) return true
      }
      return false
    }
    let generated: Promise<boolean> | undefined
    for (const binding of item.imports) {
      if (binding.path.endsWith('*')) continue
      const uses = (await highlights(binding.at)).filter(at => (at < binding.within[0] || at >= binding.within[1]) && !qualifierBefore(source, at))
      const inside = uses.filter(inItem)
      if (inside.length || (!uses.length && await (generated ??= implicit()))) needs.push(`use ${absolute(binding.path, a, word => item.items.has(word))};`)
      if (inside.length && inside.length === uses.length && binding.private && !item.children) unused.set(binding.within.join(), [...unused.get(binding.within.join()) ?? [], binding])
    }
    for (const [key, list] of unused) {
      const all = item.imports.filter(binding => binding.within.join() === key)
      if (list.length === all.length) add(sourcePath, list[0]!.whole)
      else if (list.length === 1) {
        add(sourcePath, ...list[0]!.removal.edits)
        if (list[0]!.removal.keep) want(sourcePath, -1, list[0]!.removal.keep)
      }
    }

    const targetSurvey = fresh ? undefined : surveys.get(target)!
    const bound = async (line: string) => (await withSyntax('rust', line, root => bindings(line, root.namedChildren[0]!)))[0]
    const conflicts = new Set<string>()
    const kept: string[] = []
    for (const line of needs) {
      const binding = await bound(line)
      const existing = binding?.name ? targetSurvey?.names.get(binding.name) : undefined
      if (existing === undefined) {
        if (!kept.includes(line)) kept.push(line)
      } else if (compact(existing ? absolute(existing, t, word => targetSurvey!.names.get(word) === '') : `${tPath}::${binding!.name}`) !== compact(binding!.path)) conflicts.add(binding!.name!)
    }
    if (targetSurvey) {
      if (targetSurvey.names.has(item.name)) conflicts.add(item.name)
      const imported = new Set((await Promise.all(needs.map(bound))).map(binding => binding?.name))
      for (const word of new Set(item.words.filter(w => w.root && !qualified.has(w.at)).map(w => w.word))) {
        if (word === item.name || imported.has(word) || !targetSurvey.names.has(word)) continue
        const resolved = await resolveUse(item.words.find(w => w.root && !qualified.has(w.at) && w.word === word)!.at)
        if (!resolved || fileOf(resolved) !== sourcePath || !inItem(offsetAt(source, startOf(resolved)))) conflicts.add(word)
      }
      const current = await text(target)
      for (const at of targetSurvey.namesakes) {
        const resolved = await definition(target, at)
        const start = resolved && fileOf(resolved) === target ? offsetAt(current, startOf(resolved)) : -1
        const local = start >= 0 && await withSyntax('rust', current, root => !!enclosing(nodeAt(root, start), 'function_item', 'closure_expression'))
        if (start !== at && !local) conflicts.add(item.name)
      }
    }
    if (conflicts.size) throw new Error(`${show(target)} already binds ${[...conflicts].join(', ')}, so the move would change what ${conflicts.size > 1 ? 'those names refer' : 'that name refers'} to; rename first`)

    add(sourcePath, fresh ? { start: item.start, end: item.end, text: `${item.visibility.text ? `${item.visibility.text} ` : ''}mod ${t.at(-1)};` } : cut(source, item.start, item.end, edits.get(sourcePath)))
    const placeImports = (file: string, current: string, place: Place, lines: string[]) => {
      const gone = (edits.get(file) ?? []).filter(edit => edit.text === '' || edit.start < edit.end)
      const alive = place.uses.filter(([start, end]) => !gone.some(edit => edit.start <= start && end <= edit.end))
      return insertion(current, alive.length ? alive.at(-1)![1] : place.uses[0]?.[0] ?? place.start, place.indent, lines)
    }
    for (const [file, byScope] of imports) {
      const current = await text(file)
      for (const [key, lines] of byScope) {
        const place = surveys.get(file)!.places.get(key)!
        const needed = place.glob ? lines.filter(line => !byScope.get(place.parent)?.some(other => other.replace(/^pub /, '') === line)) : lines
        if (needed.length) add(file, placeImports(file, current, place, needed))
      }
    }
    if (fresh) {
      add(target, { start: 0, end: 0, text: `${kept.map(line => `${line}\n\n`).join('')}${body}\n` })
    } else {
      const current = await text(target)
      if (kept.length) add(target, placeImports(target, current, targetSurvey!.places.get(-1)!, kept))
      const place = targetSurvey!.place
      add(target, place < current.length ? { start: place, end: place, text: `${body}\n\n` } : { start: current.length, end: current.length, text: `${current === '' ? '' : current.endsWith('\n') ? '\n' : '\n\n'}${body}\n` })
    }
    const changes: Record<string, LspTextEditLike[]> = {}
    for (const [file, list] of edits) {
      if (fresh && file === target) continue
      const current = await text(file)
      changes[uriOf(file)] = list.map(edit => ({ range: { start: positionAt(current, edit.start), end: positionAt(current, edit.end) }, newText: edit.text }))
    }
    if (!fresh) return { changes }
    const uri = uriOf(target)
    const zero = { line: 0, character: 0 }
    return { changes, documentChanges: [{ kind: 'create', uri }, { textDocument: { uri, version: null }, edits: edits.get(target)!.map(edit => ({ range: { start: zero, end: zero }, newText: edit.text })) }] }
  }
}
