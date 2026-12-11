#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const GATE = 'evidenceGapOf in src/integrations/ide/ideTransaction.ts asks the newest check after the last change what the evidence kept with it says (TxCheck, made in src/integrations/ide/txAutoCapture.ts)'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'completed-evidence-')))

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined, fix: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 900)} — ${fix}`}`)
}

function project(name: string, files: Record<string, string>, repository: boolean): string {
  const root = join(scratch, name)
  mkdirSync(root)
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), body)
  }
  if (repository) {
    for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.com', 'commit', '-q', '-m', 'The fixture as it starts.']]) {
      const ran = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed in the fixture: ${ran.stderr}`)
    }
  }
  return root
}

const PACKAGE = JSON.stringify({ name: 'sum', private: true, scripts: { test: 'node --test' } })
const SUM = 'exports.sum = (a, b) => a + b\n'
const SUM_TEST = "const { test } = require('node:test')\nconst assert = require('node:assert')\nconst { sum } = require('./sum.cjs')\ntest('adds', () => assert.strictEqual(sum(2, 3), 5))\n"
const search: ToolCall = { name: 'ToolSearch', input: { query: 'select:Transaction,Test' } }
const status: ToolCall = { name: 'Transaction', input: { op: 'status' } }
const completed: ToolCall = { name: 'Transaction', input: { op: 'finish', verdict: 'completed' } }
const bash = (command: string): ToolCall => ({ name: 'Bash', input: { command, description: 'Run the check' } })
const read = (file: string, window: Record<string, number> = {}): ToolCall => ({ name: 'Read', input: { file_path: file, ...window } })
const edit = (file: string, from: string, to: string): ToolCall => ({ name: 'Edit', input: { file_path: file, old_string: from, new_string: to } })
const refusedCompleted = (verdict: ToolVerdict | undefined): boolean => verdict !== undefined && verdict.refused && verdict.said.includes('"completed" refused') && !verdict.said.includes('as completed')
const landedCompleted = (verdict: ToolVerdict | undefined): boolean => verdict !== undefined && !verdict.refused && /^Finished tx-\S+ as completed\./.test(verdict.said)

try {
  {
    const root = project('stale', { 'package.json': PACKAGE, 'sum.cjs': SUM, 'sum.test.cjs': SUM_TEST }, true)
    const source = join(root, 'sum.cjs')
    const [, , [green], [fresh], [stale, staleFinish], [red], [mended], [landed], , [tool], [toolStale]] = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [read(source), edit(source, 'a + b', 'b + a')] },
        { calls: [bash('node --test')] },
        { calls: [status] },
        { calls: () => { writeFileSync(source, 'exports.sum = (a, b) => a - b\n'); return [status, completed] } },
        { calls: [bash('node --test')] },
        { calls: () => { writeFileSync(source, 'exports.sum = (a, b) => b + a\n'); return [bash('node --test')] } },
        { calls: [completed] },
        { calls: [read(source), edit(source, 'b + a', 'a + b')] },
        { calls: [{ name: 'Test', input: { op: 'run' } }] },
        { calls: () => { writeFileSync(source, 'exports.sum = (a, b) => a - b\n'); return [completed] } },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const FIX = `${GATE}; here: whether the tree is still the one the check saw (the tree question, with computeWorkingTreeDigest of src/platform/verification/verificationState.ts)`
    check('changed outside: the test run through Bash is green', green !== undefined && !green.refused && green.said.includes('pass 1'), green?.said, FIX)
    check('changed outside: the record says "completed" can land while the files are as the check saw them', fresh !== undefined && fresh.said.includes('"completed" can land now'), fresh?.said, FIX)
    check('changed outside: after the file is changed from outside, the record says the files changed since the check', stale !== undefined && stale.said.includes('"completed" cannot land yet') && stale.said.includes('the files changed after the newest check'), stale?.said, FIX)
    check('changed outside: finish "completed" is refused', refusedCompleted(staleFinish), staleFinish?.said, FIX)
    check('changed outside: the test run again on the changed file is red', red !== undefined && red.refused, red?.said, FIX)
    check('changed outside: the test run after the file is mended is green', mended !== undefined && !mended.refused && mended.said.includes('pass 1'), mended?.said, FIX)
    check('changed outside: finish "completed" lands on the check that saw the files as they are', landedCompleted(landed), landed?.said, FIX)
    check('changed outside: a run of the Test tool is held to the files it saw as well', tool !== undefined && tool.said.includes('1 passed · 0 failed') && refusedCompleted(toolStale) && toolStale!.said.includes('the files changed after the newest check ran'), `${tool?.said}\n${toolStale?.said}`, FIX)
  }
  {
    const root = project('help', { 'package.json': PACKAGE, 'sum.cjs': SUM, 'sum.test.cjs': SUM_TEST }, true)
    const source = join(root, 'sum.cjs')
    const [, , [help], [idle, idleFinish], [version], [versionFinish], , [landed]] = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [read(source), edit(source, 'a + b', 'a - b')] },
        { calls: [bash('node --test --help')] },
        { calls: [status, completed] },
        { calls: [bash('node --test --version')] },
        { calls: [completed] },
        { calls: [edit(source, 'a - b', 'a + b'), bash('node --test')] },
        { calls: [completed] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const FIX = 'runsNothing in src/platform/verification/verificationState.ts keeps a command that only prints help, a version or a list, or only rehearses a run, from being classified as a check'
    check('help: the command prints the runner\'s help and runs no test', help !== undefined && !help.refused && help.said.includes('Usage: node'), help?.said, FIX)
    check('help: the record holds no check for it', idle !== undefined && idle.said.includes('no check has run since the last change') && !idle.said.includes('node --test --help — green'), idle?.said, FIX)
    check('help: finish "completed" is refused', refusedCompleted(idleFinish), idleFinish?.said, FIX)
    check('help: the version is no check either', version !== undefined && !version.refused && refusedCompleted(versionFinish), `${version?.said}\n${versionFinish?.said}`, FIX)
    check('help: the real run after the mend is the check on which "completed" lands', landedCompleted(landed), landed?.said, FIX)
  }
  {
    const lines = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`)
    const root = project('read-back', { 'notes.txt': `${lines.join('\n')}\n` }, false)
    const notes = join(root, 'notes.txt')
    const [, [, changed], [first], [partial, partialFinish], [rest], [landed]] = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [read(notes, { offset: 1, limit: 5 }), edit(notes, 'line 1\n', 'line one\n')] },
        { calls: [read(notes)] },
        { calls: [status, completed] },
        { calls: [read(notes, { offset: 2001, limit: 500 })] },
        { calls: [completed] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const FIX = 'noteLinesReadBack in src/platform/verification/verificationState.ts counts a changed file as read back only when the lines Read displayed since the change cover it; the Read lanes under src/tools/read/call report what they displayed'
    check('read back: the edit lands', changed !== undefined && !changed.refused, changed?.said, FIX)
    check('read back: Read without offset or limit shows 2,000 of the 2,500 lines and says so', first !== undefined && !first.refused && first.said.includes('line 2000') && !first.said.includes('line 2001\n') && /2000/.test(first.said) && /2500/.test(first.said), first?.said.slice(-600), FIX)
    check('read back: the record does not take the part as the read-back, and names the lines not yet read', partial !== undefined && partial.said.includes('no check has run since the last change') && !partial.said.includes('[ok] read-back') && partial.said.includes('not read back since it changed: notes.txt lines 2001-2500'), partial?.said, FIX)
    check('read back: finish "completed" is refused', refusedCompleted(partialFinish), partialFinish?.said, FIX)
    check('read back: the remaining 500 lines are read', rest !== undefined && !rest.refused && rest.said.includes('line 2500'), rest?.said.slice(-300), FIX)
    check('read back: finish "completed" lands once every line has been displayed since the change', landedCompleted(landed) && landed!.said.includes('[ok] read-back'), landed?.said, FIX)
    check('read back: outside a repository the record says the tree could not be measured', landed !== undefined && landed.said.includes('The working tree could not be measured when the newest check ran'), landed?.said, `${GATE}; the sentence is written by describeRecord in src/tools/transaction/call.ts when the evidence holds no tree`)
  }
  {
    const gates = JSON.stringify({ schema: 1, gates: [{ id: 'fixture-soak', argv: ['node', 'soak.cjs'], scope: 'test', coverage: 'fixture soak', minRuns: 2 }] })
    const root = project('soak', { 'sum.cjs': SUM, 'soak.cjs': "console.log('ran one soak')\n", '.mercury/gates.json': gates }, true)
    const source = join(root, 'sum.cjs')
    const [, , [once], [short, shortFinish], [twice], [landed]] = await toolVerdicts(
      [
        { calls: [search] },
        { calls: [read(source), edit(source, 'a + b', 'b + a')] },
        { calls: [bash('node soak.cjs')] },
        { calls: [status, completed] },
        { calls: [bash('node soak.cjs')] },
        { calls: [completed] },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    const FIX = `${GATE}; here: whether a declared gate has its green runs (the runs question, minRuns from .mercury/gates.json)`
    check('two-run gate: the gate runs once', once !== undefined && !once.refused && once.said.includes('ran one soak'), once?.said, FIX)
    check('two-run gate: the record says one of two runs is in', short !== undefined && short.said.includes('"completed" cannot land yet') && short.said.includes('1 of the 2 green runs'), short?.said, FIX)
    check('two-run gate: finish "completed" is refused after one run', refusedCompleted(shortFinish), shortFinish?.said, FIX)
    check('two-run gate: the gate runs a second time', twice !== undefined && !twice.refused && twice.said.includes('ran one soak'), twice?.said, FIX)
    check('two-run gate: finish "completed" lands after the second run', landedCompleted(landed), landed?.said, FIX)
  }
} finally {
  removeScratch(scratch)
}
console.log(`"completed" asks the evidence: ${failures} failed`)
process.exit(failures ? 1 : 0)
