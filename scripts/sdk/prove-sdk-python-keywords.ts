import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-keywords.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
assert.equal(py.status, 0, `python-keywords.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above, the keywords are taken in sdk-py/src/mercury_cli_sdk/runner.py, client.py and sync.py, and run_sync is in sync.py`)
console.log('PASS the keywords of the Python send methods and of interrupt reach the wire as the fields they name, a keyword they do not take raises TypeError, a value or a method the wire does not have is refused unsent, and a failed run_sync shows the error of the run alone')
