#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'

process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const ROOT = join(import.meta.dir, '..', '..')
const ENGINE_SRC = join(ROOT, 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm')

const DIR = realpathSync(mkdtempSync(join(tmpdir(), 'fragile-fence-')))
copyFileSync(join(ENGINE_SRC, 'tree-sitter.js'), join(DIR, 'tree-sitter.js'))
copyFileSync(join(ENGINE_SRC, 'tree-sitter.wasm'), join(DIR, 'tree-sitter.wasm'))
copyFileSync(join(ROOT, 'vendor', 'grammars', 'extracted', 'tree-sitter-json.wasm'), join(DIR, 'tree-sitter-json.wasm'))
writeFileSync(join(DIR, 'not-a-grammar.wasm'), 'these bytes are no wasm at all')
writeFileSync(join(DIR, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n')
process.env.MERCURY_TREESITTER_VENDOR_DIR = DIR

const facility = await import('../../src/platform/grammars/grammarFacility.ts')
const { loadGrammarEngine, _resetFragileProbeForTesting } = facility
const { GRAMMAR_REGISTRY } = await import('../../src/platform/grammars/grammarRegistry.ts')

let failures = 0
const check = (label: string, cond: boolean, detail = '', fixHint = ''): void => {
  const shown = cond || !fixHint ? detail : detail ? `${detail} — ${fixHint}` : fixHint
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ' — ' + shown : ''}`)
  if (!cond) failures++
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

const engine = await loadGrammarEngine()
if (engine.state !== 'ok') {
  console.error(`  [FAIL] engine unavailable: ${engine.note} — loadGrammarEngine in src/platform/grammars/grammarFacility.ts must load tree-sitter.js and tree-sitter.wasm from the folder named by MERCURY_TREESITTER_VENDOR_DIR`)
  process.exit(1)
}

const isUnavailable = (v: unknown): v is { state: 'unavailable'; note: string } =>
  typeof v === 'object' && v !== null && (v as { state?: string }).state === 'unavailable'

section('§1 THE QUARANTINE ARM')
{
  _resetFragileProbeForTesting()
  const verdict = await engine.loadLanguage({
    name: 'probe-dies',
    wasm: 'not-a-grammar.wasm',
    extensions: ['.probe'],
    fragile: { reason: 'synthetic fixture — the probe child must die' },
  } as never)
  check('a dead probe child quarantines the grammar', isUnavailable(verdict), JSON.stringify(verdict).slice(0, 120), 'probeFragileGrammarOnce in src/platform/grammars/grammarFacility.ts must answer state unavailable when the probe child dies on a fragile grammar')
  check(
    'the note names quarantine + the reason + the child death',
    isUnavailable(verdict) && /quarantined/.test(verdict.note) && /synthetic fixture/.test(verdict.note),
    isUnavailable(verdict) ? verdict.note.slice(0, 160) : '',
    'the note built in probeFragileGrammarOnce (src/platform/grammars/grammarFacility.ts) must say quarantined and carry the fragile reason',
  )
  check('the HOST survived the probe (this line printed)', true)
}

section('§2 THE PASS ARM')
{
  _resetFragileProbeForTesting()
  const loaded = await engine.loadLanguage({
    name: 'probe-passes',
    wasm: 'tree-sitter-json.wasm',
    extensions: ['.probejson'],
    fragile: { reason: 'synthetic fixture — the probe child survives' },
  } as never)
  check('a surviving probe lets the grammar load in-host', !isUnavailable(loaded), JSON.stringify(loaded).slice(0, 80), 'probeFragileGrammarOnce in src/platform/grammars/grammarFacility.ts must return no verdict when the probe child survives, so loadLanguage loads the grammar in-host')
}

section('§3 PROBE ONCE')
{
  _resetFragileProbeForTesting()
  const t1 = Date.now()
  await engine.loadLanguage({ name: 'memo-probe', wasm: 'not-a-grammar.wasm', extensions: ['.m'], fragile: { reason: 'memo fixture' } } as never)
  const firstMs = Date.now() - t1
  const t2 = Date.now()
  await engine.loadLanguage({ name: 'memo-probe', wasm: 'not-a-grammar.wasm', extensions: ['.m'], fragile: { reason: 'memo fixture' } } as never)
  const secondMs = Date.now() - t2
  check('the second ask answers from the memo (no second child)', secondMs < Math.max(50, firstMs / 4), `first=${firstMs}ms second=${secondMs}ms`, 'probeFragileGrammarOnce in src/platform/grammars/grammarFacility.ts must answer a repeat ask from fragileProbeVerdicts instead of spawning a second child')
}

section('§4 THE REGISTRY MARKING')
{
  const swift = GRAMMAR_REGISTRY.find(g => g.name === 'swift')
  check('swift is marked fragile with the engine-OOM reason', /OOM/.test(swift?.fragile?.reason ?? ''), swift?.fragile?.reason, 'the swift row of GRAMMAR_REGISTRY in src/platform/grammars/grammarRegistry.ts must carry a fragile reason that names the engine OOM')
  const marked = GRAMMAR_REGISTRY.filter(g => g.fragile).map(g => g.name)
  const auditioned = GRAMMAR_REGISTRY.filter(g => g.name === 'swift' || g.patternOnly).map(g => g.name)
  check('swift and every pattern-only row are marked, and no row the edit note or the outline reads beside swift (no blanket probing)', marked.join(',') === auditioned.join(',') && GRAMMAR_REGISTRY.filter(g => !g.patternOnly && g.fragile).length === 1, marked.join(','), 'in src/platform/grammars/grammarRegistry.ts mark fragile only the swift row and the patternOnly rows, and no other row')
  const t = Date.now()
  const json = await engine.loadLanguage(GRAMMAR_REGISTRY.find(g => g.name === 'json') as never)
  check('an unmarked grammar loads without the probe', !isUnavailable(json) && Date.now() - t < 5000, '', 'the json row of GRAMMAR_REGISTRY (src/platform/grammars/grammarRegistry.ts) must stay unmarked so loadLanguage in src/platform/grammars/grammarFacility.ts loads it without the probe child')
}

section('§5 THE CURE: THE VENDORED SWIFT BLOB UNDER THE PRODUCT RUNTIME')
{
  const nodeBin = Bun.which('node')
  check('node binary available (the product runtime)', nodeBin !== null, '', 'put a node binary on PATH (the product runtime, Node 24.20 or newer)')
  if (nodeBin) {
    const childSource = [
      "const path = require('node:path');",
      'const dir = process.argv[1];',
      'const wasm = process.argv[2];',
      "const raw = require(path.join(dir, 'tree-sitter.js'));",
      'const mod = raw && raw.Parser ? raw : (raw && raw.default) || raw;',
      '(async () => {',
      '  await mod.Parser.init({ locateFile: f => path.join(dir, f) });',
      '  const parser = new mod.Parser();',
      "  parser.setLanguage(await mod.Language.load(require('node:fs').readFileSync(wasm)));",
      "  const tree = parser.parse('func greet() { print(1) }');",
      '  if (!tree || !tree.rootNode || tree.rootNode.hasError) process.exit(8);',
      '  process.exit(0);',
      '})().catch(error => { console.error(String((error && error.stack) || error)); process.exit(9); });',
    ].join('\n')
    const swiftWasm = join(ROOT, 'vendor', 'grammars', 'extracted', 'tree-sitter-swift.wasm')
    const cure = spawnSync(nodeBin, ['-e', childSource, DIR, swiftWasm], {
      env: process.env,
      timeout: 60_000,
      stdio: ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
      windowsHide: true,
    })
    check(
      'the vendored swift wasm survives load+parse under node (the cure holds)',
      cure.status === 0 && cure.signal === null && cure.error === undefined,
      `exit ${cure.status ?? 'null'}${cure.signal ? `, signal ${cure.signal}` : ''}${cure.error ? `, ${String(cure.error)}` : ''}${cure.stderr ? ` — ${cure.stderr.slice(0, 600)}` : ''}`,
      'vendor/grammars/extracted/tree-sitter-swift.wasm must load and parse under node; refresh the vendored grammar pack with bun run setup, or rebuild the swift blob if the stderr shows an engine fault',
    )
    const control = spawnSync(nodeBin, ['-e', childSource, DIR, join(DIR, 'not-a-grammar.wasm')], {
      env: process.env,
      timeout: 60_000,
      stdio: 'ignore',
      windowsHide: true,
    })
    check('the node audition child CAN die (control on garbage bytes)', control.status !== 0, '', 'the child script (childSource in this file) must exit non-zero when it loads bytes that are no wasm, otherwise the cure check above proves nothing')
    const scope = join(DIR, 'module-scope')
    mkdirSync(scope)
    writeFileSync(join(scope, 'package.json'), JSON.stringify({ type: 'module' }) + '\n')
    const auditionIn = (name: string, files: string[]) => {
      mkdirSync(join(scope, name))
      for (const file of files) copyFileSync(join(DIR, file), join(scope, name, file))
      return spawnSync(nodeBin, ['-e', childSource, join(scope, name), swiftWasm], { env: process.env, timeout: 60_000, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', windowsHide: true })
    }
    const stamped = auditionIn('stamped', ['tree-sitter.js', 'tree-sitter.wasm', 'package.json'])
    check('under a package that says "type": "module" the engine folder still loads under node: it carries the CommonJS stamp the build gives the vendored one', stamped.status === 0, `exit ${stamped.status ?? 'null'}${stamped.stderr ? ` — ${stamped.stderr.slice(0, 300)}` : ''}`, 'the engine folder needs the package.json that says type commonjs next to tree-sitter.js; whatever builds or copies the vendored engine must write that stamp')
    const bare = auditionIn('bare', ['tree-sitter.js', 'tree-sitter.wasm'])
    check('without the stamp the same child dies there, as the Windows box read (node takes the loader for an ES module and require() answers a namespace with no Parser)', bare.status !== 0, `exit ${bare.status ?? 'null'}${bare.stderr ? ` — ${bare.stderr.split('\n')[0]}` : ''}`, 'this control expects node to fail on an engine folder with no commonjs stamp under a module-type parent package; if it now passes, the control no longer shows why the stamp is needed')
  }
}

section('§6 A GRAMMAR SHIPPED ZSTD-PACKED LOADS IN MEMORY')
{
  const packedDir = realpathSync(mkdtempSync(join(tmpdir(), 'packed-grammars-')))
  for (const file of ['tree-sitter.js', 'tree-sitter.wasm', 'package.json']) copyFileSync(join(DIR, file), join(packedDir, file))
  writeFileSync(join(packedDir, 'tree-sitter-json.wasm.zst'), zstdCompressSync(readFileSync(join(DIR, 'tree-sitter-json.wasm')), { params: { [constants.ZSTD_c_compressionLevel]: 19 } }))
  writeFileSync(join(packedDir, 'tree-sitter-broken.wasm.zst'), 'these bytes are no zstd frame')
  const before = readdirSync(packedDir).sort()
  process.env.MERCURY_TREESITTER_VENDOR_DIR = packedDir
  facility._resetGrammarEngineForTesting()
  _resetFragileProbeForTesting()
  const packed = await loadGrammarEngine()
  check('the engine loads from a folder whose grammars are all .wasm.zst', packed.state === 'ok', packed.state === 'ok' ? '' : packed.note, 'loadGrammarEngine in src/platform/grammars/grammarFacility.ts must load tree-sitter.js and tree-sitter.wasm from MERCURY_TREESITTER_VENDOR_DIR')
  if (packed.state === 'ok') {
    const jsonRow = GRAMMAR_REGISTRY.find(g => g.name === 'json')!
    const parsed = await facility.parsePolyglot(packed, jsonRow, '{"a": [1, 2]}')
    check('a grammar shipped only as tree-sitter-json.wasm.zst loads and parses', !isUnavailable(parsed) && parsed.tree.rootNode.type === 'document' && parsed.parseErrors.length === 0, isUnavailable(parsed) ? parsed.note : parsed.tree.rootNode.type, 'loadLanguage in src/platform/grammars/grammarFacility.ts must take <wasm>.zst when <wasm> is absent, decompress it in memory and hand the bytes to Language.load')
    const fragile = await packed.loadLanguage({ name: 'packed-fragile', wasm: 'tree-sitter-json.wasm', extensions: ['.packedjson'], fragile: { reason: 'synthetic fixture — a packed grammar through the probe child' } } as never)
    check('the probe child reads a packed grammar too: a fragile row shipped as .wasm.zst is not quarantined', !isUnavailable(fragile), isUnavailable(fragile) ? fragile.note.slice(0, 200) : '', 'FRAGILE_PROBE_SOURCE in src/platform/grammars/grammarFacility.ts must decompress a .zst grammar before Language.load in the probe child')
    const broken = await packed.loadLanguage({ name: 'broken-pack', wasm: 'tree-sitter-broken.wasm', extensions: ['.brokenpack'] } as never)
    check('a .wasm.zst that is no zstd frame answers unavailable and the host survives', isUnavailable(broken) && /failed to load/.test(broken.note), isUnavailable(broken) ? broken.note.slice(0, 160) : 'loaded', 'loadLanguage in src/platform/grammars/grammarFacility.ts must decompress inside its try so a damaged pack answers unavailable')
    const { availableAstLanguages } = await import('../../src/tools/engines/structure/ast-patterns/languages.ts')
    check('AstSearch counts the packed grammar as carried', availableAstLanguages().some(l => l.name === 'json'), availableAstLanguages().map(l => l.name).join(','), 'availableAstLanguages in src/tools/engines/structure/ast-patterns/languages.ts must count a grammar present as <wasm>.zst (grammarWasmFile in src/platform/grammars/grammarFacility.ts)')
    check('nothing was unpacked to disk: the folder holds the files it held before', JSON.stringify(readdirSync(packedDir).sort()) === JSON.stringify(before), readdirSync(packedDir).sort().join(','), 'a packed grammar must be decompressed in memory only; src/platform/grammars/grammarFacility.ts must write no file')
  }
  rmSync(packedDir, { recursive: true, force: true })
}

rmSync(DIR, { recursive: true, force: true })
if (failures > 0) {
  console.error(`\nprove-fragile-quarantine: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-fragile-quarantine: all green')
