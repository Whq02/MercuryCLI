import { basename, dirname, join, relative, resolve } from 'node:path'
import picomatch from 'picomatch'
import { languageForFile, loadGrammarEngine, parsePolyglot, type TSNode } from '../../../platform/grammars/grammarFacility.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { inside, readWorkspaceText, type ReadScope } from './files.js'
import { family, type Graph } from './graph.js'
import { quoted } from './imports.js'
import { jsonManifest, type Unit } from './manifests.js'
import { readToml } from './toml.js'

export type TestRun = { framework: 'jest' | 'vitest' | 'node-test' | 'bun' | 'pytest'; cwd: string; flags: string[]; main: boolean }
export type Collection = { runs(file: string): Promise<TestRun[] | undefined>; main(unit: Unit): Promise<TestRun | undefined>; gaps(units: ReadonlySet<Unit>): Promise<string[]> }
type Collecting = TestRun & { collects(file: string): boolean; named?: string; note?: string }
type Settings = { values: Map<string, string[]>; opaque: boolean }
type Flag = { name: string; value: string; words: string[] }
type Spreads = ReadonlyMap<string, readonly string[]>

const jestKeys = new Set(['rootDir', 'roots', 'testMatch', 'testRegex', 'testPathIgnorePatterns', 'projects'])
const vitestKeys = new Set(['include', 'exclude', 'dir'])
const jestMatch = ['**/__tests__/**/*.?([mc])[jt]s?(x)', '**/?(*.)+(spec|test).?([mc])[jt]s?(x)']
const vitestInclude = ['**/*.{test,spec}.?(c|m)[jt]s?(x)']
const vitestExclude = ['**/node_modules/**', '**/dist/**', '**/cypress/**', '**/.{idea,git,cache,output,temp}/**', '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*']
const jestIgnored = ['/node_modules/']
const jestSpreads: Spreads = new Map([['defaults.testMatch', jestMatch], ['defaults.testPathIgnorePatterns', jestIgnored], ['defaults.roots', ['<rootDir>']], ['defaults.testRegex', []]])
const vitestSpreads: Spreads = new Map([['configDefaults.include', vitestInclude], ['defaultInclude', vitestInclude], ['configDefaults.exclude', vitestExclude], ['defaultExclude', vitestExclude]])
const nodeValued = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--conditions', '-C', '--env-file', '--env-file-if-exists', '--test-concurrency', '--test-timeout', '--test-name-pattern', '--test-skip-pattern', '--test-reporter', '--test-reporter-destination', '--test-shard', '--test-coverage-include', '--test-coverage-exclude', '--test-isolation', '--test-global-setup'])
const vitestValued = new Set(['--config', '-c', '--root', '-r', '--dir', '--project', '--workspace'])
const launchers = new Set(['npx', 'pnpm', 'yarn', 'npm', 'bunx', 'exec', 'dlx', 'run', 'cross-env', 'cross-env-shell', 'env', 'dotenv', 'time', 'c8', 'nyc', 'node'])
const nodeSelecting = /^--(?:test|watch|test-(?:only|shard|name-pattern|skip-pattern|reporter|reporter-destination|update-snapshots|coverage-.*)|experimental-test-coverage)$/

function testFile(path: string): boolean {
  return /(?:^|\/)(?:test[^/]*\.py|[^/]+_test\.(?:py|go)|[^/]+\.(?:spec|test)\.[cm]?[jt]sx?)$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|\/)tests\/.*\.rs$/.test(toPosixSeparators(path))
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function globs(patterns: readonly string[]): (path: string) => boolean {
  const wanted = patterns.filter(pattern => pattern && !pattern.startsWith('!'))
  const refused = patterns.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1)).filter(Boolean)
  const yes = wanted.length ? picomatch(wanted, { dot: true }) : () => false
  const no = refused.length ? picomatch(refused, { dot: true }) : () => false
  return path => yes(path) && !no(path)
}

function patterns(sources: readonly string[]): RegExp[] {
  return sources.flatMap(source => {
    try {
      return [new RegExp(source)]
    } catch {
      return []
    }
  })
}

function scriptCalls(line: string): Array<{ runner: 'jest' | 'vitest' | 'node' | 'bun'; args: string[] }> {
  const commands: string[][] = [[]]
  for (const word of line.match(/(?:"[^"]*"|'[^']*'|[^\s;|&"'])+|&&|\|\||[;|&]/g) ?? []) {
    if (/^(?:&&|\|\||[;|&])$/.test(word)) commands.push([])
    else commands.at(-1)!.push(word.replace(/["']/g, ''))
  }
  return commands.flatMap(words => {
    const tail = (word: string): string => word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1)
    const runner = (word: string, index: number): 'jest' | 'vitest' | 'node' | 'bun' | undefined => {
      const name = tail(word).replace(/\.[cm]?js$/, '')
      if (name === 'jest' || name === 'vitest') return name
      if (name === 'bun' && words[index + 1] === 'test') return name
      return name === 'node' && words.includes('--test', index) ? name : undefined
    }
    const led = (word: string, index: number): boolean => /^\w+=/.test(word) || word.startsWith('-') || launchers.has(tail(word)) || !!words[index - 1]?.startsWith('-')
    const at = words.findIndex((word, index) => runner(word, index) && words.slice(0, index).every(led))
    const found = at < 0 ? undefined : runner(words[at]!, at)
    return found ? [{ runner: found, args: words.slice(at + (found === 'bun' ? 2 : 1)) }] : []
  })
}

function options(args: readonly string[], valued: ReadonlySet<string>): { flags: Flag[]; rest: string[] } {
  const flags: Flag[] = []
  const rest: string[] = []
  for (let at = 0; at < args.length; at++) {
    const word = args[at]!
    if (!word.startsWith('-')) {
      rest.push(word)
      continue
    }
    const equals = word.indexOf('=')
    const name = equals < 0 ? word : word.slice(0, equals)
    const apart = equals < 0 && valued.has(name) && at + 1 < args.length
    flags.push({ name, value: apart ? args[at + 1]! : equals < 0 ? '' : word.slice(equals + 1), words: apart ? [word, args[++at]!] : [word] })
  }
  return { flags, rest }
}

function objectSettings(data: Record<string, unknown>, keys: ReadonlySet<string>): Settings {
  const values = new Map<string, string[]>()
  let opaque = false
  for (const key of keys) {
    const value = data[key]
    if (value === undefined) continue
    const items = Array.isArray(value) ? value : [value]
    if (items.every(item => typeof item === 'string')) values.set(key, items)
    else opaque = true
  }
  return { values, opaque }
}

async function literalSettings(file: string, text: string, keys: ReadonlySet<string>, spreads: Spreads, within?: string): Promise<Settings> {
  const settings: Settings = { values: new Map(), opaque: false }
  const language = languageForFile(file)
  const engine = await loadGrammarEngine()
  const parsed = language && engine.state === 'ok' ? await parsePolyglot(engine, language, text) : undefined
  if (!parsed || 'state' in parsed) return { ...settings, opaque: true }
  const visit = (node: TSNode, parent: string | undefined): void => {
    let key = parent
    const scoped = parent === within
    if (scoped && node.type === 'object' && node.namedChildren.some(child => child.type === 'spread_element')) settings.opaque = true
    if (scoped && node.type === 'shorthand_property_identifier' && keys.has(node.text)) settings.opaque = true
    if (node.type === 'pair') {
      const name = node.namedChildren[0]
      const value = node.namedChildren.at(-1)
      key = quoted(name) ?? name?.text
      if (within && parent === undefined && key === within && value?.type !== 'object') settings.opaque = true
      if (scoped && value && key && keys.has(key)) {
        const items = (value.type === 'array' ? value.namedChildren.filter(item => item.type !== 'comment') : [value]).map(item => item.type === 'spread_element' ? spreads.get(item.namedChildren[0]?.text ?? '') : quoted(item))
        if (items.includes(undefined)) settings.opaque = true
        else settings.values.set(key, [...(settings.values.get(key) ?? []), ...items.flatMap(item => item ?? [])])
      }
    }
    for (const child of node.namedChildren) visit(child, key)
  }
  try {
    visit(parsed.tree.rootNode, undefined)
    return settings
  } finally {
    parsed.tree.delete()
  }
}

function iniValue(text: string, section: string, key: string): { found: boolean; value?: string } {
  let found = false
  let open = false
  let value: string | undefined
  let here = false
  for (const line of text.split(/\r?\n/)) {
    const head = /^\[([^\]]+)\]/.exec(line)
    if (head) {
      here = head[1] === section
      found ||= here
      open = false
    } else if (here) {
      const pair = /^([\w.-]+)\s*[=:]\s*(.*)$/.exec(line)
      if (pair) {
        open = pair[1] === key
        if (open) value = pair[2]
      } else if (open && /^\s+\S/.test(line)) value = `${value} ${line.trim()}`
    }
  }
  return value === undefined ? { found } : { found, value }
}

export async function collection(graph: Graph, scope: ReadScope): Promise<Collection> {
  const known = new Set(graph.files)
  const texts = new Map<string, Promise<string | undefined>>()
  const load = (file: string): Promise<string | undefined> => {
    let text = texts.get(file)
    if (!text) {
      text = readWorkspaceText(file, scope).catch(() => {
        scope.signal?.throwIfAborted()
        return undefined
      })
      texts.set(file, text)
    }
    return text
  }
  const first = async (dir: string, names: readonly string[]): Promise<string | undefined> => {
    for (const name of names) {
      const file = join(dir, name)
      if (name.endsWith('.json') ? await load(file) !== undefined : known.has(file)) return file
    }
    return undefined
  }
  const configured = async (file: string | undefined, keys: ReadonlySet<string>, spreads: Spreads, within?: string): Promise<Settings> => {
    const text = file === undefined ? undefined : await load(file)
    if (file === undefined || text === undefined) return { values: new Map(), opaque: file !== undefined }
    if (!file.endsWith('.json')) return literalSettings(file, text, keys, spreads, within)
    try {
      return objectSettings(jsonManifest(text), keys)
    } catch {
      return { values: new Map(), opaque: true }
    }
  }
  const show = (file: string): string => toPosixSeparators(relative(graph.root, file))
  const jest = async (cwd: string, args: readonly string[], inline: Record<string, unknown>): Promise<Collecting> => {
    const { flags } = options(args, new Set(['--config', '-c', '--rootDir']))
    const named = flags.find(flag => flag.name === '--config' || flag.name === '-c')
    const rooted = flags.find(flag => flag.name === '--rootDir')
    const file = named ? resolve(cwd, named.value) : await first(cwd, ['jest.config.js', 'jest.config.ts', 'jest.config.mjs', 'jest.config.cjs', 'jest.config.cts', 'jest.config.json'])
    const settings = file ? await configured(file, jestKeys, jestSpreads) : objectSettings(inline, jestKeys)
    const opaque = settings.opaque || settings.values.has('projects')
    const home = rooted ? resolve(cwd, rooted.value) : resolve(file ? dirname(file) : cwd, settings.values.get('rootDir')?.[0] ?? '.')
    const placed = (words: readonly string[]): string[] => words.map(word => word.replaceAll('<rootDir>', toPosixSeparators(home)))
    const roots = placed(settings.values.get('roots') ?? ['<rootDir>']).map(root => resolve(home, root))
    const regexes = patterns(placed(settings.values.get('testRegex') ?? []))
    const matches = globs(placed(settings.values.get('testMatch') ?? jestMatch))
    const ignored = patterns(placed(settings.values.get('testPathIgnorePatterns') ?? jestIgnored))
    return {
      framework: 'jest', cwd, flags: [...(named?.words ?? []), ...(rooted?.words ?? [])], main: !named && !rooted,
      ...(opaque ? { note: `${show(file ?? join(cwd, 'package.json'))} computes what Jest collects; the default test patterns were assumed` } : {}),
      collects: path => {
        const name = toPosixSeparators(path)
        return roots.some(root => inside(root, path)) && (regexes.length ? regexes.some(regex => regex.test(name)) : matches(name)) && !ignored.some(regex => regex.test(name))
      },
    }
  }
  const vitest = async (cwd: string, args: readonly string[]): Promise<Collecting> => {
    const kept = options(args, vitestValued).flags.filter(flag => vitestValued.has(flag.name))
    const value = (...names: string[]): string | undefined => kept.find(flag => names.includes(flag.name))?.value
    const root = resolve(cwd, value('--root', '-r') ?? '.')
    const named = value('--config', '-c')
    const suffixes = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs']
    const file = named ? resolve(cwd, named) : await first(root, [...suffixes.map(suffix => `vitest.config.${suffix}`), ...suffixes.map(suffix => `vite.config.${suffix}`)])
    const settings = await configured(file, vitestKeys, vitestSpreads, 'test')
    const base = resolve(root, value('--dir') ?? settings.values.get('dir')?.[0] ?? '.')
    const included = globs(settings.values.get('include') ?? vitestInclude)
    const excluded = globs(settings.values.get('exclude') ?? vitestExclude)
    return {
      framework: 'vitest', cwd, flags: kept.flatMap(flag => flag.words), main: !kept.length,
      ...(settings.opaque && file ? { note: `${show(file)} computes what Vitest collects; the default test patterns were assumed` } : {}),
      collects: path => {
        const name = toPosixSeparators(relative(root, path))
        return inside(base, path) && included(name) && !excluded(name)
      },
    }
  }
  const node = (cwd: string, args: readonly string[]): Collecting => {
    const { flags, rest } = options(args, nodeValued)
    const named = rest.map(word => {
      const exact = resolve(cwd, word)
      const matches = globs([word.replace(/^\.\//, '')])
      return /[*?[\]{}!()]/.test(word) ? (path: string) => matches(toPosixSeparators(relative(cwd, path))) : (path: string) => inside(exact, path)
    })
    return {
      framework: 'node-test', cwd, flags: flags.filter(flag => !nodeSelecting.test(flag.name)).flatMap(flag => flag.words), main: true, named: rest.join('\n'),
      collects: path => {
        if (!/\.[cm]?[jt]s$/.test(path) || !inside(cwd, path)) return false
        if (named.length) return named.some(matches => matches(path))
        const local = toPosixSeparators(relative(cwd, path))
        const name = basename(local).replace(/\.[cm]?[jt]s$/, '')
        return /[._-]test$/.test(name) || name.startsWith('test-') || name === 'test' || /(?:^|\/)test\//.test(local)
      },
    }
  }
  const nodeRuns = async (unit: Unit): Promise<Collecting[]> => {
    const text = known.has(join(unit.dir, 'package.json')) ? await load(join(unit.dir, 'package.json')) : undefined
    let data: Record<string, unknown> = {}
    try {
      data = text === undefined ? {} : jsonManifest(text)
    } catch {
      return []
    }
    const scripts = Object.entries(record(data.scripts)).sort(([a], [b]) => Number(b === 'test') - Number(a === 'test'))
    const calls = scripts.flatMap(([, line]) => typeof line === 'string' ? scriptCalls(line) : [])
    const made: Collecting[] = []
    for (const { runner, args } of calls) {
      if (runner === 'jest') made.push(await jest(unit.dir, args, record(data.jest)))
      else if (runner === 'vitest') made.push(await vitest(unit.dir, args))
      else if (runner === 'node') made.push(node(unit.dir, args))
      else made.push({ framework: 'bun', cwd: unit.dir, flags: [], main: true, collects: path => /[._](?:test|spec)\.[cm]?[jt]sx?$/.test(path) })
    }
    if (unit.runner === 'jest' && !made.some(run => run.framework === 'jest' && run.main)) made.push(await jest(unit.dir, [], record(data.jest)))
    if (unit.runner === 'vitest' && !made.some(run => run.framework === 'vitest' && run.main)) made.push(await vitest(unit.dir, []))
    const runs: Collecting[] = []
    for (const run of made.sort((a, b) => Number(!!b.named) - Number(!!a.named))) {
      if (!runs.some(other => other.framework === run.framework && other.named === run.named && other.flags.join('\n') === run.flags.join('\n'))) runs.push(run)
    }
    return runs
  }
  const pytest = async (unit: Unit): Promise<Collecting> => {
    let words: string | undefined
    for (const [name, section] of [['pytest.ini', 'pytest'], ['pyproject.toml', ''], ['tox.ini', 'pytest'], ['setup.cfg', 'tool:pytest']] as const) {
      const text = await load(join(unit.dir, name))
      if (text === undefined) continue
      if (section) {
        const answer = iniValue(text, section, 'python_files')
        if (!answer.found) continue
        words = answer.value
        break
      }
      const pairs = await readToml(text).then(toml => toml.pairs, () => [])
      const options = pairs.filter(pair => pair.key.slice(0, 3).join('.') === 'tool.pytest.ini_options')
      if (!options.length) continue
      words = options.find(pair => pair.key[3] === 'python_files')?.values.join(' ')
      break
    }
    const matches = globs(words?.split(/\s+/).filter(Boolean) ?? ['test*.py', '*_test.py'])
    return { framework: 'pytest', cwd: unit.dir, flags: [], main: true, collects: path => path.endsWith('.py') && matches(basename(path)) }
  }
  const declared = new Map<Unit, Promise<Collecting[]>>()
  const homes = new Map<Unit, Promise<Collecting[]>>()
  const own = (unit: Unit): Promise<Collecting[]> => {
    const runs = declared.get(unit) ?? (unit.kind === 'node' ? nodeRuns(unit) : unit.kind === 'python' ? pytest(unit).then(run => [run]) : Promise.resolve([]))
    declared.set(unit, runs)
    return runs
  }
  const above = async (unit: Unit): Promise<Collecting[]> => {
    for (const outer of graph.units) {
      const runs = outer.kind === unit.kind && inside(outer.dir, unit.dir) ? await own(outer) : []
      if (runs.length) return runs
    }
    return []
  }
  const home = (unit: Unit | undefined): Promise<Collecting[]> => {
    const runs = unit ? homes.get(unit) ?? above(unit) : Promise.resolve([])
    if (unit) homes.set(unit, runs)
    return runs
  }
  const plain = ({ framework, cwd, flags, main }: Collecting): TestRun => ({ framework, cwd, flags, main })
  return {
    main: async unit => (await home(unit)).filter(run => run.main).map(plain)[0],
    gaps: async units => {
      const notes: string[] = []
      for (const unit of units) notes.push(...(await home(unit)).flatMap(run => run.note ?? []))
      return [...new Set(notes)]
    },
    runs: async file => {
      const kind = family(file)
      const runs = kind === 'node' || kind === 'python' ? await home(graph.owners(file)[0]) : []
      if (!runs.length) return testFile(file) ? [] : undefined
      const collecting = runs.filter(run => run.collects(file))
      return collecting.length ? collecting.map(plain) : undefined
    },
  }
}
