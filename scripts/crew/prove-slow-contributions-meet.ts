#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { scratchHome } from '../lib/runnerHost.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const WHERE = 'combinedPlan in src/crew/fold/combined.ts hands the files where contributions meet, read by src/tools/lsp/workspace/foldDiscovery.ts, to the existing test selection; checkTogether in src/tools/transaction/call.ts and the fold queue run and word the plan'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1400)} — ${WHERE}`}`)
}

const call = (id: string, name: string, input: Record<string, unknown>): ScriptedTurn => ({ kind: 'tool_use', id, name, input })
const say = (text: string): ScriptedTurn => ({ kind: 'text', text })
const finish = (id: string): ScriptedTurn => call(id, 'Transaction', { op: 'finish', verdict: 'completed' })
const WHOLE = '(amount, cents) => (cents ? amount / 100 : amount) * 1.1'
const SHORT = 'amount => amount / 100 * 1.1'
const MENDED = '(amount, cents) => (cents === false ? amount : amount / 100) * 1.1'
const LANE = '\\((?:agent|fold):[\\w-]+'
const FILLER = 36

type Shop = { cwd: string; world: ReturnType<typeof scratchHome>; env: Record<string, string>; ran(): string[]; read(): string[] }

function shop(kind: 'one' | 'far' | 'bare' | 'packages' | 'apart'): Shop {
  const world = scratchHome('meet-')
  const cwd = realpathSync(world.cwd)
  const ran = join(world.home, 'ran')
  const seen = join(world.home, 'read')
  const spy = join(world.home, 'spy.mjs')
  writeFileSync(spy, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const real = fs.promises.readFile
fs.promises.readFile = (path, ...rest) => {
  if (typeof path === 'string' && path.includes('filler') && !process.argv.includes('--lsp-ts-sidecar')) fs.appendFileSync(${JSON.stringify(seen)}, path + '\\n')
  return real(path, ...rest)
}
syncBuiltinESMExports()
`)
  const env = { GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid', NODE_OPTIONS: `--import=${pathToFileURL(spy).href}` }
  const put = (name: string, text: string): void => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), text)
  }
  const test = (name: string, load: string, label: string, holds: string): void => put(name, [
    load,
    `require('node:test').test('${label}', () => {`,
    `  require('node:fs').appendFileSync(${JSON.stringify(ran)}, ${label === 'total' ? "'total:' + total()" : `'${label}'`} + '\\n')`,
    `  require('node:assert').strictEqual(${holds})`,
    '})',
    '',
  ].join('\n'))
  const price = 'exports.cents = true\nexports.price = 500\n'
  const pkg = (name: string, more: Record<string, unknown> = {}): string => JSON.stringify({ name, scripts: { test: 'node --test' }, ...more })
  put('.gitignore', '.mercury/\n')
  if (kind === 'one' || kind === 'far' || kind === 'bare') {
    put('package.json', pkg('shop', { private: true }))
    put('price.cjs', price)
    put('tax.cjs', `exports.tax = ${WHOLE}\n`)
    put('total.cjs', "const { price, cents } = require('./price.cjs')\nconst { tax } = require('./tax.cjs')\nexports.total = () => tax(price, cents)\n")
    test('price.test.cjs', "const sold = require('./price.cjs')", 'price', 'sold.cents ? sold.price : sold.price * 100, 500')
    test('tax.test.cjs', "const { tax } = require('./tax.cjs')", 'tax', 'Math.round(tax(500, true) * 100), 550')
    if (kind === 'one') test('total.test.cjs', "const { total } = require('./total.cjs')", 'total', 'Math.round(total() * 100), 550')
    if (kind === 'far') {
      put('checkout.cjs', "const { total } = require('./total.cjs')\nexports.pay = () => total()\n")
      test('checkout.test.cjs', "const { pay: total } = require('./checkout.cjs')", 'total', 'Math.round(total() * 100), 550')
      for (let at = 1; at <= 8; at++) {
        put(`hop${at}.cjs`, "module.exports = require('./checkout.cjs')\n")
        test(`far${at}.test.cjs`, `const { pay } = require('./hop${at}.cjs')`, `far${at}`, "typeof pay, 'function'")
      }
      put('logo.cjs', "exports.logo = 'round'\n")
      test('logo.test.cjs', "const { logo } = require('./logo.cjs')", 'logo', "typeof logo, 'string'")
    }
    for (let at = 0; at < FILLER; at++) put(`filler/part${at}.cjs`, at % 3 ? `exports.part = ${at}\n` : `exports.part = require('../${at % 2 ? 'price' : 'tax'}.cjs')\n`)
  } else {
    put('package.json', JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }))
    put('packages/api/package.json', pkg('@shop/api', { main: 'index.cjs' }))
    put('packages/api/index.cjs', "module.exports = require('./price.cjs')\n")
    put('packages/api/price.cjs', price)
    test('packages/api/price.test.cjs', "const sold = require('./price.cjs')", 'price', 'sold.cents ? sold.price : sold.price * 100, 500')
    for (let at = 0; at < FILLER; at++) put(`packages/${at % 2 ? 'api' : 'web'}/filler/part${at}.cjs`, at % 3 ? `exports.part = ${at}\n` : `exports.part = require('../${at % 2 ? 'price' : 'logo'}.cjs')\n`)
    put('packages/web/package.json', pkg('web'))
    put('packages/web/logo.cjs', "exports.logo = 'round'\n")
    test('packages/web/logo.test.cjs', "const { logo } = require('./logo.cjs')", 'logo', "typeof logo, 'string'")
    if (kind === 'packages') {
      put('packages/cart/package.json', pkg('cart', { dependencies: { '@shop/api': 'workspace:*' } }))
      put('packages/cart/tax.cjs', `exports.tax = ${WHOLE}\n`)
      put('packages/cart/total.cjs', "const { price, cents } = require('@shop/api')\nconst { tax } = require('./tax.cjs')\nexports.total = () => tax(price, cents)\n")
      test('packages/cart/tax.test.cjs', "const { tax } = require('./tax.cjs')", 'tax', 'Math.round(tax(500, true) * 100), 550')
      test('packages/cart/total.test.cjs', "const { total } = require('./total.cjs')", 'total', 'Math.round(total() * 100), 550')
      mkdirSync(join(cwd, 'node_modules/@shop'), { recursive: true })
      const shop = join(cwd, 'node_modules/@shop/api')
      if (process.platform === 'win32') symlinkSync(join(cwd, 'packages/api'), shop, 'junction')
      else symlinkSync('../../packages/api', shop, 'dir')
    } else put('packages/web/draw.go', 'package web\n\nconst Shape = "round"\n')
  }
  const git = (...args: string[]): void => void execFileSync('git', args, { cwd, env: { ...process.env, ...env, NODE_OPTIONS: '' } })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  const lines = (file: string) => (): string[] => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
  return { cwd, world, env, ran: lines(ran), read: lines(seen) }
}

function collected(requests: Array<{ body: unknown }>): Map<string, string> {
  const results = new Map<string, string>()
  for (const request of requests) {
    const body = request.body as { messages?: Array<{ content?: unknown }> }
    for (const message of body.messages ?? []) if (Array.isArray(message.content)) for (const part of message.content) {
      if (part.type === 'tool_result') results.set(part.tool_use_id, typeof part.content === 'string' ? part.content : JSON.stringify(part.content))
    }
  }
  return results
}

function worker(side: 'left' | 'right', file: string, from: string, to: string, test: string | null, isolated: boolean): ScriptedTurn[] {
  return [
    call(`launch-${side}`, 'Crewmate', { name: side, description: `Change ${side}`, prompt: `Edit ${side} and check it.`, run_in_background: false, ...(isolated ? { isolation: 'worktree', merge_back: true } : {}) }),
    call(`read-${side}`, 'Read', { file_path: file }),
    call(`edit-${side}`, 'Edit', { file_path: file, old_string: from, new_string: to }),
    ...(test === null ? [] : [call(`test-${side}`, 'Bash', { command: `node --test ${test}` })]),
    say(`${side} done`),
  ]
}

const meets = (said: string, file: string, ...parts: string[]): boolean => {
  const line = said.split('\n').find(row => row.includes(`Contributions meet in ${file}, which imports`)) ?? (said.includes(`Contributions meet in ${file}, which imports`) ? said : '')
  return parts.every(part => new RegExp(part.replaceAll('.', '\\.').replaceAll('LANE', LANE)).test(line))
}

const passed = (said: string): boolean => /pass 1|passed 1|1 pass/i.test(said)

async function third(): Promise<void> {
  const made = shop('one')
  try {
    await withFixtureRunner([
      call('load', 'ToolSearch', { query: 'select:Crewmate,Transaction' }),
      ...worker('left', 'price.cjs', 'exports.cents = true\nexports.price = 500', 'exports.cents = false\nexports.price = 5', 'price.test.cjs', false),
      ...worker('right', 'tax.cjs', WHOLE, SHORT, 'tax.test.cjs', false),
      finish('refuse'),
      call('read-repair', 'Read', { file_path: 'tax.cjs' }),
      call('edit-repair', 'Edit', { file_path: 'tax.cjs', old_string: SHORT, new_string: MENDED }),
      finish('finish'), say('finished'), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Combine the left and right changes and finish.')
      await runner.waitFor('combined result', row => row.type === 'outcome', 120_000)
      const results = collected(api.messageRequests())
      const get = (id: string): string => results.get(id) ?? ''
      const all = (): string => [...results].map(([id, said]) => `${id}: ${said.slice(0, 260)}`).join(' | ')
      const totals = made.ran().filter(row => row.startsWith('total:'))
      check('each contributor changed its own file and its own test passed', passed(get('test-left')) && passed(get('test-right')) && !!get('edit-left') && !!get('edit-right'), all())
      check('finish names the file that imports both changes and who changed what', meets(get('refuse'), 'total.cjs', 'price.cjs LANE\\) and tax.cjs LANE\\)'), get('refuse') || all())
      check('the test that imports that file is run after the two recorded checks, fails, and completed is refused', get('refuse').includes('refused') && /Combined agent:\w+ \+ agent:\w+ failed: [^\n]*Test \{"op":"run","framework":"node-test","path":"total.test.cjs"\}/.test(get('refuse')) && totals[0] === 'total:0.05500000000000001' && made.ran().slice(0, 5).join() === `price,tax,price,tax,${totals[0]}` && !get('refuse').includes('as completed'), `${get('refuse')} ${made.ran()}`)
      check('the files to take are the meeting file and the two changed files', get('refuse').includes('Files to take: total.cjs, price.cjs, tax.cjs.'), get('refuse'))
      check('after the repair the same plan runs again and completed lands', get('finish').includes('as completed.') && get('finish').includes('"path":"total.test.cjs"') && meets(get('finish'), 'total.cjs', 'price.cjs LANE', 'tax.cjs LANE') && totals.at(-1) === 'total:5.5' && totals.length === 2, `${get('finish')} ${totals}`)
      check('the green combined step keeps the meeting in the record', /\[ok\] Combined agent:\w+ \+ agent:\w+ — green Contributions meet in total\.cjs/.test(get('finish')), get('finish'))
      const each = new Map<string, number>()
      for (const file of made.read()) each.set(file, (each.get(file) ?? 0) + 1)
      const counts = [...each.values()].sort()
      check(`to find that third file each of the ${FILLER} other files of the package is read once a plan, and the ${FILLER / 3} that name a changed file once more for their imports`, each.size === FILLER && counts.filter(count => count === 2).length === FILLER - FILLER / 3 && counts.filter(count => count === 4).length === FILLER / 3, JSON.stringify(counts))
    }, { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
  } finally {
    removeScratch(made.world.home)
    removeScratch(made.world.cwd)
  }
}

async function far(): Promise<void> {
  const made = shop('far')
  try {
    await withFixtureRunner([
      call('load', 'ToolSearch', { query: 'select:Crewmate,Transaction' }),
      ...worker('left', 'price.cjs', 'exports.cents = true\nexports.price = 500', 'exports.cents = false\nexports.price = 5', 'price.test.cjs', false),
      ...worker('right', 'tax.cjs', WHOLE, SHORT, 'tax.test.cjs', false),
      finish('refuse'),
      call('read-repair', 'Read', { file_path: 'tax.cjs' }),
      call('edit-repair', 'Edit', { file_path: 'tax.cjs', old_string: SHORT, new_string: MENDED }),
      finish('finish'), say('finished'), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Combine the left and right changes and finish.')
      await runner.waitFor('combined result', row => row.type === 'outcome', 120_000)
      const results = collected(api.messageRequests())
      const get = (id: string): string => results.get(id) ?? ''
      const totals = made.ran().filter(row => row.startsWith('total:'))
      check('a test two files away from the meeting file is run after the two recorded checks, fails, and completed is refused', get('refuse').includes('refused') && /Combined agent:\w+ \+ agent:\w+ failed: [^\n]*Test \{"op":"run","framework":"node-test","path":"checkout.test.cjs"\}/.test(get('refuse')) && meets(get('refuse'), 'total.cjs', 'price.cjs LANE\\) and tax.cjs LANE\\)') && totals[0] === 'total:0.05500000000000001' && made.ran().slice(0, 5).join() === `price,tax,price,tax,${totals[0]}` && !get('refuse').includes('as completed'), `${get('refuse') || [...results].map(([id, said]) => `${id}: ${said.slice(0, 260)}`).join(' | ')} ${made.ran()}`)
      check('the unrelated test is neither selected nor run, before the repair or after it', !made.ran().includes('logo') && !get('refuse').includes('logo.test.cjs') && !get('finish').includes('logo.test.cjs'), `${made.ran()} ${get('finish')}`)
      check('of nine tests that reach the meeting file only through other files the eight nearest run once and the ninth is counted', [1, 2, 3, 4, 5, 6, 7].every(at => made.ran().filter(row => row === `far${at}`).length === 1) && !made.ran().includes('far8') && get('finish').includes('1 more test reaches these files through other files; the 8 nearest were added.') && get('refuse').includes('1 more test reaches these files through other files; the 8 nearest were added.'), `${made.ran()} ${get('finish')}`)
      check('after the repair the same far test passes and completed lands', get('finish').includes('as completed.') && totals.at(-1) === 'total:5.5' && totals.length === 2, `${get('finish')} ${totals}`)
    }, { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
  } finally {
    removeScratch(made.world.home)
    removeScratch(made.world.cwd)
  }
}

async function bare(): Promise<void> {
  const made = shop('bare')
  try {
    await withFixtureRunner([
      call('load', 'ToolSearch', { query: 'select:Crewmate,Transaction' }),
      ...worker('left', 'price.cjs', 'exports.cents = true\nexports.price = 500', 'exports.cents = false\nexports.price = 5', null, false),
      ...worker('right', 'tax.cjs', WHOLE, SHORT, null, false),
      finish('early'),
      call('suite', 'Bash', { command: 'node --test' }),
      finish('finish'), say('finished'), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Combine the left and right changes and finish.')
      await runner.waitFor('combined result', row => row.type === 'outcome', 120_000)
      const results = collected(api.messageRequests())
      const get = (id: string): string => results.get(id) ?? ''
      const told = (said: string): boolean => /Combined agent:\w+ \+ agent:\w+: no check was recorded to run on them together\./.test(said) && meets(said, 'total.cjs', 'price.cjs LANE', 'tax.cjs LANE') && said.includes('No test was found that imports total.cjs, directly or through other files.')
      check('with no recorded check and no test of the meeting file, finish says both and adds no check of its own', told(get('early')) && !get('early').includes('Test {') && get('early').includes('no check has run since the last change') && !get('early').includes('check the contributors together'), get('early') || [...results].map(([id, said]) => `${id}: ${said.slice(0, 200)}`).join(' | '))
      check('the lead\'s ordinary green run lets completed land, with the same words and no combined step', told(get('finish')) && get('finish').includes('as completed.') && !get('finish').includes('[ok] Combined') && made.ran().sort().join() === 'price,tax', `${get('finish')} ${made.ran()}`)
    }, { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
  } finally {
    removeScratch(made.world.home)
    removeScratch(made.world.cwd)
  }
}

async function apart(): Promise<void> {
  const made = shop('apart')
  try {
    await withFixtureRunner([
      call('load', 'ToolSearch', { query: 'select:Crewmate,Transaction' }),
      ...worker('left', 'packages/api/price.cjs', 'exports.price = 500', 'exports.price = 600 - 100', 'packages/api/price.test.cjs', false),
      ...worker('right', 'packages/web/logo.cjs', "'round'", "'square'", 'packages/web/logo.test.cjs', false),
      finish('finish'), say('finished'), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Combine the left and right changes and finish.')
      await runner.waitFor('combined result', row => row.type === 'outcome', 120_000)
      const results = collected(api.messageRequests())
      const said = results.get('finish') ?? ''
      check('two contributors in packages nothing depends on together finish on their two recorded checks alone', said.includes('as completed.') && said.includes('price.test.cjs') && said.includes('logo.test.cjs') && !said.includes('Contributions meet') && !said.includes('Test {') && !said.includes('not read'), said || [...results].map(([id, text]) => `${id}: ${text.slice(0, 200)}`).join(' | '))
      check(`none of the ${FILLER} other source files was read for imports`, made.read().length === 0 && made.ran().join() === 'price,logo,price,logo', `${made.read().slice(0, 4)} ${made.ran()}`)
    }, { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
  } finally {
    removeScratch(made.world.home)
    removeScratch(made.world.cwd)
  }
}

async function foreign(): Promise<void> {
  const made = shop('apart')
  try {
    await withFixtureRunner([
      call('load', 'ToolSearch', { query: 'select:Crewmate,Transaction' }),
      ...worker('left', 'packages/api/price.cjs', 'exports.price = 500', 'exports.price = 600 - 100', 'packages/api/price.test.cjs', false),
      ...worker('right', 'packages/web/draw.go', '"round"', '"square"', null, false),
      finish('finish'), say('finished'), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Combine the left and right changes and finish.')
      await runner.waitFor('combined result', row => row.type === 'outcome', 120_000)
      const results = collected(api.messageRequests())
      const said = results.get('finish') ?? ''
      check('beside a changed Go file, finish says its imports were not looked for, runs the one recorded check, reads no other file and completed lands', said.includes('as completed.') && said.includes('Imports were not read in full: only JavaScript, TypeScript and Python imports are followed; what imports packages/web/draw.go was not looked for') && said.includes('price.test.cjs') && !said.includes('Contributions meet') && made.read().length === 0 && made.ran().join() === 'price,price', `${said || [...results].map(([id, text]) => `${id}: ${text.slice(0, 200)}`).join(' | ')} ${made.ran()}`)
    }, { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
  } finally {
    removeScratch(made.world.home)
    removeScratch(made.world.cwd)
  }
}

async function folded(first: 'left' | 'right'): Promise<void> {
  const made = shop('packages')
  const second = first === 'left' ? 'right' : 'left'
  const lanes = {
    left: worker('left', 'packages/api/price.cjs', 'exports.cents = true\nexports.price = 500', 'exports.cents = false\nexports.price = 5', 'packages/api/price.test.cjs', true),
    right: worker('right', 'packages/cart/tax.cjs', WHOLE, SHORT, 'packages/cart/tax.test.cjs', true),
  }
  try {
    let lane: string | undefined
    await withFixtureRunner([
      call('load', 'ToolSearch', { query: 'select:Crewmate,Transaction' }),
      ...lanes[first], ...lanes[second],
      finish('refuse'), say('held'), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Fold the left and right changes and finish.')
      await runner.waitFor('both folds answered', row => row.type === 'outcome', 180_000)
      const results = collected(api.messageRequests())
      const get = (id: string): string => results.get(id) ?? ''
      const all = (): string => [...results].map(([id, said]) => `${id}: ${said.slice(0, 300)}`).join(' | ')
      lane = /Repair and fold (\S+) again/.exec(get('refuse'))?.[1]
      check(`${first} first: each lane's own test passed in its own worktree and the first lane landed`, passed(get('test-left')) && passed(get('test-right')) && get(`launch-${first}`).includes('Fold landed'), all())
      check(`${first} first: the second lane is set aside by the test of the file in the consumer package that imports both`, get(`launch-${second}`).includes('Fold set aside (verify_failed') && get(`launch-${second}`).includes('total.test.cjs') && made.ran().filter(row => row.startsWith('total:')).join() === 'total:0.05500000000000001', `${get(`launch-${second}`)} ${made.ran()}`)
      check(`${first} first: finish is held by that fold and names the three files`, !!lane && get('refuse').includes('refused') && ['packages/cart/total.cjs', 'packages/api/price.cjs', 'packages/cart/tax.cjs'].every(file => (/Files to take: ([^\n]*)\. Repair/.exec(get('refuse'))?.[1] ?? '').split(', ').includes(file)), get('refuse') || all())
    }, { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
    if (!lane) return
    const [, [entered], [, mended], [again], [closed]] = await toolVerdicts([
      { calls: [{ name: 'ToolSearch', input: { query: 'select:EnterWorktree,ExitWorktree,Transaction' } }] },
      { calls: [{ name: 'EnterWorktree', input: { name: lane } }] },
      { calls: [{ name: 'Read', input: { file_path: 'packages/cart/tax.cjs' } }, { name: 'Edit', input: { file_path: 'packages/cart/tax.cjs', old_string: SHORT, new_string: MENDED } }] },
      { calls: [{ name: 'ExitWorktree', input: { action: 'merge' } }] },
      { calls: [{ name: 'Transaction', input: { op: 'finish', verdict: 'completed' } }] },
    ], { cwd: made.cwd, world: made.world, env: made.env, argv: ['--sovereign'] })
    check(`${first} first: the repaired lane lands on the same three checks and the fold says where the contributions meet`, !!again?.said.includes('Fold landed') && meets(again.said, 'packages/cart/total.cjs', 'packages/api/price.cjs LANE through packages/api/index.cjs\\)', 'packages/cart/tax.cjs LANE\\)') && made.ran().filter(row => row.startsWith('total:')).at(-1) === 'total:5.5', `${entered?.said} ${mended?.said} ${again?.said} ${made.ran()}`)
    check(`${first} first: completed lands after the green fold`, !!closed?.said.includes('as completed.'), closed?.said)
  } finally {
    removeScratch(made.world.home)
    removeScratch(made.world.cwd)
  }
}

await third()
await far()
await bare()
await apart()
await foreign()
await folded('left')
await folded('right')
console.log(`contributions meet in the built product: ${failures} failed`)
process.exit(failures ? 1 : 0)
