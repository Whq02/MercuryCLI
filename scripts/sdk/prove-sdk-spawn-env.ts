import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { connect, MercurySpawnError, run } from '../../sdk/src/index.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const ABSENT = 'mercury-sdk-no-such-binary-proof'
const INSTALL = 'install Mercury CLI from https://mercury-cli.ai'
const NO_PATH = `the env option replaces the child's environment and the one given has no PATH to find ${ABSENT} on: spread the host's, env: { ...process.env, MY_VAR: '1' }`
const failures: string[] = []
async function check(name: string, test: () => Promise<void>): Promise<void> {
  try { await test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const wordsOf = async (start: () => Promise<unknown>): Promise<string> => {
  const error = await start().then(() => undefined, (raised: unknown) => raised)
  assert(error instanceof MercurySpawnError, `the start of a command that does not exist ended with ${String(error)}`)
  return error.message
}

await check('a command that is not found under an env with no PATH is reported as that: the env option and how to keep the host\'s', async () => {
  for (const start of [() => run({ prompt: 'x', mercury: ABSENT, env: { MY_VAR: '1' } }).outcome, () => connect({ mercury: ABSENT, env: { MY_VAR: '1' } }), () => run({ prompt: 'x', mercury: ABSENT, env: { MY_VAR: '1', PATH: '' } }).outcome]) {
    const words = await wordsOf(start)
    assert(words.includes(NO_PATH) && !words.includes(INSTALL), words)
  }
})
await check('a command that is not found with no env given, with the host\'s PATH kept, or named by its path is reported as not installed', async () => {
  for (const start of [() => run({ prompt: 'x', mercury: ABSENT }).outcome, () => run({ prompt: 'x', mercury: ABSENT, env: { ...process.env, MY_VAR: '1' } }).outcome, () => connect({ mercury: ABSENT, env: { ...process.env, MY_VAR: '1' } }), () => run({ prompt: 'x', mercury: join(process.cwd(), ABSENT), env: { MY_VAR: '1' } }).outcome]) {
    const words = await wordsOf(start)
    assert(words.includes(INSTALL) && !words.includes('env option'), words)
  }
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-spawn-env.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-spawn-env.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the words are written by MercurySpawnError in sdk/src/errors.ts and sdk-py/src/mercury_cli_sdk/errors.py`)
  process.exit(1)
}
console.log('PASS a command not found under an env with no PATH is reported as the env option replacing the environment, in both languages, and as not installed otherwise')
