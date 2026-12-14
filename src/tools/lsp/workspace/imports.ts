import { dirname, extname, join, relative, resolve } from 'node:path'
import { languageForFile, loadGrammarEngine, parsePolyglot, type TSNode } from '../../../platform/grammars/grammarFacility.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { inside, readWorkspaceText, type ReadScope } from './files.js'
import { dependants, family, type Graph } from './graph.js'
import { jsonManifest, type Unit } from './manifests.js'

export type Resolved = { files: string[]; unit?: Unit }
export type Resolve = (from: string, specifier: string) => Promise<Resolved>
export type Link = { files: string[]; unit?: string }
export type Reach = { link(file: string): Promise<Link | undefined>; unread: ReadonlySet<string>; gaps(): string[] }

const SCAN_LIMIT = 8_000
const PARSE_LIMIT = 4_000
const sources = /\.(?:[cm]?[jt]sx?|pyi?)$/
const scripts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts']
const emitted: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }
const outputs = new Set(['dist', 'build', 'lib', 'out', 'esm', 'cjs', 'es', 'types'])
const grammars = new Set(['javascript', 'typescript', 'tsx', 'python'])
const scriptImport = /(?:\bfrom\s*|\bimport\s*|\b(?:require(?:\s*\.\s*resolve)?|import|requireActual|importActual)\s*\(\s*)(['"`])([^'"`\n$\\]+)\1/g
const scriptCall = /^(?:require(?:\.resolve)?|import|[\w$.]+\.(?:requireActual|importActual))$/
const pythonImport = /(?:^|[;:])[ \t]*(?:from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]*(\([^)]*\)|[^\n;]*)|import[ \t]+([^\n;]+))/gm

function memo<K, V>(cache: Map<K, V>, key: K, make: () => V): V {
  let value = cache.get(key)
  if (value === undefined) {
    value = make()
    cache.set(key, value)
  }
  return value
}

function pythonSpecifiers(text: string): string[] {
  const names = (list: string): string[] => list.replace(/#[^\n]*/g, '').replace(/[()]/g, '').split(',').map(item => item.trim().split(/\s+/)[0] ?? '').filter(name => /^[\w.]+$/.test(name))
  const found: string[] = []
  for (const match of text.replace(/\\\r?\n/g, ' ').matchAll(pythonImport)) {
    if (match[3] !== undefined) found.push(...names(match[3]))
    else if (match[1]) found.push(match[1], ...names(match[2] ?? '').map(name => `${match[1]}${match[1]!.endsWith('.') ? '' : '.'}${name}`))
  }
  return found
}

function likelyImports(file: string, text: string): string[] {
  return family(file) === 'python' ? pythonSpecifiers(text) : [...text.matchAll(scriptImport)].map(match => match[2]!)
}

function unescaped(text: string): string {
  const code = /^\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))$/.exec(text)
  if (code) return String.fromCodePoint(parseInt(code[1] ?? code[2] ?? code[3]!, 16))
  return ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v' } as Record<string, string>)[text[1]!] ?? text.slice(1)
}

export function quoted(node: TSNode | undefined): string | undefined {
  if (node?.type === 'template_string') return node.text.includes('${') ? undefined : node.text.slice(1, -1)
  return node?.type === 'string' ? node.namedChildren.map(part => part.type === 'escape_sequence' ? unescaped(part.text) : part.text).join('') : undefined
}

function scriptImports(node: TSNode, found: string[]): void {
  if (node.type === 'ERROR') return
  if (!node.hasError && (node.type === 'import_statement' || node.type === 'export_statement')) {
    const marks = node.children.filter(child => !child.isNamed).map(child => child.type)
    const source = node.type === 'import_statement' || marks.includes('from')
      ? node.namedChildren.find(child => child.type === 'string') ?? node.namedChildren.find(child => child.type === 'import_require_clause')?.namedChildren.find(child => child.type === 'string')
      : undefined
    const name = quoted(source)
    if (name !== undefined) {
      if (!marks.includes('type')) found.push(name)
      return
    }
  }
  if (!node.hasError && node.type === 'call_expression') {
    const [callee, args] = node.namedChildren
    const name = callee && scriptCall.test(callee.text) ? quoted(args?.namedChildren[0]) : undefined
    if (name !== undefined) found.push(name)
  }
  for (const child of node.namedChildren) if (/\b(?:require|import|export|requireActual|importActual)\b/.test(child.text)) scriptImports(child, found)
}

function pythonImports(node: TSNode, found: string[]): void {
  if (node.type === 'ERROR') return
  if (node.type === 'import_statement' || node.type === 'import_from_statement') {
    if (!node.hasError) found.push(...pythonSpecifiers(node.text))
    return
  }
  const typing = node.type === 'if_statement' && /^(?:typing\.)?TYPE_CHECKING$/.test(node.namedChildren[0]?.text ?? '')
  for (const [index, child] of node.namedChildren.entries()) if (!(typing && index === 1) && /\bimport\b/.test(child.text)) pythonImports(child, found)
}

export async function importsOf(file: string, text: string): Promise<string[] | undefined> {
  const language = languageForFile(file)
  if (!language || !grammars.has(language.name)) return undefined
  const engine = await loadGrammarEngine()
  if (engine.state !== 'ok') return undefined
  const parsed = await parsePolyglot(engine, language, text)
  if ('state' in parsed) return undefined
  try {
    const found: string[] = []
    if (language.name === 'python') pythonImports(parsed.tree.rootNode, found)
    else scriptImports(parsed.tree.rootNode, found)
    return [...new Set(found)]
  } finally {
    parsed.tree.delete()
  }
}

function starred(pattern: string, value: string): string | undefined {
  const star = pattern.indexOf('*')
  if (star < 0) return pattern === value ? '' : undefined
  const tail = pattern.slice(star + 1)
  return value.length >= pattern.length - 1 && value.startsWith(pattern.slice(0, star)) && value.endsWith(tail) ? value.slice(star, value.length - tail.length) : undefined
}

function leaves(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(leaves)
  return value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : []
}

function mapped(map: unknown, key: string): string[] {
  return Object.entries(map && typeof map === 'object' ? map : {}).flatMap(([pattern, value]) => {
    const middle = starred(pattern, key)
    return middle === undefined ? [] : leaves(value).map(target => target.replaceAll('*', middle))
  })
}

function entryTargets(data: Record<string, unknown>, subpath: string): string[] {
  const exported = data.exports
  const conditions = !exported || typeof exported !== 'object' || Array.isArray(exported) || Object.keys(exported).some(key => !key.startsWith('.'))
  const targets = mapped(conditions ? { '.': exported } : exported, subpath ? `./${subpath}` : '.')
  if (subpath) return [...targets, subpath]
  return [...targets, ...['source', 'module', 'main', 'types', 'typings'].flatMap(field => typeof data[field] === 'string' ? [data[field]] : []), 'index']
}

export function importResolver(graph: Graph, scope: ReadScope): Resolve {
  const known = new Set(graph.files)
  const script = (path: string): string | undefined => {
    if (known.has(path)) return path
    const extension = extname(path)
    const names = [...(emitted[extension] ?? []).map(next => path.slice(0, -extension.length) + next), ...scripts.map(suffix => path + suffix), ...scripts.map(suffix => join(path, `index${suffix}`))]
    return names.find(name => known.has(name))
  }
  const place = (unit: Unit, target: string): string | undefined => {
    const path = resolve(unit.dir, target)
    if (!inside(unit.dir, path)) return undefined
    const bare = path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '')
    const parts = toPosixSeparators(relative(unit.dir, bare)).split('/')
    while (parts.length > 1 && outputs.has(parts[0]!)) parts.shift()
    return script(path) ?? script(bare) ?? script(join(unit.dir, 'src', ...parts)) ?? script(join(unit.dir, ...parts))
  }
  const packages = new Map<string, Unit[]>()
  for (const unit of graph.units) if (unit.kind === 'node') packages.set(unit.name, [...(packages.get(unit.name) ?? []), unit])
  const read = async (file: string): Promise<Record<string, unknown>> => {
    try {
      return jsonManifest(await readWorkspaceText(file, scope))
    } catch {
      scope.signal?.throwIfAborted()
      return {}
    }
  }
  const manifests = new Map<Unit, Promise<Record<string, unknown>>>()
  const manifest = (unit: Unit): Promise<Record<string, unknown>> => memo(manifests, unit, () => read(join(unit.dir, 'package.json')))
  type Aliases = { base?: string; rows: Array<{ pattern: string; targets: string[] }> }
  const settings = new Map<string, Promise<Record<string, unknown>>>()
  const configs = new Map<string, Promise<Aliases>>()
  const aliases = (file: string, depth: number): Promise<Aliases> => memo(configs, `${depth}\n${file}`, async () => {
    const data = await memo(settings, file, () => read(file))
    const found: Aliases = { rows: [] }
    const parents = typeof data.extends === 'string' ? [data.extends] : Array.isArray(data.extends) ? data.extends : []
    for (const parent of parents) {
      if (typeof parent !== 'string' || !parent.startsWith('.') || depth > 4) continue
      const inherited = await aliases(resolve(dirname(file), parent.endsWith('.json') ? parent : `${parent}.json`), depth + 1)
      found.base = inherited.base ?? found.base
      if (inherited.rows.length) found.rows = inherited.rows
    }
    const options = data.compilerOptions && typeof data.compilerOptions === 'object' ? data.compilerOptions as Record<string, unknown> : {}
    if (typeof options.baseUrl === 'string') found.base = resolve(dirname(file), options.baseUrl)
    if (options.paths && typeof options.paths === 'object') {
      const prefix = (pattern: string): number => pattern.includes('*') ? pattern.indexOf('*') : Infinity
      found.rows = Object.entries(options.paths).map(([pattern, targets]) => ({ pattern, targets: leaves(targets).map(target => resolve(found.base ?? dirname(file), target)) })).sort((a, b) => prefix(b.pattern) - prefix(a.pattern))
    }
    return found
  })
  const configured = graph.units.filter(unit => unit.kind === 'node' && unit.configs.length)
  const aliased = async (from: string, specifier: string): Promise<string[]> => {
    const home = configured.find(unit => inside(unit.dir, from))
    for (const { base, rows } of await Promise.all((home?.configs ?? []).map(file => aliases(file, 0)))) {
      for (const { pattern, targets } of rows) {
        const middle = starred(pattern, specifier)
        const files = middle === undefined ? [] : targets.flatMap(target => script(target.replace('*', middle)) ?? [])
        if (files.length) return files
      }
      const file = base && script(join(base, specifier))
      if (file) return [file]
    }
    return []
  }
  const pythons = graph.units.filter(unit => unit.kind === 'python')
  const module = (root: string, name: string): string[] | undefined => {
    const files: string[] = []
    let path = root
    for (const part of name.split('.')) {
      const parent = join(path, '__init__.py')
      if (path !== root && known.has(parent)) files.push(parent)
      path = join(path, part)
    }
    const file = [`${path}.py`, join(path, '__init__.py'), `${path}.pyi`, join(path, '__init__.pyi')].find(candidate => known.has(candidate))
    return file ? [...files, file] : undefined
  }
  const python = (from: string, specifier: string): string[] => {
    const dots = /^\.*/.exec(specifier)![0].length
    const name = specifier.slice(dots)
    if (dots) {
      let base = dirname(from)
      for (let level = 1; level < dots; level++) base = dirname(base)
      const init = join(base, '__init__.py')
      return name ? module(base, name) ?? [] : known.has(init) ? [init] : []
    }
    let home = dirname(from)
    while (home !== graph.root && inside(graph.root, home) && known.has(join(home, '__init__.py'))) home = dirname(home)
    const near = pythons.filter(unit => inside(unit.dir, from))
    const roots = [home, ...[...near, ...pythons.filter(unit => !near.includes(unit))].flatMap(unit => [join(unit.dir, 'src'), unit.dir]), join(graph.root, 'src'), graph.root]
    for (const root of new Set(roots)) {
      const files = module(root, name)
      if (files) return files
    }
    return []
  }
  const named = async (name: string): Promise<Resolved> => {
    const [, owner = '', subpath = ''] = /^((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/.exec(name) ?? []
    const units = packages.get(owner) ?? []
    const files = await Promise.all(units.map(async unit => entryTargets(await manifest(unit), subpath).flatMap(target => place(unit, target) ?? [])))
    return units.length ? { files: [...new Set(files.flat())], unit: units[0] } : { files: [] }
  }
  const internal = async (from: string, name: string): Promise<Resolved> => {
    const home = graph.units.find(unit => unit.kind === 'node' && known.has(join(unit.dir, 'package.json')) && inside(unit.dir, from))
    if (!home) return { files: [] }
    const targets = mapped((await manifest(home)).imports, name)
    const outside = await Promise.all(targets.filter(target => !target.startsWith('.')).map(target => named(target)))
    const unit = outside.find(row => row.unit)?.unit
    return { files: [...new Set([...targets.flatMap(target => target.startsWith('.') ? place(home, target) ?? [] : []), ...outside.flatMap(row => row.files)])], ...(unit ? { unit } : {}) }
  }
  const answers = new Map<string, Promise<Resolved>>()
  return (from, specifier) => memo(answers, `${family(from)}\n${dirname(from)}\n${specifier}`, async () => {
    if (family(from) === 'python') return { files: python(from, specifier) }
    if (specifier.startsWith('#')) return internal(from, specifier)
    const name = specifier.replace(/[?#].*$/, '')
    if (name.startsWith('.')) {
      const file = script(resolve(dirname(from), name))
      return { files: file ? [file] : [] }
    }
    if (/^(?:\/|[a-z]+:)/.test(name)) return { files: [] }
    const files = await aliased(from, name)
    return files.length ? { files } : named(name)
  })
}

export async function importReach(graph: Graph, scope: ReadScope, starts: readonly string[], seeds: readonly string[], deep: boolean, loaded: (file: string) => string[]): Promise<Reach> {
  const resolveImport = importResolver(graph, scope)
  const importers = new Map<string, string[]>()
  const dependents = new Map<Unit, string[]>()
  const unread = new Set<string>()
  const queue = [...new Set(starts)]
  const queued = new Set(queue)
  const scan = async (file: string): Promise<string[]> => {
    try {
      const found = await Promise.all([...new Set(likelyImports(file, await readWorkspaceText(file, scope)))].map(specifier => resolveImport(file, specifier)))
      for (const unit of new Set(found.flatMap(row => row.unit && !row.files.length ? [row.unit] : []))) memo(dependents, unit, () => []).push(file)
      const targets = [...new Set([...found.flatMap(row => row.files), ...loaded(file)])].filter(target => target !== file)
      for (const target of targets) memo(importers, target, () => []).push(file)
      return targets
    } catch {
      scope.signal?.throwIfAborted()
      unread.add(file)
      return []
    }
  }
  for (let at = 0; at < Math.min(queue.length, SCAN_LIMIT);) {
    const wave = queue.slice(at, Math.min(at + 64, SCAN_LIMIT))
    at += wave.length
    for (const target of (await Promise.all(wave.map(scan))).flat()) {
      if (!deep || queued.has(target) || !sources.test(target)) continue
      queued.add(target)
      queue.push(target)
    }
  }
  const facts = new Map<string, Promise<{ files: Set<string>; units: Set<Unit> } | undefined>>()
  const unparsed = new Set<string>()
  let cut = false
  const confirmed = (file: string) => memo(facts, file, async () => {
    if (facts.size > PARSE_LIMIT) {
      cut = true
      return undefined
    }
    try {
      const specifiers = await importsOf(file, await readWorkspaceText(file, scope))
      if (!specifiers) {
        unparsed.add(file)
        return undefined
      }
      const found = await Promise.all(specifiers.map(specifier => resolveImport(file, specifier)))
      return { files: new Set([...found.flatMap(row => row.files), ...loaded(file)]), units: new Set(found.flatMap(row => row.unit && !row.files.length ? [row.unit] : [])) }
    } catch {
      scope.signal?.throwIfAborted()
      unparsed.add(file)
      return undefined
    }
  })
  const origin = new Set(seeds)
  const packages = dependants(graph, seeds.flatMap(graph.owners))
  const refuted = new Set<string>()
  type Hop = { to: string } | { unit: Unit }
  const edge = (caller: string, hop: Hop): string => `${caller}\n${'to' in hop ? hop.to : hop.unit.dir}`
  let hops: Map<string, Hop> | undefined
  const grow = (): Map<string, Hop> => {
    const next = new Map<string, Hop>()
    const order = [...origin]
    const visit = (caller: string, hop: Hop): void => {
      if (origin.has(caller) || next.has(caller) || refuted.has(caller) || refuted.has(edge(caller, hop))) return
      next.set(caller, hop)
      order.push(caller)
    }
    for (let at = 0; at < order.length; at++) for (const caller of importers.get(order[at]!) ?? []) visit(caller, { to: order[at]! })
    for (const unit of packages) for (const caller of dependents.get(unit) ?? []) visit(caller, { unit })
    for (let at = 0; at < order.length; at++) for (const caller of importers.get(order[at]!) ?? []) visit(caller, { to: order[at]! })
    return next
  }
  for (const list of [...importers.values(), ...dependents.values()]) list.sort()
  return {
    unread,
    gaps: () => [
      ...(queue.length > SCAN_LIMIT ? [`imports were read in the first ${SCAN_LIMIT} files that the tests reach; ${queue.length - SCAN_LIMIT} more were not read`] : []),
      ...(unparsed.size ? [`imports could not be parsed in ${unparsed.size} file(s): ${[...unparsed].sort().slice(0, 3).map(file => toPosixSeparators(relative(graph.root, file))).join(', ')}${unparsed.size > 3 ? ', …' : ''}`] : []),
      ...(cut ? [`import chains were checked through ${PARSE_LIMIT} files; chains beyond them were dropped`] : []),
    ],
    link: async file => {
      for (;;) {
        scope.signal?.throwIfAborted()
        const tree = hops ??= grow()
        if (!origin.has(file) && !tree.has(file)) return undefined
        const link: Link = { files: [file] }
        let hop = tree.get(file)
        while (hop) {
          const at = link.files.at(-1)!
          const real = await confirmed(at)
          if (!('to' in hop ? real?.files.has(hop.to) : real?.units.has(hop.unit))) {
            refuted.add(real ? edge(at, hop) : at)
            if (hops === tree) hops = undefined
            break
          }
          if ('unit' in hop) link.unit = hop.unit.name
          else link.files.push(hop.to)
          hop = 'to' in hop ? tree.get(hop.to) : undefined
        }
        if (!hop) return link
      }
    },
  }
}
