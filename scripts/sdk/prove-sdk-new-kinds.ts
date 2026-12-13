import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertCompleted, connect, isRetryableOutcome, MercuryOutcomeError, MercuryRefusal, MercuryWireError, outcomeFailed, parseRow, rowOf, run, validate, type StreamRow } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow, fixtureSessionRow, startFixtureServer, type FixtureMessage } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const envelope = { seq: 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: 'fixture-session' }
const init = { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' }
const failures: string[] = []
const within = <T>(ms: number, promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms) })]).finally(() => clearTimeout(timer))
}
async function check(name: string, test: () => Promise<void>): Promise<void> {
  try { await within(8000, test()); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
async function rowsOf(extra: StreamRow | FixtureMessage): Promise<{ rows: StreamRow[]; settled: unknown }> {
  const fixture = await startFixtureServer({ validate: false, rows: [fixtureSessionRow(), extra, fixtureOutcomeRow({ answer: 'ok' })] })
  try {
    const task = run({ mercury: fixture.mercury, prompt: 'x' })
    const settled = await task.outcome.then(row => row, (error: unknown) => error)
    await task.exit
    return { rows: task.rows, settled }
  } finally { await fixture.close() }
}
async function outcomeOf(outcome: StreamRow | FixtureMessage): Promise<unknown> {
  const fixture = await startFixtureServer({ validate: false, rows: [fixtureSessionRow(), outcome] })
  try { return await run({ mercury: fixture.mercury, prompt: 'x' }).outcome.then(row => row, (error: unknown) => error) } finally { await fixture.close() }
}
const words = (value: unknown): string => (value instanceof Error ? `${value.constructor.name}: ${value.message}` : JSON.stringify(value))

await check('a row type the package does not know is delivered as unknown_row and the run completes', async () => {
  const { rows, settled } = await rowsOf({ ...envelope, type: 'plan_update', entries: [] })
  assert.deepEqual(rows.map(row => row.type), ['session', 'unknown_row', 'outcome'], words(settled))
})
await check('the close row an older Mercury sends at its end, which this package no longer names, is delivered as unknown_row and the run completes', async () => {
  const { rows, settled } = await rowsOf({ ...envelope, type: 'close', state: 'stored', note_chars: 1649 })
  assert.deepEqual(rows.map(row => row.type), ['session', 'unknown_row', 'outcome'], words(settled))
  assert.equal((rows[1] as unknown as { original_type: string }).original_type, 'close')
})
await check('leave() reads the answer of this Mercury, whose note is always none, and the answer of an older Mercury, which may name a stored note and its length', async () => {
  const answers = [{ ledger: 'closed', note: 'none' }, { note: 'stored', ledger: 'closed', noteChars: 1649 }]
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'session/leave': answers.map(result => ({ result })) } })
  try {
    const session = await connect({ mercury: fixture.mercury })
    try {
      for (const answer of answers) assert.deepEqual(await session.leave(), answer)
    } finally { await session.close() }
  } finally { await fixture.close() }
})
await check('a known row with a field the package does not know is delivered whole', async () => {
  const { rows, settled } = await rowsOf({ ...envelope, type: 'wait', state: 'retry', warmth: 3 })
  assert.deepEqual(rows.map(row => row.type), ['session', 'wait', 'outcome'], words(settled))
  assert.equal((rows[1] as unknown as { warmth: number }).warmth, 3)
})
await check('a known row whose kind has a member the package does not list is delivered and the run completes', async () => {
  for (const extra of [{ ...envelope, type: 'wait', state: 'warming' }, { ...envelope, type: 'tool_result', call_id: 'c1', status: 'deferred', output: '' }, { ...envelope, type: 'tool_update', call_id: 'c1', tick: 1, source: 'probe' }]) {
    const { rows, settled } = await rowsOf(extra)
    assert.deepEqual(rows.map(row => row.type), ['session', extra.type, 'outcome'], `${JSON.stringify(extra)} ended the run: ${words(settled)}`)
    assert.deepEqual(rows[1], extra)
    assert.equal(rowOf(extra).ok, true, `rowOf refuses ${JSON.stringify(extra)}`)
    assert.equal(parseRow(JSON.stringify(extra)).ok, true, `parseRow refuses ${JSON.stringify(extra)}`)
  }
})
await check('an outcome whose status, error class or stop word the package does not list settles the run with that outcome: not completed, not retryable, and refused alone still raises a refusal', async () => {
  const deferred = await outcomeOf(fixtureOutcomeRow({ status: 'deferred' as never }))
  assert.equal((deferred as { status?: string }).status, 'deferred', words(deferred))
  assert.throws(() => assertCompleted(deferred as never), MercuryOutcomeError)
  assert.equal(outcomeFailed(deferred as never), true)
  const refused = await outcomeOf(fixtureOutcomeRow({ status: 'refused', error: { message: 'Unknown command', class: 'command' } }))
  assert(refused instanceof MercuryRefusal, words(refused))
  const quota = await outcomeOf(fixtureOutcomeRow({ status: 'failed', error: { message: 'Quota exhausted', class: 'quota' as never } }))
  assert.equal((quota as { error?: { class?: string } }).error?.class, 'quota', words(quota))
  assert.equal(isRetryableOutcome(quota as never), false)
  const stopped = await outcomeOf(fixtureOutcomeRow({ answer: 'ok', stop: 'guardrail' as never }))
  assert.equal((stopped as { stop?: string }).stop, 'guardrail', words(stopped))
})
await check('a hosted session reads a member it does not list, stays open, and settles a prompt with a status it does not list', async () => {
  const outcome = fixtureOutcomeRow({ answer: 'first' })
  const turn = { ...envelope, type: 'turn', state: 'started', turn_id: outcome.turn_id }
  const row = (params: unknown): FixtureMessage => ({ jsonrpc: '2.0', method: 'row', params })
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'queue/add': [{ result: { accepted: true }, after: [row({ ...envelope, type: 'wait', state: 'warming' }), row(turn), row(outcome)] }, { result: { accepted: true }, after: [row({ ...turn, turn_id: 'fixture-turn-2' }), row(fixtureOutcomeRow({ status: 'deferred' as never, turn_id: 'fixture-turn-2' }))] }], 'session/facts': [{ result: {} }] } })
  try {
    const session = await connect({ mercury: fixture.mercury })
    try {
      const settled = await session.prompt('hello', { timeoutMs: 5000 }).then(row => row, (error: unknown) => error)
      assert.equal((settled as { answer?: string }).answer, 'first', words(settled))
      assert.deepEqual(await session.facts(), {})
      const deferred = await session.prompt('again', { timeoutMs: 5000 }).then(row => row, (error: unknown) => error)
      assert.equal((deferred as { status?: string }).status, 'deferred', words(deferred))
    } finally { await session.close() }
  } finally { await fixture.close() }
})
await check('connect and a request read an answer with a member the package does not list', async () => {
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: { ...init, file_checkpoints: { capture: true, source: 'policy' } } }], 'session/set_mode': [{ result: { mode: 'orbit' } }] } })
  try {
    const session = await connect({ mercury: fixture.mercury }).then(open => open, (error: unknown) => error)
    assert(!(session instanceof Error), `connect refused the initialize answer: ${words(session)}`)
    const open = session as Awaited<ReturnType<typeof connect>>
    try {
      assert.equal(open.fileCheckpoints?.source, 'policy')
      const mode = await open.setMode('default').then(result => result, (error: unknown) => error)
      assert.deepEqual(mode, { mode: 'orbit' }, words(mode))
    } finally { await open.close() }
  } finally { await fixture.close() }
})
await check('an ask in a mode, or with a suggestion, the package does not list reaches the handler; a known suggestion with a broken shape is still refused', async () => {
  const ask = (id: number, params: Record<string, unknown>): FixtureMessage => ({ jsonrpc: '2.0', id, method: 'permission/request', params: { kind: 'tool', tool_use_id: `t${id}`, tool_name: 'Write', input: {}, ...params } })
  const asks = [ask(7, { mode: 'orbit' }), ask(8, { suggestions: [{ type: 'addDirectories', directories: ['/work'], destination: 'session' }] }), ask(9, { suggestions: [{ type: 'setMode', destination: 'session' }] })]
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'session/facts': [{ result: {}, after: asks }] } })
  try {
    const seen: Array<{ id: string; mode?: string; suggestion?: string }> = []
    const session = await connect({ mercury: fixture.mercury, onPermissionRequest: request => { seen.push({ id: request.tool_use_id, mode: request.mode, suggestion: request.suggestions?.[0]?.type }); return { outcome: 'deny', message: 'no' } } })
    try {
      await session.facts()
      const answers = (): FixtureMessage[] => fixture.received.filter(message => message.method === undefined && [7, 8, 9].includes(message.id as number))
      for (let i = 0; i < 200 && answers().length < 3; i++) await new Promise(done => setTimeout(done, 10))
      const answer = (id: number) => answers().find(message => message.id === id) as { result?: unknown; error?: { code: number } } | undefined
      assert.deepEqual(answer(7)?.result, { outcome: 'deny', message: 'no' }, `the ask in mode "orbit" was answered ${JSON.stringify(answer(7))}`)
      assert.deepEqual(answer(8)?.result, { outcome: 'deny', message: 'no' }, `the ask with an "addDirectories" suggestion was answered ${JSON.stringify(answer(8))}`)
      assert.equal(answer(9)?.error?.code, -32602, `the setMode suggestion without a mode was answered ${JSON.stringify(answer(9))}`)
      assert.deepEqual(seen, [{ id: 't7', mode: 'orbit', suggestion: undefined }, { id: 't8', mode: undefined, suggestion: 'addDirectories' }])
    } finally { await session.close() }
  } finally { await fixture.close() }
})
await check('a row whose shape is broken still ends the run with the path of the fault', async () => {
  const missing = await rowsOf({ ...envelope, type: 'wait' })
  assert(missing.settled instanceof MercuryWireError && missing.settled.issues.some(issue => issue.path === 'state'), words(missing.settled))
  const mistyped = await outcomeOf({ ...fixtureOutcomeRow(), status: 5 })
  assert(mistyped instanceof MercuryWireError && mistyped.issues.some(issue => issue.path === 'status'), words(mistyped))
  assert.equal(rowOf({ ...envelope, type: 'wait' }).ok, false)
})
await check('what the host sends is still held to the lists: a request, an input row and an answer to an ask', async () => {
  const ask: FixtureMessage = { jsonrpc: '2.0', id: 7, method: 'permission/request', params: { kind: 'tool', tool_use_id: 't7', tool_name: 'Write', input: {} } }
  const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }], 'session/facts': [{ result: {}, after: [ask] }] } })
  try {
    const session = await connect({ mercury: fixture.mercury, onPermissionRequest: () => ({ outcome: 'maybe' }) as never })
    try {
      await assert.rejects(session.request('mcp/action', { name: 'docs', action: 'explode' as never }), MercuryWireError)
      await assert.rejects(session.send({ type: 'prompt', content: 'x', priority: 'urgent' as never }), MercuryWireError)
      await session.facts()
      const answer = (): { error?: { code: number } } | undefined => fixture.received.find(message => message.method === undefined && message.id === 7) as never
      for (let i = 0; i < 200 && answer() === undefined; i++) await new Promise(done => setTimeout(done, 10))
      assert.equal(answer()?.error?.code, -32603, `the answer { outcome: "maybe" } was sent as ${JSON.stringify(answer())}`)
      assert.deepEqual(fixture.received.filter(message => message.method === 'mcp/action' || message.method === 'queue/add'), [])
    } finally { await session.close() }
  } finally { await fixture.close() }
})
await check('a fixture is still held to the lists before it listens', async () => {
  await assert.rejects(startFixtureServer({ rows: [fixtureSessionRow(), { ...envelope, type: 'wait', state: 'warming' }] }), /invalid fixture row/)
  await assert.rejects(startFixtureServer({ methods: { 'session/set_mode': [{ result: { mode: 'orbit' } }] } }), /invalid fixture result/)
})
await check('a fixture server outlives a connection that is reset, as a process ended on Windows leaves it, and answers the next session', async () => {
  const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }] } })
  const raised: unknown[] = []
  const raise = (error: unknown): void => { raised.push(error) }
  process.on('uncaughtException', raise)
  try {
    const socket = createConnection(Number(/net\.connect\((\d+),/.exec(fixture.mercury[2] ?? '')?.[1]), '127.0.0.1')
    await once(socket, 'connect')
    socket.resetAndDestroy()
    const session = await connect({ mercury: fixture.mercury })
    await session.close()
    assert.deepEqual(raised.map(words), [])
  } finally { process.off('uncaughtException', raise); await fixture.close() }
})
const faults: Array<[schema: Record<string, unknown>, value: unknown]> = [
  [{ type: 'string' }, 5], [{ type: ['string', 'null'] }, 5], [{ const: 'a' }, 'b'], [{ type: 'string', enum: ['a', 'b'] }, 'c'], [{ type: 'string', minLength: 2 }, 'x'], [{ type: 'string', maxLength: 1 }, 'xyz'],
  [{ type: 'integer', minimum: 1, maximum: 3 }, 0], [{ type: 'number', maximum: 3 }, 4.5], [{ type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 }, 1], [{ type: 'number', exclusiveMinimum: 0 }, 0],
  [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a', 'b'], additionalProperties: false }, { a: 1, c: 2 }],
  [{ type: 'object', propertyNames: { type: 'string', maxLength: 1 }, additionalProperties: { type: 'integer' } }, { ab: 'x' }],
  [{ type: 'array', items: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] } }, [{ n: 1 }, { n: 'two' }, {}]],
  [{ oneOf: [{ type: 'object', properties: { type: { type: 'string', const: 'a' }, n: { type: 'integer' } }, required: ['type', 'n'] }, { type: 'object', properties: { type: { type: 'string', const: 'b' } }, required: ['type'] }] }, { type: 'a' }],
  [{ anyOf: [{ type: 'string' }, { type: 'null' }] }, 5],
]
const scratch = mkdtempSync(join(tmpdir(), 'sdk-new-kinds-'))
try {
  const read = faults.map(([schema, value]) => ({ schema, value, issues: validate(schema as never, value) }))
  assert(read.every(fault => fault.issues.length > 0), 'every fault of the table is an issue in TypeScript')
  writeFileSync(join(scratch, 'faults.json'), JSON.stringify(read))
  const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-new-kinds.py'), join(scratch, 'faults.json')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
  process.stdout.write(py.stdout)
  process.stderr.write(py.stderr)
  if (py.status !== 0) failures.push(`python-new-kinds.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
} finally { rmSync(scratch, { recursive: true, force: true }) }
assert.deepEqual(failures, [], `these checks failed: ${JSON.stringify(failures)}; the reading of received rows, results and asks is in sdk/src/validate.ts, sdk/src/parse.ts, sdk/src/runner.ts and sdk-py/src/mercury_cli_sdk/parse.py, runner.py`)
console.log('PASS a kind that gains a member, in a row, an outcome, a result or an ask, is read by both languages; a broken shape, what the host sends and a fixture are still held to the lists, and a fault reads the same words in both')
