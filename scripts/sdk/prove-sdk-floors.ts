import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { connect, FEATURE_FLOORS, MercuryError } from '../../sdk/src/index.ts'
import { startFixtureServer } from '../../sdk/src/testing.ts'
import { FEATURE_FLOORS as generated } from '../../sdk/src/wire.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const failures: string[] = []
async function check(name: string, test: () => void | Promise<void>): Promise<void> {
  try { await test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const snake = (name: string): string => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
const tableOf = (readme: string): Record<string, string> => {
  const body = readme.split('<!-- floors:start -->')[1]?.split('<!-- floors:end -->')[0]
  assert(body !== undefined, 'the README has no floors table between its two marker lines')
  return Object.fromEntries(body.trim().split('\n').slice(2).map(row => row.split('|')).map(cells => [cells[3]!.trim().replaceAll('`', ''), cells[2]!.trim()]))
}

await check('the floors are the generated table alone', () => {
  assert.equal(FEATURE_FLOORS, generated)
  assert(Object.keys(generated).length > 0)
  assert(!/FEATURE_FLOORS\s*=/.test(readFileSync(join(root, 'sdk/src/support.ts'), 'utf8')), 'sdk/src/support.ts holds a table of floors of its own')
})
await check('the table of the README names each floor as the package holds it', () => {
  assert.deepEqual(tableOf(readFileSync(join(root, 'sdk/README.md'), 'utf8')), generated)
})
await check('initialize refuses nothing below a floor: the session opens, supports says what the runner honours, and a schema on one prompt is refused unsent below its floor', async () => {
  for (const [version, honoured] of [['1.0.0-beta.40', false], ['1.0.0-beta.41', true], ['1.1.6', true], ['a build of its own', true]] as const) {
    const fixture = await startFixtureServer({ methods: { initialize: [{ result: { protocol: 1, runner: { version, pid: 1 }, session_id: 's' } }], 'queue/add': [{ result: { accepted: true } }] } })
    try {
      const session = await connect({ mercury: fixture.mercury })
      try {
        assert.deepEqual(session.supports, Object.fromEntries(Object.keys(generated).map(feature => [feature, honoured])), version)
        const sent = await session.sendPrompt('x', { schema: { type: 'object' } }).then(receipt => receipt, (error: unknown) => error)
        if (honoured) assert.deepEqual(sent, { accepted: true }, version)
        else {
          assert(sent instanceof MercuryError && sent.message === `per-turn schema needs Mercury 1.0.0-beta.41 or newer; this runner is ${version} — run \`mercury update\``, String(sent))
          assert.deepEqual(fixture.received.map(message => message.method), ['initialize'])
        }
      } finally { await session.close() }
    } finally { await fixture.close() }
  }
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-floors.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify({ floors: Object.fromEntries(Object.entries(generated).map(([feature, floor]) => [snake(feature), floor])), readme: readFileSync(join(root, 'sdk-py/README.md'), 'utf8') }), encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-floors.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the floors are written by scripts/sdk/generate.ts (FLOORS) into sdk/src/wire.ts, sdk-py/src/mercury_cli_sdk/generated.py and both READMEs, and read in sdk/src/support.ts and sdk-py/src/mercury_cli_sdk/support.py`)
  process.exit(1)
}
console.log(`PASS the ${Object.keys(generated).length} floors come from the generator alone, into both packages and both READMEs, and a runner below one is connected to and told apart`)
