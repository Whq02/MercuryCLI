import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { connect, MercuryError, MercuryTimeoutError } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow, startFixtureServer, type Fixture, type FixtureMessage } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const envelope = { seq: 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: 'fixture-session' }
const init = { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' }
const uncaught: unknown[] = []
process.on('uncaughtException', error => { uncaught.push(error) })
process.on('unhandledRejection', error => { uncaught.push(error) })
const guard = setTimeout(() => { console.error('FAIL the prompt with no queue in session/facts timed out'); process.exit(1) }, 40000)
const python = spawn(PYTHON, [join(root, 'scripts/sdk/python-facts-without-queue.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, stdio: 'inherit' })
const pythonEnded = new Promise<number | null>((done, failed) => { python.once('error', failed); python.once('close', done) })
const outcome = fixtureOutcomeRow({ answer: 'the answer to another prompt' })
const rows: FixtureMessage[] = [{ jsonrpc: '2.0', method: 'row', params: { ...envelope, type: 'turn', state: 'started', turn_id: outcome.turn_id, message_ids: ['another-prompt'] } }, { jsonrpc: '2.0', method: 'row', params: outcome }]
const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'queue/add': [{ result: { accepted: true }, after: rows }], 'session/facts': [{ result: {} }] } } as Fixture)
let failure: unknown
try {
  const session = await connect({ mercury: fixture.mercury })
  try {
    const started = Date.now()
    const error = await session.prompt('x', { timeoutMs: 9000 }).then(() => undefined, (raised: unknown) => raised)
    assert(!(error instanceof MercuryTimeoutError), `the prompt was still waiting after 9 s: ${String(error)}`)
    assert(error instanceof MercuryError && error.message.includes('neither queued nor in a turn'), `the prompt settled with ${String(error)}`)
    assert(Date.now() - started < 8000, 'the prompt settled only at its own time limit')
    assert.deepEqual(uncaught.map(String), [], 'the host process met an error nothing caught')
  } finally { await session.close() }
} catch (error) { failure = error } finally { await fixture.close() }
const pythonCode = await pythonEnded
clearTimeout(guard)
if (failure !== undefined || pythonCode !== 0) {
  console.error(`FAIL a prompt the runner no longer holds is not settled when session/facts answers with no queue${failure === undefined ? '' : `\n  ${failure instanceof Error ? failure.message : String(failure)}`}${pythonCode === 0 ? '' : '\n  python-facts-without-queue.py failed; its own FAIL line is printed above'}\n  the fold check is #reconcile in sdk/src/runner.ts and _reconcile in sdk-py/src/mercury_cli_sdk/runner.py`)
  process.exit(1)
}
console.log('PASS a prompt the runner no longer holds is settled when session/facts answers with no queue, and nothing reaches the host uncaught')
