import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { connect, MercuryError, MercuryExitError, MercuryOutcomeError, MercuryWireError, run } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow, fixtureSessionRow, startFixtureServer, type FixtureMessage } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')

const envelope = { seq: 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: 'fixture-session' }
const text = { ...envelope, type: 'text', message_id: 'fixture-message', block: 0, text: 'A whole text row.' }
const init = { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' }
const fake = (source: string): string[] => ['node', '-e', source, '--']
const failures: string[] = []
const uncaught: unknown[] = []
const warnings: string[] = []
process.on('uncaughtException', error => { uncaught.push(error) })
process.on('unhandledRejection', error => { uncaught.push(error) })
process.on('warning', warning => { warnings.push(`${warning.name}: ${warning.message}`) })
const within = <T>(ms: number, promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms) })]).finally(() => clearTimeout(timer))
}
async function check(name: string, test: () => Promise<void>): Promise<void> {
  uncaught.length = 0
  warnings.length = 0
  try {
    await within(4000, test())
    await new Promise(done => setTimeout(done, 20))
    assert.deepEqual(uncaught.map(String), [], 'the host process met an error nothing caught')
    console.log(`PASS ${name}`)
  } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const settled = <T>(promise: Promise<T>): Promise<unknown> => promise.then(value => value, (error: unknown) => error)
const boom = (): never => { throw new RangeError('boom') }
const row = (params: unknown): FixtureMessage => ({ jsonrpc: '2.0', method: 'row', params })
const turnRows = (): FixtureMessage[] => {
  const outcome = fixtureOutcomeRow({ answer: 'ok' })
  return [row({ ...envelope, type: 'turn', state: 'started', turn_id: outcome.turn_id }), row(text), row(outcome)]
}

await check('a row listener that throws ends that run with a MercuryError naming the listener, the thrown error as its cause', async () => {
  const fixture = await startFixtureServer({ rows: [fixtureSessionRow(), text, fixtureOutcomeRow({ answer: 'ok' })] })
  try {
    const task = run({ mercury: fixture.mercury, prompt: 'x' })
    task.on('text', boom)
    const error = await settled(task.outcome)
    assert(error instanceof MercuryError && !(error instanceof MercuryWireError), String(error))
    assert.equal(error.message, 'a listener for text raised RangeError: boom')
    assert(error.cause instanceof RangeError)
    assert.equal(task.error, error)
    await task.exit
  } finally { await fixture.close() }
})
await check('a row listener that throws ends that session with the same MercuryError on the prompt, on the error event and on the next request', async () => {
  const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }], 'queue/add': [{ result: { accepted: true }, after: turnRows() }], 'session/facts': [{ result: {} }] } })
  try {
    const session = await connect({ mercury: fixture.mercury })
    const seen: unknown[] = []
    session.on('outcome', boom)
    session.on('error', error => { seen.push(error) })
    const error = await settled(session.prompt('x', { timeoutMs: 5000 }))
    assert(error instanceof MercuryError && !(error instanceof MercuryWireError), String(error))
    assert.equal(error.message, 'a listener for outcome raised RangeError: boom')
    assert(error.cause instanceof RangeError)
    assert.deepEqual(seen, [error])
    assert.equal(await settled(session.facts()), error)
    await session.close()
  } finally { await fixture.close() }
})
await check('a listener that throws one of the package\'s own errors ends the run or session with that error unchanged', async () => {
  const failed = await startFixtureServer({ rows: [fixtureSessionRow(), fixtureOutcomeRow({ status: 'failed', error: { message: 'The model failed', class: 'server' } })] })
  try {
    const task = run({ mercury: failed.mercury, prompt: 'x' })
    let thrown: MercuryOutcomeError | undefined
    task.on('outcome', outcome => { thrown = new MercuryOutcomeError(outcome); throw thrown })
    const error = await settled(task.outcome)
    assert(thrown !== undefined && error === thrown && thrown.cause === undefined, String(error))
    await task.exit
  } finally { await failed.close() }
  const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }], 'queue/add': [{ result: { accepted: true }, after: turnRows() }] } })
  try {
    const session = await connect({ mercury: fixture.mercury })
    let thrown: MercuryOutcomeError | undefined
    session.on('outcome', outcome => { thrown = new MercuryOutcomeError(outcome); throw thrown })
    const error = await settled(session.prompt('x', { timeoutMs: 5000 }))
    assert(thrown !== undefined && error === thrown, String(error))
    await session.close()
  } finally { await fixture.close() }
})
await check('a stderr, end or error listener that throws is a warning and the run or session still settles', async () => {
  const rows = `process.stderr.write('a warning line\\n');console.log(${JSON.stringify(JSON.stringify(fixtureSessionRow()))});console.log(${JSON.stringify(JSON.stringify(fixtureOutcomeRow({ answer: 'ok' })))})`
  const task = run({ mercury: fake(rows), prompt: 'x', onStderr: boom })
  task.on('stderr', boom)
  task.on('end', boom)
  const outcome = await settled(task.outcome)
  assert.equal((outcome as { status?: string }).status, 'completed', String(outcome))
  assert.equal((await task.exit).code, 0)
  assert(task.stderr.includes('a warning line'))
  const broken = run({ mercury: fake('process.exit(3)'), prompt: 'x' })
  broken.on('error', boom)
  const error = await settled(broken.outcome)
  assert(error instanceof MercuryExitError && error.exit?.code === 3, String(error))
  const leaving = `process.stdin.once('data',chunk=>{const id=JSON.parse(String(chunk).split('\\n')[0]).id;console.log(JSON.stringify({jsonrpc:'2.0',id,result:${JSON.stringify(init)}}));process.stderr.write('leaving\\n');setTimeout(()=>process.exit(3),100)})`
  const session = await connect({ mercury: fake(leaving), onStderr: boom })
  session.on('stderr', boom)
  session.on('error', boom)
  assert.equal((await session.exit).code, 3)
  await new Promise(done => setTimeout(done, 20))
  for (const type of ['stderr', 'end', 'error']) assert(warnings.includes(`MercuryError: a listener for ${type} raised RangeError: boom`), `no warning names the ${type} listener: ${JSON.stringify(warnings)}`)
})
const later = async (): Promise<never> => { await Promise.resolve(); throw new RangeError('boom') }
const slowly = (lines: unknown[], thenAfterMs: number, last: unknown): string[] => fake(`for (const line of ${JSON.stringify(lines.map(line => JSON.stringify(line)))}) console.log(line);setTimeout(() => console.log(${JSON.stringify(JSON.stringify(last))}), ${thenAfterMs})`)
await check('an async row listener is run, and one that rejects ends that run with the MercuryError a throw gives', async () => {
  let ran = 0
  const calm = run({ mercury: slowly([fixtureSessionRow(), text], 50, fixtureOutcomeRow({ answer: 'ok' })), prompt: 'x' })
  calm.on('text', async () => { await Promise.resolve(); ran++ })
  assert.equal(((await settled(calm.outcome)) as { status?: string }).status, 'completed')
  assert.equal(ran, 1)
  for (const listener of [later, () => ({ then: (_: unknown, reject: (error: unknown) => void) => { reject(new RangeError('boom')) } })]) {
    const task = run({ mercury: slowly([fixtureSessionRow(), text], 2000, fixtureOutcomeRow({ answer: 'ok' })), prompt: 'x' })
    task.on('text', listener)
    const error = await settled(task.outcome)
    assert(error instanceof MercuryError && !(error instanceof MercuryWireError), String(error))
    assert.equal(error.message, 'a listener for text raised RangeError: boom')
    assert(error.cause instanceof RangeError)
    assert.equal(task.error, error)
    await task.exit
  }
})
await check('an async row listener that rejects ends that session: the prompt, the error event and the next request carry the same MercuryError', async () => {
  const opened = row({ ...envelope, type: 'turn', state: 'started', turn_id: fixtureOutcomeRow().turn_id })
  const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }], 'queue/add': [{ result: { accepted: true }, after: [opened, row(text)] }] } })
  try {
    const session = await connect({ mercury: fixture.mercury })
    const seen: unknown[] = []
    session.on('text', later)
    session.on('error', error => { seen.push(error) })
    const error = await settled(session.prompt('x', { timeoutMs: 5000 }))
    assert(error instanceof MercuryError && error.message === 'a listener for text raised RangeError: boom' && error.cause instanceof RangeError, String(error))
    assert.deepEqual(seen, [error])
    assert.equal(await settled(session.facts()), error)
    await session.close()
  } finally { await fixture.close() }
})
await check('an async stderr, end or error listener that rejects, and one that rejects after its run has ended, is a warning', async () => {
  const rows = `process.stderr.write('a warning line\\n');console.log(${JSON.stringify(JSON.stringify(fixtureSessionRow()))});console.log(${JSON.stringify(JSON.stringify(fixtureOutcomeRow({ answer: 'ok' })))})`
  const task = run({ mercury: fake(rows), prompt: 'x', onStderr: later })
  task.on('stderr', later)
  task.on('end', later)
  task.on('outcome', async () => { await new Promise(done => setTimeout(done, 150)); throw new RangeError('late') })
  assert.equal(((await settled(task.outcome)) as { status?: string }).status, 'completed')
  assert.equal((await task.exit).code, 0)
  const broken = run({ mercury: fake('process.exit(3)'), prompt: 'x' })
  broken.on('error', later)
  assert((await settled(broken.outcome)) instanceof MercuryExitError)
  await new Promise(done => setTimeout(done, 250))
  for (const words of ['a listener for stderr raised RangeError: boom', 'a listener for end raised RangeError: boom', 'a listener for error raised RangeError: boom', 'a listener for outcome raised RangeError: late']) assert(warnings.includes(`MercuryError: ${words}`), `no warning reads "${words}": ${JSON.stringify(warnings)}`)
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-listeners.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-listeners.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; listeners are called in sdk/src/lifecycle.ts (callListeners) from sdk/src/client.ts and sdk/src/runner.ts, and in sdk-py/src/mercury_cli_sdk/client.py (call_listeners)`)
  process.exit(1)
}
console.log('PASS a listener that throws, or whose promise or coroutine fails, ends its run or session with a MercuryError, the package\'s own error unchanged, and a stderr, end or error listener, or one that fails after the end, is a warning; nothing reaches the host process uncaught, in both languages')
