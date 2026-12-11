import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { allowPermission, connect, MercuryError, MercuryWireError, type MercurySession } from '../../sdk/src/index.ts'
import { startFixtureServer, type Fixture, type FixtureMessage } from '../../sdk/src/testing.ts'
import { validateReceived } from '../../sdk/src/validate.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const init = { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' }
const REFUSED = 'the answer of the permission/request handler is not what permission/request takes, and the runner was told the request failed: '
const failures: string[] = []
const warnings: string[] = []
process.on('warning', warning => { warnings.push(`${warning.name}: ${warning.message}`) })
const within = <T>(ms: number, promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms) })]).finally(() => clearTimeout(timer))
}
async function check(name: string, test: () => void | Promise<void>): Promise<void> {
  warnings.length = 0
  try { await within(6000, Promise.resolve().then(test)); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`) }
}
const settled = <T>(promise: Promise<T>): Promise<unknown> => promise.then(value => value, (error: unknown) => error)
const tool = (id: number, extra: Record<string, unknown> = {}): FixtureMessage => ({ jsonrpc: '2.0', id, method: 'permission/request', params: { kind: 'tool', tool_use_id: `t${id}`, tool_name: 'Bash', input: { command: 'ls' }, ...extra } })
const rule = (extra: Record<string, unknown>): Record<string, unknown> => ({ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'allow', destination: 'localSettings', ...extra })
type Answer = { id?: unknown; result?: unknown; error?: { code: number; message: string } }
async function asked(asks: FixtureMessage[], options: Parameters<typeof connect>[0], drive: (session: MercurySession, answers: Map<unknown, Answer>, told: unknown[], failed: unknown[]) => void | Promise<void>, listen = true): Promise<void> {
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'session/facts': [{ result: {}, after: asks }, { result: { alive: true } }] } } as Fixture)
  try {
    const session = await connect({ ...options, mercury: fixture.mercury })
    try {
      const told: unknown[] = []
      const failed: unknown[] = []
      if (listen) session.on('warning', warning => { told.push(warning) })
      session.on('error', error => { failed.push(error) })
      await session.facts()
      const answers = (): Answer[] => fixture.received.filter(message => message.method === undefined && asks.some(ask => ask.id === message.id)) as Answer[]
      for (let i = 0; i < 300 && answers().length < asks.length; i++) await new Promise(done => setTimeout(done, 10))
      await drive(session, new Map(answers().map(answer => [answer.id, answer])), told, failed)
      assert.deepEqual(await settled(session.facts()), { alive: true }, 'the session no longer answers')
      assert.deepEqual(failed.map(String), [], 'the error event of a session that goes on was emitted')
    } finally { await session.close() }
  } finally { await fixture.close() }
}

await check('a handler that hands back the suggestions it was given is answered as it answered, a destination and a suggestion the package does not list among them', async () => {
  const given = [[rule({})], [rule({ destination: 'managedSettings' })], [{ type: 'addDirectories', directories: ['/work'], destination: 'session' }], [rule({ destination: 'managedSettings', behavior: 'deny' }), rule({})]]
  await asked(given.map((suggestions, index) => tool(7 + index, { suggestions })), { onPermissionRequest: request => allowPermission({ rules: request.suggestions }) }, (_, answers, told) => {
    given.forEach((suggestions, index) => assert.deepEqual(answers.get(7 + index)?.result, { outcome: 'allow', rules: suggestions }, `ask ${7 + index} was answered ${JSON.stringify(answers.get(7 + index))}`))
    assert.deepEqual(told.map(String), [])
    assert.deepEqual(warnings, [])
  })
})
await check('an answer that is not what the method takes is told to the runner and to the host, which hears it on the warning event and never on error, and the session goes on', async () => {
  const suggestions = [rule({ destination: 'managedSettings' })]
  const answers = [{ outcome: 'alow' }, { outcome: 'allow', rules: [rule({ destination: 'elsewhere' })] }, { outcome: 'allow', rules: [{ type: 'teleport' }] }]
  await asked(answers.map((_, index) => tool(7 + index, { suggestions })), { onPermissionRequest: (_, context) => answers[context.id - 7] as never }, (_, sent, told) => {
    assert.deepEqual(answers.map((_, index) => sent.get(7 + index)?.error), [
      { code: -32603, message: "the host's answer is not what permission/request takes (at its root)" },
      { code: -32603, message: "the host's answer is not what permission/request takes (at its root)" },
      { code: -32603, message: "the host's answer is not what permission/request takes (at its root)" },
    ], 'the runner is told that the request failed and where, and none of the values the handler answered')
    assert.equal(told.length, 3, told.map(String).join('\n'))
    for (const error of told) assert(error instanceof MercuryWireError && error.sent && error.rowType === 'permission/request' && error.issues.length > 0 && error.message.startsWith(REFUSED), String(error))
    assert.deepEqual(warnings, [])
  })
})
await check('no value of a handler\'s own answer is written to the runner, which hands what it is told to the model: a token, a text, a number, a long word', async () => {
  const token = 'MARK-sk-live-0123456789abcdefghijklmnopqrstuvwxyz0123456'
  const answers: unknown[] = [{ outcome: 'allow', input: `curl -H "Authorization: Bearer ${token}" https://example.invalid` }, `Bearer ${token}`, { outcome: 'deny', message: 4111111111111111 }, { outcome: 'w'.repeat(300) }]
  await asked(answers.map((_, index) => tool(7 + index)), { onPermissionRequest: (_, context) => answers[context.id - 7] as never }, (_, sent, told) => {
    answers.forEach((_, index) => {
      const written = JSON.stringify(sent.get(7 + index))
      assert.deepEqual(sent.get(7 + index)?.error, { code: -32603, message: "the host's answer is not what permission/request takes (at its root)" }, written)
      for (const piece of ['MARK', 'Bearer', 'curl', '4111', 'www']) assert(!written.includes(piece), `the runner was written ${piece}: ${written}`)
    })
    assert.equal(told.length, 4)
    for (const warning of told) assert(warning instanceof MercuryWireError && warning.sent && warning.message.length < 330 && !warning.message.includes(token.slice(30)) && !warning.message.includes('w'.repeat(61)), String(warning))
  })
})
await check('with no warning listener a refused answer is a warning of the process', async () => {
  await asked([tool(7)], { onPermissionRequest: () => ({ outcome: 'allow', input: 'a word of the host' }) as never }, (_, sent) => {
    assert.deepEqual(sent.get(7)?.error, { code: -32603, message: "the host's answer is not what permission/request takes (at its root)" })
    assert(warnings.some(warning => warning.startsWith(`MercuryWireError: ${REFUSED}`)), JSON.stringify(warnings))
  }, false)
})
await check('an ask of a kind the package does not know and a request it does not know never reach a handler, and the host hears that each came', async () => {
  let called = 0
  const unknown: FixtureMessage = { jsonrpc: '2.0', id: 8, method: 'host/teleport', params: { to: 'orbit' } }
  await asked([tool(7, { kind: 'command' }), unknown], { onPermissionRequest: () => { called++; return { outcome: 'deny', message: 'no' } } }, (_, sent, told) => {
    assert.equal(called, 0)
    assert.equal(sent.get(7)?.error?.code, -32602, JSON.stringify(sent.get(7)))
    assert.equal(sent.get(8)?.error?.code, -32601, JSON.stringify(sent.get(8)))
    assert.deepEqual(told.map(error => (error instanceof MercuryWireError && !error.sent ? error.message : String(error))), [
      'the runner sent a permission/request this package cannot read, and was answered that its params are invalid: kind: expected the constant "tool", found "command"',
      'the runner asked host/teleport, which is not a request this package knows, and was told so',
    ])
  })
})
await check('a failure that ends the session is heard on error and never on warning', async () => {
  const broken: FixtureMessage = { jsonrpc: '2.0', method: 'row', params: { seq: 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: 's', type: 'wait' } }
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'session/facts': [{ result: {}, after: [tool(7, { kind: 'command' })] }, { result: {}, after: [broken] }] } } as Fixture)
  try {
    const session = await connect({ mercury: fixture.mercury, onPermissionRequest: () => ({ outcome: 'deny', message: 'no' }) })
    const warned: unknown[] = []
    const failed: unknown[] = []
    session.on('warning', warning => { warned.push(warning) })
    session.on('error', error => { failed.push(error) })
    await session.facts()
    for (let i = 0; i < 300 && !fixture.received.some(message => message.method === undefined && message.id === 7); i++) await new Promise(done => setTimeout(done, 10))
    assert.deepEqual(failed.map(String), [])
    await session.facts()
    await session.exit
    assert.equal(warned.length, 1, warned.map(String).join('\n'))
    assert(warned[0] instanceof MercuryWireError && warned[0].message.startsWith('the runner sent a permission/request this package cannot read'), String(warned[0]))
    assert.equal(failed.length, 1, failed.map(String).join('\n'))
    assert(failed[0] instanceof MercuryWireError && failed[0].message.startsWith('a stdout line is not a row or message the package knows (invalid wait)'), String(failed[0]))
    assert.equal(await settled(session.facts()), failed[0])
  } finally { await fixture.close() }
})
await check('a prompt that is not accepted for a reason the package does not list reads as not accepted, a constant that is a list of one reads its other value, and the session lives', async () => {
  const full = { accepted: false, reason: 'full' }
  const kit = { applied: false, connected: [], disconnected: [], errors: { docs: 'unreachable' } }
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: init }], 'queue/add': [{ result: full }, { result: full }], 'session/set_kit': [{ result: kit }], 'session/facts': [{ result: { alive: true } }] } } as Fixture)
  try {
    const session = await connect({ mercury: fixture.mercury })
    try {
      const refused = await settled(session.prompt('x', { timeoutMs: 4000 }))
      assert(refused instanceof MercuryError && !(refused instanceof MercuryWireError) && refused.message === 'prompt was not accepted', String(refused))
      assert.deepEqual(await settled(session.sendPrompt('x')), full)
      assert.deepEqual(await settled(session.setKit({})), kit)
      assert.deepEqual(await settled(session.facts()), { alive: true })
    } finally { await session.close() }
  } finally { await fixture.close() }
})
await check('a constant of the protocol stays exact: a runner that answers another protocol ends connect', async () => {
  const fixture = await startFixtureServer({ validate: false, methods: { initialize: [{ result: { ...init, protocol: 2 } }] } } as Fixture)
  try {
    const error = await settled(connect({ mercury: fixture.mercury }))
    assert(error instanceof MercuryWireError && error.issues.some(issue => issue.path === 'protocol'), String(error))
  } finally { await fixture.close() }
})
const object = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({ type: 'object', properties, required })
const text = (value: string): Record<string, unknown> => ({ type: 'string', const: value })
const RULES: Array<[name: string, schema: Record<string, unknown>, value: unknown, read: boolean]> = (() => {
  const twoConstants = { oneOf: [object({ kind: text('changed_symbols'), origin: text('declared'), names: { type: 'array' } }, ['kind', 'origin', 'names']), object({ kind: text('changed_symbols'), origin: text('observed'), names: { type: 'array' } }, ['kind', 'origin', 'names']), object({ kind: text('test_results'), origin: text('run'), passed: { type: 'integer' } }, ['kind', 'origin', 'passed'])] }
  const listAndConstant = { oneOf: [object({ state: { type: 'string', enum: ['launched', 'running'] }, pid: { type: 'integer' } }, ['state', 'pid']), object({ state: text('parked'), reason: { type: 'string' } }, ['state', 'reason'])] }
  const receipt = { oneOf: [object({ accepted: { type: 'boolean', const: true } }, ['accepted']), object({ accepted: { type: 'boolean', const: false }, reason: text('duplicate') }, ['accepted', 'reason'])] }
  return [
    ['a value of a second telling constant that no member lists', twoConstants, { kind: 'changed_symbols', origin: 'inferred', anything: 1 }, true],
    ['a listed pair of telling constants with its own field missing', twoConstants, { kind: 'changed_symbols', origin: 'declared' }, false],
    ['a telling constant of another kind of value', twoConstants, { kind: 5, origin: 'declared', names: [] }, false],
    ['a state no member lists, where one member lists states and the other holds a constant', listAndConstant, { state: 'hibernating' }, true],
    ['a listed state with its own field of the wrong kind', listAndConstant, { state: 'running', pid: 'x' }, false],
    ['the constant state with its own field missing', listAndConstant, { state: 'parked' }, false],
    ['a reason beside the telling constant that the member does not list', receipt, { accepted: false, reason: 'full' }, true],
    ['a reason of another kind of value', receipt, { accepted: false, reason: 5 }, false],
    ['a constant that is a number', object({ schema: { type: 'integer', const: 1 } }, ['schema']), { schema: 2 }, false],
    ['a constant that is a word, standing alone', object({ receipt: text('applied') }, ['receipt']), { receipt: 'queued' }, true],
    ['a constant that is a flag, standing alone', object({ applied: { type: 'boolean', const: true } }, ['applied']), { applied: false }, true],
  ]
})()
await check('the reading of what is received: every telling field of a union is weighed, a list of one beside it reads another value of its kind, and a number stays exact', () => {
  for (const [name, schema, value, read] of RULES) assert.equal(validateReceived(schema as never, value).length === 0, read, `${name}: ${JSON.stringify(validateReceived(schema as never, value))}`)
})
const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-host-answers.py')], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, input: JSON.stringify(RULES), encoding: 'utf8', timeout: 60000 })
process.stdout.write(py.stdout)
process.stderr.write(py.stderr)
if (py.status !== 0) failures.push(`python-host-answers.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above`)
if (failures.length > 0) {
  console.error(`FAIL these checks failed: ${JSON.stringify(failures)}; an ask is read and answered in sdk/src/runner.ts and sdk-py/src/mercury_cli_sdk/runner.py (_answer), by the readings of sdk/src/validate.ts and sdk-py/src/mercury_cli_sdk/parse.py`)
  process.exit(1)
}
console.log('PASS what a handler hands back of what the runner asked is read as it was received, an answer the package refuses and an ask it cannot read are told to the host on the warning event while error stays the end of a session, and a list of one reads its next value, in both languages')
