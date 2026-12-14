#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { builtDist, builtWorld } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')
process.env.MERCURY_TREESITTER_VENDOR_DIR = join(dirname(builtDist()), 'vendor', 'treesitter')

const { affectedByFiles, foldSelections, selectAffected } = await import('../../src/tools/lsp/workspace/affected.ts')
const { readGraph } = await import('../../src/tools/lsp/workspace/graph.ts')
const { DECLARED_CHECKS, TEST_MAP, declaredTests } = await import('../../src/tools/lsp/workspace/testMap.ts')

const FIX = 'declaredTests in src/tools/lsp/workspace/testMap.ts reads .mercury/test-map.json (static paths and patterns, no command) and names the tests of the areas a changed file lies in; selectAffected in src/tools/lsp/workspace/affected.ts gives such a test the basis "declared" when nothing but its package reaches it, lists it with the declared run that collects it, and adds at most DECLARED_CHECKS of them to a fold; projectImpact in src/tools/lsp/workspace/impact.ts prints the reason'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'test-map-')))
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1400)} — ${FIX}`}`)
}

function world(name: string, files: Record<string, string>): string {
  const root = join(scratch, name)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

type Scope = { allow?: (file: string) => boolean }
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)
const mapOf = (areas: unknown): string => JSON.stringify({ schema: 1, areas })
const test = (name: string): string => `import test from 'node:test'\ntest('${name}', () => {})\n`

async function impact(root: string, changed: string[], scope: Scope = {}, honoured?: () => boolean) {
  const files = changed.map(file => join(root, file))
  const map = await declaredTests(root, files, scope, honoured ?? (() => true))
  const answer = await selectAffected(await readGraph(root, [...files, ...map.files.keys()], scope), files, [], scope, undefined, map)
  return {
    ...answer,
    rows: answer.suggestions.map(row => [row.basis, row.path, ...row.through].join(' < ')).sort(),
    lines: answer.commands.map(command => `${command.cwd}: ${command.argv.join(' ')}`).sort(),
    limits: answer.limitations.filter(line => line.startsWith(TEST_MAP)).map(line => line.slice(TEST_MAP.length)),
  }
}

async function unmapped(root: string, changed: string[]) {
  const files = changed.map(file => join(root, file))
  const answer = await selectAffected(await readGraph(root, files, {}), files, [], {})
  return { ...answer, rows: answer.suggestions.map(row => [row.basis, row.path, ...row.through].join(' < ')).sort(), lines: answer.commands.map(command => `${command.cwd}: ${command.argv.join(' ')}`).sort() }
}

const shop = {
  'package.json': JSON.stringify({ name: 'shop', private: true, scripts: { test: 'node --test' } }),
  'Cargo.toml': '[package]\nname = "shop-core"\nversion = "0.1.0"\n',
  'src/lib.rs': 'pub fn total() -> u32 { 1 }\n',
  'src/server/routes.mjs': 'export const routes = 1\n',
  'src/server/deep/handler.mjs': 'export const handler = 1\n',
  'src/client/view.mjs': 'export const view = 1\n',
  'tools/build.mjs': 'export const build = 1\n',
  'schema/orders.sql': 'create table orders (id integer);\n',
  'docs/guide.md': '# Guide\n',
  'e2e/api.test.mjs': test('api'),
  'e2e/cli.test.mjs': test('cli'),
  'e2e/smoke/one.test.mjs': test('one'),
  'e2e/smoke/two.test.mjs': test('two'),
  'e2e/smoke/helper.mjs': 'export const helper = 1\n',
  'test/unit.test.mjs': "import { routes } from '../src/server/routes.mjs'\nexport const seen = routes\n",
  [TEST_MAP]: mapOf([
    { sources: ['src/server/**'], tests: ['e2e/api.test.mjs', 'e2e/smoke/**'] },
    { sources: ['src/lib.rs', 'Cargo.toml'], tests: ['e2e/cli.test.mjs'] },
    { sources: ['./src/server/'], tests: ['e2e/api.test.mjs', 'e2e/api.test.mjs', 'test/unit.test.mjs'] },
    { sources: ['src/client/**'], tests: ['e2e/smoke'] },
    { sources: ['schema/**'], tests: ['e2e/api.test.mjs'] },
    { sources: ['docs/**'], tests: ['e2e/missing.test.mjs', 'e2e/smoke/helper.mjs', '../outside.test.mjs', '/abs/x.test.mjs', 'e2e\\win.test.mjs', 7] },
  ]),
}
const serverTests = ['declared < e2e/api.test.mjs < src/server/** < src/server', 'declared < e2e/smoke/one.test.mjs < src/server/**', 'declared < e2e/smoke/two.test.mjs < src/server/**']

async function areas(): Promise<void> {
  const root = world('shop', shop)
  const handler = await impact(root, ['src/server/deep/handler.mjs'])
  check('a changed file in a mapped area gets the tests the map names for it, though none imports it, each with the patterns that matched', same(handler.rows, [...serverTests, 'declared < test/unit.test.mjs < src/server']) && same(handler.limits, []), handler)
  check('those tests are listed with the declared run that collects them, in one command', same(handler.lines, ['.: node --test ./e2e/api.test.mjs ./e2e/smoke/one.test.mjs ./e2e/smoke/two.test.mjs ./test/unit.test.mjs']), handler.lines)
  check('a file beside the tests that no declared run collects is left out without a word when its pattern named other tests', !handler.tests.includes('e2e/smoke/helper.mjs') && same(handler.limits, []), handler)
  const routes = await impact(root, ['src/server/routes.mjs'])
  check('a mapped test that also imports the change keeps its import reason and is listed once', same(routes.rows, [...serverTests, 'imports < test/unit.test.mjs']) && same(routes.lines, handler.lines), routes)
  const client = await impact(root, ['src/client/view.mjs'])
  check('a folder named as tests stands for the tests under it', same(client.rows, ['declared < e2e/smoke/one.test.mjs < src/client/**', 'declared < e2e/smoke/two.test.mjs < src/client/**']) && same(client.limits, []), client)
  const tools = await impact(root, ['tools/build.mjs'])
  const bare = await unmapped(root, ['tools/build.mjs'])
  check('a changed file in no area gets nothing from the map, and the answer is the one without a map', same(tools.rows, []) && same(tools.limits, []) && same({ ...tools, limits: undefined }, { ...bare, limits: undefined }), { tools, bare })
  const sql = await impact(root, ['schema/orders.sql'])
  check('a source no language follows (a schema file) reaches its mapped test', same(sql.rows, ['declared < e2e/api.test.mjs < schema/**']) && same(sql.lines, ['.: node --test ./e2e/api.test.mjs']), sql)
  const rust = await impact(root, ['src/lib.rs'])
  const plain = await unmapped(root, ['src/lib.rs'])
  check('a Rust source reaches a mapped Node test of another package, beside the crate\'s own selection', same(rust.rows, ['declared < e2e/cli.test.mjs < src/lib.rs']) && same(rust.lines, ['.: cargo test -p shop-core', '.: node --test ./e2e/cli.test.mjs']), rust)
  check('without the map that change suggests no test file at all', same(plain.rows, []) && same(plain.lines, ['.: cargo test -p shop-core']), plain)
  const docs = await impact(root, ['docs/guide.md'])
  check('a pattern that matches no file, a named file no run collects and paths outside the repository are each said, and nothing is suggested for them', same(docs.rows, []) && same(docs.limits, [
    ': "../outside.test.mjs", "/abs/x.test.mjs", "e2e\\\\win.test.mjs" and 1 more are not a path or pattern inside the repository and were skipped',
    ': "e2e/missing.test.mjs" (for docs/**) matches no file',
    ': "e2e/smoke/helper.mjs" (for docs/**) is not a test that a declared run collects',
  ]), docs.limits)
  check('the faults of an area the change is not in are not said', same(handler.limits, []) && same(rust.limits, []), { handler: handler.limits, rust: rust.limits })
}

async function folds(): Promise<void> {
  const root = world('fold', shop)
  const picked = (path: string) => ({ dir: '', path, framework: 'node-test' })
  const shared = await foldSelections(root, ['src/server/routes.mjs'], [], {}, () => true)
  check('a fold takes the mapped tests of the shared file after the test that imports it, each with its declared run', same(shared, ['test/unit.test.mjs', 'e2e/api.test.mjs', 'e2e/smoke/one.test.mjs', 'e2e/smoke/two.test.mjs'].map(picked)), shared)
  const crate = await foldSelections(root, ['src/lib.rs'], [], {}, () => true)
  check('a fold whose shared file is a Rust source takes its mapped Node test', same(crate, [picked('e2e/cli.test.mjs')]), crate)
  const none = await foldSelections(root, ['tools/build.mjs', 'docs/guide.md', '/etc/hosts'], [], {}, () => true)
  check('a fold whose shared files are in no area with a test takes nothing from the map', same(none, []), none)
  const stranger = await foldSelections(root, ['src/lib.rs', 'src/server/routes.mjs'], [], {}, () => false)
  check('in a folder that is not trusted a fold takes the importing test and nothing from the map', same(stranger, [picked('test/unit.test.mjs')]), stranger)
  const names = Array.from({ length: 12 }, (_, at) => `e2e/t${String(at + 1).padStart(2, '0')}.test.mjs`)
  const many = world('many', {
    'package.json': JSON.stringify({ name: 'many', scripts: { test: 'node --test' } }),
    'src/a.mjs': 'export const a = 1\n',
    ...Object.fromEntries(names.map(name => [name, test(name)])),
    [TEST_MAP]: mapOf([{ sources: ['src/**'], tests: ['e2e/t12.test.mjs', 'e2e/**'] }]),
  })
  const files = [join(many, 'src/a.mjs')]
  const wide = await affectedByFiles(many, ['src/a.mjs'], {}, [], await declaredTests(many, files, {}, () => true))
  check(`a fold takes at most ${DECLARED_CHECKS} mapped tests, the first in the map's order, and says how many it left`, DECLARED_CHECKS === 8 && same(wide.selections, [names[11]!, ...names.slice(0, 7)].map(picked)) && wide.limitations.includes(`${TEST_MAP}: 4 more declared test(s) were left out of the combined check; the first 8 in its order were taken`), wide)
  const listed = await impact(many, ['src/a.mjs'])
  check('impact, which runs nothing, lists all twelve and has no such limit', listed.tests.length === 12 && same(listed.limits, []) && same(listed.selections, []), listed)
}

async function combined(): Promise<void> {
  const { combinedPlan } = await import('../../src/crew/fold/combined.ts')
  const root = world('combined', {
    'package.json': JSON.stringify({ name: 'cli', scripts: { test: 'node --test' } }),
    'src/cli.cjs': 'module.exports = 1\n',
    'e2e/smoke.test.cjs': "require('node:test').test('smoke', () => {})\n",
    'e2e/other.test.cjs': "require('node:test').test('other', () => {})\n",
    [TEST_MAP]: mapOf([{ sources: ['src'], tests: ['e2e/smoke.test.cjs', 'e2e/smoke.*'], command: 'unused' }]),
  })
  const shared = ['left', 'right'].map(lane => ({ lane, paths: ['src/cli.cjs'], checks: [] }))
  const apart = ['left', 'right'].map(lane => ({ lane, paths: [`src/${lane}.cjs`], checks: [] }))
  const discovery = {
    root,
    reach: async () => ({ files: [], limits: [] }),
    tests: (dir: string, paths: readonly string[], paired: readonly string[]) => foldSelections(dir, paths, paired, {}, () => true),
  }
  const one = await combinedPlan(shared, undefined, discovery)
  const met = await combinedPlan(apart, undefined, { ...discovery, reach: async () => ({ files: [{ file: 'src/cli.cjs', links: apart.map(member => [{ chain: ['src/cli.cjs', ...member.paths] }]) }], limits: [] }) })
  const replay = [{ tool: 'Test', command: 'Test {"op":"run","framework":"node-test","path":"e2e/smoke.test.cjs"}', dir: '' }]
  check('a shared or meeting file adds exactly one ordinary Test replay, not a command from the map', same(one.checks, replay) && same(met.checks, replay), { one, met })
  const separate = await combinedPlan(apart, undefined, discovery)
  const configured = await combinedPlan(shared, 'node --test fixed.cjs', discovery)
  check('no meeting adds no test, and a configured combined check remains the only command', same(separate.checks, []) && same(configured.checks, [{ tool: 'Bash', command: 'node --test fixed.cjs', dir: '' }]), { separate, configured })
}

async function runners(): Promise<void> {
  const web = world('web', {
    'package.json': JSON.stringify({ name: 'web', scripts: { test: 'jest' }, devDependencies: { jest: '29' } }),
    'src/x.js': 'exports.x = 1\n',
    'src/x.test.js': "const { x } = require('./x')\nexports.seen = x\n",
    'e2e/x.spec.js': "test('x', () => {})\n",
    [TEST_MAP]: mapOf([{ sources: ['src/**'], tests: ['e2e/x.spec.js'] }]),
  })
  const jest = await impact(web, ['src/x.js'])
  check('with Jest the mapped test is named by path, because the related-tests command would not find it', same(jest.rows, ['declared < e2e/x.spec.js < src/**', 'imports < src/x.test.js']) && same(jest.lines, ['.: ./node_modules/.bin/jest --findRelatedTests ./src/x.js', '.: ./node_modules/.bin/jest --runTestsByPath ./e2e/x.spec.js']), jest)
  const svc = world('svc', {
    'pyproject.toml': '[project]\nname = "svc"\n',
    'svc/__init__.py': '',
    'svc/app.py': 'def run():\n    return 1\n',
    'tests/test_cli.py': 'import subprocess\n\n\ndef test_cli():\n    assert subprocess is not None\n',
    [TEST_MAP]: mapOf([{ sources: ['svc/**'], tests: ['tests/test_cli.py'] }]),
  })
  const pytest = await impact(svc, ['svc/app.py'])
  check('a pytest test that only starts the program is reached through the map', same(pytest.rows, ['declared < tests/test_cli.py < svc/**']) && same(pytest.lines, ['.: python -m pytest ./tests/test_cli.py']), pytest)
  const tool = world('tool', {
    'go.mod': 'module example.com/tool\n\ngo 1.22\n',
    'internal/core/core.go': 'package core\n\nfunc Total() int { return 1 }\n',
    'internal/core/core_test.go': 'package core\n',
    'e2e/cli_test.go': 'package e2e\n',
    [TEST_MAP]: mapOf([{ sources: ['internal/**'], tests: ['e2e/cli_test.go'] }]),
  })
  const go = await impact(tool, ['internal/core/core.go'])
  const goPlain = await unmapped(tool, ['internal/core/core.go'])
  check('a Go test package that imports nothing of the change is added to the go test command', same(go.rows, ['declared < e2e/cli_test.go < internal/**', 'package < internal/core/core_test.go']) && same(go.lines, ['.: go test ./e2e ./internal/core']) && same(goPlain.lines, ['.: go test ./internal/core']), { go, goPlain })
  const crate = world('crate', {
    'Cargo.toml': '[package]\nname = "crate-one"\nversion = "0.1.0"\n',
    'src/lib.rs': 'pub fn one() -> u32 { 1 }\n',
    'tests/api.rs': '#[test]\nfn api() {}\n',
    [TEST_MAP]: mapOf([{ sources: ['src/**'], tests: ['tests/api.rs'] }]),
  })
  const cargo = await impact(crate, ['src/lib.rs'])
  check('a mapped Cargo integration test stays covered by its own crate command', same(cargo.rows, ['declared < tests/api.rs < src/**']) && same(cargo.lines, ['.: cargo test -p crate-one']) && same(cargo.limits, []), cargo)
  const client = world('cli', {
    'docs/install.md': '# Installing\n',
    'tools/Cargo.toml': '[package]\nname = "tools"\nversion = "0.1.0"\n',
    'tools/tests/cli/main.rs': '#[test]\nfn ok() {}\n',
    'tools/tests/unrelated.rs': '#[test]\nfn other() {}\n',
    [TEST_MAP]: mapOf([{ sources: ['docs'], tests: ['tools/tests/cli/main.rs'] }]),
  })
  const cli = await impact(client, ['docs/install.md'])
  check('a mapped Cargo test of another area suggests only that test target, not the whole crate', same(cli.rows, ['declared < tools/tests/cli/main.rs < docs']) && same(cli.lines, ['tools: cargo test -p tools --test cli']) && same(cli.limits, []), cli)
}

async function reads(): Promise<void> {
  const root = world('reads', shop)
  const asked: string[] = []
  const scoped = (refused: (file: string) => boolean) => ({ allow: (file: string): boolean => { asked.push(file); return !refused(file) } })
  const hidden = await impact(root, ['src/server/deep/handler.mjs'], scoped(file => file.endsWith('api.test.mjs')))
  check('a mapped test that may not be read is left out and counted', !hidden.tests.includes('e2e/api.test.mjs') && same(hidden.limits, [': "e2e/api.test.mjs" (for src/server/**) names 1 file(s) that may not be read', ': "e2e/api.test.mjs" (for src/server) names 1 file(s) that may not be read']), hidden)
  check('every path the reader asked about lies in the repository', asked.length > 0 && asked.every(file => file === root || !relative(root, file).startsWith('..')), asked.filter(file => !file.startsWith(root)))
  const closed = await impact(root, ['src/server/deep/handler.mjs'], scoped(file => file.endsWith('test-map.json')))
  check('a map that may not be read declares nothing and is said', same(closed.rows, []) && same(closed.limits, [' may not be read, so it declares no test here']), closed)
  asked.length = 0
  const stranger = await impact(root, ['src/server/deep/handler.mjs'], scoped(() => false), () => false)
  check('in a folder that is not trusted the map is not opened, and that is said', same(stranger.rows, []) && same(stranger.limits, [' was not read: this folder is not trusted or project settings are off']) && !asked.some(file => file.endsWith('test-map.json')), { stranger, asked })
  const written = async (name: string, text: string) => impact(world(name, { ...shop, [TEST_MAP]: text }), ['src/server/deep/handler.mjs'])
  const weird = await written('bad-values', mapOf([{ sources: ['src/**'], tests: [null, { toString: 'not callable' }, 'e2e/cli.test.mjs'] }]))
  check('non-string paths are reported without discarding valid neighbours', same(weird.tests, ['e2e/cli.test.mjs']) && weird.limits.some(line => line.includes('non-string entry')), weird)
  const denied = await foldSelections(root, ['src/server/deep/handler.mjs', 'tools/build.mjs'], [], scoped(file => !file.endsWith('handler.mjs')), () => true)
  check('an unrelated readable file does not select a mapped test for a source the session may not read', same(denied, []), denied)
  const directory = await foldSelections(root, ['src/server/deep/handler.mjs'], [], scoped(file => !file.endsWith('.mercury')), () => true)
  check('the combined check respects a read exclusion on the map directory', same(directory, []), directory)
  const noRunner = await impact(world('uncollected', { ...shop, 'package.json': '{"name":"no-run"}' }), ['src/server/deep/handler.mjs'])
  check('a test-like filename alone never lets a map invent a run', same(noRunner.rows, []) && same(noRunner.lines, []), noRunner)
  const shape = [' is not {"schema": 1, "areas": [{"sources": [...], "tests": [...]}]}, so it declares no test']
  const broken = [await written('broken', '{"schema": 1, "areas": ['), await written('newer', mapOf([]).replace('"schema":1', '"schema":2')), await written('listless', '{"schema": 1, "areas": {"sources": ["src/**"]}}'), await written('array', '[]')]
  check('a map that is not JSON, has another schema number or another shape declares nothing and says the shape it wants', broken.every(answer => same(answer.rows, []) && same(answer.limits, shape)), broken.map(answer => answer.limits))
  const commented = await written('commented', '{\n  // the api tests start the built server\n  "schema": 1,\n  "areas": [{ "sources": ["src/server/**"], "tests": ["e2e/api.test.mjs"], }],\n}\n')
  check('a map with comments and a trailing comma is read', same(commented.rows, ['declared < e2e/api.test.mjs < src/server/**']) && same(commented.limits, []), commented)
  const empty = await written('empty', mapOf([{ sources: ['src/server/**'], tests: [] }, { sources: ['src/server/**'] }, 'words', null, { sources: ['!src/**', '~/x', 'C:/x', ''], tests: ['e2e/api.test.mjs'] }]))
  check('an area without tests is said, and a source pattern that is no path in the repository is said whatever changed', same(empty.rows, []) && same(empty.limits, [': the area for src/server/** lists no test', ': "!src/**", "~/x", "C:/x" and 1 more are not a path or pattern inside the repository and were skipped']), empty.limits)
  const filler = Array.from({ length: 32 }, (_, at) => `nowhere/${at}`)
  const long = await written('long', mapOf([...Array.from({ length: 64 }, () => ({ sources: [...filler, 'src/server/**'], tests: ['e2e/api.test.mjs'] })), { sources: ['src/server/**'], tests: ['e2e/cli.test.mjs'] }]))
  check('a path after the thirty-second of a list and an area after the sixty-fourth are not read, and both bounds are said', same(long.rows, []) && same(long.limits, [': only the first 64 areas were read', ': only the first 32 paths of a list were read']), long.limits)
  const absent = world('absent', Object.fromEntries(Object.entries(shop).filter(([path]) => path !== TEST_MAP)))
  const files = [join(absent, 'src/server/routes.mjs')]
  const map = await declaredTests(absent, files, {})
  const graph = await readGraph(absent, files, {})
  check('with no map file nothing is declared and the selection is the one of a reader that never heard of maps', map.files.size === 0 && map.sources.size === 0 && same(map.limits(new Set()), []) && same(await selectAffected(graph, files, [], {}, undefined, map), await selectAffected(graph, files, [], {})), map)
}

function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

async function tally(): Promise<void> {
  const folders = ['src', 'src/a', 'src/a/deep', 'src/b', 'lib', 'e2e', 'e2e/x', 'e2e/y', 'spec']
  const present = folders.flatMap(folder => ['one.test.mjs', 'two.test.mjs', 'code.mjs'].map(name => `${folder}/${name}`))
  const root = world('tally', { 'package.json': JSON.stringify({ name: 'tally', scripts: { test: 'node --test' } }), [TEST_MAP]: mapOf([]), ...Object.fromEntries(present.map(path => [path, path.endsWith('.test.mjs') ? test(path) : 'export const code = 1\n'])) })
  const under = (folder: string, path: string): boolean => path.startsWith(`${folder}/`)
  let cases = 0
  let declared = 0
  let fault = ''
  for (let seed = 1; seed <= 300 && !fault; seed++) {
    const next = random(seed)
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
    const shapes = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
      const from = Array.from({ length: 1 + Math.floor(next() * 2) }, () => ({ folder: pick(folders), form: pick(['folder', 'deep', 'file'] as const) }))
      const to = Array.from({ length: 1 + Math.floor(next() * 2) }, () => ({ folder: pick(folders), form: pick(['folder', 'deep', 'file', 'gone'] as const) }))
      return { from, to }
    })
    const written = (row: { folder: string; form: string }): string => row.form === 'folder' ? row.folder : row.form === 'deep' ? `${row.folder}/**` : row.form === 'file' ? `${row.folder}/one.test.mjs` : `${row.folder}/gone.test.mjs`
    const holds = (row: { folder: string; form: string }, path: string): boolean => row.form === 'file' ? path === `${row.folder}/one.test.mjs` : row.form === 'gone' ? false : under(row.folder, path)
    writeFileSync(join(root, TEST_MAP), mapOf(shapes.map(shape => ({ sources: shape.from.map(written), tests: shape.to.map(written) }))), { flag: 'w' })
    const changed = [pick(present), pick(present)]
    const expected = present.filter(path => shapes.some(shape => shape.from.some(row => changed.some(file => holds(row, file))) && shape.to.some(row => holds(row, path)))).sort()
    const map = await declaredTests(root, changed.map(path => join(root, path)), {}, () => true)
    const found = [...map.files.keys()].map(path => relative(root, path).replaceAll('\\', '/')).sort()
    const answer = await impact(root, changed)
    const suggested = answer.suggestions.filter(row => row.basis === 'declared').map(row => row.path).sort()
    const tests = expected.filter(path => path.endsWith('.test.mjs') && !changed.includes(path))
    cases++
    declared += suggested.length
    if (!same(found, expected)) fault = `seed ${seed}: the map names ${JSON.stringify(found)}, a plain reading of it names ${JSON.stringify(expected)}; changed ${changed.join(', ')}; ${JSON.stringify(shapes)}`
    else if (!same(suggested, tests)) fault = `seed ${seed}: suggested as declared ${JSON.stringify(suggested)}, the tests among the named files are ${JSON.stringify(tests)}; changed ${changed.join(', ')}`
  }
  check('300 random maps of folders, deep patterns and file names over one tree: the files the map names, and the tests suggested as declared, are those a plain reading of the map gives', fault === '' && cases === 300 && declared > 300, fault || { cases, declared })
}

async function built(): Promise<void> {
  const root = world('built', shop)
  const impactOf = (...paths: string[]): ToolCall => ({ name: 'LspRead', input: { operation: 'impact', paths: paths.map(path => join(root, path)) } })
  const rounds = [
    { calls: [{ name: 'ToolSearch', input: { query: 'select:LspRead' } }] },
    { calls: [impactOf('src/server/deep/handler.mjs')] },
    { calls: [impactOf('schema/orders.sql')] },
    { calls: [impactOf('docs/guide.md')] },
    { calls: [impactOf('tools/build.mjs')] },
  ]
  const options = { cwd: root, argv: ['--sovereign', '--block-tools', 'Bash'], env: { MERCURY_LSP_PYTHON: '0', MERCURY_LSP_RUFF: '0' } }
  const trusted = builtWorld()
  seedFirstRun(trusted.env.MERCURY_CONFIG_DIR!, [root])
  const [, [handler], [schema], [docs], [tools]] = await toolVerdicts(rounds, { ...options, world: trusted })
  const said = handler?.said ?? ''
  check('the built CLI names the mapped tests of a changed file with the file that declares them and the pattern that matched', said.includes(`Tests ${TEST_MAP} declares: e2e/api.test.mjs (for src/server/**, src/server), e2e/smoke/one.test.mjs (for src/server/**), e2e/smoke/two.test.mjs (for src/server/**), test/unit.test.mjs (for src/server)`), said)
  check('the built CLI suggests them with the declared run and runs nothing', said.includes('Suggested commands (not run;') && said.includes('node --test ./e2e/api.test.mjs ./e2e/smoke/one.test.mjs ./e2e/smoke/two.test.mjs ./test/unit.test.mjs') && !said.includes('helper.mjs'), said)
  check('the built CLI reaches the mapped test of a schema file', !!schema && schema.said.includes(`Tests ${TEST_MAP} declares: e2e/api.test.mjs (for schema/**)`) && schema.said.includes('node --test ./e2e/api.test.mjs'), schema?.said)
  check('the built CLI says a missing file, a file no run collects and the paths outside the repository under Limits', !!docs && docs.said.includes('Limits:') && docs.said.includes(`${TEST_MAP}: "e2e/missing.test.mjs" (for docs/**) matches no file`) && docs.said.includes(`${TEST_MAP}: "e2e/smoke/helper.mjs" (for docs/**) is not a test that a declared run collects`) && docs.said.includes('are not a path or pattern inside the repository and were skipped'), docs?.said)
  check('the built CLI says nothing of the map for a file in no area', !!tools && !tools.said.includes(TEST_MAP), tools?.said)
  const [, [stranger]] = await toolVerdicts(rounds.slice(0, 2), options)
  check('in a folder that is not trusted the built CLI declares nothing from the map and says why', !!stranger && !stranger.said.includes(`Tests ${TEST_MAP} declares`) && stranger.said.includes(`${TEST_MAP} was not read: this folder is not trusted`), stranger?.said)
}

try {
  await areas()
  await folds()
  await combined()
  await runners()
  await reads()
  await tally()
  await built()
} finally {
  removeScratch(scratch)
}
console.log(`a test map names the tests of a source area: ${failures} failed`)
process.exit(failures ? 1 : 0)
