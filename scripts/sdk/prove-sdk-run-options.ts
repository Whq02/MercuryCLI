import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { argvOf, RUN_OPTIONS, type RunOption, type RunOptions } from '../../sdk/src/index.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const OF_THEIR_OWN_KIND: Record<string, unknown> = { schema: { type: 'object' }, agentDefs: { reader: { description: 'Reads', prompt: 'Read and report.' } }, config: { theme: 'dark' }, configLayers: ['user'], extensions: ['x'], maxTurns: 3, budgetUsd: 1.5 }
const options: readonly RunOption[] = RUN_OPTIONS
const failures: string[] = []
function check(name: string, test: () => void): void {
  try { test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const valueFor = (option: RunOption): unknown => (option.field! in OF_THEIR_OWN_KIND ? OF_THEIR_OWN_KIND[option.field!] : option.value === 'none' || option.value === 'optional' ? true : option.value === 'variadic' ? ['x'] : option.choices?.[0] ?? 'x')

check('every option carries the help line of the command line, and every field the table names reaches the flag the table gives it', () => {
  let driven = 0
  for (const option of options) {
    assert(option.help !== '' && option.help.trim() === option.help && !option.help.includes('\n'), `${option.flag} has no help line`)
    if (option.field === undefined) continue
    const args = argvOf({ mercury: 'mercury-not-installed-proof', [option.field]: valueFor(option) } as RunOptions).args
    const at = args.findIndex(arg => arg === option.flag || arg.startsWith(`${option.flag}=`))
    assert(at >= 0, `${option.field} does not reach ${option.flag}: ${JSON.stringify(args)}`)
    assert.equal(at < args.indexOf('run'), option.flag === '--project', `${option.flag} stands on the wrong side of the command word: ${JSON.stringify(args)}`)
    driven++
  }
  assert(driven > 40 && driven === options.filter(option => option.field !== undefined).length)
})
check('codeMode starts a run and a hosted session in code mode: the field reaches --code-mode after the command word of each door', () => {
  for (const door of ['run', 'runner'] as const) {
    const args = argvOf({ mercury: 'mercury-not-installed-proof', codeMode: true }, door).args
    assert(args.indexOf('--code-mode') > args.indexOf(door), `${door}: ${JSON.stringify(args)}`)
  }
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-run-options.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify(options), encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-run-options.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the table is written by scripts/sdk/generate.ts from the command line's own options, and the fields are turned into flags by argvOf in sdk/src/client.ts and argv_of in sdk-py/src/mercury_cli_sdk/client.py`)
  process.exit(1)
}
console.log(`PASS the ${options.length} options of the command line carry their help lines in both packages, and the ${options.filter(option => option.field !== undefined).length} that are fields of RunOptions each reach their flag in both languages`)
