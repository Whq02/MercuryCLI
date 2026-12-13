import ts from 'typescript'
import { join } from 'node:path'

type Schema = Record<string, any>
export const RESULT_SCHEMA_SOURCES = {
  projections: 'src/engine/connector/seatProjections.ts',
  encoders: 'src/engine/connector/seatWire.ts',
  protocol: 'src/daemon/control/protocol.ts',
  arms: 'src/daemon/runner/runnerArms.ts',
} as const
const DECLARED = { 'session/facts': [RESULT_SCHEMA_SOURCES.projections, 'SessionFactsAnswerV1'], 'session/rewind': [RESULT_SCHEMA_SOURCES.protocol, 'SessionRewindOutcomeV1'] } as const
const HANDLED = ['agent/stop', 'agent/resume'] as const

function declaredIn(source: ts.SourceFile, name: string): ts.InterfaceDeclaration | ts.TypeAliasDeclaration {
  const declaration = source.statements.find((node): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration => (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.name.text === name)
  if (!declaration) throw new Error(`SDK result source missing: ${name}`)
  return declaration
}

function handlerIn(source: ts.SourceFile, name: string): ts.ArrowFunction {
  let found: ts.ArrowFunction | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && node.name.text === name && ts.isArrowFunction(node.initializer)) found = node.initializer
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!found) throw new Error(`SDK result handler missing: ${name}`)
  return found
}

const slashed = (path: string): string => path.replaceAll('\\', '/')

const moduleOf = (node: ts.Node): ts.Expression | undefined => {
  for (let at: ts.Node | undefined = node; at !== undefined && !ts.isSourceFile(at); at = at.parent) if (ts.isImportDeclaration(at) || ts.isExportDeclaration(at)) return at.moduleSpecifier
  return undefined
}

const contextOf = (node: ts.Node): ts.Node | undefined => {
  for (let at = node.parent; at !== undefined && !ts.isSourceFile(at); at = at.parent) {
    if ((ts.isVariableDeclaration(at) || ts.isPropertyDeclaration(at) || ts.isFunctionLike(at)) && at.type) return at.type
    if (ts.isAsExpression(at) || ts.isSatisfiesExpression(at) || ts.isTypeAssertionExpression(at)) return at.type
    if (ts.isCallOrNewExpression(at)) return at.expression
  }
  return undefined
}

const boundBy = (node: ts.BindingElement): ts.Node => {
  let at: ts.Node = node
  while (ts.isBindingElement(at) || ts.isObjectBindingPattern(at) || ts.isArrayBindingPattern(at)) at = at.parent
  return at
}

function withReachedProgram<T>(root: string, files: readonly string[], targetsOf: (program: ts.Program) => readonly ts.Node[], compute: (program: ts.Program) => T): T {
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile)
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options
  const host = ts.createCompilerHost(options, true)
  const parsed = new Map<string, ts.SourceFile | undefined>()
  const parse = host.getSourceFile.bind(host)
  host.getSourceFile = (fileName, version, onError, create) => {
    if (!parsed.has(fileName)) parsed.set(fileName, parse(fileName, version, onError, create))
    return parsed.get(fileName)
  }
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, options)
  const sources = `${slashed(join(root, 'src'))}/`
  const admitted = new Set(files.map(file => slashed(join(root, file))))
  const resolved = (specifier: ts.StringLiteralLike, file: ts.SourceFile): ts.ResolvedModuleFull | undefined => ts.resolveModuleName(specifier.text, file.fileName, options, host, cache, undefined, ts.getModeForUsageLocation(file, specifier, options)).resolvedModule
  const unread = (module: ts.ResolvedModuleFull | undefined): module is ts.ResolvedModuleFull => module !== undefined && module.resolvedFileName.startsWith(sources) && module.extension !== ts.Extension.Dts && !admitted.has(module.resolvedFileName)
  host.resolveModuleNameLiterals = (literals, _containing, _redirect, _options, file) => literals.map(literal => {
    const module = resolved(literal, file)
    return { resolvedModule: unread(module) ? undefined : module }
  })
  let program = ts.createProgram([...admitted], options, host)
  let checker = program.getTypeChecker()
  const wanted = new Set<string>()
  const want = (specifier: ts.Node | undefined): boolean => {
    if (specifier === undefined || !ts.isStringLiteralLike(specifier)) return false
    const module = resolved(specifier, specifier.getSourceFile())
    if (!unread(module)) return false
    wanted.add(module.resolvedFileName)
    return true
  }
  type Surface = { names: Map<string, ts.Node[]>; imports: Map<string, [ts.StringLiteralLike, string]>; exports: Map<string, [ts.StringLiteralLike | undefined, string]>; stars: ts.StringLiteralLike[] }
  const surfaces = new Map<ts.SourceFile, Surface>()
  const surfaceOf = (file: ts.SourceFile): Surface => {
    const known = surfaces.get(file)
    if (known !== undefined) return known
    const surface: Surface = { names: new Map(), imports: new Map(), exports: new Map(), stars: [] }
    const declare = (node: ts.Node, called: ts.Node | undefined): void => {
      if (called !== undefined && ts.isIdentifier(called)) surface.names.set(called.text, [...(surface.names.get(called.text) ?? []), node])
    }
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier) && statement.importClause !== undefined) {
        const from = statement.moduleSpecifier
        const clause = statement.importClause
        if (clause.name !== undefined) surface.imports.set(clause.name.text, [from, 'default'])
        if (clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) surface.imports.set(element.name.text, [from, (element.propertyName ?? element.name).text])
      } else if (ts.isExportDeclaration(statement)) {
        const from = statement.moduleSpecifier !== undefined && ts.isStringLiteralLike(statement.moduleSpecifier) ? statement.moduleSpecifier : undefined
        if (statement.exportClause === undefined) surface.stars.push(...(from === undefined ? [] : [from]))
        else if (ts.isNamedExports(statement.exportClause)) for (const element of statement.exportClause.elements) surface.exports.set(element.name.text, [from, (element.propertyName ?? element.name).text])
      } else if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) declare(declaration, declaration.name)
      else if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) declare(statement, statement.name)
    }
    surfaces.set(file, surface)
    return surface
  }
  const ahead = new Set<string>()
  const lookAhead = (from: ts.StringLiteralLike, file: ts.SourceFile, exported: string): void => {
    const module = resolved(from, file)
    if (module === undefined || !module.resolvedFileName.startsWith(sources) || module.extension === ts.Extension.Dts) return
    want(from)
    const target = host.getSourceFile(module.resolvedFileName, options.target ?? ts.ScriptTarget.Latest)
    if (target === undefined || ahead.has(`${target.fileName}\0${exported}`)) return
    ahead.add(`${target.fileName}\0${exported}`)
    const surface = surfaceOf(target)
    const [reexported, local] = surface.exports.get(exported) ?? [undefined, exported]
    if (reexported !== undefined) return lookAhead(reexported, target, local)
    const scanned = new Set<ts.Node>()
    const scan = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const imported = surface.imports.get(node.text)
        if (imported !== undefined) lookAhead(imported[0], target, imported[1])
        for (const declaration of surface.names.get(node.text) ?? []) if (!scanned.has(declaration)) { scanned.add(declaration); scan(declaration) }
        return
      }
      if (ts.isImportTypeNode(node)) importTypeAhead(node)
      if (ts.isFunctionLike(node) && node.type) for (const part of [...(node.typeParameters ?? []), ...node.parameters, node.type]) scan(part)
      else if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.type) scan(node.type)
      else ts.forEachChild(node, scan)
    }
    const declarations = surface.names.get(local)
    if (declarations === undefined) for (const star of surface.stars) lookAhead(star, target, exported)
    for (const declaration of declarations ?? []) if (!scanned.has(declaration)) { scanned.add(declaration); scan(declaration) }
  }
  const importTypeAhead = (node: ts.ImportTypeNode): void => {
    if (!ts.isLiteralTypeNode(node.argument) || !ts.isStringLiteralLike(node.argument.literal)) return
    want(node.argument.literal)
    if (node.qualifier === undefined) return
    let name: ts.EntityName = node.qualifier
    while (!ts.isIdentifier(name)) name = name.left
    lookAhead(node.argument.literal, node.getSourceFile(), name.text)
  }
  const queue: ts.Node[] = [...targetsOf(program)]
  let retry: ts.Node[] = []
  const follow = (found: ts.Symbol | undefined, at: ts.Node): void => {
    let symbol = found
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias) {
      const declaration = symbol.declarations?.find(node => moduleOf(node) !== undefined)
      const from = declaration === undefined ? undefined : moduleOf(declaration)
      if (declaration !== undefined && from !== undefined && ts.isStringLiteralLike(from)) {
        if (ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration)) lookAhead(from, from.getSourceFile(), (declaration.propertyName ?? declaration.name).text)
        symbol = want(from) ? undefined : checker.getAliasedSymbol(symbol)
        if (symbol !== undefined && !symbol.declarations?.length) {
          let starred = false
          for (const statement of program.getSourceFile(resolved(from, from.getSourceFile())?.resolvedFileName ?? '')?.statements ?? []) if (ts.isExportDeclaration(statement) && statement.exportClause === undefined && want(statement.moduleSpecifier)) starred = true
          if (starred) symbol = undefined
        }
      } else symbol = checker.getAliasedSymbol(symbol)
    }
    if (symbol === undefined) {
      retry.push(at)
      return
    }
    for (const declaration of symbol.declarations ?? []) {
      const file = declaration.getSourceFile()
      if (!ts.isSourceFile(declaration) && !file.isDeclarationFile && file.fileName.startsWith(sources)) queue.push(declaration)
    }
  }
  const walk = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      follow(checker.getSymbolAtLocation(node), node)
      return
    }
    if (ts.isImportTypeNode(node)) importTypeAhead(node)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) want(node.arguments[0])
    if (ts.isShorthandPropertyAssignment(node)) follow(checker.getShorthandAssignmentValueSymbol(node), node)
    const context = ts.isParameter(node) && !node.type ? contextOf(node.parent) : undefined
    if (context !== undefined) queue.push(context)
    if (ts.isBindingElement(node)) {
      const name = node.propertyName ?? node.name
      if (ts.isObjectBindingPattern(node.parent) && ts.isIdentifier(name)) follow(checker.getTypeAtLocation(node.parent).getProperty(name.text), node)
      queue.push(boundBy(node))
    }
    if (ts.isFunctionLike(node) && node.type) {
      for (const part of [...(node.typeParameters ?? []), ...node.parameters, node.type]) walk(part)
      return
    }
    if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.type) {
      walk(node.type)
      return
    }
    ts.forEachChild(node, walk)
  }
  const walked = new Set<ts.Node>()
  for (let again: ts.Node[] = []; ;) {
    let computed: { value: T } | { failure: unknown }
    try {
      computed = { value: compute(program) }
    } catch (failure) {
      computed = { failure }
    }
    for (const node of again) walk(node)
    for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
      if (walked.has(node)) continue
      walked.add(node)
      walk(node)
    }
    if (wanted.size === 0) {
      if ('value' in computed) return computed.value
      throw computed.failure
    }
    for (const file of wanted) admitted.add(file)
    wanted.clear()
    program = ts.createProgram([...admitted], options, host)
    checker = program.getTypeChecker()
    again = retry
    retry = []
  }
}

const remap = (schema: Schema, encode: (value: any) => unknown): Schema => {
  const sample = (s: Schema, path: string): any => {
    if (s.anyOf) {
      const objects = s.anyOf.filter((c: Schema) => c.type === 'object')
      if (objects.length) return Object.assign({}, ...objects.map((c: Schema) => sample(c, path)))
      return sample(s.anyOf[0], path)
    }
    if (s.type === 'array') return [sample(s.items, `${path}.*`)]
    if (s.type === 'object') return { __sdk_path__: path, ...Object.fromEntries(Object.entries(s.properties ?? {}).map(([key, child]) => [key, sample(child as Schema, `${path}.${key}`)])) }
    return { __sdk_path__: path }
  }
  const paths = new Map<string, string>()
  const collect = (value: any, path: string): void => {
    if (Array.isArray(value)) { if (typeof value[0]?.__sdk_path__ === 'string') paths.set(value[0].__sdk_path__.replace(/\.\*$/, ''), path); value.forEach(item => collect(item, `${path}.*`)); return }
    if (!value || typeof value !== 'object') return
    if (typeof value.__sdk_path__ === 'string') paths.set(value.__sdk_path__, path)
    for (const [key, child] of Object.entries(value)) if (key !== '__sdk_path__') collect(child, `${path}.${key}`)
  }
  collect(encode(sample(schema, '')), '')
  const convert = (s: Schema, path: string): Schema => {
    if (s.anyOf) return { ...s, anyOf: s.anyOf.map((c: Schema) => convert(c, path)) }
    if (s.type === 'array') return { ...s, items: convert(s.items, `${path}.*`) }
    if (s.type !== 'object') return s
    const rename = (key: string): string => paths.get(`${path}.${key}`)?.split('.').at(-1) ?? key
    return { ...s, properties: Object.fromEntries(Object.entries(s.properties ?? {}).map(([key, child]) => [rename(key), convert(child as Schema, `${path}.${key}`)])), required: (s.required ?? []).map(rename) }
  }
  return convert(schema, '')
}

export async function resultSchemas(root: string): Promise<Record<string, Schema>> {
  const { sessionFactsToWire, rewindOutcomeToWire } = await import(join(root, RESULT_SCHEMA_SOURCES.encoders))
  const sourceOf = (program: ts.Program, file: string): ts.SourceFile => program.getSourceFile(slashed(join(root, file)))!
  const targetsOf = (program: ts.Program): ts.Node[] => [...Object.values(DECLARED).map(([file, name]) => declaredIn(sourceOf(program, file), name)), ...HANDLED.map(name => handlerIn(sourceOf(program, RESULT_SCHEMA_SOURCES.arms), name))]
  return withReachedProgram(root, [RESULT_SCHEMA_SOURCES.projections, RESULT_SCHEMA_SOURCES.protocol, RESULT_SCHEMA_SOURCES.arms], targetsOf, program => {
    const checker = program.getTypeChecker()
    const shape = (type: ts.Type, at: string, seen = new Set<ts.Type>()): Schema => {
      if (type.flags & ts.TypeFlags.Any) throw new Error(`the SDK result type ${at} is any: every field of a result needs a type the package can name, read from the product's definitions (withReachedProgram in scripts/sdk/result-schemas.ts reads only the files those definitions reach)`)
      if (type.flags & ts.TypeFlags.Unknown) return {}
      if (type.isUnion()) {
        const choices = type.types.filter(t => !(t.flags & ts.TypeFlags.Undefined)).map(t => shape(t, at, seen))
        if (choices.length === 2 && choices.some(s => s.const === true) && choices.some(s => s.const === false)) return { type: 'boolean' }
        return choices.length === 1 ? choices[0]! : { anyOf: choices }
      }
      if (type.isStringLiteral() || type.isNumberLiteral()) return { const: type.value }
      if (type.flags & ts.TypeFlags.BooleanLiteral) return { const: checker.typeToString(type) === 'true' }
      if (type.flags & ts.TypeFlags.StringLike) return { type: 'string' }
      if (type.flags & ts.TypeFlags.NumberLike) return { type: 'number' }
      if (type.flags & ts.TypeFlags.Boolean) return { type: 'boolean' }
      if (type.flags & ts.TypeFlags.Null) return { type: 'null' }
      if (type.flags & (ts.TypeFlags.Never | ts.TypeFlags.Undefined)) return {}
      if (seen.has(type)) throw new Error(`recursive SDK result type: ${checker.typeToString(type)}`)
      const next = new Set(seen).add(type)
      if (checker.isTupleType(type)) {
        const members = new Map(checker.getTypeArguments(type as ts.TypeReference).map(member => shape(member, `${at}[]`, next)).map(member => [JSON.stringify(member), member]))
        return { type: 'array', items: members.size === 1 ? [...members.values()][0]! : { anyOf: [...members.values()] } }
      }
      if (checker.isArrayType(type)) return { type: 'array', items: shape(checker.getTypeArguments(type as ts.TypeReference)[0]!, `${at}[]`, next) }
      if (!(type.flags & ts.TypeFlags.Object) && !type.isIntersection()) throw new Error(`unsupported SDK result type: ${checker.typeToString(type)}`)
      const properties: Record<string, Schema> = {}
      const required: string[] = []
      for (const prop of type.getProperties()) {
        const field = checker.getTypeOfSymbol(prop)
        if (field.flags & ts.TypeFlags.Undefined) continue
        properties[prop.name] = shape(field, `${at}.${prop.name}`, next)
        if (!(prop.flags & ts.SymbolFlags.Optional)) required.push(prop.name)
      }
      const index = checker.getIndexTypeOfType(type, ts.IndexKind.String)
      return { type: 'object', properties, required, additionalProperties: index ? shape(index, `${at}.*`, next) : true }
    }
    const declared = (method: keyof typeof DECLARED): Schema => {
      const [file, name] = DECLARED[method]
      return shape(checker.getTypeAtLocation(declaredIn(sourceOf(program, file), name)), name)
    }
    const handler = (name: (typeof HANDLED)[number]): Schema => {
      const found = handlerIn(sourceOf(program, RESULT_SCHEMA_SOURCES.arms), name)
      const returns: Schema[] = []
      const returned = (node: ts.Node): void => {
        if (node !== found && ts.isFunctionLike(node)) return
        if (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression)) {
          const result = shape(checker.getTypeAtLocation(node.expression), name)
          for (const prop of node.expression.properties) {
            if (!ts.isPropertyAssignment(prop)) continue
            const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined
            if (key && ts.isStringLiteral(prop.initializer)) result.properties[key] = { const: prop.initializer.text }
            if (key && [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(prop.initializer.kind)) result.properties[key] = { const: prop.initializer.kind === ts.SyntaxKind.TrueKeyword }
          }
          returns.push(result)
        }
        ts.forEachChild(node, returned)
      }
      returned(found)
      if (!returns.length) throw new Error('SDK result has no object returns: ' + name)
      return returns.length === 1 ? returns[0]! : { anyOf: returns }
    }
    return {
      'session/facts': remap(declared('session/facts'), sessionFactsToWire),
      'session/rewind': remap(declared('session/rewind'), rewindOutcomeToWire),
      'agent/stop': handler('agent/stop'),
      'agent/resume': handler('agent/resume'),
    }
  })
}
