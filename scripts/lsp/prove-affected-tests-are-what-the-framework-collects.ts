#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')
process.env.MERCURY_TREESITTER_VENDOR_DIR = join(dirname(builtDist()), 'vendor', 'treesitter')

const { affectedByFiles, selectAffected } = await import('../../src/tools/lsp/workspace/affected.ts')
const { readGraph } = await import('../../src/tools/lsp/workspace/graph.ts')
const { goTags } = await import('../../src/tools/lsp/workspace/targets.ts')

const FIX = 'collection in src/tools/lsp/workspace/collection.ts reads which files each declared test run collects (the package scripts, the Jest and Vitest configuration, pytest python_files) and selectAffected in src/tools/lsp/workspace/affected.ts builds each command from that run; goTags and cargoTestTargets in src/tools/lsp/workspace/targets.ts read Go build constraints and Cargo test targets'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'affected-collects-')))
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

async function suggested(root: string, changed: string[]) {
  const files = changed.map(file => join(root, file))
  const answer = await selectAffected(await readGraph(root, files, {}), files, [], {})
  return { ...answer, rows: answer.suggestions.map(test => [test.basis, test.path, ...test.through].join(' < ')).sort(), lines: answer.commands.map(command => `${command.cwd}: ${command.argv.join(' ')}`) }
}

const node = {
  'node/package.json': JSON.stringify({ name: 'node-project', scripts: { lint: 'eslint --plugin jest .', clean: 'rimraf node_modules/.cache/vitest', test: 'node --import tsx --test', 'test:integration': 'NODE_ENV=test c8 --reporter lcov node --import tsx --test --test-reporter spec integration/' } }),
  'node/src/app.ts': 'export const app = 1\n',
  'node/src/app.spec.ts': "import { app } from './app'\nexport const seen = app\n",
  'node/test/app.ts': "import { app } from '../src/app'\nexport const seen = app\n",
  'node/integration/flow.ts': "import { app } from '../src/app'\nexport const seen = app\n",
}
const jest = {
  'jest/package.json': JSON.stringify({ name: 'jest-project', scripts: { test: 'jest', 'test:e2e': 'jest --config ./test/jest-e2e.json' }, devDependencies: { jest: '29' } }),
  'jest/jest.config.js': "module.exports = { rootDir: 'src', testRegex: '.*\\\\.spec\\\\.ts$' }\n",
  'jest/test/jest-e2e.json': JSON.stringify({ rootDir: '.', testRegex: '.e2e-spec.ts$' }),
  'jest/src/app.ts': 'export const app = 1\n',
  'jest/src/app.spec.ts': "import { app } from './app'\nexport const seen = app\n",
  'jest/src/app.test.ts': "import { app } from './app'\nexport const seen = app\n",
  'jest/test/app.e2e-spec.ts': "import { app } from '../src/app'\nexport const seen = app\n",
}
const vitest = {
  'vitest/package.json': JSON.stringify({ name: 'vitest-project', scripts: { test: 'vitest run', 'test:integration': 'vitest run --config vitest.integration.config.ts' }, devDependencies: { vitest: '3' } }),
  'vitest/vitest.config.ts': "import { configDefaults, defineConfig } from 'vitest/config'\nexport default defineConfig({ test: { include: ['src/**/*.test.ts'], exclude: [...configDefaults.exclude, 'src/skipped/**'] } })\n",
  'vitest/vitest.integration.config.ts': "import { defineConfig } from 'vitest/config'\nexport default defineConfig({ test: { include: ['integration/**/*.it.ts'] } })\n",
  'vitest/src/app.ts': 'export const app = 1\n',
  'vitest/src/app.test.ts': "import { app } from './app'\nexport const seen = app\n",
  'vitest/src/skipped/old.test.ts': "import { app } from '../app'\nexport const seen = app\n",
  'vitest/integration/store.it.ts': "import { app } from '../src/app'\nexport const seen = app\n",
  'vitest/__tests__/legacy.ts': "import { app } from '../src/app'\nexport const seen = app\n",
}
const computed = {
  'computed/package.json': JSON.stringify({ name: 'computed-project', scripts: { test: 'jest' }, devDependencies: { jest: '29' } }),
  'computed/jest.config.js': "const found = require('./patterns')\nmodule.exports = { testMatch: found }\n",
  'computed/patterns.js': "module.exports = ['**/*.check.js']\n",
  'computed/app.js': 'exports.app = 1\n',
  'computed/app.test.js': "const { app } = require('./app')\nexports.seen = app\n",
}
const partly = {
  'spread/package.json': JSON.stringify({ name: 'spread-project', scripts: { test: 'jest' }, devDependencies: { jest: '29' } }),
  'spread/jest.config.js': "const { defaults } = require('jest-config')\nmodule.exports = { testMatch: [...defaults.testMatch, '**/*.check.js', ''], testPathIgnorePatterns: [...defaults.testPathIgnorePatterns, '/fixtures/'] }\n",
  'spread/app.js': 'exports.app = 1\n',
  'spread/app.test.js': "exports.seen = require('./app').app\n",
  'spread/app.check.js': "exports.seen = require('./app').app\n",
  'spread/fixtures/old.test.js': "exports.seen = require('../app').app\n",
  'projects/package.json': JSON.stringify({ name: 'projects-project', scripts: { test: 'jest' }, devDependencies: { jest: '29' } }),
  'projects/jest.config.js': "module.exports = { projects: [{ displayName: 'one', rootDir: 'one', testMatch: ['**/*.one.js'] }, { displayName: 'two', rootDir: 'two' }] }\n",
  'projects/shared.js': 'exports.shared = 1\n',
  'projects/one/first.test.js': "exports.seen = require('../shared').shared\n",
  'projects/two/second.test.js': "exports.seen = require('../shared').shared\n",
  'held/package.json': JSON.stringify({ name: 'held-project', scripts: { test: 'vitest run' }, devDependencies: { vitest: '3' } }),
  'held/vitest.config.ts': "import { defineConfig } from 'vitest/config'\nimport { shared } from './shared'\nexport default defineConfig({ test: shared })\n",
  'held/shared.ts': "export const shared = { include: ['**/*.it.ts'] }\n",
  'held/app.ts': 'export const app = 1\n',
  'held/app.test.ts': "import { app } from './app'\nexport const seen = app\n",
}
const pytest = {
  'py/pyproject.toml': '[project]\nname = "py-project"\n[tool.pytest.ini_options]\npython_files = ["check_*.py", "test_*.py"]\n',
  'py/src/shop/__init__.py': '',
  'py/src/shop/db.py': 'def connect():\n    return 1\n',
  'py/tests/conftest.py': 'from shop.db import connect\n',
  'py/tests/integration/check_orders.py': 'def test_orders():\n    assert True\n',
  'py/tests/orders_test.py': 'from shop.db import connect\n',
  'ini/pyproject.toml': '[project]\nname = "ini-project"\n',
  'ini/pytest.ini': '[pytest]\npython_files =\n    it_*.py\n',
  'ini/shop.py': 'VALUE = 1\n',
  'ini/it_shop.py': 'from shop import VALUE\n',
  'ini/test_shop.py': 'from shop import VALUE\n',
  'django/pyproject.toml': '[project]\nname = "django-project"\n',
  'django/app/__init__.py': '',
  'django/app/models.py': 'VALUE = 1\n',
  'django/app/tests.py': 'from .models import VALUE\n',
}
const go = {
  'go/go.mod': 'module example.org/shop\n',
  'go/numbers/n.go': 'package numbers\nconst N = 1\n',
  'go/client/n_test.go': 'package client\nimport "example.org/shop/numbers"\n',
  'go/client/store_test.go': '//go:build integration\n\npackage client\nimport "example.org/shop/numbers"\n',
  'go/client/never_test.go': '//go:build ignore\n\npackage client\n',
  'go/client/odd_plan9_test.go': 'package client\n',
}
const cargo = {
  'rust/Cargo.toml': '[workspace]\nmembers = ["base", "service", "listed"]\n',
  'rust/base/Cargo.toml': '[package]\nname = "base"\nversion = "0.1.0"\n',
  'rust/base/src/lib.rs': 'pub fn value() -> i32 { 1 }\n',
  'rust/service/Cargo.toml': '[package]\nname = "service"\nversion = "0.1.0"\n[dependencies]\nbase = { path = "../base" }\n',
  'rust/service/src/lib.rs': 'pub fn run() {}\n',
  'rust/service/tests/api.rs': 'mod common;\n#[test]\nfn api() { common::setup(); }\n',
  'rust/service/tests/other.rs': '#[test]\nfn other() {}\n',
  'rust/service/tests/common/mod.rs': 'mod deep;\npub fn setup() {}\n',
  'rust/service/tests/common/deep.rs': 'pub fn deep() {}\n',
  'rust/service/tests/large/main.rs': '#[path = "../common/mod.rs"]\nmod shared;\n',
  'rust/listed/Cargo.toml': '[package]\nname = "listed"\nversion = "0.1.0"\n[[test]]\nname = "named"\npath = "checks/named.rs"\n',
  'rust/listed/src/lib.rs': 'pub fn run() {}\n',
  'rust/listed/tests/plain.rs': '#[test]\nfn plain() {}\n',
}

async function scripts(): Promise<void> {
  const root = world('scripts', { ...node, ...jest, ...vitest, ...computed, ...partly })
  const tested = await suggested(root, ['node/src/app.ts'])
  check('node --test finds the tests in test/ and in the folder a second script names, not a .spec file, and the command keeps the declared loader', JSON.stringify(tested.rows) === JSON.stringify(['imports < node/integration/flow.ts', 'imports < node/test/app.ts']) && JSON.stringify(tested.lines) === JSON.stringify(['node: node --import tsx --test ./integration/flow.ts ./test/app.ts']), tested)
  const end = await suggested(root, ['jest/src/app.ts'])
  check('Jest collects by the configured pattern, and a test only a second configuration collects is run with that configuration', JSON.stringify(end.rows) === JSON.stringify(['imports < jest/src/app.spec.ts', 'imports < jest/test/app.e2e-spec.ts']) && end.lines.includes('jest: ./node_modules/.bin/jest --config ./test/jest-e2e.json --runTestsByPath ./test/app.e2e-spec.ts') && end.lines.includes('jest: ./node_modules/.bin/jest --findRelatedTests ./src/app.ts'), end)
  const fold = await affectedByFiles(root, ['jest/src/app.ts'], {}, [])
  check('a fold selects only the test the plain Jest run collects', JSON.stringify(fold.selections) === JSON.stringify([{ dir: 'jest', path: 'src/app.spec.ts', framework: 'jest' }]), fold.selections)
  const included = await suggested(root, ['vitest/src/app.ts'])
  check('Vitest follows include and exclude from its configuration, the defaults it spreads, and a second configuration', JSON.stringify(included.rows) === JSON.stringify(['imports < vitest/integration/store.it.ts', 'imports < vitest/src/app.test.ts']) && included.lines.includes('vitest: ./node_modules/.bin/vitest run --config vitest.integration.config.ts ./integration/store.it.ts') && included.lines.includes('vitest: ./node_modules/.bin/vitest related --run ./src/app.ts'), included)
  const opaque = await suggested(root, ['computed/app.js'])
  check('a configuration that computes its patterns is said, and the default patterns stand in', opaque.limitations.includes('computed/jest.config.js computes what Jest collects; the default test patterns were assumed') && JSON.stringify(opaque.rows) === JSON.stringify(['imports < computed/app.test.js']), opaque)
  const spread = await suggested(root, ['spread/app.js'])
  check('a Jest list that spreads the defaults is read whole: the added pattern collects, the added ignore leaves out, an empty pattern is passed over, and nothing is called computed', JSON.stringify(spread.rows) === JSON.stringify(['imports < spread/app.check.js', 'imports < spread/app.test.js']) && !spread.limitations.some(line => line.includes('computes')), spread)
  const several = await suggested(root, ['projects/shared.js'])
  check('a Jest configuration that lists projects is said, and no one project decides what the others collect', JSON.stringify(several.rows) === JSON.stringify(['imports < projects/one/first.test.js', 'imports < projects/two/second.test.js']) && several.limitations.includes('projects/jest.config.js computes what Jest collects; the default test patterns were assumed'), several)
  const held = await suggested(root, ['held/app.ts'])
  check('a Vitest test block that is not written out in the configuration is said', JSON.stringify(held.rows) === JSON.stringify(['imports < held/app.test.ts']) && held.limitations.includes('held/vitest.config.ts computes what Vitest collects; the default test patterns were assumed'), held)
}

async function python(): Promise<void> {
  const root = world('python', pytest)
  const db = await suggested(root, ['py/src/shop/db.py'])
  check('pytest collects by python_files, and a conftest.py reaches every test below it', JSON.stringify(db.rows) === JSON.stringify(['imports < py/tests/integration/check_orders.py < py/tests/conftest.py']) && JSON.stringify(db.lines) === JSON.stringify(['py: python -m pytest ./tests/integration/check_orders.py']), db)
  const ini = await suggested(root, ['ini/shop.py'])
  check('python_files in pytest.ini decides what is a test', JSON.stringify(ini.rows) === JSON.stringify(['imports < ini/it_shop.py']), ini)
  const shared = await affectedByFiles(root, ['py/tests/conftest.py'], {}, [])
  check('a fold does not take a shared conftest.py as a reason to run every test below it', shared.selections.length === 0, shared.selections)
  const models = await suggested(root, ['django/app/models.py'])
  check('with no pattern configured, tests.py is a test as unittest discovery has it', JSON.stringify(models.rows) === JSON.stringify(['imports < django/app/tests.py']), models)
}

async function native(): Promise<void> {
  const root = world('native', { ...go, ...cargo })
  const numbers = await suggested(root, ['go/numbers/n.go'])
  check('a Go test behind a build tag gets its own go test -tags command, and tests that cannot build here are said once', JSON.stringify(numbers.rows) === JSON.stringify(['package < go/client/n_test.go', 'package < go/client/store_test.go']) && JSON.stringify(numbers.lines.sort()) === JSON.stringify(['go: go test -tags integration ./client', 'go: go test ./client']) && numbers.limitations.includes('2 Go test file(s) are left out by a build constraint and do not run here: go/client/never_test.go, go/client/odd_plan9_test.go'), numbers)
  const constraint = (expression: string, system: string, machine = 'amd64', file = 'a_test.go'): string => JSON.stringify(goTags(file, expression ? `//go:build ${expression}\n\npackage a\n` : 'package a\n', system, machine) ?? null)
  const table = [
    constraint('', 'linux') === '[]',
    constraint('integration && !race', 'linux') === '["integration"]',
    constraint('e2e && integration', 'linux') === '["e2e","integration"]',
    constraint('linux || darwin', 'darwin') === '[]',
    constraint('linux || darwin', 'windows') === 'null',
    constraint('!windows', 'linux') === '[]',
    constraint('unix', 'windows') === 'null',
    constraint('(linux && integration) || smoke', 'darwin') === '["smoke"]',
    constraint('ignore', 'linux') === 'null',
    constraint('', 'linux', 'amd64', 'a_windows_test.go') === 'null',
    constraint('', 'linux', 'amd64', 'a_linux_amd64_test.go') === '[]',
    constraint('', 'linux', 'arm64', 'a_linux_amd64_test.go') === 'null',
    constraint('', 'linux', 'amd64', 'linux_test.go') === '[]',
  ]
  check('a build constraint is answered with the fewest tags that satisfy it on the given system, or as not buildable there', table.every(Boolean), table)
  const deep = await suggested(root, ['rust/service/tests/common/deep.rs'])
  check('a change inside Cargo integration tests selects the test targets whose modules include it, through mod and #[path], and no dependent package', JSON.stringify(deep.lines) === JSON.stringify(['rust: cargo test -p service --test api --test large']) && JSON.stringify(deep.rows) === JSON.stringify(['changed < rust/service/tests/common/deep.rs', 'imports < rust/service/tests/api.rs', 'imports < rust/service/tests/large/main.rs']), deep)
  const lib = await suggested(root, ['rust/base/src/lib.rs'])
  check('a library change selects the dependent packages whole and lists their test targets, not the helper modules', JSON.stringify(lib.lines) === JSON.stringify(['rust: cargo test -p base -p service']) && JSON.stringify(lib.rows) === JSON.stringify(['package < rust/service/tests/api.rs', 'package < rust/service/tests/large/main.rs', 'package < rust/service/tests/other.rs']), lib)
  const listed = await suggested(root, ['rust/listed/tests/plain.rs'])
  check('a package that declares its own test targets is selected whole', JSON.stringify(listed.lines) === JSON.stringify(['rust: cargo test -p listed']), listed)
}

async function built(): Promise<void> {
  const root = world('built', { ...node, ...jest, ...pytest, ...go, ...cargo })
  const impact = (path: string): ToolCall => ({ name: 'LspRead', input: { operation: 'impact', paths: [join(root, path)] } })
  const [, [tested], [end], [db], [numbers], [deep]] = await toolVerdicts([
    { calls: [{ name: 'ToolSearch', input: { query: 'select:LspRead' } }] },
    { calls: [impact('node/src/app.ts')] },
    { calls: [impact('jest/src/app.ts')] },
    { calls: [impact('py/src/shop/db.py')] },
    { calls: [impact('go/numbers/n.go')] },
    { calls: [impact('rust/service/tests/common/deep.rs')] },
  ], { cwd: root, argv: ['--sovereign', '--block-tools', 'Bash'], env: { MERCURY_LSP_PYTHON: '0', MERCURY_LSP_RUFF: '0' } })
  check('the built CLI suggests the node --test integration folder with the declared loader', !!tested && tested.said.includes('node --import tsx --test ./integration/flow.ts ./test/app.ts'), tested?.said)
  check('the built CLI runs the end-to-end test with its own Jest configuration', !!end && end.said.includes('jest --config ./test/jest-e2e.json --runTestsByPath ./test/app.e2e-spec.ts') && end.said.includes('jest --findRelatedTests ./src/app.ts'), end?.said)
  check('the built CLI reaches the pytest integration check that only conftest.py ties to the change', !!db && db.said.includes('python -m pytest ./tests/integration/check_orders.py') && !db.said.includes('orders_test.py'), db?.said)
  const tests = (said = '') => said.split('\n').filter(line => line.startsWith('Tests ')).join('\n')
  check('the built CLI names as tests only the files a declared run collects, and the conftest.py between', tests(tested?.said).includes('node/integration/flow.ts') && !tests(tested?.said).includes('app.spec.ts') && tests(end?.said).includes('jest/test/app.e2e-spec.ts') && !tests(end?.said).includes('app.test.ts') && tests(db?.said).includes('py/tests/integration/check_orders.py (through py/tests/conftest.py)'), `${tested?.said}\n${end?.said}\n${db?.said}`)
  check('the built CLI gives the tagged Go test its own command and says which tests do not build here', !!numbers && numbers.said.includes('go test -tags integration ./client') && numbers.said.includes('go test ./client') && numbers.said.includes('2 Go test file(s) are left out by a build constraint'), numbers?.said)
  check('the built CLI narrows a Cargo test-module change to its test targets', !!deep && deep.said.includes('cargo test -p service --test api --test large') && !deep.said.includes('other.rs'), deep?.said)
}

try {
  await scripts()
  await python()
  await native()
  await built()
} finally {
  removeScratch(scratch)
}
console.log(`affected tests are what the framework collects: ${failures} failed`)
process.exit(failures ? 1 : 0)
