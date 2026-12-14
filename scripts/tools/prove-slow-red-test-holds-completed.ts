#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { combinedPlan } from '../../src/crew/fold/combined.ts'
import { affectedByFiles } from '../../src/tools/lsp/workspace/affected.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { scratchHome } from '../lib/runnerHost.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'checkOf in src/tools/test/call.ts says what the run concluded in effect.check (passed only when a test passed and none failed), and outcomeOf in src/integrations/ide/txAutoCapture.ts records a test, build or journey step as ok only when effect.check says passed'
const project = realpathSync(mkdtempSync(join(tmpdir(), 'red-test-')))
const source = join(project, 'sum.cjs')
const tests = join(project, 'sum.test.cjs')
writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'sum', private: true, scripts: { test: 'node --test' } }))
writeFileSync(source, 'exports.sum = (a, b) => a + b\n')
writeFileSync(tests, "const { test } = require('node:test')\nconst assert = require('node:assert')\nconst { sum } = require('./sum.cjs')\ntest('adds', () => assert.strictEqual(sum(2, 3), 5))\n")

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${FIX}`}`)
}

const edit = (file: string, from: string, to: string) => ({ name: 'Edit', input: { file_path: file, old_string: from, new_string: to } })
const run = { name: 'Test', input: { op: 'run' } }
const status = { name: 'Transaction', input: { op: 'status' } }
const completed = { name: 'Transaction', input: { op: 'finish', verdict: 'completed' } }

try {
  const added = join(project, 'lib', 'math.cjs')
  const moved = join(project, 'docs', 'manual.txt')
  const names = [source, join(project, 'manual.txt'), join(project, 'old.txt')]
  const original = readFileSync(source, 'utf8')
  const content = 'exports.add = (a, b) => a + b\n'
  const create = (file_path: string, body: string) => ({ op: 'create', file_path, content: body })
  const change = (changes: unknown[], op = 'apply') => ({ name: 'ChangeSet', input: { op, changes } })
  const sendPlan = (said: string) => ({ name: 'ChangeSet', input: { op: 'apply', plan_id: /cs-[a-f0-9]+/.exec(said)?.[0] ?? 'missing' } })
  for (const file of names.slice(1)) writeFileSync(file, 'original\n')
  const volume = join(project, 'volume.mjs')
  writeFileSync(volume, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const link = fs.linkSync
fs.linkSync = (from, to) => {
  if (to === ${JSON.stringify(moved)} || to === ${JSON.stringify(join(project, 'new', 'nested', 'one.txt'))}) throw Object.assign(new Error('no links on this volume'), { code: 'ENOTSUP' })
  return link(from, to)
}
syncBuiltinESMExports()`)
  const race = join(project, 'late.txt')
  const fail = join(project, 'z-fault.txt')
  const fresh = join(project, 'new', 'nested', 'one.txt')
  let previewAt = 0
  let untouched = false
  let restored = false
  const [, [preview], [late], [exists, collision], [fault], [mixed], [applied], [record], [patch], [large]] = await toolVerdicts([
    { calls: [{ name: 'ToolSearch', input: { query: 'select:ChangeSet,Transaction' } }, ...names.map(file_path => ({ name: 'Read', input: { file_path } }))] },
    { calls: () => [change([create(race, 'same'), create(fresh, '')], 'preview')] },
    { calls: rounds => {
      untouched = !existsSync(race) && !existsSync(join(project, 'new'))
      writeFileSync(race, 'same')
      return [sendPlan(rounds[1]![0]!.said)]
    } },
    { calls: rounds => [change([create(race, 'same'), create(fresh, '')]), change([create(moved, ''), { op: 'move', file_path: names[1], expected_anchor: /fa:[^)\s]+/.exec(rounds[0]![2]!.said)?.[0], new_path: moved }])] },
    { calls: () => [change([create(fresh, 'first'), create(fail, 'last')])] },
    { calls: rounds => {
      restored = !existsSync(join(project, 'new')) && !existsSync(fail) && !existsSync(moved) && readFileSync(race, 'utf8') === 'same'
      const from = names.map((file_path, i) => ({ file_path, expected_anchor: /fa:[^)\s]+/.exec(rounds[0]![i + 1]!.said)?.[0] }))
      return [change([create(added, content), { ...from[0], edits: [{ old_string: '(a, b) => a + b', new_string: "require('./lib/math.cjs').add" }] }, { ...from[1], op: 'move', new_path: moved }, { ...from[2], op: 'delete' }, create(join(project, 'empty.txt'), '')], 'preview')]
    } },
    { calls: rounds => [sendPlan(rounds[5]![0]!.said)] },
    { calls: [status] },
    { calls: [{ name: 'ChangeSet', input: { op: 'apply', patch: 'create broken.json\n| {\n|' } }] },
    { calls: () => {
      previewAt = performance.now()
      return [change(Array.from({ length: 32 }, (_, i) => create(join(project, `module-${i}.ts`), `export const n = ${i}\n`)), 'preview')]
    } },
  ], { cwd: project, argv: ['--sovereign'], env: { NODE_OPTIONS: `--import=${pathToFileURL(volume).href}`, MERCURY_ANCHOR_PATCH: '1', MERCURY_FAULT_INJECT: 'changeset-before-rename@z-fault.txt:throw' } })
  check('preview binds absence and rejects a late arrival even with identical bytes', untouched && !!preview?.said.includes('Prepared plan') && !!late?.said.includes('Stale plan') && late.said.includes('late.txt'), late?.said)
  check('an existing path asks for a read and an edit; two destinations cannot coincide', !!exists?.said.match(/late.txt.*already exists.*read.*edit/i) && !!collision?.said.includes('collides'), `${exists?.said} ${collision?.said}`)
  check('on a volume without hard links a fault after publishing a create restores even its nested parents', restored && !!fault?.said.includes('injected fault'), fault?.said)
  check('one reviewed change makes a module, rewires its caller, moves without hard links, deletes and creates an empty file', !!mixed?.said.includes(`${added} (create, ${Buffer.byteLength(content)} bytes)`) && !!applied?.said.includes('anchor: fa:') && existsSync(added) && readFileSync(added, 'utf8') === content && readFileSync(source, 'utf8').includes("require('./lib/math.cjs').add") && readFileSync(moved, 'utf8') === 'original\n' && !names.slice(1).some(file => existsSync(file)) && readFileSync(join(project, 'empty.txt'), 'utf8') === '', `${mixed?.said} ${applied?.said}`)
  check('the set lands as one change with a receipt', !!record?.said.includes('1 change(s)') && record.said.includes('mercury://receipt/') && record.said.includes('6 file(s)'), record?.said)
  check('the patch form creates and reports a syntax problem', !!patch?.said.includes('broken.json') && /parse error|Expected comma or closing brace/i.test(patch.said) && readFileSync(join(project, 'broken.json'), 'utf8') === '{\n', patch?.said)
  check('one preview lists all 32 files with their sizes', (large?.said.match(/\(create, \d+ bytes\)/g) ?? []).length === 32, large?.said)
  console.log(`32-file preview: ${Math.round(performance.now() - previewAt)} ms including the stand-in turn, ${Buffer.byteLength(large?.said ?? '')} bytes returned`)
  if (process.platform !== 'win32') {
    const pinned = join(project, 'pinned.txt')
    const peer = join(project, 'peer.txt')
    const copy = join(project, 'copy.txt')
    for (const path of [pinned, peer, copy]) writeFileSync(path, 'a')
    const [, [reviewed], [result]] = await toolVerdicts([
      { calls: [{ name: 'ToolSearch', input: { query: 'select:ChangeSet' } }, ...[pinned, peer].map(file_path => ({ name: 'Read', input: { file_path } }))] },
      { calls: rounds => [change([pinned, peer].map((file_path, i) => ({ file_path, expected_anchor: /fa:[^)\s]+/.exec(rounds[0]![i + 1]!.said)?.[0], hunks: [{ lines: '1', replace: 'b' }] })), 'preview')] },
      { calls: rounds => {
        unlinkSync(pinned)
        symlinkSync(copy, pinned)
        return [sendPlan(rounds[1]![0]!.said)]
      } },
    ], { cwd: project, argv: ['--sovereign'] })
    check('a reviewed file keeps its path kind through apply', !!reviewed?.said.includes('Prepared plan') && !!result?.said.includes('Stale plan') && lstatSync(pinned).isSymbolicLink() && [copy, peer].every(path => readFileSync(path, 'utf8') === 'a'), result?.said)
  }
  writeFileSync(source, original)
  const [, [, , broke], [red], [redStatus, redFinish], [skipped], [idle], [idleStatus, idleFinish], [, mended], [green], [landed]] = await toolVerdicts(
    [
      { calls: [{ name: 'ToolSearch', input: { query: 'select:Test,Transaction' } }] },
      { calls: [{ name: 'Read', input: { file_path: source } }, { name: 'Read', input: { file_path: tests } }, edit(source, 'a + b', 'a - b')] },
      { calls: [run] },
      { calls: [status, completed] },
      { calls: [edit(tests, "test('adds'", "test.skip('adds'")] },
      { calls: [run] },
      { calls: [status, completed] },
      { calls: [edit(tests, "test.skip('adds'", "test('adds'"), edit(source, 'a - b', 'a + b')] },
      { calls: [run] },
      { calls: [completed] },
    ],
    { cwd: project, argv: ['--sovereign'] },
  )
  check('the edit that breaks the sum lands', broke !== undefined && !broke.refused, broke?.said)
  check('the Test call reports the red run with its counts, as a call that completed', red !== undefined && red.said.includes('0 passed · 1 failed') && !red.refused, red?.said)
  check('the record lists the red run as a failed check', redStatus !== undefined && redStatus.said.includes('[failed] test.run') && !redStatus.said.includes('[ok] test.run'), redStatus?.said)
  check('the record says "completed" cannot land after the red run', redStatus !== undefined && redStatus.said.includes('"completed" cannot land yet') && redStatus.said.includes('the newest check since the last change failed'), redStatus?.said)
  check('finish "completed" is refused after the red run', redFinish !== undefined && redFinish.refused && redFinish.said.includes('"completed" refused') && !redFinish.said.includes('as completed'), redFinish?.said)
  check('the edit that skips the only test lands', skipped !== undefined && !skipped.refused, skipped?.said)
  check('the Test call reports the run in which no test passed', idle !== undefined && idle.said.includes('0 passed · 0 failed · 1 skipped') && !idle.refused, idle?.said)
  check('the record lists that run as no check at all', idleStatus !== undefined && idleStatus.said.includes('[info] test.run') && !idleStatus.said.includes('[ok] test.run') && idleStatus.said.includes('no check has run since the last change'), idleStatus?.said)
  check('finish "completed" is refused after the run in which no test passed', idleFinish !== undefined && idleFinish.refused && idleFinish.said.includes('"completed" refused') && !idleFinish.said.includes('as completed'), idleFinish?.said)
  check('the edit that mends the sum lands', mended !== undefined && !mended.refused, mended?.said)
  check('the Test call reports the green run', green !== undefined && green.said.includes('1 passed · 0 failed') && !green.refused, green?.said)
  check('finish "completed" lands after the green run, with that run as its ok check', landed !== undefined && !landed.refused && /^Finished tx-\S+ as completed\./.test(landed.said) && landed.said.includes('[ok] test.run'), landed?.said)
  const world = scratchHome('test-scope-')
  try {
    const shell = (command: string) => ({ name: 'Bash', input: { command } })
    const suite = shell('node --test')
    const load = { name: 'ToolSearch', input: { query: 'select:Test,Transaction' } }
    const small = { name: 'Test', input: { op: 'run', path: 'other.test.cjs' } }
    const other = join(project, 'other.test.cjs')
    const opts = { cwd: project, argv: ['--sovereign'], world }
    writeFileSync(other, "require('node:test').test('adds', () => {})\n")
    writeFileSync(join(project, 'manual.cjs'), "require('node:test').test('adds', () => require('node:assert').fail('explicit only'))\n")
    const [, [broad], [selected], [held], [shellRed], [shellGreen], [both]] = await toolVerdicts([
      { calls: [load, { name: 'Read', input: { file_path: source } }, edit(source, 'a + b', 'a - b')] },
      { calls: [run] }, { calls: [small] }, { calls: [status] },
      { calls: [suite] }, { calls: [shell('node --test other.test.cjs')] }, { calls: [status] },
    ], opts)
    check('a different green test cannot clear the failed suite', !!broad?.said.includes('1 passed · 1 failed') && !!selected?.said.includes('1 passed · 0 failed') && !!held?.said.includes('Outstanding') && held.said.includes('adds') && held.said.includes('"completed" cannot land'), held?.said)
    check('the whole shell command remains outstanding after its shorter slice passes', !!shellRed?.said.includes('adds') && !!shellGreen && /pass 1|1 pass/i.test(shellGreen.said) && !!both?.said.includes('Outstanding') && both.said.includes('node --test') && both.said.includes('"completed" cannot land'), both?.said)
    const [
      , [resumed], [, , , repaired], [skips], [still], [, restoredTest], [full], [oneLeft], [last], [done],
      , [partial], [sameTitle], [differentFile], , [partialSkip], [wrongFull], , [wider], [resolved],
      , [explicit], [standard], [left], [abandoned],
    ] = await toolVerdicts([
      { calls: [load] }, { calls: [status] },
      { calls: [{ name: 'Read', input: { file_path: source } }, { name: 'Read', input: { file_path: tests } }, edit(source, 'a - b', 'a + b'), edit(tests, "test('adds'", "test.skip('adds'")] },
      { calls: [run] }, { calls: [completed] },
      { calls: [{ name: 'Read', input: { file_path: tests } }, edit(tests, "test.skip('adds'", "test('adds'")] },
      { calls: [run] }, { calls: [completed] }, { calls: [suite] }, { calls: [completed] },
      { calls: [edit(source, 'a + b', 'a - b')] }, { calls: [{ name: 'Test', input: { op: 'run', path: 'sum.test.cjs' } }] },
      { calls: [small] }, { calls: [completed] },
      { calls: [edit(tests, "test('adds'", "test.skip('adds'")] }, { calls: [run] }, { calls: [completed] },
      { calls: [edit(source, 'a - b', 'a + b'), edit(tests, "test.skip('adds'", "test('adds'")] }, { calls: [run] }, { calls: [completed] },
      { calls: [edit(source, 'a + b', 'a + b + 0')] }, { calls: [{ name: 'Test', input: { op: 'run', path: 'manual.cjs' } }] },
      { calls: [run] }, { calls: [status] },
      { calls: [{ name: 'Transaction', input: { op: 'finish', verdict: 'abandoned' } }] },
    ], opts)
    check('a fresh process finds both failures without a finish or save', !!resumed?.said.includes('Outstanding') && resumed.said.includes('adds') && resumed.said.includes('node --test'), resumed?.said)
    check('a repair and a green run that skips the failing case do not erase it', !repaired?.refused && !!skips?.said.includes('1 skipped') && !!still?.refused && still.said.includes('adds'), still?.said)
    check('a passing Test run clears the named failures but not the separate shell check', !restoredTest?.refused && !!full?.said.includes('2 passed') && !!oneLeft?.refused && !oneLeft.said.includes('adds') && oneLeft.said.includes('node --test'), oneLeft?.said)
    check('the same shell check passing lets completion land', !last?.refused && !!done?.said.includes('as completed.'), done?.said)
    check('the same TAP title passing in another file does not settle a red selection', !!sameTitle?.said.includes('1 passed') && !!differentFile?.refused && differentFile.said.includes('sum.test.cjs'), differentFile?.said)
    check('a whole run skipping the selected red does not substitute a same-title pass in another file', !!partialSkip?.said.includes('1 passed · 0 failed · 1 skipped') && !!wrongFull?.refused && wrongFull.said.includes('sum.test.cjs'), `${partialSkip?.said} ${wrongFull?.said}`)
    check('a whole green suite clears the selected failing file it includes', !!partial?.said.includes('1 failed') && !!wider?.said.includes('2 passed') && !!resolved?.said.includes('as completed.'), resolved?.said)
    const debt = left?.said.split('\n').find(line => /failed \(.*adds\)/.test(line))
    check('the default suite does not clear an identically named test it never collects', !!explicit?.said.includes('1 failed') && !!standard?.said.includes('2 passed') && !!debt?.includes('manual.cjs') && !!left?.said.includes('"completed" cannot land'), left?.said)
    check('abandonment preserves the outstanding check word for word', !!debt && !!abandoned?.said.includes(`Unresolved:\n${debt}`), abandoned?.said)
    const legacy = readdirSync(world.home, { recursive: true, encoding: 'utf8' }).find(file => file.endsWith(join('ide-transactions', 'latest.json')))
    if (!legacy) throw new Error('the saved transaction was not found')
    const pointer = join(world.home, legacy)
    const saved = JSON.parse(readFileSync(pointer, 'utf8')) as { id: string; owner: string; projectRoot: string; openedAt: number; steps: unknown[] }
    const oldCheck = { kind: 'test', at: saved.openedAt, summary: '[auto] test: node --test — RED', outcome: 'failed', refs: [], auto: { toolUseId: 'old-red' }, check: { dir: project, tree: null } }
    for (const passed of [true, false]) {
      const steps = [saved.steps[0], oldCheck]
      if (passed) steps.push({ ...oldCheck, summary: '[auto] test: node --test — green', outcome: 'ok', auto: { toolUseId: 'old-green' } })
      const old = JSON.stringify({ _v: 1, id: saved.id, owner: saved.owner, projectRoot: saved.projectRoot, openedAt: saved.openedAt, intent: 'test the sum', verdict: 'open', steps, unresolved: [] })
      writeFileSync(pointer, old)
      writeFileSync(resolve(pointer, '..', `${saved.id}.json`), old)
      const [, [first], , retry] = await toolVerdicts([
        { calls: [load] }, { calls: [completed] }, ...(passed ? [] : [{ calls: [small] }, { calls: [completed] }]),
      ], opts)
      if (passed) check('an old open record with a red followed by a green keeps its verdict on upgrade', !!first?.said.includes('as completed.'), first?.said)
      else check('an old last red asks to rerun and accepts the next green without guessing its command', !!first?.refused && first.said.includes('The check failed') && first.said.includes('run it again') && !first.said.includes('same command must pass') && !!retry?.[0]?.said.includes('as completed.'), `${first?.said} ${retry?.[0]?.said}`)
    }
  } finally {
    removeScratch(world.home)
    removeScratch(world.cwd)
  }
} finally {
  removeScratch(project)
}
async function relatedFiles(): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'related-tests-')))
  try {
    writeFileSync(join(root, 'values.cjs'), 'exports.value = 1\n')
    writeFileSync(join(root, 'values.test.cjs'), "const v = require('./values.cjs')\n")
    const left = { lane: 'left', paths: ['values.cjs', 'values.test.cjs'], checks: [] }
    const right = { lane: 'right', paths: ['values.cjs'], checks: [] }
    const prior = await combinedPlan([left, right])
    const impact = await affectedByFiles(root, right.paths)
    check('a same-stem test without a package manifest is found by impact and by a fold without a selector', impact.tests.join() === 'values.test.cjs' && prior.checks.length === 1 && prior.checks[0]?.command.includes('values.test.cjs') === true, JSON.stringify({ impact, prior }))
    const apart = async () => ({ files: [], limits: [] })
    const discover = async (dir: string, files: readonly string[], paired: readonly string[]) => (await affectedByFiles(dir, files, {}, paired)).selections
    const bare = await combinedPlan([left, right], undefined, { root, reach: apart, tests: discover })
    check('a fold with the selector keeps a contributed test without a manifest', JSON.stringify(bare) === JSON.stringify(prior), JSON.stringify(bare))
    let asked = 0
    const tests = async () => { asked++; return [] }
    const separate = await combinedPlan([left, { ...right, paths: ['other.cjs'] }], undefined, { root, reach: apart, tests })
    const configured = await combinedPlan([left, right], 'node --test fixed.cjs', { root, reach: async () => { asked++; return apart() }, tests })
    check('contributions that meet nowhere and a configured override never ask for test discovery', asked === 0 && !separate.checks.length && configured.checks.length === 1 && configured.checks[0]?.command === 'node --test fixed.cjs', JSON.stringify({ asked, separate, configured }))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'values', scripts: { test: 'node --test' } }))
    writeFileSync(join(root, 'text.test.cjs'), `const sample = "require('./values.cjs')"\n`)
    writeFileSync(join(root, 'denied.test.cjs'), "require('./values.cjs')\n")
    writeFileSync(join(root, 'other.test.cjs'), "require('values')\n")
    const allowed = { allow: (file: string) => file !== join(root, 'denied.test.cjs') }
    const scoped = await affectedByFiles(root, right.paths, allowed)
    check('read refusal, a string containing an import and a package name never select a test to run', !scoped.tests.includes('denied.test.cjs') && scoped.selections.map(row => row.path).join() === 'values.test.cjs', JSON.stringify(scoped))
    const replay = { tool: 'Test', dir: '', command: 'Test {"op":"run","framework":"node-test","path":"values.test.cjs"}' }
    const recorded = { tool: 'Bash', dir: '', command: 'node --test' }
    const plan = await combinedPlan([{ ...left, checks: [replay] }, { ...right, checks: [recorded] }], undefined, { root, reach: apart, tests: async () => scoped.selections })
    check('the same file selected twice runs once and recorded checks keep their order', plan.checks.length === 2 && plan.checks[0] === replay && plan.checks[1] === recorded, JSON.stringify(plan))
  } finally {
    removeScratch(root)
  }
}

await relatedFiles()

async function combined(mode: 'shared' | 'auto' | 'off' | 'derived' | 'empty' | 'resume' | 'selections' | 'files'): Promise<void> {
  const isolated = mode !== 'shared' && mode !== 'empty'
  const world = scratchHome('combined-')
  try {
    const cwd = realpathSync(world.cwd)
    const env = { GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...env } })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(cwd, '.gitignore'), '.mercury/\n')
    const dependent = mode === 'derived' || mode === 'shared'
    const shared = dependent ? 'packages/api/price.cjs' : 'values.cjs'
    if (dependent) {
      mkdirSync(join(cwd, 'packages/api'), { recursive: true })
      mkdirSync(join(cwd, 'packages/cart'))
    }
    writeFileSync(join(cwd, shared), 'exports.left = 0\nexports.right = 0\n')
    const ran = join(world.home, 'observed-checks')
    const selecting = mode === 'selections' || mode === 'files'
    const testFile = (side: string, title: string, assertion: string) => writeFileSync(join(cwd, `${side}.test.cjs`), [
      `const v = require('./${shared}')`,
      `const observe = name => require('node:fs').appendFileSync(${JSON.stringify(ran)}, name + ':' + v.left + '+' + v.right + '\\n')`,
      ...(selecting ? [`require('node:test').test('setup ${side}', () => { observe('setup-${side}'); require('node:assert').ok(v.left > 0) })`] : []),
      `require('node:test').test('${title}', () => { observe('${side}'); require('node:assert').${assertion} })`,
      '',
    ].join('\n'))
    const observed = () => existsSync(ran) ? readFileSync(ran, 'utf8').split('\n') : []
    testFile('left', 'together', "notStrictEqual(v.left + v.right, 2, 'pair is broken')")
    testFile('right', 'right', 'ok(v.right >= 0)')
    if (selecting) writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'selection', private: true, scripts: { test: 'node --test' } }))
    if (dependent) {
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }))
      writeFileSync(join(cwd, 'packages/api/package.json'), '{"name":"api"}')
      writeFileSync(join(cwd, 'packages/cart/package.json'), JSON.stringify({ name: 'cart', dependencies: { api: 'workspace:*' }, scripts: { test: 'node --test' } }))
      writeFileSync(join(cwd, 'packages/cart/basket.test.cjs'), [
        "const v = require('../api/price.cjs')",
        `require('node:test').test('basket', () => require('node:fs').appendFileSync(${JSON.stringify(ran)}, 'basket:' + v.left + '+' + v.right + '\\n'))`,
      ].join('\n'))
      writeFileSync(join(cwd, 'packages/cart/denied.test.cjs'), `require('../api/price.cjs'); require('node:fs').appendFileSync(${JSON.stringify(ran)}, 'denied\\n')`)
      writeFileSync(join(cwd, 'packages/cart/price.test.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(ran)}, 'unrelated\\n')`)
    }
    git('add', '.gitignore', 'left.test.cjs', 'right.test.cjs', ...(dependent ? ['package.json', 'packages'] : [shared]), ...(selecting ? ['package.json'] : []))
    git('commit', '-q', '-m', 'start')
    if (isolated) writeFileSync(join(world.home, '.mercury', 'settings.json'), JSON.stringify({ fold: { ...(mode === 'auto' ? { verifyCmd: 'node --test left.test.cjs' } : {}), autoReconcile: mode !== 'off' && mode !== 'resume' } }))
    const call = (id: string, name: string, input: Record<string, unknown>): ScriptedTurn => ({ kind: 'tool_use', id, name, input })
    const say = (text: string): ScriptedTurn => ({ kind: 'text', text })
    const editValue = (side: string, before: number): ScriptedTurn => call(`edit-${side}-${before}`, 'Edit', { file_path: shared, old_string: `${side} = ${before}`, new_string: `${side} = ${before + 1}` })
    const individual = (side: string): ScriptedTurn[] => {
      if (mode === 'empty') return []
      if (!selecting) return [call(`test-${side}`, 'Bash', { command: `node --test ${side}.test.cjs` })]
      if (side === 'left') return [
        ...(mode === 'selections' ? [call('test-left', 'Test', { op: 'rerunFailed' })] : []),
        call('absolute-left', 'Eval', { language: 'js', title: 'check the left file', code: `console.log(await tool.Test({op:'run', path:process.cwd() + '/left.test.cjs'}))` }),
      ]
      return [
        call('read-focused', 'Read', { file_path: 'right.test.cjs' }),
        call('edit-focused', 'Edit', { file_path: 'right.test.cjs', old_string: 'v.right >= 0', new_string: 'v.right > 0' }),
        call('test-right', 'Test', { op: 'run', changed: true }),
      ]
    }
    const worker = (side: string): ScriptedTurn[] => [
      call(`launch-${side}`, 'Crewmate', { name: side, description: `Change ${side}`, prompt: `Edit ${side} and check it.`, run_in_background: false, ...(mode === 'resume' ? { model: 'claude-opus-4-6' } : {}), ...(isolated ? { isolation: 'worktree', merge_back: true } : {}) }),
      ...(selecting ? [call(`load-${side}`, 'ToolSearch', { query: 'select:Test,Eval' })] : []),
      ...(mode === 'selections' && side === 'left' ? [call('initial-red', 'Test', { op: 'run' })] : []),
      call(`read-${side}`, 'Read', { file_path: shared }), editValue(side, 0), ...individual(side), say(`${side} done`),
    ]
    const repair = [call('read-repair', 'Read', { file_path: shared }), editValue('right', 1)]
    const finish = (id: string) => call(id, 'Transaction', completed.input)
    const launch = [call('load-record', 'ToolSearch', { query: selecting ? 'select:Crewmate,Transaction,Test' : 'select:Crewmate,Transaction' }), ...worker('left'), ...worker('right')]
    let retryLane: string | undefined
    const results = new Map<string, string>()
    const collect = (requests: Array<{ body: unknown }>) => {
      for (const req of requests) {
        const body = req.body as { messages?: Array<{ content?: unknown }> }
        for (const message of body.messages ?? []) if (Array.isArray(message.content)) for (const part of message.content) {
          if (part.type === 'tool_result') results.set(part.tool_use_id, typeof part.content === 'string' ? part.content : JSON.stringify(part.content))
        }
      }
    }
    if (mode === 'shared') await withFixtureRunner([...launch, say('both changed'), handoffTurn()], async (runner, api) => {
      await runner.prompt('Prepare both changes.')
      await runner.waitFor('both contributors done', row => row.type === 'outcome', 90_000)
      collect(api.messageRequests())
    }, { cwd, world, env, argv: ['--sovereign'] })
    await withFixtureRunner([
      ...(mode === 'shared' ? [call('reopen', 'ToolSearch', { query: 'select:Transaction' })] : launch),
      ...(isolated ? [...repair.map(item => ({ ...item, whenBody: 'Repair one combined check' })), { ...say('repaired'), whenBody: 'Repair one combined check' }] : [finish('refuse'), ...repair]),
      ...(mode === 'empty' ? [call('lead-check', 'Bash', { command: 'node --test' })] : []),
      ...(mode === 'off' ? [call('smaller', 'Bash', { command: 'node --test right.test.cjs' })] : []),
      finish('finish'), say('finished'),
      ...(mode === 'resume' ? [
        { ...call('load-resume', 'ToolSearch', { query: 'select:ResumeCrewmate' }), whenSaid: 'Resume the right contributor.' },
        { ...call('restart', 'ResumeCrewmate', { to: 'right', message: 'Repair the right contribution.' }), whenSaid: 'Resume the right contributor.' },
        { ...say('waiting'), whenSaid: 'Resume the right contributor.' },
        ...[...repair, say('right repaired')].map(item => ({ ...item, whenModel: 'opus-4-6', whenBody: 'Repair the right contribution.' })),
        { ...finish('retry-finish'), whenSaid: 'Finish the repaired pair.' },
        { ...say('rechecked'), whenSaid: 'Finish the repaired pair.' },
      ] : []), handoffTurn(),
    ], async (runner, api) => {
      await runner.prompt('Combine the left and right changes and finish.')
      await runner.waitFor('combined result', row => row.type === 'outcome', 90_000)
      if (mode === 'resume') {
        await runner.prompt('Resume the right contributor.')
        await runner.waitFor('resumed contributor settles', row => row.type === 'outcome' && Number(row.turn) >= 2 && readFileSync(join(cwd, shared), 'utf8').includes('right = 2'), 25_000).catch(() => undefined)
        await runner.prompt('Finish the repaired pair.')
        await runner.waitFor('refold completion', () => {
          collect(api.messageRequests())
          return results.has('retry-finish')
        }, 40_000)
      }
      collect(api.messageRequests())
      const get = (id: string) => results.get(id) ?? ''
      const detail = () => [...results].map(([k, v]) => `${k}: ${v.slice(0, 135)}`).join(' | ')
      if (dependent) check(`only the importing test in the dependent package sees both edits in the ${isolated ? 'staged repair' : 'reopened transaction'}`, observed().filter(row => row.startsWith('basket:')).join() === 'basket:1+2' && !observed().includes('unrelated') && !observed().includes('denied'), observed().join(', '))
      if (mode === 'off') retryLane = /Repair and fold (\S+) again/.exec(get('finish'))?.[1]
      if (mode !== 'empty' && !selecting) check(`both ${isolated ? 'isolated' : 'shared'} contributors pass their own tests`, ['left', 'right'].every(side => /pass 1|passed 1|1 pass/i.test(get(`test-${side}`))), detail())
      if (selecting) {
        const seen = observed()
        const leftRun = get('absolute-left').replaceAll('\\', '/')
        if (mode === 'selections') {
          check('the selected failures passed in the contributing tree', get('initial-red').includes('2 failed') && /rerun-failed.*2 passed · 0 failed/.test(get('test-left')), `${get('initial-red')} ${get('test-left')}`)
          check('the successful rerun is checked again on the staged repair', seen.filter(name => name === 'setup-left:1+2').length === 2 && get('finish').includes('as completed.'), `${seen} ${get('finish')}`)
        } else {
          check('the contributing runners actually selected an absolute test path and a changed file', leftRun.includes('/worktrees/') && leftRun.includes('/left.test.cjs') && leftRun.includes('2 passed') && /changed .*2 passed · 0 failed/.test(get('test-right')), `${leftRun} ${get('test-right')}`)
          check('the old absolute file is rechecked on the new pair, not in the first worktree', seen.includes('left:1+1') && seen.filter(name => name === 'left:1+0').length === 1, `${seen} ${get('finish')}`)
          check('the changed file runs again on the clean staged repair', seen.includes('right:1+2') && !!get('edit-right-1') && get('finish').includes('as completed.'), `${seen} ${get('finish')}`)
        }
      } else if (mode === 'resume') check('a resumed contributor reruns both checks and clears the failed combination', get('finish').includes('pair is broken') && get('restart').includes('resumed') && get('retry-finish').includes('as completed.') && observed().includes('left:1+2') && observed().includes('right:1+2') && readFileSync(join(cwd, shared), 'utf8').includes('right = 2'), `${observed().join(', ')} ${get('retry-finish')} ${get('restart')}`)
      else if (mode === 'empty') check('no recorded commands leaves an ordinary check to the lead', get('refuse').includes('no check has run') && get('finish').includes('as completed.'), get('finish') || detail())
      else if (mode === 'off') check('a failed fold stays on the lead after a green slice with reconciliation off', !!retryLane && !get('edit-right-1') && get('finish').includes('refused') && get('finish').includes('pair is broken') && get('finish').includes('values.cjs') && readFileSync(join(cwd, shared), 'utf8').includes('right = 0'), get('finish') || detail())
      else if (isolated) check(`a leased reconciler repairs the ${mode} combination before it lands`, !!get('edit-right-1') && readFileSync(join(cwd, shared), 'utf8').includes('right = 2') && get('finish').includes('as completed.'), detail())
      else {
        check('combined completion after restart names the failed command, contributors and their shared file', ['refused', 'left.test.cjs', 'pair is broken', 'price.cjs'].every(word => get('refuse').includes(word)), get('refuse') || detail())
        check('repair is checked again before combined completion', get('finish').includes('as completed.') && get('finish').includes('right.test.cjs'), get('finish') || detail())
      }
    }, { cwd, world, env, argv: dependent ? ['--sovereign', '--block-tools', 'Read(**/denied.test.cjs)'] : ['--sovereign'] })
    if (mode === 'off' && retryLane) {
      const [, [entered], [, corrected], [folded], [closed]] = await toolVerdicts([
        { calls: [{ name: 'ToolSearch', input: { query: 'select:EnterWorktree,ExitWorktree,Transaction' } }] },
        { calls: [{ name: 'EnterWorktree', input: { name: retryLane } }] },
        { calls: [{ name: 'Read', input: { file_path: shared } }, edit('values.cjs', 'right = 1', 'right = 2')] },
        { calls: [{ name: 'ExitWorktree', input: { action: 'merge' } }] },
        { calls: [completed] },
      ], { cwd, world, env, argv: ['--sovereign'] })
      check('a green refold clears the failed command inside its combined plan', !!folded?.said.includes('left.test.cjs') && folded.said.includes('right.test.cjs') && !!closed?.said.includes('as completed.') && readFileSync(join(cwd, shared), 'utf8').includes('right = 2'), `${entered?.said} ${corrected?.said} ${folded?.said} ${closed?.said}`)
    }
  } finally {
    removeScratch(world.home)
    removeScratch(world.cwd)
  }
}

await combined('shared')
await combined('auto')
await combined('off')
await combined('derived')
await combined('resume')
await combined('files')
await combined('selections')
await combined('empty')
console.log(`a red test holds "completed": ${failures} failed`)
process.exit(failures ? 1 : 0)
