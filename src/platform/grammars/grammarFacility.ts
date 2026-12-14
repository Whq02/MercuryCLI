
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { flagEnabled, flagEnv } from '../substrate/flagRegistry.js'
import { logForDebugging } from '../logs/debugLog.js'
import { HELD_TIER_NODE_FLAGS, optimisingTierCanBeHeld, withOptimisingTierHeld } from './wasmTiering.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.join(__filename, '../')


export interface TSNode {
  type: string
  text: string
  isNamed: boolean
  isMissing: boolean
  isExtra?: boolean
  hasError: boolean
  startIndex: number
  endIndex: number
  startPosition: { row: number; column: number }
  endPosition: { row: number; column: number }
  childCount: number
  namedChildCount: number
  children: TSNode[]
  namedChildren: TSNode[]
  parent: TSNode | null
  fieldNameForChild?: (index: number) => string | null
}

interface TSTree {
  rootNode: TSNode
  delete(): void
}

interface TSParser {
  setLanguage(lang: unknown): void
  parse(text: string): TSTree | null
  delete(): void
}

interface TreeSitterModule {
  Parser: {
    new (): TSParser
    init(opts: { locateFile: (file: string) => string }): Promise<void>
  }
  Language: { load(input: string | Uint8Array): Promise<unknown> }
}


import { GRAMMAR_REGISTRY, type GrammarRegistryEntry } from './grammarRegistry.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'

export type PolyglotLanguage = GrammarRegistryEntry

export const POLYGLOT_LANGUAGES: PolyglotLanguage[] = GRAMMAR_REGISTRY

const EXT_TO_LANG = new Map<string, PolyglotLanguage>()
const BASENAME_TO_LANG = new Map<string, PolyglotLanguage>()
const BASENAME_PREFIXES: Array<[prefix: string, lang: PolyglotLanguage]> = []
for (const lang of POLYGLOT_LANGUAGES) {
  for (const ext of lang.extensions) EXT_TO_LANG.set(ext, lang)
  for (const base of lang.basenames ?? []) BASENAME_TO_LANG.set(base.toLowerCase(), lang)
  for (const prefix of lang.basenamePrefixes ?? []) BASENAME_PREFIXES.push([prefix.toLowerCase(), lang])
}

export function patternLanguageForFile(fileName: string): PolyglotLanguage | null {
  const base = path.basename(fileName).toLowerCase()
  const byBase = BASENAME_TO_LANG.get(base)
  if (byBase) return byBase
  const byExt = EXT_TO_LANG.get(path.extname(fileName).toLowerCase())
  if (byExt) return byExt
  return BASENAME_PREFIXES.find(([prefix]) => base.startsWith(prefix))?.[1] ?? null
}

export function languageForFile(fileName: string): PolyglotLanguage | null {
  const lang = patternLanguageForFile(fileName)
  return lang && !lang.patternOnly ? lang : null
}

export function languageByName(name: string): PolyglotLanguage | null {
  return POLYGLOT_LANGUAGES.find(l => l.name === name) ?? null
}


interface EngineResolution {
  state: 'ok'
  dir: string
  source: 'override' | 'vendored' | 'workspace'
}

interface EngineUnavailable {
  state: 'unavailable'
  note: string
}

export function grammarFileNames(wasm: string): [plain: string, packed: string] {
  return [wasm, `${wasm}.zst`]
}

export function grammarWasmFile(dir: string, wasm: string): string | null {
  const found = grammarFileNames(wasm).find(name => existsSync(path.join(dir, name)))
  return found === undefined ? null : path.join(dir, found)
}

function grammarInput(file: string): string | Uint8Array {
  return file.endsWith('.zst') ? zstdDecompressSync(readFileSync(file)) : file
}

function isEngineDir(dir: string): boolean {
  return existsSync(path.join(dir, 'tree-sitter.js')) && existsSync(path.join(dir, 'tree-sitter.wasm'))
}

export function resolveGrammarEngineDir(): EngineResolution | EngineUnavailable {
  const override = flagEnv('MERCURY_TREESITTER_VENDOR_DIR')
  if (override && override !== '') {
    if (isEngineDir(override)) return { state: 'ok', dir: override, source: 'override' }
    return {
      state: 'unavailable',
      note: `MERCURY_TREESITTER_VENDOR_DIR (${override}) has no tree-sitter.js + tree-sitter.wasm`,
    }
  }
  const vendored = path.resolve(__dirname, 'vendor', 'treesitter')
  if (isEngineDir(vendored)) return { state: 'ok', dir: vendored, source: 'vendored' }
  let dir = path.resolve(__dirname)
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm')
    if (isEngineDir(candidate)) return { state: 'ok', dir: candidate, source: 'workspace' }
    if (existsSync(path.join(dir, 'package.json')) || existsSync(path.join(dir, '.git'))) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return {
    state: 'unavailable',
    note:
      'no tree-sitter grammar engine: neither dist/vendor/treesitter beside the bundle nor the ' +
      'workspace @vscode/tree-sitter-wasm package — polyglot structural queries need one ' +
      '(the JS/TS select-vocabulary path is unaffected)',
  }
}


interface LoadedEngine {
  state: 'ok'
  dir: string
  source: EngineResolution['source']
  parser: TSParser
  loadLanguage(lang: PolyglotLanguage): Promise<unknown | { state: 'unavailable'; note: string }>
  resetParser(): void
  poisoned?: boolean
  sharedRuntimeWarm?: boolean
}

function bustLoaderCache(dir: string): void {
  try {
    const target = path.join(dir, 'tree-sitter.js')
    const req = createRequire(target)
    const resolved = req.resolve(target)
    if (req.cache && resolved in req.cache) delete req.cache[resolved]
  } catch (error) {
    passedOver(error)
  }
}

let routed: { loads: number; log: typeof console.log; warn: typeof console.warn; error: typeof console.error } | undefined

function routeLibraryLine(...args: unknown[]): void {
  logForDebugging(`tree-sitter loader: ${args.map(String).join(' ').slice(0, 4000)}`)
}

async function withLibraryChannelsRouted<T>(fn: () => Promise<T>): Promise<T> {
  if (!routed) {
    routed = { loads: 0, log: console.log, warn: console.warn, error: console.error }
    console.log = routeLibraryLine
    console.warn = routeLibraryLine
    console.error = routeLibraryLine
  }
  const held = routed
  held.loads++
  try {
    return await fn()
  } finally {
    if (--held.loads === 0) {
      console.log = held.log
      console.warn = held.warn
      console.error = held.error
      routed = undefined
    }
  }
}

let enginePromise: Promise<LoadedEngine | EngineUnavailable> | null = null

export function loadGrammarEngine(): Promise<LoadedEngine | EngineUnavailable> {
  if (enginePromise) return enginePromise
  enginePromise = (async (): Promise<LoadedEngine | EngineUnavailable> => {
    const resolution = resolveGrammarEngineDir()
    if (resolution.state === 'unavailable') return resolution
    const dir = resolution.dir
    let mod: TreeSitterModule
    try {
      const req = createRequire(path.join(dir, 'tree-sitter.js'))
      const target: string = path.join(dir, 'tree-sitter.js')
      const raw = req(target) as TreeSitterModule & { default?: TreeSitterModule }
      mod = raw?.Parser ? raw : (raw?.default ?? raw)
    } catch (err) {
      return { state: 'unavailable', note: `tree-sitter loader failed to load from ${dir}: ${(err as Error).message}` }
    }
    if (typeof mod?.Parser?.init !== 'function' || typeof mod?.Language?.load !== 'function') {
      return { state: 'unavailable', note: `${dir}/tree-sitter.js is not a web-tree-sitter module (no Parser.init/Language.load)` }
    }
    try {
      await withLibraryChannelsRouted(() =>
        mod.Parser.init({ locateFile: (file: string) => path.join(dir, file) }),
      )
    } catch (err) {
      return { state: 'unavailable', note: `tree-sitter runtime wasm failed to initialize: ${(err as Error).message}` }
    }
    let parser = new mod.Parser()
    const languageCache = new Map<string, unknown>()
    const languageLoads = new Map<string, Promise<unknown | EngineUnavailable>>()
    const readLanguage = async (lang: PolyglotLanguage): Promise<unknown | EngineUnavailable> => {
      const wasmPath = grammarWasmFile(dir, lang.wasm)
      if (wasmPath === null) {
        return { state: 'unavailable' as const, note: `grammar '${lang.name}' missing (${lang.wasm} not in ${dir})` }
      }
      if (lang.fragile) {
        const verdict = probeFragileGrammarOnce(lang.name, dir, wasmPath, lang.fragile.reason, holdsOptimisingTier(lang))
        if (verdict !== null) return verdict
      }
      try {
        const loaded = await withLibraryChannelsRouted(() => mod.Language.load(grammarInput(wasmPath)))
        const declared = (loaded as { name?: unknown } | null)?.name
        if (typeof declared === 'string' && declared.length > 0) {
          const fold = (n: string): string => n.toLowerCase().replace(/[-_]/g, '')
          if (fold(declared) !== fold(lang.declares ?? lang.name)) {
            return {
              state: 'unavailable' as const,
              note: `grammar '${lang.name}' rejected: the wasm at ${lang.wasm} declares itself '${declared}' — wrong grammar at the expected filename`,
            }
          }
        } else {
          logForDebugging(`grammar '${lang.name}': wasm declares no name — identity check skipped (pre-ABI-15 grammar)`)
        }
        languageCache.set(lang.name, loaded)
        return loaded
      } catch (err) {
        return { state: 'unavailable' as const, note: `grammar '${lang.name}' failed to load: ${(err as Error).message}` }
      }
    }
    return {
      state: 'ok',
      dir,
      source: resolution.source,
      get parser() {
        return parser
      },
      resetParser() {
        try {
          parser.delete()
        } catch (error) {
          passedOver(error)
        }
        parser = new mod.Parser()
      },
      async loadLanguage(lang: PolyglotLanguage) {
        const cached = languageCache.get(lang.name)
        if (cached) return cached
        let loading = languageLoads.get(lang.name)
        if (!loading) {
          loading = readLanguage(lang).finally(() => languageLoads.delete(lang.name))
          languageLoads.set(lang.name, loading)
        }
        return loading
      },
    }
  })()
  return enginePromise
}


const fragileProbeVerdicts = new Map<string, { state: 'unavailable'; note: string } | null>()

const FRAGILE_PROBE_SOURCE = [
  "const path = require('node:path');",
  'const dir = process.argv[1];',
  'const wasm = process.argv[2];',
  "const raw = require(path.join(dir, 'tree-sitter.js'));",
  'const mod = raw && raw.Parser ? raw : (raw && raw.default) || raw;',
  '(async () => {',
  '  await mod.Parser.init({ locateFile: f => path.join(dir, f) });',
  '  const parser = new mod.Parser();',
  "  const input = wasm.endsWith('.zst') ? require('node:zlib').zstdDecompressSync(require('node:fs').readFileSync(wasm)) : wasm;",
  '  parser.setLanguage(await mod.Language.load(input));',
  "  const tree = parser.parse('print(1)');",
  '  if (!tree || !tree.rootNode) process.exit(8);',
  '  process.exit(0);',
  '})().catch(() => process.exit(9));',
].join('\n')

function probeFragileGrammarOnce(
  name: string,
  dir: string,
  wasmPath: string,
  reason: string,
  held = false,
): { state: 'unavailable'; note: string } | null {
  const remembered = fragileProbeVerdicts.get(name)
  if (remembered !== undefined) return remembered
  let verdict: { state: 'unavailable'; note: string } | null
  try {
    const probe = spawnSync(process.execPath, [...(held ? HELD_TIER_NODE_FLAGS : []), '-e', FRAGILE_PROBE_SOURCE, dir, wasmPath], {
      env: hostEnv(),
      timeout: 30_000,
      stdio: 'ignore',
      windowsHide: true,
    })
    const died = probe.status !== 0 || probe.signal !== null || probe.error !== undefined
    verdict = died
      ? {
          state: 'unavailable' as const,
          note:
            `grammar '${name}' quarantined: ${reason} — the disposable probe child died ` +
            `(exit ${probe.status ?? 'null'}${probe.signal ? `, signal ${probe.signal}` : ''}); ` +
            `the host is protected and every other grammar is unaffected`,
        }
      : null
  } catch (err) {
    verdict = {
      state: 'unavailable' as const,
      note: `grammar '${name}' quarantined: ${reason} — the probe could not run (${(err as Error).message})`,
    }
  }
  fragileProbeVerdicts.set(name, verdict)
  return verdict
}

export interface ParseErrorRegion {
  type: string
  missing: boolean
  startIndex: number
  endIndex: number
  line: number
  column: number
  endLine: number
  endColumn: number
}

interface PolyglotParse {
  tree: TSTree
  parseErrors: string[]
  errorRegions?: ParseErrorRegion[]
}

function collectErrorRegions(root: TSNode): ParseErrorRegion[] {
  const errors: ParseErrorRegion[] = []
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (node.type === 'ERROR' || node.isMissing) {
      errors.push({ type: node.type, missing: node.isMissing, startIndex: node.startIndex, endIndex: node.endIndex, line: node.startPosition.row + 1, column: node.startPosition.column + 1, endLine: node.endPosition.row + 1, endColumn: node.endPosition.column + 1 })
    }
    if (!node.hasError && node.type !== 'ERROR' && !node.isMissing) continue
    const children = node.children
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!)
  }
  return errors
}

function collectParseErrors(root: TSNode, cap = 3): string[] {
  const errors: string[] = []
  const stack: TSNode[] = [root]
  let visited = 0
  while (stack.length > 0 && errors.length < cap && visited < 50_000) {
    const node = stack.pop()!
    visited++
    if (node.type === 'ERROR' || node.isMissing) {
      errors.push(
        `${node.startPosition.row + 1}:${node.startPosition.column + 1} ${node.isMissing ? `missing ${node.type}` : 'syntax error'}`,
      )
      continue
    }
    if (!node.hasError) continue
    for (let i = node.childCount - 1; i >= 0; i--) stack.push(node.children[i]!)
  }
  return errors
}

function holdsOptimisingTier(lang: PolyglotLanguage): boolean {
  return (
    lang.baseline === true &&
    optimisingTierCanBeHeld({
      versions: process.versions as Record<string, string | undefined>,
      execArgv: process.execArgv,
      nodeOptions: hostEnv().NODE_OPTIONS,
      released: !flagEnabled('MERCURY_GRAMMAR_BASELINE'),
    })
  )
}

const SHARED_RUNTIME_WARMUP = 'def warm(a):\n    return [a, "s", 1.5]\n\nwarm(\n'

async function warmSharedRuntime(engine: LoadedEngine): Promise<void> {
  engine.sharedRuntimeWarm = true
  const free = POLYGLOT_LANGUAGES.find(l => !l.baseline && !l.fragile && grammarWasmFile(engine.dir, l.wasm) !== null)
  if (!free) return
  const language = await engine.loadLanguage(free)
  if (typeof language === 'object' && language !== null && (language as { state?: string }).state === 'unavailable') return
  try {
    engine.parser.setLanguage(language)
    engine.parser.parse(SHARED_RUNTIME_WARMUP)?.delete()
    logForDebugging(`grammar engine: shared runtime warmed with ${free.name} before the first held parse`)
  } catch (error) {
    passedOver(error)
  }
}

export async function parsePolyglot(
  engine: LoadedEngine,
  lang: PolyglotLanguage,
  text: string,
  opts?: { errorRegions?: boolean },
): Promise<PolyglotParse | { state: 'unavailable'; note: string }> {
  if (engine.poisoned) {
    const fresh = await loadGrammarEngine()
    if (fresh.state === 'unavailable') return fresh
    engine = fresh
  }
  const language = await engine.loadLanguage(lang)
  if (typeof language === 'object' && language !== null && (language as { state?: string }).state === 'unavailable') {
    return language as { state: 'unavailable'; note: string }
  }
  const held = holdsOptimisingTier(lang)
  if (held && !engine.sharedRuntimeWarm) await warmSharedRuntime(engine)
  let tree: TSTree | null
  try {
    const parser = engine.parser
    const source = lang.finalNewline && !text.endsWith('\n') ? `${text}\n` : text
    const parse = (): TSTree | null => {
      parser.setLanguage(language)
      return parser.parse(source)
    }
    tree = held ? withOptimisingTierHeld(parse) : parse()
    if (!held) engine.sharedRuntimeWarm = true
  } catch (err) {
    engine.poisoned = true
    engine.resetParser()
    enginePromise = null
    bustLoaderCache(engine.dir)
    return {
      state: 'unavailable',
      note: `the ${lang.name} grammar failed at parse time (runtime/ABI mismatch): ${(err as Error).message}`,
    }
  }
  if (!tree) return { state: 'unavailable', note: `the ${lang.name} parser returned no tree` }
  let parseErrors: string[] = []
  if (tree.rootNode.hasError) {
    if (opts?.errorRegions) {
      const errorRegions = collectErrorRegions(tree.rootNode)
      parseErrors = errorRegions.slice(0, 3).map(error => `${error.line}:${error.column}${error.missing ? ` missing ${error.type}` : `${error.endLine > error.line ? `-${error.endLine}:${error.endColumn}` : ''} syntax error`}`)
      if (parseErrors.length === 0) parseErrors = ['syntax error (recovery token; exact location unavailable)']
      return { tree, parseErrors, errorRegions }
    }
    parseErrors = collectParseErrors(tree.rootNode)
    if (parseErrors.length === 0) parseErrors = ['syntax error (recovery token; exact location unavailable)']
  }
  return { tree, parseErrors }
}
