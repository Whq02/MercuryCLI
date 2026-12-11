import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { assertCompleted, ERROR_CLASSES, MercuryOutcomeError, type OutcomeRow } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const BLOCKED = { message: 'Blocked on the operator: Write asked for an answer nobody could give, so the run could not do what was asked', class: 'blocked', detail: ['resume when: the ask can be answered — pre-approve a tool at launch with --allowed-tools Write, start in a permission mode that does not stop there with --mode, or run under a host that answers asks (mercury runner)'] }
const SIGNED_OUT = { message: 'choose a model · /model, or run a local model — /localsetup sets one up (Ollama, LM Studio, vLLM, llama.cpp)', class: 'auth' }
const failures: string[] = []
function check(name: string, test: () => void): void {
  try { test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const raised = (changes: Record<string, unknown>): string[] => {
  const row = { ...fixtureOutcomeRow(), ...changes } as OutcomeRow
  const kept = structuredClone(row)
  try { assertCompleted(row) } catch (error) {
    assert(error instanceof MercuryOutcomeError, String(error))
    assert.equal(error.outcome, row)
    assert.deepEqual(row, kept, 'the outcome row was rewritten')
    assert.deepEqual(error.detail, row.error?.detail ?? [])
    return error.message.split('\n')
  }
  throw new Error('assertCompleted took a turn that did not complete')
}
const denied = (...tools: string[]): unknown[] => tools.map((tool, index) => ({ tool, call_id: `call-${index}`, input: {} }))

const QUESTION = { message: 'Blocked on the operator: the run asked «Which database should the project use?» and nobody could answer', class: 'blocked', detail: ['resume when: the question is answered — put the answer in the prompt and run again, or run under a host that answers asks (mercury runner)'] }
const ASKED = "from this package: answer the question yourself with connect({ onPermissionRequest }), allowing the ask of AskUserQuestion with input.answers, or put the answer in the prompt"
const approve = (tools: string): string => `from this package: pre-approve with allowedTools: [${tools}], choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })`
check('a blocked turn ends assertCompleted with Mercury\'s words and then the way out in this package\'s names, naming the tools Mercury names and no other', () => {
  assert.deepEqual(raised({ status: 'blocked', error: BLOCKED, denials: denied('Bash', 'Write') }), [BLOCKED.message, ...BLOCKED.detail, approve("'Write'")], 'a tool the turn refused by a rule is not one to pre-approve')
  const two = { ...BLOCKED, detail: [BLOCKED.detail[0]!.replace('--allowed-tools Write', '--allowed-tools Write,mcp__docs__search')] }
  assert.equal(raised({ status: 'blocked', error: two, denials: denied('mcp__docs__search', 'Write') }).at(-1), approve("'Write', 'mcp__docs__search'"))
})
check('a line about pre-approval worded another way names no tool that the turn did not refuse', () => {
  const unnamed = 'from this package: choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })'
  for (const words of ['pre-approve with --allowed-tools "Write" or a mode', 'use --allowed-tools or --mode', 'pre-approve with --allowed-tools <tool>', 'pass --allowed-tools Write. Or a mode', 'pass --allowed-tools=Write']) {
    assert.equal(raised({ status: 'blocked', error: { message: 'Blocked', class: 'blocked', detail: [words] }, denials: denied('Write') }).at(-1), unnamed, words)
  }
  assert.equal(raised({ status: 'blocked', error: BLOCKED, denials: denied('Bash') }).at(-1), unnamed)
})
check('a question nobody answered gets the words for answering it, and no tool to pre-approve', () => {
  assert.deepEqual(raised({ status: 'blocked', error: QUESTION, denials: denied('AskUserQuestion') }), [QUESTION.message, ...QUESTION.detail, ASKED])
  const both = { message: 'Blocked on the operator', class: 'blocked', detail: [...QUESTION.detail, ...BLOCKED.detail] }
  assert.deepEqual(raised({ status: 'blocked', error: both, denials: denied('AskUserQuestion', 'Write') }).slice(-2), [ASKED, approve("'Write'")])
  assert.deepEqual(raised({ status: 'blocked', error: { message: 'Blocked', class: 'blocked' }, denials: denied('Write') }), ['Blocked', 'from this package: choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })'])
})
check('a turn that failed for want of a sign-in ends with the command that signs in', () => {
  assert.deepEqual(raised({ status: 'failed', error: SIGNED_OUT }), [SIGNED_OUT.message, 'from this package: sign in once in a terminal with `mercury auth login`; `mercury auth status` shows what Mercury holds, and `mercury models` lists the ids the model option takes'])
})
check('a turn that did not complete for any other reason carries Mercury\'s words alone, and the outcome row is never rewritten', () => {
  for (const errorClass of ERROR_CLASSES) if (errorClass !== 'blocked' && errorClass !== 'auth') assert.deepEqual(raised({ status: 'failed', error: { message: 'The turn failed', class: errorClass } }), ['The turn failed'], errorClass)
  assert.deepEqual(raised({ status: 'turn_limit' }), ['turn ended with status turn_limit'])
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-way-out.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-way-out.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the words are added by MercuryOutcomeError in sdk/src/errors.ts (wayOut) and sdk-py/src/mercury_cli_sdk/errors.py (_way_out)`)
  process.exit(1)
}
console.log('PASS a blocked or signed-out turn ends assertCompleted with the way out in each package\'s own names after Mercury\'s words, and the outcome row is left as it came')
