#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { lspToolchain } from '../lib/lspToolchain.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const WHERE = 'reproduceCall and compareCall in src/tools/test/call.ts write a reproducer through the Write tool (text from src/integrations/ide/reproducers.ts) and compare two recorded runs (src/integrations/ide/runComparison.ts); a run pins its test file in pinnedSources and names its cases in namedCases (src/integrations/ide/pythonTests.ts)'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'reproducer-compare-')))

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 1600)} — ${WHERE}`}`)
}

function project(name: string, files: Record<string, string>, git = true): string {
  const root = join(scratch, name)
  mkdirSync(root)
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), body)
  }
  if (!git) return root
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.com', 'commit', '-q', '-m', 'The fixture as it starts.']]) {
    const ran = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed in the fixture: ${ran.stderr}`)
  }
  return root
}

const NODE_PACKAGE = JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node --test' } })
const SLUG = "exports.slugify = text => text.replace(/\\s+/g, '-')\n"
const SLUG_LINE = "text.replace(/\\s+/g, '-')"
const SLUG_FIXED = "text.toLowerCase().replace(/\\s+/g, '-')"
const REPRODUCER = 'test/slugify-regression.test.mjs'
const search: ToolCall = { name: 'ToolSearch', input: { query: 'select:Test' } }
const test = (input: Record<string, unknown>): ToolCall => ({ name: 'Test', input })
const slugExample = (observed: string) => ({ module: 'src/slug.js', call: 'slugify', args: ['Hello World'], expected: { returns: 'hello-world' }, observed: { returns: observed } })
const reproduceSlug = test({ op: 'reproduce', example: slugExample('Hello-World') })
const runReproducer = test({ op: 'run', path: REPRODUCER })
const compare = test({ op: 'compare' })
const edit = (file: string, old_string: string, new_string: string): ToolCall[] => [{ name: 'Read', input: { file_path: file } }, { name: 'Edit', input: { file_path: file, old_string, new_string } }]
const runIdOf = (verdict: ToolVerdict | undefined): string => /mercury:\/\/test\/run\/(run-[a-z0-9-]+)/.exec(verdict?.said ?? '')?.[1] ?? 'run-unrecorded'
const CLEAN_TALLY = 'result: 1 now passing · 0 now failing · 0 still failing · 0 passing in both · 0 not compared'
const ONE_BEHAVIOUR = 'The parameter `example.expected` is invalid: pass exactly one of returns (the JSON result) or throws (the error text)'

try {
  {
    const root = project('asked', { 'package.json': NODE_PACKAGE, 'src/slug.js': SLUG })
    const [[found], [wrote], [red], , [green], [compared]] = await toolVerdicts(
      [{ calls: [{ name: 'ToolSearch', input: { query: 'write a regression test from an example and compare two test runs' } }] }, { calls: [reproduceSlug] }, { calls: [runReproducer] }, { calls: edit(join(root, 'src/slug.js'), SLUG_LINE, SLUG_FIXED) }, { calls: [runReproducer] }, { calls: [compare] }],
      { cwd: root, answer: 'allow' },
    )
    const body = existsSync(join(root, REPRODUCER)) ? readFileSync(join(root, REPRODUCER), 'utf8') : ''
    check('a search in plain words for the capability admits the Test tool', found !== undefined && !found.refused && /^- Test$/m.test(found.said), found?.said)
    check('default mode: reproduce raises the Write tool\'s own ask, naming the file it will create', wrote?.asked === `Writing ${join(root, REPRODUCER)}`, JSON.stringify(wrote))
    check('default mode, answered allow: the reproducer is written and the answer names the file, the call, the expectation and the run', wrote !== undefined && !wrote.refused && wrote.said.includes(`reproducer written: ${REPRODUCER} (node --test)`) && wrote.said.includes('exercises: slugify("Hello World") from src/slug.js; expected: it returns "hello-world"; reported: it returns "Hello-World"') && wrote.said.includes(`run: Test {"op":"run","path":"${REPRODUCER}"}`), wrote?.said)
    check('the file is a real node:test case on the module, with the example as data and no comment line', body.includes("import * as subject from '../src/slug.js'") && body.includes("const EXPECTED = ['returned', \"hello-world\"]") && body.includes("const REPORTED = ['returned', \"Hello-World\"]") && body.includes("test('slugify regression', async () => {") && body.includes('await target("Hello World")') && !/^\s*\/\//m.test(body), body)
    check('the run of it asks as any Test run does and fails on the reported behaviour', red?.asked?.startsWith(`Test run: ${REPRODUCER} — will run: node --test`) === true && red.said.includes('0 passed · 1 failed') && red.said.includes('reproducer:reported-behaviour returned "Hello-World"'), JSON.stringify(red))
    check('after the source edit the same run passes', green !== undefined && green.said.includes('1 passed · 0 failed'), green?.said)
    check('compare asks nothing and pairs the two runs: failed → passed, the earlier failure is the reported behaviour, the test file is unchanged, the trees differ', compared !== undefined && compared.asked === null && !compared.refused && compared.said.includes(`compare ${runIdOf(red)} → ${runIdOf(green)} · node-test`) && compared.said.includes(`${REPRODUCER}::slugify regression: failed → passed`) && compared.said.includes('earlier failure: the example\'s reported behaviour (returned "Hello-World")') && compared.said.includes(`test files unchanged between the runs: ${REPRODUCER} (sha256 `) && !compared.said.includes('not shown:') && compared.said.endsWith(CLEAN_TALLY), compared?.said)
  }
  {
    const root = project('denied', { 'package.json': NODE_PACKAGE, 'src/slug.js': SLUG, 'test/kept.test.mjs': "import { test } from 'node:test'\ntest('kept', () => {})\n" })
    const slug = { module: 'src/slug.js', call: 'slugify', args: ['Hello World'] }
    const [[byWord], [wrote, taken, misnamed, unwritable], unstated] = await toolVerdicts(
      [
        { calls: [{ name: 'ToolSearch', input: { query: '+reproducer' } }] },
        { calls: [reproduceSlug, test({ op: 'reproduce', path: 'test/kept.test.mjs', example: slugExample('Hello-World') }), test({ op: 'reproduce', path: 'test/slug.test.js', example: slugExample('Hello-World') }), test({ op: 'reproduce', path: 'test/slug\u0007.test.mjs', example: slugExample('Hello-World') })] },
        {
          calls: [
            test({ op: 'reproduce' }),
            test({ op: 'reproduce', example: { ...slug, expected: {} } }),
            test({ op: 'reproduce', example: { ...slug, expected: { returns: 'hello-world', throws: 'TypeError' } } }),
            test({ op: 'reproduce', example: { ...slug, returns: 'hello-world' } }),
            test({ op: 'reproduce', example: slugExample('hello-world') }),
            test({ op: 'reproduce', example: { ...slug, call: 'slugify()', expected: { returns: 'hello-world' } } }),
            test({ op: 'reproduce', example: { ...slug, construct: [], expected: { returns: 'hello-world' } } }),
          ],
        },
      ],
      { cwd: root },
    )
    check('a search that requires the word reproducer admits the Test tool and no other', byWord !== undefined && byWord.said.split('\n').filter(line => line.startsWith('- ')).join() === '- Test', byWord?.said)
    check('default mode, answered deny: the ask is raised, the call is refused and no file exists', wrote !== undefined && wrote.asked === `Writing ${join(root, REPRODUCER)}` && wrote.refused && !existsSync(join(root, REPRODUCER)), JSON.stringify(wrote))
    check('a path that exists is never written over, and no ask is raised for it', taken !== undefined && taken.asked === null && taken.said === 'test/kept.test.mjs exists and reproduce only creates a file: pass path or name for another one — nothing was written' && readFileSync(join(root, 'test/kept.test.mjs'), 'utf8').includes("test('kept'"), JSON.stringify(taken))
    check('a path the runner could not load as written is refused before any ask', misnamed !== undefined && misnamed.asked === null && misnamed.said === 'test/slug.test.js cannot hold it: reproduce writes an ES module for node --test, a .mjs file — nothing was written' && !existsSync(join(root, 'test/slug.test.js')), JSON.stringify(misnamed))
    check('a path the Write tool refuses is refused in its words before any ask', unwritable !== undefined && unwritable.asked === null && unwritable.said === 'Path contains control characters — nothing was written', JSON.stringify(unwritable))
    check('an example with no single expected behaviour, one whose observed behaviour is the expected one, and one that names no export are refused before any ask, with nothing written', unstated !== undefined && unstated.length === 7 && unstated.every(verdict => verdict.refused && verdict.asked === null) && unstated[0]!.said.includes('reproduce requires example (module, call, expected)') && unstated.slice(1, 4).every(verdict => verdict.said.includes(ONE_BEHAVIOUR)) && unstated[4]!.said.includes('observed is the expected behaviour: a reproducer of it could not fail') && unstated[5]!.said.includes("call 'slugify()' is not an exported name") && unstated[6]!.said.includes('construct builds an instance of the first name') && readdirSync(join(root, 'test')).join() === 'kept.test.mjs', JSON.stringify(unstated?.map(verdict => verdict.said)))
  }
  {
    const root = project('modes', { 'package.json': NODE_PACKAGE, 'src/slug.js': SLUG })
    const [, [quiet, comparedQuiet], [wrote]] = await toolVerdicts(
      [{ calls: [search] }, { mode: 'dontAsk', calls: [reproduceSlug, compare] }, { mode: 'implement', calls: [reproduceSlug] }],
      { cwd: root },
    )
    check('dontAsk mode: reproduce is refused without an ask and writes nothing; compare, which only reads, answers', quiet !== undefined && quiet.refused && quiet.asked === null && comparedQuiet !== undefined && !comparedQuiet.refused && comparedQuiet.said.includes('no recorded test runs yet'), JSON.stringify([quiet, comparedQuiet]))
    check('implement mode: the write lands without an ask, as a Write there does', wrote !== undefined && !wrote.refused && wrote.asked === null && existsSync(join(root, REPRODUCER)), JSON.stringify(wrote))
  }
  {
    const root = project('limits', { 'package.json': NODE_PACKAGE, 'src/slug.js': SLUG, 'test/kept.test.mjs': "import { test } from 'node:test'\ntest('kept', () => {})\n" })
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [reproduceSlug] },
        { calls: [runReproducer] },
        { calls: [runReproducer] },
        { calls: earlier => [compare, test({ op: 'compare', baseline: runIdOf(earlier[2]![0]) })] },
        { calls: edit(join(root, REPRODUCER), 'if (!shows(seen, EXPECTED)) {', 'if (false) {') },
        { calls: [runReproducer] },
        { calls: [compare] },
        { calls: [test({ op: 'run' })] },
        { calls: [compare] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const [first, second, weakened, whole] = [verdicts[2]![0], verdicts[3]![0], verdicts[6]![0], verdicts[8]![0]]
    const [sameTree, named] = verdicts[4]!
    const [edited, unpinned] = [verdicts[7]![0], verdicts[9]![0]]
    check('two runs on one tree: compare finds no baseline and says why', sameTree?.said === `nothing to compare: the 1 earlier run(s) of these tests saw the same tree as ${runIdOf(second)}`, sameTree?.said)
    check('two runs on one tree, named: the same failure, and the pair is said to show no effect of a change', named !== undefined && named.said.includes(`compare ${runIdOf(first)} → ${runIdOf(second)}`) && named.said.includes('not shown: an effect of a change: both runs saw the same tree (') && named.said.includes('still failing, the same failure (1):') && named.said.endsWith('0 now passing · 0 now failing · 1 still failing · 0 passing in both · 0 not compared · 1 not shown'), named?.said)
    check('the test file edited between the runs: the transition is told and the pair is said not to show the same tests', weakened !== undefined && weakened.said.includes('1 passed · 0 failed') && edited !== undefined && edited.said.includes(`compare ${runIdOf(second)} → ${runIdOf(weakened)}`) && edited.said.includes('failed → passed') && edited.said.includes(`not shown: that the tests are the same: ${REPRODUCER} changed between the runs`) && !edited.said.includes('test files unchanged') && edited.said.endsWith('· 1 not shown'), edited?.said)
    check('a run of the whole profile pins no file: the pair says so, and a test only one run ran is not compared', whole !== undefined && unpinned !== undefined && unpinned.said.includes(`compare ${runIdOf(second)} → ${runIdOf(whole)}`) && unpinned.said.includes(`not shown: that the tests are the same: ${runIdOf(whole)} pinned no test file`) && unpinned.said.includes('test/kept.test.mjs::kept: ran only in the later run') && unpinned.said.includes('1 not compared'), unpinned?.said)
  }
  {
    const root = project('causes', { 'package.json': NODE_PACKAGE, 'src/slug.js': SLUG })
    const other = test({ op: 'run', path: 'test/other-result.test.mjs' })
    const missing = test({ op: 'run', path: 'test/slugifyy-regression.test.mjs' })
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [test({ op: 'reproduce', name: 'other result', example: slugExample('HELLO-WORLD') }), test({ op: 'reproduce', example: { module: 'src/slug.js', call: 'slugifyy', args: ['a b'], expected: { returns: 'a-b' } } })] },
        { calls: [other, missing] },
        { calls: edit(join(root, 'src/slug.js'), `exports.slugify = text => ${SLUG_LINE}`, `exports.slugify = text => ${SLUG_FIXED}\nexports.slugifyy = exports.slugify`) },
        { calls: [other] },
        { calls: [compare] },
        { calls: [missing] },
        { calls: [compare] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const [otherRed, missingRed] = verdicts[2]!
    const [otherPair, missingPair] = [verdicts[5]![0], verdicts[7]![0]]
    check('a reproducer whose observed value the code does not show fails as another behaviour', otherRed !== undefined && otherRed.said.includes('reproducer:other-behaviour returned "Hello-World"'), otherRed?.said)
    check('its comparison says the earlier failure was not the reported behaviour', otherPair !== undefined && otherPair.said.includes('failed → passed') && otherPair.said.includes('earlier failure: another result than the example\'s reported behaviour (returned "Hello-World")') && !otherPair.said.includes("earlier failure: the example's reported behaviour"), otherPair?.said)
    check('a call that is not exported fails outside the assertion, with no reproducer word', missingRed !== undefined && missingRed.said.includes('0 passed · 1 failed') && missingRed.said.includes('slugifyy is not a function exported by ../src/slug.js') && !missingRed.said.includes('reproducer:'), missingRed?.said)
    check('its comparison repeats that failure and claims no reproduced behaviour', missingPair !== undefined && missingPair.said.includes('failed → passed') && missingPair.said.includes('earlier failure: slugifyy is not a function exported by ../src/slug.js') && !missingPair.said.includes('reported behaviour'), missingPair?.said)
  }
  {
    const root = project(
      'shapes',
      {
        'package.json': NODE_PACKAGE,
        'src/math.mjs': "export default function add(a, b) {\n  return a + b\n}\n\nexport async function divide(a, b) {\n  if (b === 0) throw new RangeError('division by zero')\n  return a / b\n}\n\nexport class Counter {\n  constructor(start) {\n    this.n = start\n  }\n\n  step(by) {\n    this.n += by\n    return { n: this.n, history: [by] }\n  }\n}\n",
        'src/typed.ts': 'export function double(n: number): number {\n  return n * 2\n}\n',
        'src/odd.cjs': "module.exports = { keyed: () => JSON.parse('{\"__proto__\":{\"a\":1},\"n\":1e21}'), nothing: () => undefined, unknown: () => NaN, nil: () => null, blank: () => '', none: () => [] }\n",
      },
      false,
    )
    const keyed = { ['__proto__']: { a: 1 }, n: 1e21 }
    const [, wrote, [ran]] = await toolVerdicts(
      [
        { calls: [search] },
        {
          calls: [
            test({ op: 'reproduce', example: { module: 'src/math.mjs', call: 'default', args: [2, 3], expected: { returns: 5 } } }),
            test({ op: 'reproduce', name: "divide by zero isn't quiet", example: { module: 'src/math.mjs', call: 'divide', args: [1, 0], expected: { throws: 'RangeError' } } }),
            test({ op: 'reproduce', example: { module: 'src/math.mjs', call: 'Counter.step', construct: [1], args: [2], expected: { returns: { history: [2], n: 3 } } } }),
            test({ op: 'reproduce', example: { module: 'src/typed.ts', call: 'double', args: [4], expected: { returns: 8 } } }),
            test({ op: 'reproduce', example: { module: 'src/odd.cjs', call: 'keyed', expected: { returns: keyed } } }),
            test({ op: 'reproduce', example: { module: 'src/odd.cjs', call: 'nothing', expected: { returns: null } } }),
            test({ op: 'reproduce', example: { module: 'src/odd.cjs', call: 'unknown', expected: { returns: null } } }),
            test({ op: 'reproduce', example: { module: 'src/odd.cjs', call: 'nil', expected: { returns: null } } }),
            test({ op: 'reproduce', example: { module: 'src/odd.cjs', call: 'blank', expected: { returns: '' } } }),
            test({ op: 'reproduce', example: { module: 'src/odd.cjs', call: 'none', args: [], expected: { returns: [] } } }),
          ],
        },
        { calls: [test({ op: 'run' })] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const quoted = join(root, 'test/divide-by-zero-isn-t-quiet.test.mjs')
    check('ten shapes are written: a default export, an awaited rejection, a method on a constructed instance, a TypeScript source, a CommonJS module, a quoted test name', wrote !== undefined && wrote.length === 10 && wrote.every(verdict => verdict.said.startsWith('reproducer written: test/')) && existsSync(quoted) && readFileSync(quoted, 'utf8').includes("test('divide by zero isn\\'t quiet', async () => {"), JSON.stringify(wrote?.map(verdict => verdict.said.split('\n')[0])))
    check('one run of them: the eight the code satisfies pass, among them a __proto__ key, a number past 2^53, and null, an empty string and an empty list as the expected value', ran !== undefined && ran.said.includes('8 passed · 2 failed'), ran?.said)
    check('undefined is not the JSON null, and neither is NaN: both fail on what they saw', ran !== undefined && ran.said.includes('reproducer:unexpected-behaviour returned undefined') && ran.said.includes('reproducer:unexpected-behaviour returned "NaN"'), ran?.said)
  }
  {
    const many = `import { test } from 'node:test'\n${Array.from({ length: 201 }, (_, i) => `test('case ${i + 1}', () => {})`).join('\n')}\n`
    const root = project('unnamed', { 'package.json': NODE_PACKAGE, 'test/many.test.mjs': many, 'test/kept.test.mjs': "import { test } from 'node:test'\ntest('kept', () => {})\n" })
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [compare] },
        { calls: [test({ op: 'run', path: 'test/kept.test.mjs' })] },
        { calls: [compare, test({ op: 'compare', runId: 'run-0-rp0' }), test({ op: 'compare', baseline: 'run-0-rp0' })] },
        { calls: [test({ op: 'run', node: 'no test bears this name' })] },
        { calls: [compare] },
        { calls: [test({ op: 'run', path: 'test/many.test.mjs' })] },
        { calls: [compare] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const [first, unknownRun, unknownBaseline] = verdicts[3]!
    check('no run recorded: compare says so and nothing else', verdicts[1]![0]?.said === 'no recorded test runs yet — op:"run" first', verdicts[1]![0]?.said)
    check('one run recorded: there is no earlier run to compare it with', first?.said === `nothing to compare: no earlier run of the tests of ${runIdOf(verdicts[2]![0])} is recorded`, first?.said)
    check('an unknown run id or baseline id names the recorded runs', [unknownRun, unknownBaseline].every(verdict => verdict?.said.startsWith('no such run. recent: run-') === true), JSON.stringify([unknownRun?.said, unknownBaseline?.said]))
    check('a run that matched no test is not compared', verdicts[5]![0]?.said === `nothing to compare: ${runIdOf(verdicts[4]![0])} matched no test`, `${verdicts[4]![0]?.said}\n${verdicts[5]![0]?.said}`)
    check('a run of 201 cases is not compared, and the bound is said', verdicts[7]![0]?.said === `nothing to compare: ${runIdOf(verdicts[6]![0])} ran 201 cases and a record names at most 200: select the tests to compare`, `${verdicts[6]![0]?.said.slice(0, 300)}\n${verdicts[7]![0]?.said}`)
  }
  {
    const root = project('no-repository', { 'package.json': JSON.stringify({ name: 'fixture', private: true }), 'src/slug.js': SLUG }, false)
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [test({ op: 'reproduce', name: 'deep', path: 'deep/a/b/c/slug.test.mjs', example: slugExample('Hello-World') })] },
        { calls: [reproduceSlug] },
        { calls: [runReproducer] },
        { calls: edit(join(root, 'src/slug.js'), SLUG_LINE, SLUG_FIXED) },
        { calls: [runReproducer] },
        { calls: [compare] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const [deep, first, red, , green, compared] = verdicts.slice(1).map(round => round[0])
    check('a package with no test yet, a file where discovery does not look: it is written and the answer says the run waits for a node --test profile', deep !== undefined && deep.said.includes('reproducer written: deep/a/b/c/slug.test.mjs (node --test)') && deep.said.includes('once the package has a node --test profile'), deep?.said)
    check('a package with no test yet: the reproducer under test/ is written and the Test tool then runs it', first !== undefined && first.said.includes(`run: Test {"op":"run","path":"${REPRODUCER}"}\n`) && red !== undefined && red.said.includes('0 passed · 1 failed'), `${first?.said}\n${red?.said}`)
    check('outside a git repository: the transition and the unchanged test file are told, and the pair is said not to show that the code differs', compared !== undefined && compared.said.includes('failed → passed') && compared.said.includes('test files unchanged between the runs') && compared.said.includes(`not shown: that the code differs between the runs: ${runIdOf(red)} and ${runIdOf(green)} recorded no tree`) && compared.said.includes('no tree recorded') && compared.said.endsWith('· 1 not shown'), compared?.said)
  }
  if (process.platform !== 'win32') {
    const root = project('vitest', { 'package.json': JSON.stringify({ name: 'fixture', private: true, devDependencies: { vitest: '*' } }), 'src/part.ts': 'export const part = (n: number): number => n\n', 'tools/gen.py': 'def double(n):\n    return n * 2\n', '.gitignore': 'node_modules\n' })
    const runner = join(root, 'node_modules', '.bin', 'vitest')
    const report = { numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, testResults: [{ name: join(root, 'src/part.test.ts'), status: 'passed', assertionResults: [1, 2].map(n => ({ fullName: `part ${n}`, title: `${n}`, ancestorTitles: ['part'], status: 'passed', failureMessages: [] })) }] }
    mkdirSync(dirname(runner), { recursive: true })
    writeFileSync(runner, `#!/usr/bin/env node\nconst fs = require('node:fs')\nconst out = process.argv.slice(2).find(arg => arg.startsWith('--outputFile='))\nif (out) fs.writeFileSync(out.slice('--outputFile='.length), ${JSON.stringify(JSON.stringify(report))})\nconsole.log('stand-in runner: 2 passed')\n`)
    chmodSync(runner, 0o755)
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [test({ op: 'reproduce', example: { module: 'src/part.ts', call: 'part', args: [1], expected: { returns: 1 } } })] },
        { calls: [test({ op: 'run' })] },
        { calls: edit(join(root, 'src/part.ts'), 'number => n', 'number => n + 0') },
        { calls: [test({ op: 'run' })] },
        { calls: [compare] },
        { calls: [test({ op: 'reproduce', example: { module: 'tools/gen.py', call: 'double', args: [2], expected: { returns: 4 } } }), test({ op: 'reproduce', framework: 'unittest', example: { module: 'tools/gen.py', call: 'double', args: [2], expected: { returns: 4 } } })] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const [wrote, compared] = [verdicts[1]![0], verdicts[5]![0]]
    const [otherLane, named] = verdicts[6]!
    const file = join(root, 'src/part-regression.test.ts')
    const body = existsSync(file) ? readFileSync(file, 'utf8') : ''
    check('Vitest gets a TypeScript test beside the module using Vitest imports and expectations', wrote?.said.includes('reproducer written: src/part-regression.test.ts (vitest)') === true && body.includes("import { expect, test } from 'vitest'") && body.includes("import * as subject from './part'") && body.includes('expect(seen).toStrictEqual(wanted)') && body.includes('await target(1)') && !body.includes('node:test'), wrote?.said)
    check('a vitest project: compare still pairs two recorded runs by the cases the runner named', compared !== undefined && compared.said.includes(`compare ${runIdOf(verdicts[2]![0])} → ${runIdOf(verdicts[4]![0])} · vitest`) && compared.said.includes('passing in both (2):') && compared.said.includes('src/part.test.ts::part 1: passed → passed') && compared.said.includes('pinned no test file'), compared?.said)
    check('a Python source where another runner runs the tests: nothing is written until the framework is named, and then the run call carries it', otherLane !== undefined && otherLane.said === 'tests of this project run under vitest: a Python reproducer needs framework:"unittest" here and on its runs — nothing was written' && named !== undefined && named.said.includes('reproducer written: tests/test_double_regression.py') && named.said.includes('run: Test {"op":"run","framework":"unittest","path":"tests/test_double_regression.py"}'), `${otherLane?.said}\n${named?.said}`)
  }
  {
    const root = project('jest', { 'package.json': JSON.stringify({ devDependencies: { jest: '*' } }), 'src/slug.js': SLUG })
    const file = 'src/slugify-regression.test.js'
    const [, [wrote], [missing], [again], [compared]] = await toolVerdicts(
      [{ calls: [search] }, { calls: [reproduceSlug] }, { calls: [test({ op: 'run', path: file })] }, { calls: [reproduceSlug] }, { calls: [compare] }],
      { cwd: root, answer: 'allow' },
    )
    const body = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : ''
    check('Jest uses the usual Write ask and a local CommonJS test with the reported result', wrote?.asked === `Writing ${join(root, file)}` && wrote.said.includes('reproducer written: ' + file + ' (jest)') && wrote.said.includes('run: Test {"op":"run","path":"' + file + '"}') && body.includes("require('./slug.js')") && body.includes("test('slugify regression', async () => {") && body.includes('expect(seen).toStrictEqual(wanted)') && body.includes('reproducer:') && !body.includes('node:test'), JSON.stringify(wrote))
    check('a missing Jest binary does not prevent writing, run reports it, and compare has no run', wrote?.said.includes('node_modules/.bin/jest is missing') === true && missing?.said.includes('test run unavailable: jest is declared') === true && compared?.said.includes('no recorded test runs yet') === true, JSON.stringify({ wrote, missing, compared }))
    check('the same file is not proposed twice', again?.asked === null && again.said.includes('exists and reproduce only creates a file'), JSON.stringify(again))
  }
  const toolchain = lspToolchain(scratch, process.env.PATH ?? '')
  const SAME_TWO = '1 now passing · 0 now failing · 0 still failing · 1 passing in both · 0 not compared · 1 not shown'
  {
    const root = project('go', { 'go.mod': 'module example.com/calc\n\ngo 1.22\n', 'calc.go': 'package calc\n\nfunc Add(a, b int) int { return a - b }\n', 'calc_test.go': 'package calc\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif got := Add(1, 2); got != 3 {\n\t\tt.Fatalf("Add(1, 2) = %d, want 3", got)\n\t}\n}\n\nfunc TestKept(t *testing.T) {}\n' })
    const driven = toolchain.available('go', ['version'])
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [test({ op: 'reproduce', example: { module: 'calc.go', call: 'Add', args: [1, 2], expected: { returns: 3 }, observed: { returns: -1 } } })] },
        ...(driven ? [{ calls: [test({ op: 'run' })] }, { calls: edit(join(root, 'calc.go'), 'return a - b', 'return a + b') }, { calls: [test({ op: 'run' })] }, { calls: [compare] }] : []),
      ],
      { cwd: root, argv: ['--sovereign'], env: { ...toolchain.env, GOENV: 'off', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOMAXPROCS: '2' } },
    )
    const wrote = verdicts[1]![0]
    check('Go writes beside the source and suggests the generated test by package and name', wrote?.said.includes('reproducer written: add_regression_test.go (go test)') === true && wrote.said.includes('run: Test {"op":"run","node":".::TestAddRegression"}') && existsSync(join(root, 'add_regression_test.go')), wrote?.said)
    if (driven) {
      const pair = verdicts[5]![0]
      check('a Go project under its own go test: compare pairs the two runs by the names go test reports, and says no test file was pinned', pair !== undefined && pair.said.includes(`compare ${runIdOf(verdicts[2]![0])} → ${runIdOf(verdicts[4]![0])} · go`) && pair.said.includes('example.com/calc::TestAdd: failed → passed') && pair.said.includes('earlier failure: Add(1, 2) = -1, want 3') && pair.said.includes('example.com/calc::TestKept: passed → passed') && pair.said.includes('example.com/calc::TestAddRegression: failed → passed') && pair.said.includes("earlier failure: the example's reported behaviour (returned -1)") && pair.said.includes('pinned no test file') && pair.said.endsWith(SAME_TWO.replace('1 now passing', '2 now passing')), pair?.said)
    } else noteProofSkip('reproducer-compare', 'no go on PATH — the go test comparison row did not run')
  }
  if (toolchain.rust === undefined) {
    noteProofSkip('reproducer-compare', 'no usable rustc and cargo — the cargo test comparison row did not run')
  } else {
    const root = project('cargo', { 'Cargo.toml': '[package]\nname = "calc"\nversion = "0.1.0"\nedition = "2021"\n', 'src/lib.rs': 'pub fn add(a: i64, b: i64) -> i64 {\n    a - b\n}\n\n#[cfg(test)]\nmod tests {\n    use super::add;\n\n    #[test]\n    fn adds() {\n        assert_eq!(add(1, 2), 3);\n    }\n\n    #[test]\n    fn kept() {}\n}\n', '.gitignore': 'target\nCargo.lock\n' })
    const verdicts = await toolVerdicts(
      [{ calls: [search] }, { calls: [test({ op: 'run' })] }, { calls: edit(join(root, 'src/lib.rs'), '    a - b\n', '    a + b\n') }, { calls: [test({ op: 'run' })] }, { calls: [compare] }],
      { cwd: root, argv: ['--sovereign'], env: toolchain.env },
    )
    const pair = verdicts[4]![0]
    check('a Cargo project under its own cargo test: compare pairs the two runs by the names cargo prints, and says no test file was pinned', pair !== undefined && pair.said.includes(`compare ${runIdOf(verdicts[1]![0])} → ${runIdOf(verdicts[3]![0])} · cargo`) && pair.said.includes('tests::adds: failed → passed') && pair.said.includes('tests::kept: passed → passed') && pair.said.includes('pinned no test file') && pair.said.endsWith(SAME_TWO), pair?.said)
  }
  const CART = 'class Cart:\n    def __init__(self, prices):\n        self.prices = prices\n\n    def total(self, discount):\n        return sum(self.prices)\n\n\ndef parse(text):\n    return int(text)\n'
  const cartExample = { module: 'shop/cart.py', call: 'Cart.total', construct: [[10, 5]], args: [5], expected: { returns: 10 }, observed: { returns: 15 } }
  const CART_TEST = 'tests/test_cart_total_regression.py'
  {
    const root = project('python-unavailable', { 'shop/__init__.py': '', 'shop/cart.py': CART, 'tests/__init__.py': '', 'web/app.js': 'exports.same = value => value\n' })
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [test({ op: 'reproduce', example: cartExample })] },
        { calls: [test({ op: 'run', path: CART_TEST })] },
        { calls: [compare] },
        { calls: [test({ op: 'reproduce', example: { module: 'web/app.js', call: 'same', args: [1], expected: { returns: 1 } } })] },
      ],
      { cwd: root, argv: ['--sovereign'], env: { MERCURY_PYTHON: join(root, 'no-such-python') } },
    )
    check('a JavaScript source where Python runs the tests: nothing is written, and the framework to name is said', verdicts[4]![0]?.said === 'tests of this project run under Python: a JavaScript or TypeScript reproducer needs framework:"node-test", "vitest" or "jest" here and on its runs — nothing was written' && !existsSync(join(root, 'test')), verdicts[4]![0]?.said)
    check('an interpreter pin that names nothing: the reproducer is still written (writing runs nothing)', verdicts[1]![0]?.said.includes(`reproducer written: ${CART_TEST} (unittest.TestCase; the unittest and pytest lanes run it)`) === true && existsSync(join(root, CART_TEST)), verdicts[1]![0]?.said)
    check('an interpreter pin that names nothing: the run is unavailable, and compare then has no run and invents none', verdicts[2]![0]?.said.startsWith('test run unavailable: ') === true && verdicts[3]![0]?.said === 'no recorded test runs yet — op:"run" first', `${verdicts[2]![0]?.said}\n${verdicts[3]![0]?.said}`)
  }
  if (Bun.which('python3') === null && Bun.which('python') === null) {
    noteProofSkip('reproducer-compare', 'no python3 on PATH — the unittest reproducer rows did not run')
  } else {
    const root = project('python', { 'shop/__init__.py': '', 'shop/cart.py': CART, 'tests/__init__.py': '', 'tests/test_exit.py': 'import atexit\nimport os\nimport unittest\n\natexit.register(lambda: os._exit(3))\n\n\nclass Kept(unittest.TestCase):\n    def test_kept(self):\n        self.assertTrue(True)\n' })
    const total = test({ op: 'run', path: CART_TEST })
    const missing = test({ op: 'run', path: 'tests/test_parsee_regression.py' })
    const exits = test({ op: 'run', path: 'tests/test_exit.py' })
    const verdicts = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [test({ op: 'reproduce', example: cartExample }), test({ op: 'reproduce', example: { module: 'shop/cart.py', call: 'parsee', args: ['7'], expected: { returns: 7 } } })] },
        { calls: [total, missing, exits] },
        { calls: [...edit(join(root, 'shop/cart.py'), 'return sum(self.prices)\n', 'return sum(self.prices) - discount\n'), { name: 'Edit', input: { file_path: join(root, 'shop/cart.py'), old_string: 'def parse(text):\n    return int(text)\n', new_string: 'def parse(text):\n    return int(text)\n\n\nparsee = parse\n' } }] },
        { calls: [total] },
        { calls: [compare] },
        { calls: [missing] },
        { calls: [compare] },
        { calls: edit(join(root, CART_TEST), '    def test_cart_total_regression(self):', '    @unittest.skip("later")\n    def test_cart_total_regression(self):') },
        { calls: [total] },
        { calls: [compare] },
        { calls: [exits] },
        { calls: [compare] },
      ],
      { cwd: root, argv: ['--sovereign'], env: { PATH: process.env.PATH } },
    )
    const body = existsSync(join(root, CART_TEST)) ? readFileSync(join(root, CART_TEST), 'utf8') : ''
    const [totalRed, missingRed, exitsFirst] = verdicts[2]!
    const [totalPair, missingPair, skippedPair, exitsPair] = [verdicts[5]![0], verdicts[7]![0], verdicts[10]![0], verdicts[12]![0]]
    const CASE = 'tests.test_cart_total_regression.CartTotalRegression.test_cart_total_regression'
    check('Python: the file is one unittest case on the constructed instance, with the example as literals and no comment line', body.includes('call = importlib.import_module("shop.cart").Cart([10, 5]).total') && body.includes('result = call(5)') && body.includes('EXPECTED = ("returned", 10)') && body.includes('REPORTED = ("returned", 15)') && body.includes('class CartTotalRegression(unittest.TestCase):') && !/^\s*#/m.test(body), body)
    check('Python: the unittest lane fails it on the reported behaviour', totalRed !== undefined && totalRed.said.includes('0 passed · 1 failed') && totalRed.said.includes('AssertionError: reproducer:reported-behaviour returned 15'), totalRed?.said)
    check('Python: after the source edit, compare tells failed → passed on the reported behaviour with the test file unchanged', totalPair !== undefined && totalPair.said.includes(`${CASE}: failed → passed`) && totalPair.said.includes("earlier failure: the example's reported behaviour (returned 15)") && totalPair.said.includes(`test files unchanged between the runs: ${CART_TEST} (sha256 `) && !totalPair.said.includes('not shown:') && totalPair.said.endsWith(CLEAN_TALLY), totalPair?.said)
    check('Python: a name the module lacks is an error outside the assertion', missingRed !== undefined && missingRed.said.includes('0 failed') && missingRed.said.includes('1 errored') && missingRed.said.includes("AttributeError: module 'shop.cart' has no attribute 'parsee'"), missingRed?.said)
    check('Python: its comparison tells errored → passed with that error and claims no reproduced behaviour', missingPair !== undefined && missingPair.said.includes('errored → passed') && missingPair.said.includes("has no attribute 'parsee'") && !missingPair.said.includes('reported behaviour'), missingPair?.said)
    check('Python: a test skipped in the later run is not compared, and the edited test file is named', skippedPair !== undefined && skippedPair.said.includes(`${CASE}: skipped in the later run`) && skippedPair.said.includes(`not shown: that the tests are the same: ${CART_TEST} changed between the runs`) && skippedPair.said.includes('0 now passing · 0 now failing · 0 still failing · 0 passing in both · 1 not compared'), skippedPair?.said)
    check('Python: runs the lane itself flagged (exit 3 with no recorded failure) are compared with the flag said for each, and the tally counts both', exitsPair !== undefined && exitsPair.said.includes('tests.test_exit.Kept.test_kept: passed → passed') && [exitsFirst, verdicts[11]![0]].every(flagged => exitsPair.said.includes(`not shown: that ${runIdOf(flagged)} ran cleanly: exit 3 with no recorded failure`)) && exitsPair.said.endsWith('1 passing in both · 0 not compared · 2 not shown'), exitsPair?.said)
    const values = 'import asyncio\n\n\nasync def later(value):\n    await asyncio.sleep(0)\n    return value\n\n\ndef pair(n):\n    return (n, {"half": n / 2})\n\n\ndef parse(text):\n    return int(text)\n\n\ndef flag():\n    return 1\n\n\ndef large():\n    return 10**21\n\n\ndef nothing():\n    return None\n'
    const shapes = project('python-shapes', { 'lib/values.py': values, 'tests/__init__.py': '' }, false)
    const nested = { a: [true, null, 1.5, 'é\n"q"'] }
    const [, wrote, [ran]] = await toolVerdicts(
      [
        { calls: [search] },
        {
          calls: [
            test({ op: 'reproduce', example: { module: 'lib/values.py', call: 'later', args: [nested], expected: { returns: nested } } }),
            test({ op: 'reproduce', example: { module: 'lib/values.py', call: 'pair', args: [4], expected: { returns: [4, { half: 2 }] } } }),
            test({ op: 'reproduce', name: 'parse refuses words', example: { module: 'lib/values.py', call: 'parse', args: ['x'], expected: { throws: 'ValueError' } } }),
            test({ op: 'reproduce', example: { module: 'lib/values.py', call: 'large', expected: { returns: 1e21 } } }),
            test({ op: 'reproduce', example: { module: 'lib/values.py', call: 'flag', expected: { returns: true } } }),
            test({ op: 'reproduce', example: { module: 'lib/values.py', call: 'nothing', expected: { returns: null } } }),
          ],
        },
        { calls: [test({ op: 'run' })] },
      ],
      { cwd: shapes, argv: ['--sovereign'], env: { PATH: process.env.PATH } },
    )
    check('Python: six shapes are written beside a module that is in no package', wrote !== undefined && wrote.length === 6 && wrote.every(verdict => verdict.said.startsWith('reproducer written: tests/test_')), JSON.stringify(wrote?.map(verdict => verdict.said.split('\n')[0])))
    check('Python: one run of them: a coroutine, a tuple and a whole float as JSON data, an expected error, a number past 2^53 and None for null pass; 1 is not the JSON true', ran !== undefined && ran.said.includes('5 passed · 1 failed') && ran.said.includes('AssertionError: reproducer:unexpected-behaviour returned 1'), ran?.said)
  }
} finally {
  removeScratch(scratch)
}
console.log(`a reproducer from an example, two runs compared: ${failures} failed`)
process.exit(failures ? 1 : 0)
