import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import ts from 'typescript'
import { calleeName, declarationOf, parseSource, slash, stringText, unwrap } from '../gate/sourceCensus.ts'
import { BUNDLE_ENTRIES } from '../build/bundleEntries.ts'
import { runnerLaunches } from '../lib/runnerLaunches.ts'
import { factsOf, srcOf } from '../lib/sourceTextReads.ts'

type EdgeKind = 'import' | 'run' | 'lazy' | 'type'
type Edge = { to: string; kind: EdgeKind }
type Blind = { imports: number; paths: number; children: number; git: number }
type Facts = { edges: Edge[]; names: Set<string>; walks: Set<string>; bundle: boolean; blind: Blind }
type Tree = { root: string; list: string[]; files: Set<string>; dirs: Set<string>; aliases: Map<string, string> }
type Step = { hops: number; via: string; kind: EdgeKind }
type How = 'member' | 'runner' | 'import' | 'run' | 'lazy' | 'text' | 'walk'
type Dep = { how: How; hops: number; via: string }

const CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
const RUNNABLE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|sh|py)$/
const BUNDLE = 'dist/mercury.mjs'
const BUILT_HELPER = 'scripts/lib/builtProduct.ts'
const BUILT_ENTRIES = ['src/boot/main.tsx', 'src/daemon/runner/runHeadless.ts']
const ROOT_NAMES = new Set(['ROOT', 'REPO', 'REPO_ROOT', 'REAL_ROOT', 'root', 'repo', 'repoRoot', 'repo_root', 'GRAPH_ROOT', 'TREE'])
const DIR_NAMES = new Set(['__dirname', 'HERE', 'here', 'DIR', 'dir', 'SUITE_DIR', 'suiteDir'])
const FOLDER_NAMES = new Map([['SRC', 'src'], ['SRC_DIR', 'src'], ['srcDir', 'src'], ['SCRIPTS', 'scripts'], ['SCRIPTS_DIR', 'scripts']])
const SPAWNERS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'])
const FS_READERS = new Set(['readFileSync', 'readFile', 'readdirSync', 'readdir', 'existsSync', 'statSync', 'lstatSync', 'openSync', 'createReadStream', 'file', 'opendirSync', 'accessSync'])
const PASS_THROUGH = new Set(['fileURLToPath', 'pathToFileURL', 'String', 'realpathSync', 'normalize', 'toString'])
const WALKER = /^(?:Glob|readdir|opendir|scan|walk|glob|ls|list|collect|census|gather|crawl|enumerate|discover|files|tree|load|git)/i
const TOKEN = /(?<![A-Za-z0-9_@./-])(?:[A-Za-z0-9_@.-]+\/)+[A-Za-z0-9_@.*-]+/g
const WHOLE = /^(?:(src|scripts)\/)?\*\*(?:\/.*)?$/
const RUNNER = /^scripts\/[^/]+\/run-all\.sh$/
const LIST_FOLDER = /scripts\/([A-Za-z0-9_-]+)\/\$name/
const SOURCED = /^(?:\.|source)\s/
const PY_SPAWNS = /\b(?:subprocess\.(?:run|Popen|call|check_call|check_output)|os\.(?:system|popen|exec[a-z]*|spawn[a-z]*))\s*\(/
const PY_JOIN = /\bjoin\(\s*([A-Za-z_][\w.]*)\s*((?:,\s*['"][^'"\s]+['"])+)\s*\)/g
const EAGER = new Set<EdgeKind>(['import', 'run'])
const VALUE = new Set<EdgeKind>(['import', 'run', 'lazy'])
const EVERY = new Set<EdgeKind>(['import', 'run', 'lazy', 'type'])
const UNLISTED = new Set(['.git', '.mercury', 'dist', 'node_modules'])
const STORE = '.mercury/gate/computed-watch.json'

const blank = (): Facts => ({ edges: [], names: new Set(), walks: new Set(), bundle: false, blind: { imports: 0, paths: 0, children: 0, git: 0 } })

const globs = new Map<string, InstanceType<typeof Bun.Glob>>()
function globOf(pattern: string): InstanceType<typeof Bun.Glob> {
  let g = globs.get(pattern)
  if (!g) {
    g = new Bun.Glob(pattern)
    globs.set(pattern, g)
  }
  return g
}

function treeOf(root: string, tracked: string[]): Tree {
  const files = new Set(tracked)
  const dirs = new Set<string>()
  for (const f of tracked) {
    let d = posix.dirname(f)
    while (d !== '.' && !dirs.has(d)) {
      dirs.add(d)
      d = posix.dirname(d)
    }
  }
  const aliases = new Map<string, string>()
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), path => readFileSync(path, 'utf8')).config as { compilerOptions?: { paths?: Record<string, string[]> } } | undefined
  for (const [name, targets] of Object.entries(config?.compilerOptions?.paths ?? {})) if (targets[0]) aliases.set(name, posix.normalize(targets[0]))
  return { root, list: tracked, files, dirs, aliases }
}

function moduleOf(tree: Tree, from: string, spec: string): string | null {
  const plain = spec.startsWith('file://') ? spec.slice(7) : spec
  let base: string
  if (plain.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from), plain))
  else if (isAbsolute(plain)) base = slash(relative(tree.root, plain))
  else if (tree.aliases.has(plain)) base = tree.aliases.get(plain)!
  else if (tree.dirs.has(plain.split('/')[0]!)) base = posix.normalize(plain)
  else return null
  if (base.startsWith('..')) return null
  const stem = base.replace(/\.(?:js|jsx|mjs)$/, '')
  for (const cand of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, `${base}/index.ts`, `${base}/index.tsx`]) if (tree.files.has(cand)) return cand
  return null
}

function typeOnly(s: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(s)) return s.isTypeOnly
  const clause = s.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  const named = clause.namedBindings
  return clause.name === undefined && named !== undefined && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(el => el.isTypeOnly)
}

const isFunction = (n: ts.Node): boolean => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)

function sourceFacts(tree: Tree, rel: string): Facts {
  const facts = blank()
  const kind = /\.(?:tsx|jsx)$/.test(rel) ? ts.ScriptKind.TSX : /\.(?:js|mjs|cjs)$/.test(rel) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const sf = ts.createSourceFile(rel, readFileSync(join(tree.root, rel), 'utf8'), ts.ScriptTarget.Latest, false, kind)
  const edge = (spec: string, how: EdgeKind): void => {
    const to = moduleOf(tree, rel, spec)
    if (to) facts.edges.push({ to, kind: how })
  }
  const walk = (n: ts.Node, deferred: boolean): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
      if (n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier)) edge(n.moduleSpecifier.text, typeOnly(n) ? 'type' : 'import')
      return
    }
    if (ts.isImportEqualsDeclaration(n)) {
      const ref = n.moduleReference
      if (ts.isExternalModuleReference(ref) && ts.isStringLiteralLike(ref.expression)) edge(ref.expression.text, n.isTypeOnly ? 'type' : 'import')
      return
    }
    if (ts.isImportTypeNode(n)) {
      const arg = n.argument
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteralLike(arg.literal)) edge(arg.literal.text, 'type')
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      const first = n.arguments[0]
      if (first && ts.isStringLiteralLike(first)) edge(first.text, deferred ? 'lazy' : 'import')
      else facts.blind.imports++
    }
    const inner = deferred || isFunction(n)
    ts.forEachChild(n, child => walk(child, inner))
  }
  walk(sf, false)
  return facts
}

function scriptFacts(tree: Tree, rel: string): Facts {
  const facts = blank()
  const { sf } = parseSource(tree.root, join(tree.root, rel))
  const fileAbs = join(tree.root, rel)
  const dirAbs = posix.dirname(fileAbs)
  const named = (x: ts.Identifier, depth: number): string | null => {
    const decl = declarationOf(x)
    const folder = FOLDER_NAMES.get(x.text)
    const anchor = ROOT_NAMES.has(x.text) ? tree.root : folder !== undefined ? join(tree.root, folder) : null
    if (decl && ts.isVariableDeclaration(decl)) return decl.initializer ? (text(decl.initializer, depth + 1) ?? anchor) : null
    if (decl && !ts.isImportSpecifier(decl) && !ts.isImportClause(decl)) return null
    return anchor ?? (DIR_NAMES.has(x.text) ? dirAbs : null)
  }
  const text = (e: ts.Expression, depth = 0): string | null => {
    if (depth > 8) return null
    const x = unwrap(e)
    const lit = stringText(x)
    if (lit !== undefined) return lit
    if (ts.isIdentifier(x)) return named(x, depth)
    if (ts.isPropertyAccessExpression(x)) {
      const owner = unwrap(x.expression)
      const prop = x.name.text
      if (ts.isMetaProperty(owner)) return prop === 'dir' || prop === 'dirname' ? dirAbs : prop === 'path' || prop === 'filename' || prop === 'url' ? fileAbs : null
      return prop === 'pathname' || prop === 'href' ? text(owner, depth + 1) : null
    }
    if (ts.isTemplateExpression(x)) {
      let out = x.head.text
      for (const span of x.templateSpans) {
        const part = text(span.expression, depth + 1)
        if (part === null) return null
        out += part + span.literal.text
      }
      return out
    }
    if (ts.isBinaryExpression(x)) {
      const op = x.operatorToken.kind
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return text(x.right, depth + 1)
      if (op !== ts.SyntaxKind.PlusToken) return null
      const left = text(x.left, depth + 1)
      const right = left === null ? null : text(x.right, depth + 1)
      return left === null || right === null ? null : left + right
    }
    if (ts.isConditionalExpression(x)) return text(x.whenFalse, depth + 1) ?? text(x.whenTrue, depth + 1)
    if (ts.isNewExpression(x)) {
      const args = x.arguments ?? []
      if (calleeName(x) !== 'URL' || !args[0]) return null
      const spec = text(args[0], depth + 1)
      const base = args[1] ? text(args[1], depth + 1) : ''
      if (spec === null || base === null) return null
      return base === '' ? spec : resolve(posix.dirname(base), spec)
    }
    if (!ts.isCallExpression(x)) return null
    const name = calleeName(x)
    const args = [...x.arguments]
    if (name === 'cwd' && args.length === 0) return tree.root
    if (name === 'join' || name === 'resolve') {
      const parts: string[] = []
      for (const a of args) {
        const part = ts.isSpreadElement(a) ? null : text(a, depth + 1)
        if (part === null) return null
        parts.push(part)
      }
      if (parts.length === 0) return null
      return name === 'resolve' ? resolve(tree.root, ...parts) : posix.join(...parts)
    }
    if (name === 'dirname' && args[0]) {
      const inner = text(args[0], depth + 1)
      return inner === null ? null : posix.dirname(inner)
    }
    if (name === undefined || !PASS_THROUGH.has(name)) return null
    const callee = unwrap(x.expression)
    const subject = args[0] ?? (ts.isPropertyAccessExpression(callee) ? callee.expression : undefined)
    return subject ? text(subject, depth + 1) : null
  }
  const relOf = (s: string): string | null => {
    const t = s.startsWith('file://') ? s.slice(7) : s
    if (t === '' || /\s/.test(t)) return null
    if (isAbsolute(t)) {
      const r = slash(relative(tree.root, t))
      return r.startsWith('..') ? null : r
    }
    if (t.startsWith('.') || !t.includes('/')) return null
    return posix.normalize(t).replace(/\/$/, '')
  }
  const handedTo = (n: ts.Node): ts.CallExpression | ts.NewExpression | null => {
    const p = n.parent
    if (!ts.isCallExpression(p) && !ts.isNewExpression(p)) return null
    const args: readonly ts.Node[] = p.arguments ?? []
    return args.includes(n) ? p : null
  }
  const argument = (n: ts.Node): boolean => handedTo(n) !== null || ts.isArrayLiteralExpression(n.parent)
  const walked = (n: ts.Node): boolean => {
    const call = handedTo(n)
    return call !== null && WALKER.test(calleeName(call) ?? '')
  }
  const tokens = (chunk: string, run: boolean): void => {
    if (!chunk.includes('/')) return
    if (chunk.includes(BUNDLE)) facts.bundle = true
    for (const m of chunk.matchAll(TOKEN)) {
      const t = posix.normalize(m[0]).replace(/\.+$/, '')
      if (!tree.files.has(t)) continue
      if (run && RUNNABLE.test(t)) facts.edges.push({ to: t, kind: 'run' })
      else facts.names.add(t)
    }
  }
  const place = (n: ts.Node, s: string, run: boolean): boolean => {
    const call = tree.dirs.has(s) && !s.includes('/') ? handedTo(n) : null
    const lister = call === null ? undefined : calleeName(call)
    if (lister !== undefined && WALKER.test(lister) && !/^git/i.test(lister)) {
      facts.walks.add(s)
      return true
    }
    const r = relOf(s)
    if (r === null) return false
    if (r === 'dist' || r.startsWith('dist/')) {
      facts.bundle = true
      return true
    }
    if (tree.files.has(r)) {
      if (run && RUNNABLE.test(r)) facts.edges.push({ to: r, kind: 'run' })
      else facts.names.add(r)
      return true
    }
    if (r !== '' && !r.includes('*') && !tree.dirs.has(r)) return false
    if (walked(n)) facts.walks.add(r === '' ? '.' : r)
    return true
  }
  const rooted = (e: ts.Node): boolean => {
    let hit = false
    const seek = (n: ts.Node): void => {
      if (hit) return
      if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) {
        const s = text(n)
        if (s !== null && (s === tree.root || s.startsWith(`${tree.root}/`))) {
          hit = true
          return
        }
      }
      ts.forEachChild(n, seek)
    }
    seek(e)
    return hit
  }
  const loads = (callee: ts.Expression): boolean => {
    if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) return true
    if (!ts.isPropertyAccessExpression(callee)) return false
    const owner = unwrap(callee.expression)
    const prop = callee.name.text
    return (prop === 'resolve' && ((ts.isIdentifier(owner) && owner.text === 'require') || ts.isMetaProperty(owner))) || (prop === 'module' && ts.isIdentifier(owner) && owner.text === 'mock')
  }
  const evaluable = (n: ts.Node): n is ts.Expression =>
    ts.isStringLiteral(n) ||
    ts.isNoSubstitutionTemplateLiteral(n) ||
    ts.isTemplateExpression(n) ||
    ts.isCallExpression(n) ||
    ts.isNewExpression(n) ||
    (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
    ((ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) && argument(n))
  const walk = (n: ts.Node, run: boolean): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
      if (n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier)) {
        const to = moduleOf(tree, rel, n.moduleSpecifier.text)
        if (to) facts.edges.push({ to, kind: typeOnly(n) ? 'type' : 'import' })
      }
      return
    }
    if (ts.isImportEqualsDeclaration(n)) {
      const ref = n.moduleReference
      const to = ts.isExternalModuleReference(ref) && ts.isStringLiteralLike(ref.expression) ? moduleOf(tree, rel, ref.expression.text) : null
      if (to) facts.edges.push({ to, kind: n.isTypeOnly ? 'type' : 'import' })
      return
    }
    if (ts.isImportTypeNode(n)) {
      const arg = n.argument
      const to = ts.isLiteralTypeNode(arg) && ts.isStringLiteralLike(arg.literal) ? moduleOf(tree, rel, arg.literal.text) : null
      if (to) facts.edges.push({ to, kind: 'type' })
      return
    }
    if (ts.isCallExpression(n)) {
      const name = calleeName(n)
      if (loads(unwrap(n.expression))) {
        const first = n.arguments[0]
        const spec = first ? text(first) : null
        const to = spec === null ? null : moduleOf(tree, rel, spec)
        if (to) facts.edges.push({ to, kind: 'import' })
        else if (spec === null) facts.blind.imports++
        for (const rest of n.arguments.slice(1)) walk(rest, run)
        return
      }
      if (name !== undefined && SPAWNERS.has(name)) {
        const before = facts.edges.length
        const had = facts.bundle
        facts.bundle = false
        for (const a of n.arguments) walk(a, true)
        const ran = facts.edges.length > before || facts.bundle
        facts.bundle = facts.bundle || had
        const program = n.arguments[0] ? text(n.arguments[0]) : null
        if (!ran && program !== null && /(?:^|\/)git$/.test(program)) facts.blind.git++
        else if (!ran) facts.blind.children++
        return
      }
      if (name !== undefined && FS_READERS.has(name) && n.arguments[0] && text(n.arguments[0]) === null && rooted(n.arguments[0])) facts.blind.paths++
    }
    if (evaluable(n)) {
      const s = text(n)
      if (s !== null && place(n, s, run)) return
      if (s !== null && stringText(n) !== undefined) {
        tokens(s, run)
        return
      }
    }
    if (ts.isTemplateExpression(n)) {
      tokens(n.head.text, run)
      for (const span of n.templateSpans) tokens(span.literal.text, run)
    }
    ts.forEachChild(n, child => walk(child, run))
  }
  walk(sf, false)
  return facts
}

function shellFacts(tree: Tree, rel: string, runner: boolean): Facts {
  const facts = blank()
  const dir = posix.dirname(rel)
  for (const raw of readFileSync(join(tree.root, rel), 'utf8').split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.includes(BUNDLE)) facts.bundle = true
    const plain = line
      .replace(/"?\$\(dirname "\$\{?(?:BASH_SOURCE\[0\]|0)\}?"\)"?/g, dir)
      .replace(/"?\$\{?(?:here|HERE|dir|DIR|SUITE_DIR|suite_dir)\}?"?(?=\/)/g, dir)
      .replace(/"?\$\{?(?:root|ROOT|repo|REPO|repo_root|REPO_ROOT)\}?"?\//g, '')
    for (const m of plain.matchAll(TOKEN)) {
      const t = posix.normalize(m[0]).replace(/\.+$/, '')
      const hits = !t.includes('*') ? (tree.files.has(t) ? [t] : []) : tree.dirs.has(t.split('/')[0]!) ? tree.list.filter(f => globOf(t).match(f)) : []
      for (const f of hits) {
        if (!RUNNABLE.test(f)) facts.names.add(f)
        else if (!runner || SOURCED.test(line)) facts.edges.push({ to: f, kind: 'run' })
      }
    }
  }
  return facts
}

function pythonFacts(tree: Tree, rel: string): Facts {
  const facts = blank()
  const dir = posix.dirname(rel)
  const code = readFileSync(join(tree.root, rel), 'utf8')
    .split('\n')
    .filter(line => !line.trimStart().startsWith('#'))
    .join('\n')
  if (code.includes(BUNDLE)) facts.bundle = true
  const spawns = PY_SPAWNS.test(code)
  const found = (t: string): void => {
    if (t === BUNDLE) facts.bundle = true
    if (!tree.files.has(t)) return
    if (spawns && RUNNABLE.test(t) && t.startsWith('scripts/')) facts.edges.push({ to: t, kind: 'run' })
    else facts.names.add(t)
  }
  for (const m of code.matchAll(/['"]([^'"\s]+)['"]/g)) if (m[1]!.includes('/')) found(posix.normalize(m[1]!))
  for (const m of code.matchAll(PY_JOIN)) {
    const segments = [...m[2]!.matchAll(/['"]([^'"\s]+)['"]/g)].map(s => s[1]!)
    found(posix.normalize(posix.join(DIR_NAMES.has(m[1]!) ? dir : '', ...segments)))
  }
  for (const m of code.matchAll(/^\s*(?:from\s+([A-Za-z_][\w.]*)\s+import|import\s+([A-Za-z_][\w.]*))/gm)) {
    const mod = (m[1] ?? m[2]!).split('.').join('/')
    const to = [`${dir}/${mod}.py`, `scripts/${mod}.py`].find(cand => tree.files.has(cand))
    if (to) facts.edges.push({ to, kind: 'import' })
  }
  return facts
}

function wholeScope(walk: string): string | null {
  if (walk === '.') return ''
  if (walk === 'src' || walk === 'scripts') return walk
  const m = WHOLE.exec(walk)
  return m ? (m[1] ?? '') : null
}

function covers(walk: string, path: string): boolean {
  const scope = wholeScope(walk)
  if (scope !== null) return scope === '' || path.startsWith(`${scope}/`)
  return walk.includes('*') ? globOf(walk).match(path) : path.startsWith(`${walk}/`)
}

function graphOf(root: string, tracked: string[]) {
  const tree = treeOf(root, tracked)
  const memo = new Map<string, Facts>()
  const unread: string[] = []
  const factsAt = (rel: string): Facts => {
    let facts = memo.get(rel)
    if (facts) return facts
    try {
      if (rel.startsWith('src/')) facts = CODE.test(rel) ? sourceFacts(tree, rel) : blank()
      else if (CODE.test(rel)) facts = scriptFacts(tree, rel)
      else if (rel.endsWith('.sh')) facts = shellFacts(tree, rel, false)
      else if (rel.endsWith('.py')) facts = pythonFacts(tree, rel)
      else facts = blank()
    } catch (error) {
      unread.push(`${rel}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
      facts = blank()
    }
    memo.set(rel, facts)
    return facts
  }
  const reach = (start: string[], allowed: Set<EdgeKind>): Map<string, Step> => {
    const seen = new Map<string, Step>()
    for (const s of start) seen.set(s, { hops: 0, via: '', kind: 'import' })
    let frontier = [...start]
    for (let hops = 0; frontier.length > 0; hops++) {
      const next: string[] = []
      const spread = (fromSource: boolean): void => {
        for (let i = 0; i < frontier.length; i++) {
          const f = frontier[i]!
          if (f.startsWith('src/') !== fromSource || RUNNER.test(f)) continue
          for (const e of factsAt(f).edges) {
            if (!allowed.has(e.kind) || seen.has(e.to)) continue
            seen.set(e.to, { hops: fromSource ? hops + 1 : hops, via: f, kind: e.kind })
            ;(fromSource ? next : frontier).push(e.to)
          }
        }
      }
      spread(false)
      spread(true)
      frontier = next
    }
    return seen
  }
  return { tree, memo, unread, factsAt, reach }
}

function launchesOf(root: string, tree: Tree) {
  return runnerLaunches(root).map(row => {
    const runner = `scripts/${row.suite}/run-all.sh`
    const executed = row.launched.map(slash).filter(f => tree.files.has(f))
    const runnerFacts = tree.files.has(runner) ? shellFacts(tree, runner, true) : blank()
    const folder = (tree.files.has(runner) ? LIST_FOLDER.exec(readFileSync(join(root, runner), 'utf8'))?.[1] : undefined) ?? row.suite
    return { suite: row.suite, runner, executed, runnerFacts, folder, sourced: runnerFacts.edges.map(e => e.to) }
  })
}

function readWatchGraph(root: string, tracked: string[], named: Map<string, string[]>, listings: Map<string, string[]>) {
  const { tree, memo, unread, factsAt, reach } = graphOf(root, tracked)
  const suites = launchesOf(root, tree).map(({ suite, runner, executed, runnerFacts, folder, sourced }) => {
    const start = [...new Set([...executed, ...sourced])]
    const eager = reach(start, EAGER)
    const value = reach(start, VALUE)
    const every = reach(start, EVERY)
    const deps = new Map<string, Dep>()
    for (const f of executed) deps.set(f, { how: 'member', hops: 0, via: runner })
    for (const f of sourced) if (!deps.has(f)) deps.set(f, { how: 'runner', hops: 0, via: runner })
    for (const [f, at] of eager) if (!deps.has(f)) deps.set(f, { how: at.kind === 'run' ? 'run' : 'import', hops: at.hops, via: at.via })
    for (const [f, at] of value) if (!deps.has(f)) deps.set(f, { how: 'lazy', hops: at.hops, via: at.via })
    const whole: Array<{ scope: string; via: string }> = []
    const naming: string[] = []
    const blind: Blind = { imports: 0, paths: 0, children: 0, git: 0 }
    const note = (f: string, how: How, via: string): void => {
      const was = deps.get(f)
      if (!was || was.how === 'lazy' || (was.how === 'import' && was.hops > 0)) deps.set(f, { how, hops: 0, via })
    }
    const read = (f: string, facts: Facts): void => {
      for (const name of [...facts.names, ...(named.get(f) ?? [])].sort()) if (tree.files.has(name)) note(name, f === runner ? 'runner' : 'text', f)
      for (const w of [...facts.walks, ...(listings.get(f) ?? [])].sort()) {
        const scope = wholeScope(w)
        if (scope !== null) {
          whole.push({ scope, via: f })
          continue
        }
        const under = w.includes('*') ? globOf(w) : null
        for (const t of tree.list) if (under === null ? t.startsWith(`${w}/`) : under.match(t)) note(t, 'walk', f)
      }
      if (f === BUILT_HELPER) for (const entry of BUILT_ENTRIES) if (tree.files.has(entry)) note(entry, 'run', f)
      if (facts.bundle) naming.push(f)
      blind.imports += facts.blind.imports
      blind.paths += facts.blind.paths
      blind.children += facts.blind.children
      blind.git += facts.blind.git
    }
    read(runner, runnerFacts)
    for (const f of [...value.keys()].sort()) if (!f.startsWith('src/')) read(f, factsAt(f))
    return { suite, folder, members: executed, deps, typed: every.size - value.size, naming, bundle: [] as string[], whole, blind }
  })
  const back = new Map<string, string[]>()
  for (const [from, facts] of memo) {
    for (const e of facts.edges) {
      if (!VALUE.has(e.kind)) continue
      const list = back.get(e.to)
      if (list) list.push(from)
      else back.set(e.to, [from])
    }
  }
  const roads = new Set<string>([...memo].filter(([, facts]) => facts.bundle).map(([f]) => f))
  const queue = [...roads]
  while (queue.length > 0) {
    for (const from of back.get(queue.pop()!) ?? []) {
      if (roads.has(from)) continue
      roads.add(from)
      queue.push(from)
    }
  }
  for (const s of suites) s.bundle = s.members.filter(f => roads.has(f))
  const parsed = [...memo.keys()]
  let edges = 0
  for (const facts of memo.values()) edges += facts.edges.length
  const targets = (rel: string): string[] => factsAt(rel).edges.map(e => e.to)
  const names = (rel: string): string[] => [...factsAt(rel).names, ...(named.get(rel) ?? [])].filter(name => tree.files.has(name))
  return { suites, targets, names, unread: unread.sort(), edges, files: { src: parsed.filter(f => f.startsWith('src/')).length, other: parsed.filter(f => !f.startsWith('src/')).length } }
}

function walkedFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (UNLISTED.has(entry.name)) continue
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else out.push(rel)
    }
  }
  walk('')
  return out.sort()
}

function gitOut(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

function listedFiles(root: string): string[] {
  const files = [...new Set((gitOut(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']) ?? '').split('\0').filter(Boolean))].sort()
  return files.length > 0 ? files : walkedFiles(root)
}

function treeDigest(root: string): string | null {
  if (gitOut(root, ['check-ignore', STORE]) === null) return null
  const staged = gitOut(root, ['ls-files', '-s', '-z'])
  const changed = gitOut(root, ['diff', '--name-only', '-z'])
  const added = gitOut(root, ['ls-files', '-z', '--others', '--exclude-standard'])
  if (staged === null || changed === null || added === null) return null
  const hash = createHash('sha256').update(staged)
  for (const file of [...new Set(`${changed}${added}`.split('\0').filter(Boolean))].sort()) {
    hash.update(`\0${file}\0`)
    try {
      hash.update(readFileSync(join(root, file)))
    } catch {
      hash.update('\0')
    }
  }
  return hash.digest('hex')
}

type ComputedRead = { watch: Record<string, string[]>; unread: string[]; deep: Record<string, string[]>; built: string[] }

function keptRead(store: string, tree: string): ComputedRead | null {
  try {
    const kept = JSON.parse(readFileSync(store, 'utf8')) as { tree?: string; watch?: Record<string, string[]>; unread?: string[]; deep?: Record<string, string[]>; built?: string[] }
    return kept.tree === tree && kept.watch !== undefined && Array.isArray(kept.unread) && kept.deep !== undefined && Array.isArray(kept.built)
      ? { watch: kept.watch, unread: kept.unread, deep: kept.deep, built: kept.built }
      : null
  } catch {
    return null
  }
}

function keepRead(store: string, tree: string, read: ComputedRead): void {
  try {
    mkdirSync(dirname(store), { recursive: true })
    const draft = `${store}.${process.pid}`
    writeFileSync(draft, JSON.stringify({ tree, ...read }))
    renameSync(draft, store)
  } catch {
    return
  }
}

function fenceOf(root: string, listed: string[]) {
  const fence = factsOf(root, { scripts: listed.filter(f => f.startsWith('scripts/')), src: srcOf(listed), listed: true })
  const named = new Map<string, string[]>()
  const listings = new Map<string, string[]>()
  const folders = new Map<string, string>()
  for (const file of listed) if (file.startsWith('src/')) for (let dir = posix.dirname(file); dir !== 'src' && dir !== '.'; dir = posix.dirname(dir)) folders.set(dir.toLowerCase(), dir)
  let opened = 0
  let onlyNamed = 0
  for (const [script, facts] of fence.facts) {
    opened += facts.pins.size
    onlyNamed += facts.namesOnly.size
    if (facts.pins.size + facts.namesOnly.size > 0) named.set(script, [...facts.pins.keys(), ...facts.namesOnly.keys()])
    const held = [...facts.listed.keys()].flatMap(folder => (folders.has(folder) ? [`${folders.get(folder)}/*`] : []))
    if (held.length > 0) listings.set(script, held)
  }
  return { named, listings, fence: { opened, onlyNamed, scripts: named.size, listers: listings.size } }
}

export function watchGraphOf(root: string) {
  const listed = listedFiles(root)
  const { named, listings, fence } = fenceOf(root, listed)
  return { ...readWatchGraph(root, listed, named, listings), listed, fence }
}

export type RoadHow = Exclude<EdgeKind, 'type'> | 'text' | 'walk' | 'product' | 'bundle' | 'runner' | 'preload'
export type Road = Array<{ how: RoadHow; file: string }>

export function proofsReaching(root: string, changed: string[]) {
  const listed = listedFiles(root)
  const { named, listings } = fenceOf(root, listed)
  const present = new Set(listed)
  const gone = changed.filter(f => !present.has(f))
  const { tree, unread, factsAt } = graphOf(root, [...listed, ...gone])
  const launches = launchesOf(root, tree)
  const bunfig = present.has('bunfig.toml') ? readFileSync(join(root, 'bunfig.toml'), 'utf8') : ''
  const preloads = ['bunfig.toml', ...[...(/^\s*preload\s*=\s*\[([^\]]*)\]/m.exec(bunfig)?.[1] ?? '').matchAll(/["']([^"']+)["']/g)].map(m => posix.normalize(m[1]!))].filter(f => tree.files.has(f))
  const bundleEntries = ['build.ts', ...Object.values(BUNDLE_ENTRIES)].filter(f => tree.files.has(f))
  const back = new Map<string, Array<{ from: string; how: RoadHow }>>()
  const walkers: Array<{ from: string; walk: string }> = []
  const seen = new Set<string>()
  const queue: string[] = []
  const toward = (from: string, to: string, how: RoadHow): void => {
    const list = back.get(to)
    if (list) list.push({ from, how })
    else back.set(to, [{ from, how }])
  }
  const visit = (f: string): void => {
    if (seen.has(f)) return
    seen.add(f)
    queue.push(f)
  }
  for (const s of launches) for (const f of [...s.executed, ...s.sourced]) visit(f)
  while (queue.length > 0) {
    const f = queue.pop()!
    if (f === BUNDLE) {
      for (const entry of bundleEntries) {
        toward(f, entry, 'bundle')
        visit(entry)
      }
      continue
    }
    if (RUNNER.test(f)) continue
    const facts = factsAt(f)
    for (const e of facts.edges) {
      if (e.kind === 'type') continue
      toward(f, e.to, e.kind)
      visit(e.to)
    }
    if (f.startsWith('src/')) continue
    if (CODE.test(f)) {
      for (const p of preloads) {
        toward(f, p, 'preload')
        visit(p)
      }
    }
    for (const name of [...facts.names, ...(named.get(f) ?? [])]) toward(f, name, 'text')
    for (const walk of [...facts.walks, ...(listings.get(f) ?? [])]) if (wholeScope(walk) !== '') walkers.push({ from: f, walk })
    if (facts.bundle || f === BUILT_HELPER) {
      toward(f, BUNDLE, 'product')
      visit(BUNDLE)
    }
  }
  const built = new Set<string>()
  const pending = [...bundleEntries]
  while (pending.length > 0) {
    const f = pending.pop()!
    if (built.has(f)) continue
    built.add(f)
    const facts = factsAt(f)
    pending.push(...facts.edges.filter(e => e.kind !== 'type').map(e => e.to), ...(f.startsWith('src/') ? [] : facts.names))
  }
  type Next = Map<string, { how: RoadHow; file: string } | null>
  const spread = (seeds: string[]): { next: Next; bundled: Next } => {
    const wanted = new Set(seeds)
    const bundled: Next = new Map()
    const inside = seeds.filter(c => built.has(c))
    for (const c of inside) bundled.set(c, null)
    for (let i = 0; i < inside.length && !bundled.has(BUNDLE); i++) {
      const at = inside[i]!
      for (const { from, how } of back.get(at) ?? []) {
        if (bundled.has(from) || !(built.has(from) || from === BUNDLE)) continue
        bundled.set(from, { how, file: at })
        inside.push(from)
      }
    }
    const next: Next = new Map()
    const order: string[] = []
    for (const c of [...seeds, ...(bundled.has(BUNDLE) ? [BUNDLE] : [])]) {
      next.set(c, null)
      order.push(c)
    }
    for (const { from, walk } of walkers) {
      const hit = next.has(from) ? undefined : seeds.find(c => covers(walk, c))
      if (hit === undefined) continue
      next.set(from, { how: 'walk', file: hit })
      order.push(from)
    }
    for (let i = 0; i < order.length; i++) {
      const at = order[i]!
      for (const { from, how } of back.get(at) ?? []) {
        if (next.has(from) || how === 'bundle' || (how === 'text' && !wanted.has(at)) || (how === 'lazy' && from.startsWith('src/'))) continue
        next.set(from, { how, file: at })
        order.push(from)
      }
    }
    return { next, bundled }
  }
  const { next, bundled } = spread(changed)
  const roadOf = (f: string): Road => {
    const road: Road = []
    let steps = next
    for (let step = steps.get(f); step; step = steps.get(step.file)) {
      road.push(step)
      if (step.file === BUNDLE) steps = bundled
    }
    return road
  }
  const wanted = new Set(changed)
  const runs = launches.map(s => ({ ...s, lists: [s.runner, ...s.runnerFacts.names, ...(named.get(s.runner) ?? [])] }))
  const suites = runs.map(s => {
    const list = s.lists.find(f => wanted.has(f))
    const source = s.sourced.find(f => next.has(f))
    const shared: Road | null = list === s.runner ? [] : list !== undefined ? [{ how: 'text', file: list }] : source !== undefined ? [{ how: 'run', file: source }, ...roadOf(source)] : null
    const proofs = s.executed.flatMap(proof => (next.has(proof) ? [{ proof, road: roadOf(proof) }] : shared === null ? [] : [{ proof, road: [{ how: 'runner' as const, file: s.runner }, ...shared] }]))
    return { suite: s.suite, folder: s.folder, members: s.executed, proofs }
  })
  const starts = runs.flatMap(s => [...s.executed, ...s.sourced, ...s.lists])
  const reached = changed.filter(c => {
    const one = spread([c]).next
    return starts.some(f => one.has(f))
  })
  return { suites, reached, unread: unread.filter(row => !gone.some(f => row.startsWith(`${f}: `))).sort() }
}

function computedRead(root: string): ComputedRead {
  const tree = treeDigest(root)
  const store = join(root, STORE)
  const kept = tree === null ? null : keptRead(store, tree)
  if (kept !== null) return kept
  const watch: Record<string, string[]> = {}
  const deep: Record<string, string[]> = {}
  const graph = watchGraphOf(root)
  const shared = new Map<string, Set<string>>()
  const shallow = (dep: Dep): boolean => dep.how !== 'lazy' && !(dep.how === 'import' && dep.hops > 0)
  for (const s of graph.suites) {
    watch[s.suite] = [...s.deps].filter(([, dep]) => shallow(dep)).map(([file]) => file)
    deep[s.suite] = [...s.deps].filter(([file, dep]) => !shallow(dep) && !file.startsWith('src/')).map(([file]) => file).sort()
    const source = shared.get(s.folder) ?? new Set<string>()
    shared.set(s.folder, source)
    for (const file of watch[s.suite]!) if (file.startsWith('src/')) source.add(file)
  }
  for (const s of graph.suites) watch[s.suite] = [...new Set([...watch[s.suite]!, ...shared.get(s.folder)!])].sort()
  const built = new Set<string>()
  const building = graph.listed.includes('build.ts')
  const entries = building ? ['build.ts', ...Object.values(BUNDLE_ENTRIES)] : []
  const unread = [...graph.unread, ...entries.filter(entry => !graph.listed.includes(entry)).map(entry => `${entry}: build.ts hands it to the bundler and it is no tracked file`)].sort()
  const queue = entries.filter(entry => graph.listed.includes(entry))
  while (queue.length > 0) {
    const file = queue.pop()!
    if (built.has(file)) continue
    built.add(file)
    queue.push(...graph.targets(file), ...graph.names(file))
  }
  const read = { watch, unread, deep, built: [...built].filter(file => !file.startsWith('src/')).sort() }
  if (tree !== null) keepRead(store, tree, read)
  return read
}

export function computedWatch(root: string): Record<string, string[]> {
  return computedRead(root).watch
}

export function computedUnread(root: string): string[] {
  return computedRead(root).unread
}

export function computedDeep(root: string): Record<string, string[]> {
  return computedRead(root).deep
}

export function computedBuilt(root: string): string[] {
  return computedRead(root).built
}
