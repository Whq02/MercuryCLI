import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { connect, MercuryExitError, run } from '../../sdk/src/index.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const NODE = '/opt/example/versions/1.1.6/vendor/node/bin/node'
const INSTALL = ' (Mercury needs the libatomic library: install the package libatomic1 on Debian and Ubuntu with `apt-get install libatomic1`, libatomic on Fedora and RHEL)'
const LOADER = `${NODE}: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory`
const lines = [LOADER, `${NODE}: error while loading shared libraries: libexample.so.3: cannot open shared object file: No such file or directory`, 'mercury: command not found', `${LOADER}\nmercury: another failure wrote the last line`]
const CASES = lines.map((line, index) => ({ line, run: `mercury run exited 127 before an outcome row: ${line.split('\n').at(-1)}${index === 0 ? INSTALL : ''}`, runner: `mercury runner exited 127 before the session was closed: ${line.split('\n').at(-1)}${index === 0 ? INSTALL : ''}` }))
const fake = (line: string): string[] => ['node', '-e', `process.stderr.write(${JSON.stringify(`${line}\n`)});process.exit(127)`, '--']
const failures: string[] = []
try {
  for (const entry of CASES) {
    for (const [door, start] of [['run', () => run({ prompt: 'x', mercury: fake(entry.line) }).outcome], ['runner', () => connect({ mercury: fake(entry.line) })]] as const) {
      const error = await start().then(() => undefined, (raised: unknown) => raised)
      assert(error instanceof MercuryExitError && error.exit?.code === 127, `${door}: ${String(error)}`)
      assert.equal(error.message, entry[door])
    }
  }
  console.log('PASS a start that fails for want of the libatomic library names the package to install, on run and connect, and another last line is left as it came')
} catch (error) { failures.push('TypeScript'); console.error(`FAIL a start that fails for want of the libatomic library names the package to install\n  ${error instanceof Error ? error.message : String(error)}`) }
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-missing-library.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify(CASES), encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-missing-library.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the words are added by MercuryExitError in sdk/src/errors.ts and sdk-py/src/mercury_cli_sdk/errors.py`)
  process.exit(1)
}
console.log('PASS the error of a start that the loader refused for the libatomic library names the package, the same words in both languages')
