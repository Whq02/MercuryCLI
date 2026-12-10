import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { ERROR_CLASSES, isRetryableOutcome, OUTCOME_STATUSES, type OutcomeRow } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const TRANSIENT = ['rate_limit', 'server', 'idle_timeout', 'cut']
const failures: string[] = []
function check(name: string, test: () => void): void {
  try { test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const ended = (status: string, errorClass: string): OutcomeRow => ({ ...fixtureOutcomeRow(), status, error: { message: 'x', class: errorClass } }) as OutcomeRow

check('a failed outcome is retryable for rate_limit, server, idle_timeout and cut, and for no other class the package lists', () => {
  assert.deepEqual(ERROR_CLASSES.filter(name => isRetryableOutcome(ended('failed', name))), TRANSIENT)
})
check('the class model, given to a failure of the model call that has no class of its own, is not retryable', () => {
  assert.equal(isRetryableOutcome(ended('failed', 'model')), false)
})
check('an outcome that did not fail, or failed with no error, is not retryable', () => {
  assert.deepEqual(OUTCOME_STATUSES.filter(status => status !== 'failed' && isRetryableOutcome(ended(status, 'server'))), [])
  assert.equal(isRetryableOutcome({ ...fixtureOutcomeRow(), status: 'failed' }), false)
})
check('a class the package does not list is not retryable', () => {
  assert.equal(isRetryableOutcome(ended('failed', 'quota')), false)
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-retryable.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-retryable.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the classes are listed in sdk/src/parse.ts (RETRYABLE_ERROR_CLASSES) and sdk-py/src/mercury_cli_sdk/parse.py (_RETRYABLE_ERROR_CLASSES)`)
  process.exit(1)
}
console.log('PASS isRetryableOutcome and is_retryable_outcome say yes to a failed outcome of the classes rate_limit, server, idle_timeout and cut, and to nothing else')
