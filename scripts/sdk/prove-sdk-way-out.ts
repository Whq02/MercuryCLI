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

check('a blocked turn ends assertCompleted with Mercury\'s words and then the way out in this package\'s names, the denied tools named once each', () => {
  assert.deepEqual(raised({ status: 'blocked', error: BLOCKED, denials: denied('Write', 'Bash', 'Write') }), [BLOCKED.message, ...BLOCKED.detail, "from this package: pre-approve with allowedTools: ['Write', 'Bash'], choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })"])
  assert.equal(raised({ status: 'blocked', error: BLOCKED }).at(-1), 'from this package: pre-approve the tool with allowedTools, choose a mode that does not stop there, or answer each ask yourself with connect({ onPermissionRequest })')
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
