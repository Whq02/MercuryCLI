import type * as TS from 'typescript'
import { languageForFile, loadGrammarEngine, parsePolyglot, type TSNode } from '../../platform/grammars/grammarFacility.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isSupportedSourceFile, loadTs, parseSource, resolveStructureTypescript, type TsModule } from '../../tools/engines/structure/tsFacility.js'
import type { SymbolChangeFact } from '../payloads/observed.js'

type SymbolKind = SymbolChangeFact['kind']
export type SymbolFact = { name: string; kind: SymbolKind; signature: string; text: string; lineRange: [number, number] }

const SOURCE_BYTES_LIMIT = 2 * 1024 * 1024
const SYMBOLS_PER_FILE_LIMIT = 4000
const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim()
const header = (text: string): string => tidy(text).replace(/\s*(\{|=|:|;|,)$/, '')
const SHORT_VALUE = 120

type Sink = (node: TS.Node, name: string, kind: SymbolKind, headEnd?: number, whole?: boolean) => void

function scriptMembers(ts: TsModule, source: TS.SourceFile, owner: string, members: readonly TS.Node[], add: Sink): void {
  for (const member of members) {
    const named = (member as { name?: TS.Node }).name
    const label = named !== undefined && (ts.isIdentifier(named) || ts.isStringLiteral(named) || ts.isPrivateIdentifier(named)) ? named.text : null
    if (ts.isConstructorDeclaration(member)) add(member, `${owner}.constructor`, 'constructor', member.body?.getStart(source))
    else if (label === null) continue
    else if (ts.isMethodDeclaration(member)) add(member, `${owner}.${label}`, 'method', member.body?.getStart(source))
    else if (ts.isMethodSignature(member)) add(member, `${owner}.${label}`, 'method')
    else if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) add(member, `${owner}.${label}`, 'property', member.body?.getStart(source))
    else if (ts.isPropertyDeclaration(member)) {
      const made = member.initializer
      const callable = made !== undefined && (ts.isArrowFunction(made) || ts.isFunctionExpression(made))
      add(member, `${owner}.${label}`, callable ? 'method' : 'property', callable ? made.body.getStart(source) : made?.getStart(source))
    } else if (ts.isPropertySignature(member)) add(member, `${owner}.${label}`, 'property')
    else if (ts.isEnumMember(member)) add(member, `${owner}.${label}`, 'constant')
  }
}

function scriptStatements(ts: TsModule, source: TS.SourceFile, scope: string, statements: readonly TS.Node[], add: Sink): void {
  const braceOf = (node: TS.Node): number | undefined => node.getChildren(source).find(child => child.kind === ts.SyntaxKind.OpenBraceToken)?.getStart(source)
  for (const node of statements) {
    if (ts.isFunctionDeclaration(node)) add(node, `${scope}${node.name?.text ?? 'default'}`, 'function', node.body?.getStart(source))
    else if (ts.isClassDeclaration(node)) {
      const name = `${scope}${node.name?.text ?? 'default'}`
      add(node, name, 'class', braceOf(node), false)
      scriptMembers(ts, source, name, node.members, add)
    } else if (ts.isInterfaceDeclaration(node)) {
      add(node, `${scope}${node.name.text}`, 'interface', braceOf(node), false)
      scriptMembers(ts, source, `${scope}${node.name.text}`, node.members, add)
    } else if (ts.isTypeAliasDeclaration(node)) add(node, `${scope}${node.name.text}`, 'type')
    else if (ts.isEnumDeclaration(node)) {
      add(node, `${scope}${node.name.text}`, 'enum', braceOf(node), false)
      scriptMembers(ts, source, `${scope}${node.name.text}`, node.members, add)
    } else if (ts.isModuleDeclaration(node) && node.body !== undefined && ts.isModuleBlock(node.body)) {
      const name = `${scope}${node.name.text}`
      add(node, name, 'namespace', node.body.getStart(source), false)
      scriptStatements(ts, source, `${name}.`, node.body.statements, add)
    } else if (ts.isVariableStatement(node)) {
      const constant = (node.declarationList.flags & ts.NodeFlags.Const) !== 0
      const alone = node.declarationList.declarations.length === 1
      for (const made of node.declarationList.declarations) {
        if (!ts.isIdentifier(made.name)) continue
        const value = made.initializer
        const callable = value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
        add(alone ? node : made, `${scope}${made.name.text}`, callable ? 'function' : constant ? 'constant' : 'variable', callable ? value.body.getStart(source) : value?.getStart(source))
      }
    } else if (ts.isExportAssignment(node) && (ts.isArrowFunction(node.expression) || ts.isFunctionExpression(node.expression))) add(node, `${scope}default`, 'function', node.expression.body.getStart(source))
  }
}

function scriptSymbols(ts: TsModule, fileName: string, text: string): SymbolFact[] {
  const source = parseSource(ts, fileName, text).sourceFile
  const found: SymbolFact[] = []
  const line = (at: number): number => source.getLineAndCharacterOfPosition(at).line + 1
  scriptStatements(ts, source, '', source.statements, (node, name, kind, headEnd, whole = true) => {
    if (found.length >= SYMBOLS_PER_FILE_LIMIT) return
    const start = node.getStart(source)
    const all = text.slice(start, node.end)
    const valued = (kind === 'constant' || kind === 'variable') && tidy(all).length <= SHORT_VALUE
    const head = headEnd === undefined || headEnd <= start || valued ? all : text.slice(start, headEnd)
    found.push({ name, kind, signature: header(head), text: header(whole ? all : head), lineRange: [line(start), line(Math.max(start, node.end - 1))] })
  })
  return found
}

type Shape = { kind: SymbolKind; holds?: true; named?: string; inside?: SymbolKind }
const CLASS: Shape = { kind: 'class', holds: true }
const FN: Shape = { kind: 'function', inside: 'method' }
const GRAMMAR_SHAPES: Record<string, Record<string, Shape>> = {
  python: { function_definition: FN, class_definition: CLASS },
  go: { function_declaration: FN, method_declaration: { kind: 'method', named: 'receiver' }, type_spec: { kind: 'type' }, const_spec: { kind: 'constant' }, var_spec: { kind: 'variable' } },
  rust: { function_item: FN, function_signature_item: FN, struct_item: { kind: 'struct' }, enum_item: { kind: 'enum' }, trait_item: { kind: 'trait', holds: true }, impl_item: { kind: 'namespace', holds: true, named: 'type' }, mod_item: { kind: 'module', holds: true }, const_item: { kind: 'constant' }, static_item: { kind: 'variable' }, type_item: { kind: 'type' }, macro_definition: { kind: 'macro' } },
  java: { class_declaration: CLASS, record_declaration: CLASS, interface_declaration: { kind: 'interface', holds: true }, enum_declaration: { kind: 'enum', holds: true }, method_declaration: { kind: 'method' }, constructor_declaration: { kind: 'constructor' } },
  'c-sharp': { class_declaration: CLASS, record_declaration: CLASS, struct_declaration: { kind: 'struct', holds: true }, interface_declaration: { kind: 'interface', holds: true }, enum_declaration: { kind: 'enum' }, namespace_declaration: { kind: 'namespace', holds: true }, method_declaration: { kind: 'method' }, constructor_declaration: { kind: 'constructor' }, property_declaration: { kind: 'property' } },
  c: { function_definition: { kind: 'function', named: 'declarator' }, struct_specifier: { kind: 'struct' }, enum_specifier: { kind: 'enum' }, type_definition: { kind: 'type', named: 'declarator' } },
  cpp: { function_definition: { kind: 'function', named: 'declarator' }, class_specifier: CLASS, struct_specifier: { kind: 'struct', holds: true }, enum_specifier: { kind: 'enum' }, namespace_definition: { kind: 'namespace', holds: true }, type_definition: { kind: 'type', named: 'declarator' } },
  ruby: { method: { kind: 'method' }, singleton_method: { kind: 'method' }, class: CLASS, module: { kind: 'module', holds: true } },
  php: { function_definition: FN, class_declaration: CLASS, interface_declaration: { kind: 'interface', holds: true }, trait_declaration: { kind: 'trait', holds: true }, enum_declaration: { kind: 'enum', holds: true }, method_declaration: { kind: 'method' } },
  kotlin: { function_declaration: FN, class_declaration: CLASS, object_declaration: CLASS },
  swift: { function_declaration: FN, class_declaration: CLASS, protocol_declaration: { kind: 'interface', holds: true }, init_declaration: { kind: 'constructor' } },
}
const BODIES = new Set(['block', 'statement_block', 'declaration_list', 'field_declaration_list', 'class_body', 'compound_statement', 'body_statement', 'enum_body', 'interface_body', 'function_body', 'enum_variant_list', 'enum_class_body', 'protocol_body', 'enumerator_list', 'enum_member_declaration_list'])
const NAMES = /(^|_)(identifier|name|constant)$/

function fieldChild(node: TSNode, field: string): TSNode | undefined {
  const read = node.fieldNameForChild
  if (read === undefined) return undefined
  return node.children.find((_child, index) => read.call(node, index) === field)
}

function grammarName(node: TSNode, shape: Shape): string | null {
  let at: TSNode | undefined = fieldChild(node, shape.named === 'declarator' ? 'declarator' : shape.named === 'type' ? 'type' : 'name') ?? node.namedChildren.find(child => NAMES.test(child.type))
  for (let depth = 0; at !== undefined && depth < 6 && !NAMES.test(at.type) && at.namedChildCount > 0; depth++) at = fieldChild(at, 'declarator') ?? fieldChild(at, 'name') ?? at.namedChildren.find(child => NAMES.test(child.type)) ?? at.namedChildren[0]
  const text = at === undefined ? '' : tidy(at.text)
  return text === '' || text.length > 160 ? null : text
}

function grammarSymbols(root: TSNode, shapes: Record<string, Shape>): SymbolFact[] {
  const found: SymbolFact[] = []
  const walk = (node: TSNode, scope: string, within: SymbolKind | null, depth: number): void => {
    for (const child of node.namedChildren) {
      if (found.length >= SYMBOLS_PER_FILE_LIMIT) return
      const shape = shapes[child.type]
      if (shape === undefined) {
        if (depth < 8 && !BODIES.has(child.type)) walk(child, scope, within, depth + 1)
        continue
      }
      const label = grammarName(child, shape)
      if (label === null) continue
      const body = fieldChild(child, 'body') ?? child.namedChildren.find(inner => BODIES.has(inner.type))
      const receiver = shape.named === 'receiver' ? fieldChild(child, 'receiver')?.text.replace(/[()*&\s]|\b\w+\s+(?=[*\w])/g, '') : undefined
      const name = `${receiver ? `${receiver}.` : scope}${label}`
      const all = child.text
      const head = body === undefined ? all : all.slice(0, Math.max(0, body.startIndex - child.startIndex))
      const kind = within !== null && shape.inside !== undefined ? shape.inside : shape.kind
      if (shape.named !== 'type') found.push({ name, kind, signature: header(head), text: header(shape.holds ? head : all), lineRange: [child.startPosition.row + 1, child.endPosition.row + 1] })
      if (shape.holds && body !== undefined) walk(body, `${name}.`, shape.kind, depth + 1)
    }
  }
  walk(root, '', null, 0)
  return found
}

export async function symbolsOf(path: string, text: string, root: string): Promise<SymbolFact[] | null> {
  if (Buffer.byteLength(text, 'utf8') > SOURCE_BYTES_LIMIT) return null
  try {
    if (isSupportedSourceFile(path)) {
      const compiler = resolveStructureTypescript(root)
      if (compiler.state === 'ok') return scriptSymbols(loadTs(compiler.modulePath), path, text)
    }
    const language = languageForFile(path)
    const shapes = language === null ? undefined : GRAMMAR_SHAPES[language.name]
    if (language === null || shapes === undefined) return null
    const engine = await loadGrammarEngine()
    if (engine.state === 'unavailable') return null
    const parsed = await parsePolyglot(engine, language, text)
    if ('state' in parsed) return null
    try {
      return grammarSymbols(parsed.tree.rootNode, shapes)
    } finally {
      parsed.tree.delete()
    }
  } catch (error) {
    passedOver(error)
    return null
  }
}

const leaf = (name: string): string => name.slice(name.lastIndexOf('.') + 1)
const masked = (symbol: SymbolFact): string => symbol.text.split(leaf(symbol.name)).join('\u0001')
const bodyOf = (symbol: SymbolFact): string => symbol.text.slice(symbol.signature.length)

function keyed(symbols: readonly SymbolFact[]): Map<string, SymbolFact> {
  const seen = new Map<string, number>()
  const byKey = new Map<string, SymbolFact>()
  for (const symbol of symbols) {
    const nth = seen.get(symbol.name) ?? 0
    seen.set(symbol.name, nth + 1)
    byKey.set(`${symbol.name}\u0000${nth}`, symbol)
  }
  return byKey
}

export function symbolChanges(before: readonly SymbolFact[], after: readonly SymbolFact[]): SymbolChangeFact[] {
  const was = keyed(before)
  const now = keyed(after)
  const changes: SymbolChangeFact[] = []
  const added: SymbolFact[] = []
  for (const [key, symbol] of now) {
    const earlier = was.get(key)
    if (earlier === undefined) added.push(symbol)
    else if (earlier.text !== symbol.text || earlier.kind !== symbol.kind) changes.push({ name: symbol.name, kind: symbol.kind, signature: symbol.signature, action: 'modified', lineRange: symbol.lineRange, ...(earlier.signature === symbol.signature ? {} : { previousSignature: earlier.signature }) })
  }
  const removed = [...was].filter(([key]) => !now.has(key)).map(([, symbol]) => symbol)
  for (const symbol of added) {
    const twin = removed.findIndex(gone => gone.kind === symbol.kind && (masked(gone) === masked(symbol) || (bodyOf(gone).length >= 40 && bodyOf(gone) === bodyOf(symbol))))
    const gone = twin === -1 ? undefined : removed.splice(twin, 1)[0]
    changes.push(gone === undefined
      ? { name: symbol.name, kind: symbol.kind, signature: symbol.signature, action: 'added', lineRange: symbol.lineRange }
      : { name: symbol.name, kind: symbol.kind, signature: symbol.signature, action: 'renamed', lineRange: symbol.lineRange, previousName: gone.name, ...(masked(gone) === masked(symbol) ? {} : { previousSignature: gone.signature }) })
  }
  changes.sort((left, right) => left.lineRange[0] - right.lineRange[0])
  return [...changes, ...removed.map(symbol => ({ name: symbol.name, kind: symbol.kind, signature: symbol.signature, action: 'removed' as const, lineRange: symbol.lineRange }))]
}
