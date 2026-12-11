import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { connect, defineAgent, MercuryWireError, run, schemaProblem, validate, type InputRow } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow, fixtureSessionRow, startFixtureServer, type Fixture, type FixtureMessage } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const init = { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' }
const EXPECTED = {
  interrupt: 'turn/interrupt: the params are not what the method takes: hard: expected boolean, found string "yes"',
  action: 'mcp/action: the params are not what the method takes: action: expected one of "authenticate", "reconnect", "cancel-auth", found "explode"',
  notify: '$/cancel_request: the params are not what the method takes: request_id: expected integer, found string "seven"',
  priority: 'the prompt row is not what Mercury takes: priority: expected one of "now", "next", "later", found "urgent"',
  note: 'the note row is not what Mercury takes: a note row with no agent or no content',
  bogus: '"bogus" is not a type of input row (prompt, shell, note, outside-report)',
  text: 'an input row is an object with a type (prompt, shell, note, outside-report)',
  received: 'a stdout line is not a row or message the package knows (invalid wait): state: expected string, found number 5',
}
const failures: string[] = []
async function check(name: string, test: () => Promise<void>): Promise<void> {
  try { await test(); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
async function refused(sent: Promise<unknown>, words: string, rowType: string | undefined, paths: string[]): Promise<void> {
  const error = await sent.then(() => undefined, (raised: unknown) => raised)
  assert(error instanceof MercuryWireError, `nothing was refused where "${words}" was expected: ${String(error)}`)
  assert.equal(error.message, words)
  assert.equal(error.sent, true)
  assert.equal(error.rowType, rowType)
  assert.deepEqual(error.issues.map(issue => issue.path), paths)
}

await check('what a session sends that the wire does not take is refused unsent with its own words: the method or the row, the place and the value', async () => {
  const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }] } })
  try {
    const session = await connect({ mercury: fixture.mercury })
    try {
      await refused(session.interrupt({ hard: 'yes' } as never), EXPECTED.interrupt, 'turn/interrupt', ['hard'])
      await refused(session.request('mcp/action', { name: 'docs', action: 'explode' as never }), EXPECTED.action, 'mcp/action', ['action'])
      await refused(Promise.resolve().then(() => session.notify('$/cancel_request', { request_id: 'seven' } as never)), EXPECTED.notify, '$/cancel_request', ['request_id'])
      await refused(session.send({ type: 'prompt', content: 'x', priority: 'urgent' } as never), EXPECTED.priority, 'prompt', ['priority'])
      await refused(session.send({ type: 'note', to: '', content: 'hi' }), EXPECTED.note, 'note', [''])
      await refused(session.send({ type: 'bogus' } as never), EXPECTED.bogus, 'bogus', [])
      await refused(session.send('x' as never), EXPECTED.text, undefined, [])
      await refused(session.send(null as never), EXPECTED.text, undefined, [])
      assert.deepEqual(fixture.received.map(message => message.method), ['initialize'])
    } finally { await session.close() }
  } finally { await fixture.close() }
})
await check('what a run sends that the wire does not take is refused the same way, and the run goes on', async () => {
  const fixture = await startFixtureServer({ rows: [fixtureSessionRow(), fixtureOutcomeRow({ answer: 'ok' })], inputCount: 1 })
  try {
    const task = run({ mercury: fixture.mercury, input: 'rows' })
    await refused(task.send({ type: 'prompt', content: 'x', priority: 'urgent' } as never), EXPECTED.priority, 'prompt', ['priority'])
    await refused(task.send({ type: 'bogus' } as unknown as InputRow), EXPECTED.bogus, 'bogus', [])
    await task.sendPrompt('x')
    assert.equal((await task.outcome).answer, 'ok')
    assert.deepEqual(fixture.received, [{ type: 'prompt', content: 'x' }])
  } finally { await fixture.close() }
})
await check('what is received keeps the words of a line the package does not know', async () => {
  const broken: FixtureMessage = { jsonrpc: '2.0', method: 'row', params: { seq: 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: 's', type: 'wait', state: 5 } }
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'session/facts': [{ result: {}, after: [broken] }] } } as Fixture)
  try {
    const session = await connect({ mercury: fixture.mercury })
    const failed: unknown[] = []
    session.on('error', error => { failed.push(error) })
    await session.facts()
    await session.exit
    assert(failed.length === 1 && failed[0] instanceof MercuryWireError && !failed[0].sent && failed[0].message === EXPECTED.received, failed.map(String).join('\n'))
  } finally { await fixture.close() }
})
const long = 'v'.repeat(300)
const CUT = `"${'v'.repeat(56)}…`
await check('every value an issue quotes is cut at 60 characters: a type, a constant and a list that do not match, a row type, a schema type, the keys of a definition', async () => {
  const quoting: string[] = [
    validate({ type: 'integer' }, long)[0]!.message,
    validate({ const: 'a' }, long)[0]!.message,
    validate({ enum: ['a', 'b'] }, long)[0]!.message,
    validate({ oneOf: [{ type: 'object', properties: { type: { const: 'a' } }, required: ['type'] }, { type: 'object', properties: { type: { const: 'b' } }, required: ['type'] }] }, { type: long })[0]!.message,
    schemaProblem({ type: long })!,
    await Promise.resolve().then(() => defineAgent({ [long]: 1 } as never)).then(() => '', (error: Error) => error.message),
    await run({ mercury: ['node', '-e', ''], input: 'rows' }).send({ type: long } as never).then(() => '', (error: Error) => error.message),
  ]
  for (const words of quoting) assert(words.includes('…') && !words.includes('v'.repeat(58)), words)
  for (const words of quoting.slice(0, 3)) assert(words.endsWith(`found ${CUT}`) || words.endsWith(`found string ${CUT}`), words)
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-sent-faults.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify(EXPECTED), encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-sent-faults.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; the words are written by paramsError and inputRowError in sdk/src/errors.ts and by params_error and input_row_error in sdk-py/src/mercury_cli_sdk/errors.py`)
  process.exit(1)
}
console.log('PASS params and input rows the wire does not take are refused unsent with the method or the row, the place and the value cut at 60 characters, the same words in both languages, and what is received keeps its own')
