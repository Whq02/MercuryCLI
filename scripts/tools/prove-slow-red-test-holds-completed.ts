#!/usr/bin/env bun
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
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
} finally {
  removeScratch(project)
}
console.log(`a red test holds "completed": ${failures} failed`)
process.exit(failures ? 1 : 0)
