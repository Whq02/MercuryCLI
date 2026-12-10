import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-union-names.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
assert.equal(py.status, 0, `python-union-names.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above, and the names are written by pyType in scripts/sdk/generate.ts`)
console.log('PASS the members of a union are named in the Python package from what each holds, never from its place')
