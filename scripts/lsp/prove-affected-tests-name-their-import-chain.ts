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
const { importResolver, importsOf } = await import('../../src/tools/lsp/workspace/imports.ts')

const FIX = 'selectAffected in src/tools/lsp/workspace/affected.ts suggests a test only for a relation it can state (the test changed, a symbol use, an import chain, a package), and importReach in src/tools/lsp/workspace/imports.ts follows imports forward from the test files and checks every hop of a chain against the syntax tree'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'affected-chain-')))
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1200)} — ${FIX}`}`)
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
async function suggested(root: string, changed: string[], scope: Scope = {}) {
  const files = changed.map(file => join(root, file))
  const answer = await selectAffected(await readGraph(root, files, scope), files, [], scope)
  return { ...answer, rows: answer.suggestions.map(test => [test.basis, test.path, ...test.through].join(' < ')).sort() }
}

const shop = {
  'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'], devDependencies: { vitest: '1' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['packages/lib/src/*'] } } }),
  'packages/lib/package.json': JSON.stringify({ name: '@acme/lib', main: './dist/index.js', exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' }, './money': './dist/money.js' } }),
  'packages/lib/src/price.ts': 'export const price = (value: number) => value + 1\n',
  'packages/lib/src/money.ts': "import { price } from './price.js'\nexport const money = (value: number) => price(value)\n",
  'packages/lib/src/index.ts': "export * from './money'\nexport type { Unused } from './kinds'\n",
  'packages/lib/src/kinds.ts': 'export type Unused = 1\n',
  'packages/lib/src/price.test.ts': "import { price } from './price'\nprice(1)\n",
  'packages/lib/src/money.test.ts': "import { money } from './money'\nmoney(1)\n",
  'packages/lib/src/kinds.test.ts': "import type { Unused } from './kinds'\n// import { price } from './price'\nexport const text = \"import { price } from './price'\"\nexport const kept: Unused = 1\n",
  'packages/shop/package.json': JSON.stringify({ name: '@acme/shop', dependencies: { '@acme/lib': 'workspace:*' } }),
  'packages/shop/src/cart.ts': "import { money } from '@acme/lib'\nexport const cart = () => money(1)\n",
  'packages/shop/src/cart.test.ts': "import { cart } from './cart'\ncart()\n",
  'packages/shop/src/alias.test.ts': "import { price } from '@lib/price'\nprice(1)\n",
  'packages/shop/src/subpath.test.ts': "const { money } = require('@acme/lib/money')\nmoney(1)\n",
  'packages/shop/src/lazy.test.ts': "export const load = async () => (await import('./cart')).cart()\n",
  'packages/shop/src/price.test.ts': 'export const sameNameOnly = 1\n',
  'packages/shop/e2e/checkout.test.ts': "import { cart } from '../src/cart'\ncart()\n",
  'packages/opaque/package.json': JSON.stringify({ name: 'opaque', main: './bundle/out.js' }),
  'packages/opaque/lib.ts': 'export const hidden = 1\n',
  'packages/user/package.json': JSON.stringify({ name: 'user', dependencies: { opaque: '*', '@acme/lib': 'workspace:*' } }),
  'packages/user/user.test.ts': "import { hidden } from 'opaque'\nexport const seen = hidden\n",
  'packages/user/other.test.ts': "import { price } from '@acme/lib'\nexport const seen = price\n",
}

const python = {
  'pyproject.toml': '[tool.uv.workspace]\nmembers = ["libs/*"]\n',
  'libs/core/pyproject.toml': '[project]\nname = "core"\n',
  'libs/core/src/pricing/__init__.py': '',
  'libs/core/src/pricing/total.py': 'def price():\n    return 1\n',
  'libs/core/src/pricing/invoice.py': 'from .total import price\n',
  'libs/core/tests/test_invoice.py': 'from pricing import invoice\n',
  'libs/core/tests/test_total.py': 'import pricing.total\n',
  'libs/core/tests/test_text.py': 'TEXT = "import pricing.total"\n',
  'libs/core/tests/test_typing.py': 'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from pricing.total import price\n',
  'libs/core/tests/test_total_name.py': 'VALUE = 1\n',
  'libs/app/pyproject.toml': '[project]\nname = "app"\ndependencies = ["core"]\n',
  'libs/app/tests/test_app.py': 'def test_app():\n    from pricing.invoice import price\n    assert price() == 1\n',
}

const office = {
  'office/package.json': JSON.stringify({ name: 'office', type: 'module', scripts: { test: 'node --test' }, dependencies: { '@acme/lib': 'workspace:*' }, imports: { '#prices': './lib/tickets.mjs', '#parts/*': { import: './dist/parts/*.js', types: './dist/parts/*.d.ts' }, '#shared': '@acme/lib' } }),
  'office/lib/tickets.mjs': 'export const formatAmount = value => String(value)\n',
  'office/src/parts/seat.ts': 'export const seat = 1\n',
  'office/concerts/tsconfig.json': JSON.stringify({ compilerOptions: { allowJs: true } }),
  'office/concerts/statement.mjs': "import { formatAmount } from '#prices'\nexport const statement = () => formatAmount(1)\n",
  'office/test/statement.test.mjs': "import { statement } from '../concerts/statement.mjs'\nstatement()\n",
  'office/test/seat.test.ts': "import { seat } from '#parts/seat'\nexport const seen = seat\n",
  'office/test/money.test.mjs': "import { money } from '#shared'\nmoney(1)\n",
  'office/test/other.test.mjs': "import '#missing'\n",
}

async function chains(): Promise<void> {
  const root = world('shop', shop)
  const price = await suggested(root, ['packages/lib/src/price.ts'])
  const expected = [
    'imports < packages/lib/src/money.test.ts < packages/lib/src/money.ts',
    'imports < packages/lib/src/price.test.ts',
    'imports < packages/shop/e2e/checkout.test.ts < packages/shop/src/cart.ts < packages/lib/src/index.ts < packages/lib/src/money.ts',
    'imports < packages/shop/src/alias.test.ts',
    'imports < packages/shop/src/cart.test.ts < packages/shop/src/cart.ts < packages/lib/src/index.ts < packages/lib/src/money.ts',
    'imports < packages/shop/src/lazy.test.ts < packages/shop/src/cart.ts < packages/lib/src/index.ts < packages/lib/src/money.ts',
    'imports < packages/shop/src/subpath.test.ts < packages/lib/src/money.ts',
    'imports < packages/user/other.test.ts < packages/lib/src/index.ts < packages/lib/src/money.ts',
  ]
  check('a test is suggested through the files between it and the change: a helper, a package entry behind its exports, a subpath, a tsconfig path and a lazy import', JSON.stringify(price.rows) === JSON.stringify(expected), price.rows)
  check('a same-name test, a type-only import, a commented import and an import inside a string suggest nothing', !price.tests.some(path => path.endsWith('shop/src/price.test.ts') || path.endsWith('kinds.test.ts')), price.tests)
  const kinds = await suggested(root, ['packages/lib/src/kinds.ts'])
  check('a file reached only by type-only imports has no suggested test', kinds.rows.length === 0, kinds.rows)
  const opaque = await suggested(root, ['packages/opaque/lib.ts'])
  check('a package whose entry cannot be mapped to a source file selects by package the test that imports it by name, and no other test beside it', JSON.stringify(opaque.rows) === JSON.stringify(['package < packages/user/user.test.ts < opaque']), opaque.rows)
  const desk = world('desk', { ...shop, ...office })
  const tickets = await suggested(desk, ['office/lib/tickets.mjs'])
  const seat = await suggested(desk, ['office/src/parts/seat.ts'])
  const money = await suggested(desk, ['packages/lib/src/money.ts'])
  check('a # import is followed through the imports of the nearest package.json: an exact name, a pattern mapped from dist back to src, and another package', JSON.stringify(tickets.rows) === JSON.stringify(['imports < office/test/statement.test.mjs < office/concerts/statement.mjs']) && JSON.stringify(seat.rows) === JSON.stringify(['imports < office/test/seat.test.ts']) && money.rows.includes('imports < office/test/money.test.mjs < packages/lib/src/index.ts'), { tickets: tickets.rows, seat: seat.rows, money: money.rows })
  const libs = world('python', python)
  const total = await suggested(libs, ['libs/core/src/pricing/total.py'])
  const reached = [
    'imports < libs/app/tests/test_app.py < libs/core/src/pricing/invoice.py',
    'imports < libs/core/tests/test_invoice.py < libs/core/src/pricing/invoice.py',
    'imports < libs/core/tests/test_total.py',
  ]
  check('Python tests are reached through a relative import, a submodule import, a function-level import and another package', JSON.stringify(total.rows) === JSON.stringify(reached), total)
  check('a Python same-name test, an import in a string and a TYPE_CHECKING import suggest nothing, and each package gets its own pytest command', total.commands.length === 2 && total.commands.every(command => command.argv.slice(0, 3).join(' ') === 'python -m pytest') && !total.commands.some(command => command.argv.some(word => /test_(?:text|typing|total_name)/.test(word))), total.commands)
}

async function reads(): Promise<void> {
  const root = world('reads', {
    'package.json': JSON.stringify({ name: 'reads', scripts: { test: 'node --test' } }),
    'src/value.ts': 'export const value = 1\n',
    'src/through.ts': "export { value } from './value'\n",
    'src/orphan.ts': "import { value } from './value'\nexport const orphan = value\n",
    'src/direct.test.ts': "import { value } from './value'\nexport const seen = value\n",
    'src/indirect.test.ts': "import { value } from './through'\nexport const seen = value\n",
    'src/denied.test.ts': "import { value } from './value'\nexport const seen = value\n",
    'src/second.test.ts': "import { seen } from './direct.test'\nexport const again = seen\n",
  })
  const asked: string[] = []
  const scope = { allow: (file: string): boolean => { asked.push(file); return !file.endsWith('denied.test.ts') } }
  const fold = await affectedByFiles(root, ['src/value.ts'], scope, [])
  check('a fold selects the tests that import the shared file, without its extension or through another file with the count of files between, and not the test it may not read', JSON.stringify(fold.selections) === JSON.stringify(['src/direct.test.ts', 'src/indirect.test.ts', 'src/second.test.ts'].map((path, at) => ({ dir: '', path, framework: 'node-test', ...(at ? { between: 1 } : {}) }))), fold)
  check('a fold reads only what the tests import: the file no test reaches is never opened', asked.some(file => file.endsWith('through.ts')) && !asked.some(file => file.endsWith('orphan.ts')), asked)
  asked.length = 0
  const impact = await suggested(root, ['src/value.ts'], scope)
  check('impact reads only what the tests import: the file no test reaches is never opened', asked.some(file => file.endsWith('through.ts')) && !asked.some(file => file.endsWith('orphan.ts')), asked)
  check('an unreadable test is left out and said so, and the indirect test is suggested', JSON.stringify(impact.rows) === JSON.stringify(['imports < src/direct.test.ts', 'imports < src/indirect.test.ts < src/through.ts', 'imports < src/second.test.ts < src/direct.test.ts']) && impact.limitations.includes('an unreadable test in reads was omitted'), impact)
  const apart = world('apart', {
    'package.json': JSON.stringify({ name: 'apart', private: true, workspaces: ['packages/*'] }),
    'packages/lib/package.json': JSON.stringify({ name: 'lib' }),
    'packages/lib/value.js': 'exports.value = 1\n',
    'packages/user/package.json': JSON.stringify({ name: 'user', dependencies: { lib: 'workspace:*' } }),
    'packages/user/user.test.js': "exports.seen = require('../lib/value').value\n",
    'packages/stranger/package.json': JSON.stringify({ name: 'stranger' }),
    'packages/stranger/stranger.test.js': "exports.seen = require('../lib/value').value\n",
  })
  asked.length = 0
  const bounded = await suggested(apart, ['packages/lib/value.js'], scope)
  check('tests are read in the packages that depend on the change and in no other package', JSON.stringify(bounded.rows) === JSON.stringify(['imports < packages/user/user.test.js']) && !asked.some(file => file.endsWith('stranger.test.js')), { rows: bounded.rows, asked })
  const bare = world('bare', { 'package.json': JSON.stringify({ name: 'bare' }), 'a.ts': 'export const a = 1\n', 'b.ts': "import { a } from './a'\nexport const b = a\n" })
  asked.length = 0
  await suggested(bare, ['a.ts'], scope)
  check('with no test file in the workspace no source is opened at all', !asked.some(file => file.endsWith('.ts')), asked)
}

async function random(): Promise<void> {
  let seed = 20261214
  const next = (bound: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor(seed / 65536) % bound
  }
  const forms: Array<[boolean, (name: string) => string]> = [
    [true, name => `import { value as ${name} } from './${name}'\n`],
    [true, name => `export * from './${name}.js'\n`],
    [true, name => `export const lazy_${name} = () => import('./${name}')\n`],
    [true, name => `const required_${name} = require('./${name}')\n`],
    [false, name => `import type { Kind as ${name}Kind } from './${name}'\n`],
    [false, name => `// import './${name}'\n`],
    [false, name => `export const text_${name} = "import './${name}'"\n`],
  ]
  let wrong = ''
  let pairs = 0
  for (let round = 0; round < 40 && !wrong; round++) {
    const modules = 4 + next(7)
    const tests = 2 + next(4)
    const names = [...Array.from({ length: modules }, (_, index) => `m${index}`), ...Array.from({ length: tests }, (_, index) => `t${index}.test`)]
    const real = new Map<string, Set<string>>()
    const files: Record<string, string> = { 'package.json': JSON.stringify({ name: `round${round}`, scripts: { test: 'node --test' } }) }
    for (const name of names) {
      const targets = new Set<string>()
      let text = name.startsWith('m') ? 'export const value = 1\nexport type Kind = 1\n' : ''
      for (let edge = next(4); edge > 0; edge--) {
        const target = `m${next(modules)}`
        if (target === name) continue
        const [counts, write] = forms[next(forms.length)]!
        text += write(target)
        if (counts) targets.add(target)
      }
      real.set(name, targets)
      files[`${name}.ts`] = text
    }
    const root = world(`random-${round}`, files)
    for (const changed of [`m${next(modules)}`, `m${next(modules)}`]) {
      const answer = await suggested(root, [`${changed}.ts`])
      for (const name of names.filter(name => name.startsWith('t'))) {
        pairs++
        const seen = new Set([name])
        for (const at of seen) for (const target of real.get(at) ?? []) seen.add(target)
        const row = answer.suggestions.find(test => test.path === `${name}.ts`)
        const chain = row ? [name, ...row.through.map(path => path.slice(0, -3)), changed] : []
        const walks = chain.every((at, index) => index === chain.length - 1 || real.get(at)?.has(chain[index + 1]!))
        if (seen.has(changed) !== !!row || !walks) wrong = JSON.stringify({ round, changed, name, row, edges: [...real].map(([from, to]) => [from, ...to]) })
      }
    }
  }
  check(`over ${pairs} test and change pairs in random import graphs, a test is suggested exactly when a real import path exists, and every chain shown is one`, !wrong && pairs > 200, wrong)
  const partial = await importsOf('held.ts', "import { a } from './a'\nlet held: Promise<import('./b').Kind[]>\nexport const c = require('./c')\n")
  check('a file the grammar cannot fully read still gives its sound imports and nothing from the unreadable part', JSON.stringify(partial) === JSON.stringify(['./a', './c']), partial)
}

async function owned(): Promise<void> {
  const root = world('owned', {
    'package.json': JSON.stringify({ name: 'top', private: true, workspaces: ['packages/*'] }),
    'pyproject.toml': '[project]\nname = "top-py"\n',
    'top.ts': 'export const top = 1\n',
    'top.py': 'TOP = 1\n',
    'packages/one/package.json': JSON.stringify({ name: 'one' }),
    'packages/one/src/a.ts': 'export const a = 1\n',
    'packages/one/src/b.ts': 'export const b = 1\n',
    'packages/one/src/a.py': 'A = 1\n',
    'packages/one/inner/package.json': JSON.stringify({ name: 'inner' }),
    'packages/one/inner/a.ts': 'export const a = 1\n',
    'packages/two/pyproject.toml': '[project]\nname = "two"\n',
    'packages/two/a.py': 'A = 1\n',
    'packages/two/a.ts': 'export const a = 1\n',
  })
  const graph = await readGraph(root, [join(root, 'top.ts'), join(root, 'top.py')], {})
  const closest = (file: string): string => {
    const kind = /\.(?:py|toml)$/.test(file) ? 'python' : 'node'
    for (let dir = dirname(file); ; dir = dirname(dir)) {
      const unit = graph.units.find(unit => unit.kind === kind && unit.dir === dir)
      if (unit || dir === dirname(dir)) return unit?.name ?? ''
    }
  }
  const asked = [...graph.files, ...[...graph.files].reverse(), ...graph.files]
  const wrong = asked.filter(file => graph.owners(file).map(unit => unit.name).join(',') !== closest(file))
  check('every file is owned by the closest package of its own kind, whatever was asked before it', !wrong.length && new Set(asked.map(closest)).size === 5, { wrong, files: graph.files.length })
}

const colocated = {
  'mixed/package.json': JSON.stringify({ name: 'mixed', scripts: { test: 'node --test' } }),
  'mixed/pyproject.toml': '[project]\nname = "mixed"\n',
  'mixed/tsconfig.json': JSON.stringify({ extends: './tsconfig.base', compilerOptions: { baseUrl: '.' } }),
  'mixed/tsconfig.base.json': JSON.stringify({ extends: './tsconfig', compilerOptions: { paths: { '@price': ['./amount.ts'] } } }),
  'mixed/amount.ts': 'export const amount = 1\n',
  'mixed/amount.py': 'amount = 1\n',
  'mixed/amount.test.js': "import { amount } from 'amount'\nexport const seen = amount\n",
  'mixed/alias.test.js': "import { amount } from '@price'\nexport const seen = amount\n",
  'mixed/test_amount.py': 'import amount\n',
}

async function independent(): Promise<void> {
  const root = world('mixed', colocated)
  const ts = join(root, 'mixed/amount.ts')
  const py = join(root, 'mixed/amount.py')
  const graph = await readGraph(root, [ts, py], {})
  for (const first of [ts, py]) {
    const lookup = importResolver(graph, {})
    const pair = [first, first === ts ? py : ts]
    const answers = await Promise.all(pair.map(file => lookup(file, 'amount')))
    check('two languages in one folder resolve the same module name independently, ' + (first === ts ? 'script' : 'Python') + ' first', answers.every(({ files }, i) => files.length === 1 && files[0] === pair[i]), answers)
  }
  const targets = await suggested(root, ['mixed/amount.ts', 'mixed/amount.py'])
  check('mutually extending configs still resolve their own and inherited aliases together with Python tests', JSON.stringify(targets.rows) === JSON.stringify(['imports < mixed/alias.test.js', 'imports < mixed/amount.test.js', 'imports < mixed/test_amount.py']), targets.rows)
}

async function built(): Promise<void> {
  const root = world('built', { ...shop, ...python, ...office, ...colocated })
  const impact = (...paths: string[]): ToolCall => ({ name: 'LspRead', input: { operation: 'impact', paths: paths.map(path => join(root, path)) } })
  const [, [price], [opaque], [total], [tickets], [mixed]] = await toolVerdicts([
    { calls: [{ name: 'ToolSearch', input: { query: 'select:LspRead' } }] },
    { calls: [impact('packages/lib/src/price.ts')] },
    { calls: [impact('packages/opaque/lib.ts')] },
    { calls: [impact('libs/core/src/pricing/total.py')] },
    { calls: [impact('office/lib/tickets.mjs')] },
    { calls: [impact('mixed/amount.ts', 'mixed/amount.py')] },
  ], { cwd: root, argv: ['--sovereign', '--block-tools', 'Bash'], env: { MERCURY_LSP_PYTHON: '0', MERCURY_LSP_RUFF: '0' } })
  check('the built CLI reports both languages and the inherited alias despite a configuration cycle', !!mixed && ['mixed/amount.test.js', 'mixed/alias.test.js', 'mixed/test_amount.py'].every(file => mixed.said.includes(file)), mixed?.said)
  const said = price?.said ?? ''
  check('the built CLI lists the indirect and cross-package tests for a changed file and leaves the same-name test out', ['packages/lib/src/money.test.ts', 'packages/shop/e2e/checkout.test.ts', 'packages/shop/src/cart.test.ts', 'packages/shop/src/alias.test.ts', 'packages/shop/src/subpath.test.ts'].every(path => said.includes(path)) && !said.includes('packages/shop/src/price.test.ts') && !said.includes('kinds.test.ts') && said.includes('vitest related --run ./packages/lib/src/price.ts'), said)
  check('the built CLI says how each test was reached, names the files between, and calls its commands suggestions', said.includes('Tests that import the change: ') && said.includes('packages/shop/e2e/checkout.test.ts (through packages/shop/src/cart.ts, packages/lib/src/index.ts, packages/lib/src/money.ts)') && said.includes('Suggested commands (not run;') && !said.includes('Candidate tests'), said)
  check('the built CLI lists the test that imports a package it could not read into, and not the test beside it', !!opaque && opaque.said.includes('packages/user/user.test.ts') && !opaque.said.includes('packages/user/other.test.ts'), opaque?.said)
  check('the built CLI suggests the test behind a # import with the declared node --test run', !!tickets && tickets.said.includes('office/test/statement.test.mjs') && tickets.said.includes('node --test ./test/statement.test.mjs') && !tickets.said.includes('other.test.mjs'), tickets?.said)
  check('the built CLI suggests the Python tests behind a relative and a cross-package import, each from its own package', !!total && total.said.includes('libs/app/tests/test_app.py') && total.said.includes('python -m pytest ./tests/test_invoice.py ./tests/test_total.py') && total.said.includes('python -m pytest ./tests/test_app.py') && !total.said.includes('test_text.py') && !total.said.includes('test_typing.py') && !total.said.includes('test_total_name.py'), total?.said)
}

try {
  await chains()
  await reads()
  await random()
  await owned()
  await independent()
  await built()
} finally {
  removeScratch(scratch)
}
console.log(`affected tests name their import chain: ${failures} failed`)
process.exit(failures ? 1 : 0)
