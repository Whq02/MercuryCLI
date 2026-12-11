#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const FIX = 'changedRunnerSelection in src/integrations/ide/projectRunners.ts hands the runner every changed target and writes the label from the same list (focusedOn); a list too long for one command line runs the whole profile and says so; the changed test files of node --test are the ones nodeRunsByDefault names'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'changed-run-')))

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 1400)} — ${FIX}`}`)
}

function repository(name: string, committed: Record<string, string>, changed: Record<string, string>): string {
  const root = join(scratch, name)
  const write = (files: Record<string, string>): void => {
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), body)
    }
  }
  mkdirSync(root)
  write(committed)
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.com', 'commit', '-q', '-m', 'The fixture as it starts.']]) {
    const ran = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed in the fixture: ${ran.stderr}`)
  }
  write(changed)
  return root
}

const PACKAGE = JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node --test' } })
const passing = (name: string): string => `require('node:test').test('${name}', () => {})\n`
const failing = (name: string): string => `require('node:test').test('${name}', () => { throw new Error('${name} is red') })\n`
const search: ToolCall = { name: 'ToolSearch', input: { query: 'select:Test,Transaction' } }
const changedRun: ToolCall = { name: 'Test', input: { op: 'run', changed: true } }
const completed: ToolCall = { name: 'Transaction', input: { op: 'finish', verdict: 'completed' } }
const ranLine = (verdict: ToolVerdict | undefined): string => verdict?.said.split('\n').find(line => line.startsWith('ran: ')) ?? ''

try {
  {
    const names = Array.from({ length: 41 }, (_, i) => `t${String(i + 1).padStart(2, '0')}.test.js`)
    const root = repository('forty-one', { 'package.json': PACKAGE }, Object.fromEntries(names.map(name => [name, passing(name)])))
    const last = join(root, names[40]!)
    const [, [, broke], [run], [finish]] = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [{ name: 'Read', input: { file_path: last } }, { name: 'Edit', input: { file_path: last, old_string: '() => {})', new_string: "() => { throw new Error('the last file is red') })" } }] },
        { calls: [changedRun] },
        { calls: [completed] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    check('41 files: the edit that turns the last file red lands', broke !== undefined && !broke.refused, broke?.said)
    check('41 files: the runner is handed all 41, the last among them', names.every(name => ranLine(run).includes(name)), ranLine(run))
    check('41 files: the verdict names 41 targets and the one that failed', run !== undefined && run.said.includes('changed (41 target(s)) — 40 passed · 1 failed') && run.said.includes(names[40]!), run?.said)
    check('41 files: "completed" is refused on that run', finish !== undefined && finish.refused && finish.said.includes('"completed" refused') && finish.said.includes('the newest check since the last change failed'), finish?.said)
  }
  {
    const root = repository('runner-names', { 'package.json': PACKAGE }, { 'kept.test.js': passing('kept'), 'only.test.cjs': failing('only'), 'test/unit.js': passing('unit'), 'notes.js': 'module.exports = 1\n' })
    const [, [run]] = await toolVerdicts([{ calls: [search] }, { calls: [changedRun] }], { cwd: root, argv: ['--sovereign'] })
    check('the runner\'s own names: a changed .test.cjs file and a changed file under test/ are handed to the runner, a plain source is not', ['kept.test.js', 'only.test.cjs', 'test/unit.js'].every(name => ranLine(run).includes(name)) && !ranLine(run).includes('notes.js'), ranLine(run))
    check('the runner\'s own names: the verdict names 3 targets and the red .test.cjs file', run !== undefined && run.said.includes('changed (3 target(s)) — 2 passed · 1 failed') && run.said.includes('only.test.cjs'), run?.said)
  }
  {
    const names = Array.from({ length: 300 }, (_, i) => `checks/t${String(i + 1).padStart(3, '0')}-${'long-name-'.repeat(7)}.test.js`)
    const root = repository('one-command-line', { 'package.json': PACKAGE }, Object.fromEntries(names.map((name, i) => [name, i === 299 ? failing('the last of 300') : passing(`case ${i + 1}`)])))
    const [, [run]] = await toolVerdicts([{ calls: [search] }, { calls: [changedRun] }], { cwd: root, argv: ['--sovereign'] })
    check('too many for one command line: the whole profile runs and the verdict says so with the count', run !== undefined && ranLine(run) === 'ran: node --test --test-reporter tap' && run.said.includes('node-test all (300 changed target(s) are more than one command line holds) — 299 passed · 1 failed'), run?.said.slice(0, 1200))
    check('too many for one command line: the red file is found', run !== undefined && run.said.includes('the last of 300'), run?.said.slice(0, 1200))
  }
  if (process.platform !== 'win32') {
    const names = Array.from({ length: 45 }, (_, i) => `src/part${String(i + 1).padStart(2, '0')}.ts`)
    const root = repository('related', { 'package.json': JSON.stringify({ name: 'fixture', private: true, devDependencies: { vitest: '*' } }) }, Object.fromEntries(names.map(name => [name, 'export const part = 1\n'])))
    const runner = join(root, 'node_modules', '.bin', 'vitest')
    const report = { numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, testResults: [{ name: join(root, 'src/part.test.ts'), status: 'passed', assertionResults: [1, 2, 3].map(n => ({ fullName: `part ${n}`, title: `${n}`, ancestorTitles: ['part'], status: 'passed', failureMessages: [] })) }] }
    mkdirSync(dirname(runner), { recursive: true })
    writeFileSync(runner, `#!/usr/bin/env node\nconst fs = require('node:fs')\nconst args = process.argv.slice(2)\nfs.writeFileSync(${JSON.stringify(join(root, 'node_modules', 'argv.json'))}, JSON.stringify(args))\nconst out = args.find(arg => arg.startsWith('--outputFile='))\nif (out && args.includes('--reporter=json')) fs.writeFileSync(out.slice('--outputFile='.length), ${JSON.stringify(JSON.stringify(report))})\nconsole.log('stand-in runner: 3 passed')\n`)
    chmodSync(runner, 0o755)
    writeFileSync(join(root, '.gitignore'), 'node_modules\n')
    const [, [run]] = await toolVerdicts([{ calls: [search] }, { calls: [changedRun] }], { cwd: root, argv: ['--sovereign'] })
    const recorded = join(root, 'node_modules', 'argv.json')
    const argv: string[] = existsSync(recorded) ? JSON.parse(readFileSync(recorded, 'utf8')) : []
    check('related sources: the runner is handed all 45 changed sources', argv[0] === 'related' && names.every(name => argv.includes(name)), JSON.stringify(argv).slice(0, 600))
    check('related sources: the verdict names 45 targets and the counts the runner reported', run !== undefined && run.said.includes('changed (45 target(s)) — 3 passed · 0 failed') && !run.said.includes('counts not parsed'), run?.said)
  }
} finally {
  removeScratch(scratch)
}
console.log(`a changed run names what ran: ${failures} failed`)
process.exit(failures ? 1 : 0)
