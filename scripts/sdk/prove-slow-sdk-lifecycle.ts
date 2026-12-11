import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PYTHON } from './runtime.ts'
import * as sdk from '../../sdk/src/index.ts'
import { connect, run, MercuryError, MercuryExitError, MercurySpawnError, MercuryUsageError } from '../../sdk/src/index.ts'
import { fixtureSessionRow, fixtureTurn, startFixtureServer } from '../../sdk/src/testing.ts'

const root = resolve(import.meta.dir, '../..')
const fake = (source: string) => ['node', '-e', source, '--']
const init = { protocol: 1, runner: { version: 'fixture', pid: 1 }, session_id: 's' }
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const failures: string[] = []
async function check(name: string, test: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const ceiling = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no answer within 20 s')), 20000) })
  try { await Promise.race([test(), ceiling]); console.log(`PASS ${name}`) } catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error}`) } finally { clearTimeout(timer) }
}
const scratch = mkdtempSync(join(tmpdir(), 'sdk-lifecycle-'))
const unready = (['interrupt()', 'an aborted signal'] as const).map(road => {
  const task = run({ mercury: fake('setInterval(()=>{},1000)'), prompt: 'x', ...(road === 'interrupt()' ? {} : { signal: AbortSignal.abort() }) })
  if (road === 'interrupt()') task.interrupt()
  return { road, task }
})
try {
  await check('a missing working directory is named, not blamed on the executable', async () => {
    const missing = join(scratch, 'no-such-dir')
    await assert.rejects(run({ mercury: fake('process.exit(0)'), cwd: missing, prompt: 'x' }).outcome, (e: unknown) => e instanceof MercurySpawnError && e.message.includes(`the working directory does not exist: ${missing}`))
    await assert.rejects(connect({ mercury: fake('process.exit(0)'), cwd: missing }), (e: unknown) => e instanceof MercurySpawnError && e.message.includes('the working directory does not exist'))
  })
  await check('an executable that is not there points at the install and the mercury option', async () => {
    await assert.rejects(run({ mercury: 'mercury-sdk-no-such-binary-proof', prompt: 'x' }).outcome, (e: unknown) => e instanceof MercurySpawnError && e.message.includes('https://mercury-cli.ai') && e.message.includes('mercury option'))
  })
  await check('the runner door classifies exits like the run door and says which door it was', async () => {
    await assert.rejects(connect({ mercury: fake("process.stderr.write(\"error: unknown option '--x'\\n\");process.exit(2)") }), (e: unknown) => e instanceof MercuryUsageError && e.door === 'runner' && e.message === "error: unknown option '--x'")
    await assert.rejects(connect({ mercury: fake("process.stderr.write('boot failure: cannot open the store\\n');process.exit(1)") }), (e: unknown) => e instanceof MercuryExitError && e.door === 'runner' && e.message === 'mercury runner exited 1 before the session was closed: boot failure: cannot open the store')
    const task = run({ mercury: fake('process.exit(3)'), prompt: 'x' })
    await assert.rejects(task.outcome, (e: unknown) => e instanceof MercuryExitError && e.door === 'run' && e.message === 'mercury run exited 3 before an outcome row')
    await task.exit
    const unfed = run({ mercury: fake("process.stdin.resume();process.stdin.on('end',()=>process.exit(1))"), input: 'rows' })
    unfed.closeInput()
    await assert.rejects(unfed.outcome, (e: unknown) => e instanceof MercuryExitError && e.message === 'mercury run exited 1 before an outcome row: no input row was sent before stdin was closed')
  })
  await check('MercuryRun.close() and await using end a streaming run', async () => {
    const fixture = await startFixtureServer({ rows: [], inputCount: 1 })
    try {
      const task = run({ mercury: fixture.mercury, input: 'rows' })
      await task.sendPrompt('one')
      await task.close()
      assert.equal(task.child.exitCode !== null || task.child.signalCode !== null, true)
      {
        await using disposable = run({ mercury: fixture.mercury, input: 'rows' })
        await disposable.sendPrompt('two')
      }
      assert.equal(fixture.received.length, 2)
    } finally { await fixture.close() }
  })
  await check('prompt() takes an AbortSignal, timeoutMs and interruptOnAbort: a timed-out wait releases the session and optionally sends turn/interrupt', async () => {
    const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }], 'queue/add': [{ result: { accepted: true } }, { result: { accepted: true } }, { result: { accepted: true } }, { result: { accepted: true } }], 'turn/interrupt': [{ result: { interrupted: true } }, { result: { interrupted: true } }] } })
    try {
      const session = await connect({ mercury: fixture.mercury })
      try {
        await assert.rejects(session.prompt('never answered', { signal: AbortSignal.timeout(50) }), (e: unknown) => e instanceof MercuryError && e.message === 'prompt: cancelled')
        assert.equal(fixture.received.some(m => m.method === 'turn/interrupt'), false)
        await assert.rejects(session.prompt('pre-aborted', { signal: AbortSignal.abort() }), (e: unknown) => e instanceof MercuryError && e.message === 'prompt: cancelled')
        await assert.rejects(session.prompt('timed out', { timeoutMs: 50 }), (e: unknown) => e instanceof sdk.MercuryTimeoutError && e.message === 'prompt: no answer within 50 ms; check the runner before retrying or increase the timeout')
        assert.equal(fixture.received.some(m => m.method === 'turn/interrupt'), false)
        await assert.rejects(session.prompt('abort with interrupt', { signal: AbortSignal.timeout(50), interruptOnAbort: true }), (e: unknown) => e instanceof MercuryError && e.message === 'prompt: cancelled')
        await assert.rejects(session.prompt('timeout with interrupt', { timeoutMs: 50, interruptOnAbort: true }), (e: unknown) => e instanceof sdk.MercuryTimeoutError && e.message === 'prompt: no answer within 50 ms; check the runner before retrying or increase the timeout')
        for (let i = 0; i < 20 && fixture.received.filter(m => m.method === 'turn/interrupt').length < 2; i++) await sleep(10)
        assert.equal(fixture.received.filter(m => m.method === 'turn/interrupt').length, 2)
      } finally { await session.close() }
    } finally { await fixture.close() }
  })
  await check('connect() takes an AbortSignal: a runner that never answers initialize is cancelled and ended, and an abort after connecting closes the session', async () => {
    const silent = fake('process.stdin.resume()')
    const started = Date.now()
    await assert.rejects(connect({ mercury: silent, signal: AbortSignal.timeout(100) }), (e: unknown) => e instanceof MercuryError && e.message === 'initialize: cancelled')
    assert(Date.now() - started < 5000, 'the cancelled boot must end without waiting on an escalation')
    await assert.rejects(connect({ mercury: silent, signal: AbortSignal.abort() }), (e: unknown) => e instanceof MercuryError && e.message === 'initialize: cancelled')
    const fixture = await startFixtureServer({ methods: { initialize: [{ result: init }] } })
    try {
      const controller = new AbortController()
      const session = await connect({ mercury: fixture.mercury, signal: controller.signal })
      controller.abort()
      assert.equal((await session.exit).code, 0)
    } finally { await fixture.close() }
  })
  await check('an interrupt the package sent settles as an interrupted outcome when the child dies by the signal before writing one (the Windows shape); a signal the package did not send, and terminate(), stay errors', async () => {
    const session = fixtureSessionRow({ session_id: 'interrupt-session' })
    const [turn] = fixtureTurn({ session_id: 'interrupt-session', turn: 2, turn_id: 'turn-two' })
    const step = { type: 'step', seq: 3, timestamp: '2000-01-01T00:00:00.000Z', session_id: 'interrupt-session', message_id: 'm1', model: 'fixture-model', usage: { input_tokens: 25, cached_input_tokens: 2, cache_write_input_tokens: 1, output_tokens: 4 } }
    assert(sdk.rowOf(step).ok && sdk.rowOf(turn).ok, 'fixture step or turn row failed sdk.rowOf validation in sdk/src/parse.ts')
    const idle = (rows: unknown[], onSigint = '') => fake(`${rows.map(row => `console.log(${JSON.stringify(JSON.stringify(row))})`).join(';')};${onSigint};setInterval(()=>{},1000)`)
    const first = run({ mercury: idle([session]), prompt: 'x' })
    await first.session; assert.equal(first.interrupt(), true)
    const outcome = await first.outcome
    assert.equal(outcome.status, 'interrupted'); assert.deepEqual(outcome.error, { message: 'Interrupted', class: 'interrupt' })
    const exit = await first.exit
    assert(exit.signal === 'SIGINT' || exit.code === 130, JSON.stringify(exit))
    assert.equal(first.rows.at(-1), outcome); assert.equal(first.error, null); assert.equal(outcome.seq, 2); assert.equal(outcome.session_id, 'interrupt-session'); assert.equal(outcome.turn, 1); assert.equal(outcome.steps, 0)
    const folded = run({ mercury: idle([session, { ...turn, seq: 2, turn: 2 }, step]), prompt: 'x' })
    const seen: string[] = []; folded.on('outcome', row => seen.push(row.status))
    const iterated: string[] = []; const iteration = (async () => { for await (const row of folded) iterated.push(row.type) })()
    while (!folded.rows.some(row => row.type === 'step')) await sleep(10)
    folded.interrupt()
    const synthesized = await folded.outcome; await iteration
    assert.equal(synthesized.turn, 2); assert.equal(synthesized.turn_id, 'turn-two'); assert.equal(synthesized.steps, 1); assert.equal(synthesized.seq, 4)
    assert.deepEqual(synthesized.usage, { input_tokens: 25, cached_input_tokens: 2, cache_write_input_tokens: 1, output_tokens: 4 }); assert.deepEqual(synthesized.models, { 'fixture-model': { input_tokens: 25, cached_input_tokens: 2, cache_write_input_tokens: 1, output_tokens: 4, web_searches: 0 } })
    assert(synthesized.wall_ms >= 0, `synthesized interrupted outcome wall_ms was negative (${synthesized.wall_ms}) in sdk/src/client.ts`); assert.deepEqual(seen, ['interrupted']); assert.deepEqual(iterated, ['session', 'turn', 'step', 'outcome'])
    assert(sdk.rowOf(synthesized).ok, 'the synthesized row is a valid outcome row')
    const exiting = run({ mercury: idle([session], "process.on('SIGINT',()=>process.exit(130))"), prompt: 'x' })
    await exiting.session; exiting.interrupt()
    assert.equal((await exiting.outcome).status, 'interrupted', 'a child that exits 130 on the interrupt without an outcome row settles the same way')
    const controller = new AbortController()
    const aborted = run({ mercury: idle([session]), prompt: 'x', signal: controller.signal })
    await aborted.session; controller.abort()
    assert.equal((await aborted.outcome).status, 'interrupted', 'the signal option takes the same road')
    const foreign = run({ mercury: idle([session]), prompt: 'x' })
    await foreign.session; process.kill(foreign.child.pid!, 'SIGINT')
    await assert.rejects(foreign.outcome, (e: unknown) => e instanceof MercuryExitError && (process.platform === 'win32' ? e.exit?.signal === null : e.message === 'mercury run ended by SIGINT before an outcome row'))
    const terminated = run({ mercury: idle([session]), prompt: 'x' })
    await terminated.session; terminated.terminate()
    await assert.rejects(terminated.outcome, (e: unknown) => e instanceof MercuryExitError && e.message === 'mercury run ended by SIGTERM before an outcome row')
  })
  await check('a host that exits terminates the children it still has', async () => {
    const built = spawnSync('node', [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'sdk/tsconfig.json')], { encoding: 'utf8', timeout: 120000 })
    assert.equal(built.status, 0, built.stdout + built.stderr)
    const host = join(scratch, 'host.mjs')
    writeFileSync(host, `import { run, MercurySession } from ${JSON.stringify(pathToFileURL(join(root, 'sdk/dist/index.js')).href)}
const child = ['node', '-e', "process.stdin.resume();setInterval(()=>{},1000)", '--']
const task = run({ mercury: child, input: 'rows' })
const session = new MercurySession({ mercury: child })
console.log(task.child.pid, session.child.pid)
setTimeout(() => process.exit(0), 200)
`)
    const result = spawnSync('node', [host], { encoding: 'utf8', timeout: 20000 })
    assert.equal(result.status, 0, result.stderr)
    const pids = result.stdout.trim().split(/\s+/).map(Number)
    assert.equal(pids.length, 2)
    for (let i = 0; i < 40 && pids.some(alive); i++) await sleep(50)
    assert.deepEqual(pids.filter(alive), [], 'children outlived the host')
  })
  await check('maxRows caps retained rows while preserving the session row, clearRows() empties buffers, and a shared AbortSignal emits no MaxListenersExceededWarning', async () => {
    const sRow = fixtureSessionRow({ seq: 1 })
    const deltas = Array.from({ length: 18 }, (_, i) => ({ type: 'text_delta' as const, seq: i + 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: sRow.session_id, message_id: 'm1', block: 0, text: `d${i}` }))
    const [, outRow] = fixtureTurn({ seq: 20 })
    const rows = [sRow, ...deltas, outRow]
    const fixture = await startFixtureServer({ rows, methods: { initialize: Array.from({ length: 16 }, () => ({ result: init })), 'queue/add': [{ result: { accepted: true }, after: rows.map(params => ({ jsonrpc: '2.0', method: 'row', params })) }] } })
    try {
      const task = run({ mercury: fixture.mercury, prompt: 'x', maxRows: 5 })
      await task.outcome
      assert.equal(task.rows.length, 5)
      assert.equal(task.rows[0]?.type, 'session')
      assert.deepEqual(task.rows.map(r => r.seq), [1, 17, 18, 19, 20])
      task.clearRows()
      assert.equal(task.rows.length, 0)
      const session = await connect({ mercury: fixture.mercury, maxRows: 5 })
      try {
        await session.prompt('x')
        assert.equal(session.rows.length, 5)
        assert.equal(session.rows[0]?.type, 'session')
        assert.deepEqual(session.rows.map(r => r.seq), [1, 17, 18, 19, 20])
        session.clearRows()
        assert.equal(session.rows.length, 0)
      } finally { await session.close() }
      const warnings: string[] = []
      const onWarning = (w: Error) => { if (w.name === 'MaxListenersExceededWarning') warnings.push(w.message) }
      process.on('warning', onWarning)
      const shared = new AbortController()
      try {
        const fleet = await Promise.all(Array.from({ length: 15 }, () => connect({ mercury: fixture.mercury, signal: shared.signal })))
        shared.abort()
        await Promise.all(fleet.map(s => s.exit))
        assert.deepEqual(warnings, [])
      } finally { process.off('warning', onWarning) }
    } finally { await fixture.close() }
  })
  await check('closing a session while a runner ask is in flight stays graceful under node: no error event, no write after stdin ended, exit 0', async () => {
    const built = spawnSync('node', [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'sdk/tsconfig.json')], { encoding: 'utf8', timeout: 120000 })
    assert.equal(built.status, 0, built.stdout + built.stderr)
    const host = join(scratch, 'close-mid-ask.mjs')
    writeFileSync(host, `import { connect } from ${JSON.stringify(pathToFileURL(join(root, 'sdk/dist/index.js')).href)}
import { startFixtureServer } from ${JSON.stringify(pathToFileURL(join(root, 'sdk/dist/testing.js')).href)}
const ask = { jsonrpc: '2.0', id: 1000, method: 'permission/request', params: { kind: 'tool', tool_use_id: 'u1', tool_name: 'Read', input: {} } }
const fixture = await startFixtureServer({ methods: { initialize: [{ result: ${JSON.stringify(init)}, after: [ask] }] } })
let rejections = 0
process.on('unhandledRejection', () => { rejections++ })
let open
const gate = new Promise(resolve => { open = resolve })
let asked = 0
const session = await connect({ mercury: fixture.mercury, onPermissionRequest: async () => { asked++; await gate; return { outcome: 'deny' } } })
while (asked === 0) await new Promise(resolve => setTimeout(resolve, 5))
const errors = []
session.on('error', error => errors.push(error.message))
const closing = session.close()
open()
await closing
const exit = await session.exit
await new Promise(resolve => setTimeout(resolve, 50))
await fixture.close()
console.log(JSON.stringify({ errors, exit, rejections }))
`)
    const result = spawnSync('node', [host], { encoding: 'utf8', timeout: 20000 })
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1)!)
    assert.deepEqual(report.errors, [], `the graceful close raised an error event: ${JSON.stringify(report)}`)
    assert.equal(report.exit.code, 0, `the close escalated to a signal: ${JSON.stringify(report.exit)}`)
    assert.equal(report.rejections, 0, 'an unhandled rejection escaped the close')
    assert.doesNotMatch(result.stderr, /write after end|ERR_STREAM_WRITE_AFTER_END/, result.stderr)
  })
  await check('stderr is live on both doors: onStderr and the stderr event see a line while the child still runs, and stderr at exit is the whole text', async () => {
    const rows = [fixtureSessionRow(), ...fixtureTurn()]
    const noisy = fake(`process.stderr.write('booting\\n');${rows.map(row => `console.log(${JSON.stringify(JSON.stringify(row))})`).join(';')};setTimeout(()=>{process.stderr.write('tail\\n');process.exit(0)},300)`)
    const seen: string[] = []; const events: string[] = []
    const task = run({ mercury: noisy, prompt: 'x', onStderr: chunk => seen.push(chunk) })
    task.on('stderr', chunk => events.push(chunk))
    await task.session
    for (let i = 0; i < 100 && !events.join('').includes('booting'); i++) await sleep(10)
    assert(events.join('').includes('booting'), `no stderr event fired while the child ran: ${JSON.stringify({ stderr: task.stderr, seen, events })}`)
    assert(seen.join('').includes('booting') && task.stderr.includes('booting'), `onStderr and stderr while the child ran: ${JSON.stringify({ stderr: task.stderr, seen })}`)
    assert(task.child.exitCode === null && task.child.signalCode === null, 'the child had already exited when its stderr line was first observed')
    const exit = await task.exit
    assert.equal(exit.stderr, 'booting\ntail\n'); assert.equal(task.stderr, exit.stderr); assert.equal(seen.join(''), exit.stderr); assert.equal(events.join(''), exit.stderr)
    const sessionSeen: string[] = []; const sessionEvents: string[] = []
    const session = await connect({ mercury: fake(`process.stderr.write('runner up\\n');setInterval(()=>process.stderr.write('tick\\n'),20);const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',l=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:${JSON.stringify(init)}}))});rl.on('close',()=>process.exit(0))`), onStderr: chunk => sessionSeen.push(chunk) })
    try {
      session.on('stderr', chunk => sessionEvents.push(chunk))
      for (let i = 0; i < 100 && !sessionEvents.join('').includes('tick'); i++) await sleep(10)
      assert(session.child.exitCode === null && session.child.signalCode === null, 'the runner is still running')
      assert(sessionSeen.join('').startsWith('runner up\n') && session.stderr.startsWith('runner up\n') && sessionEvents.join('').includes('tick'), `runner stderr while running: ${JSON.stringify({ stderr: session.stderr, sessionSeen, sessionEvents })}`)
    } finally { await session.close() }
    const ended = await session.exit
    assert.equal(ended.stderr, session.stderr); assert.equal(sessionSeen.join(''), session.stderr)
  })
  await check('stderr text is read with CRLF normalised to LF on both doors, a pair split across two writes included, so exit.stderr, the handle and the chunks agree', async () => {
    const rows = [fixtureSessionRow(), ...fixtureTurn()]
    const expected = 'boot\nsplit\nlone\rtail\n'
    const crlf = fake(`process.stderr.write('boot\\r\\nsplit\\r');${rows.map(row => `console.log(${JSON.stringify(JSON.stringify(row))})`).join(';')};setTimeout(()=>{process.stderr.write('\\nlone\\rtail\\r\\n');process.exit(0)},200)`)
    const seen: string[] = []; const events: string[] = []
    const task = run({ mercury: crlf, prompt: 'x', onStderr: chunk => seen.push(chunk) })
    task.on('stderr', chunk => events.push(chunk))
    const exit = await task.exit
    assert.equal(exit.stderr, expected); assert.equal(task.stderr, expected); assert.equal(seen.join(''), expected); assert.equal(events.join(''), expected)
    const sessionSeen: string[] = []
    const session = await connect({ mercury: fake(`process.stderr.write('runner\\r\\nup\\r');setTimeout(()=>process.stderr.write('\\nnow\\r\\n'),100);const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',l=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:${JSON.stringify(init)}}))});rl.on('close',()=>process.exit(0))`), onStderr: chunk => sessionSeen.push(chunk) })
    try { for (let i = 0; i < 100 && !session.stderr.includes('now'); i++) await sleep(10) } finally { await session.close() }
    const ended = await session.exit
    assert.equal(ended.stderr, 'runner\nup\nnow\n'); assert.equal(session.stderr, ended.stderr); assert.equal(sessionSeen.join(''), ended.stderr)
  })
  await check('the package version is the manifest version', async () => {
    const pkg = JSON.parse(await Bun.file(join(root, 'sdk/package.json')).text())
    assert.equal(sdk.VERSION, pkg.version)
    const pyproject = await Bun.file(join(root, 'sdk-py/pyproject.toml')).text()
    assert(pyproject.includes(`version = "${sdk.VERSION}"`), `sdk-py/pyproject.toml version does not match sdk.VERSION (${sdk.VERSION})`)
    assert((await Bun.file(join(root, 'sdk-py/src/mercury_cli_sdk/version.py')).text()).includes(`'${sdk.VERSION}'`), `sdk-py/src/mercury_cli_sdk/version.py does not match sdk.VERSION (${sdk.VERSION})`)
  })
  const python = spawnSync(PYTHON, [resolve(import.meta.dir, 'python-lifecycle.py')], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: resolve(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
  console.log(python.stdout.trim()); if (python.status !== 0) { failures.push('Python lifecycle'); console.error(python.stderr) }
  await check('a Python consumer exits 0 with no fatal error: the fixture bridge with stdin still open, an unclosed sync session, an unclosed tool server', async () => {
    const consumer = spawnSync(PYTHON, [resolve(import.meta.dir, 'python-clean-exit.py')], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: resolve(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 60000 })
    assert.equal(consumer.signal, null, `the consumer died by ${consumer.signal}: ${consumer.stderr}`)
    assert(!/Fatal Python error/.test(consumer.stderr), `a Python process wrote a fatal error:\n${consumer.stderr}`)
    assert.equal(consumer.status, 0, consumer.stdout + consumer.stderr)
    assert(consumer.stdout.includes('consumer finished'), consumer.stdout)
  })
  await check('interrupt() or an aborted signal before the session row ends a process that never writes one once the grace has passed, with the error terminate() gives', async () => {
    for (const { road, task } of unready) {
      await assert.rejects(task.outcome, (e: unknown) => e instanceof MercuryExitError && e.message === 'mercury run ended by SIGTERM before an outcome row', `${road} before the session row`)
      assert.equal(alive(task.child.pid!), false, `${road}: the process is still there`)
    }
  })
} finally { rmSync(scratch, { recursive: true, force: true }) }
assert.deepEqual(failures, [])
console.log('PASS SDK lifecycle: cwd and executable words, door-aware exits, run close and dispose, prompt signals, host-exit cleanup, clean Python exit, one version')
