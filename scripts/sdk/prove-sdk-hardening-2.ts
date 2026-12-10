import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { connect, MercuryError, MercuryExitError, MercuryTimeoutError, METHODS, prewarm, rowOf, run } from '../../sdk/src/index.ts'
import { fixtureOutcomeRow, fixtureSessionRow, fixtureTurn } from '../../sdk/src/testing.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'sdk-hardening-2-'))
const fixture = join(scratch, 'mercury.mjs')
const text = { type: 'text', seq: 2, timestamp: '2000-01-01T00:00:00.000Z', session_id: 'fixture-session', message_id: 'fixture-message', block: 0, text: 'A whole text row.' }
assert(rowOf(text).ok, 'the fixture text row is a valid row')
const [turn, outcome] = fixtureTurn({ answer: 'ok' })
writeFileSync(fixture, `import { createInterface } from 'node:readline'
import { closeSync, writeSync } from 'node:fs'
const scenario = process.argv[2]
const session = ${JSON.stringify(fixtureSessionRow())}
const text = ${JSON.stringify(text)}
const turn = ${JSON.stringify({ ...turn, state: 'started' })}
const outcome = ${JSON.stringify(fixtureOutcomeRow({ answer: 'ok' }))}
const turnOutcome = ${JSON.stringify(outcome)}
const failed = ${JSON.stringify(fixtureOutcomeRow({ status: 'failed' }))}
const line = value => writeSync(1, JSON.stringify(value) + '\\n')
const die = () => process.kill(process.pid, 'SIGKILL')
if (scenario === 'cut-run') { line(session); writeSync(1, JSON.stringify(text).slice(0, 40)); die() }
else if (scenario === 'whole-run') { line(session); writeSync(1, JSON.stringify(outcome)) }
else if (scenario === 'late-run') setTimeout(() => { line(session); setTimeout(() => line(outcome), 300) }, 300)
else if (scenario === 'hang-run') { process.stderr.write('up\\n'); line(session); setInterval(() => {}, 1000) }
else if (scenario === 'text-run') { line(session); line(text); line(outcome) }
else if (scenario === 'stderr-run') { process.stderr.write('a warning line\\n'); line(session); line(outcome) }
else if (scenario === 'deaf-runner') { process.stderr.write('pid ' + process.pid + '\\n'); setInterval(() => {}, 1000) }
else if (scenario === 'failed-run') { line(session); line(failed) }
else if (scenario === 'cut-alive-run') { line(session); writeSync(1, JSON.stringify(text).slice(0, 40)); closeSync(1); setInterval(() => {}, 1000) }
else if (scenario === 'after-outcome-run') { line(session); line(outcome); writeSync(1, JSON.stringify(text).slice(0, 40)) }
else createInterface({ input: process.stdin }).on('line', raw => {
  const message = JSON.parse(raw)
  const reply = result => line({ jsonrpc: '2.0', id: message.id, result })
  if (message.method === 'initialize') reply({ protocol: 1, runner: { version: '1.0.11', pid: process.pid }, session_id: 'fixture-session' })
  else if (message.method === 'session/facts') { writeSync(1, '{"jsonrpc":"2.0","method":"row","params":{"type":"te'); die() }
  else if (message.method === 'queue/add') {
    reply({ accepted: true })
    line({ jsonrpc: '2.0', method: 'row', params: { ...turn, message_ids: [message.params.id] } })
    line({ jsonrpc: '2.0', method: 'row', params: turnOutcome })
  }
}).on('close', () => process.exit(0))
`)
const mercury = (scenario: string) => ['node', fixture, scenario]
const windows = process.platform === 'win32'
const failures: string[] = []
const check = async (name: string, body: () => Promise<void>): Promise<void> => {
  try { await body(); console.log(`PASS ${name}`) }
  catch (error) { failures.push(name); console.error(`FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}\nChange: the run() path in sdk/src/client.ts or the connect() path in sdk/src/runner.ts so this case ends with the error the check names; the cut-line text is CUT_LINE in sdk/src/framing.ts and the error classes are in sdk/src/errors.ts`) }
}
const cutExit = (door: 'run' | 'runner') => (error: unknown): boolean => error instanceof MercuryExitError && error.door === door && error.message.endsWith('the last stdout line was cut off') && (windows || error.exit?.signal === 'SIGKILL')
const within = <T>(ms: number, promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms) })]).finally(() => clearTimeout(timer))
}
const guard = setTimeout(() => { console.error('FAIL the second hardening proof timed out after 150 s: a run() or connect() call (sdk/src/client.ts, sdk/src/runner.ts) or scripts/sdk/python-hardening-2.py did not finish; the last PASS line above names the check before the stuck one'); process.exit(1) }, 150000)
try {
  await check('a run whose process is killed mid-row rejects with its exit, not a wire error, and a whole last row without a newline is still read', async () => {
    const cut = run({ mercury: mercury('cut-run'), prompt: 'x' })
    const seen: string[] = []
    await assert.rejects((async () => { for await (const row of cut) seen.push(row.type) })(), cutExit('run'))
    await assert.rejects(cut.outcome, cutExit('run'))
    assert.deepEqual(seen, ['session'])
    assert.equal((await run({ mercury: mercury('whole-run'), prompt: 'x' }).outcome).answer, 'ok')
  })
  await check('a session whose runner is killed mid-row rejects its requests with the exit, not a wire error', async () => {
    const session = await connect({ mercury: mercury('cut-runner') })
    try { await assert.rejects(session.facts(), cutExit('runner')) } finally { await session.close() }
  })
  await check('connect with timeoutMs rejects within the bound when the runner neither answers nor ends with its input', async () => {
    const started = performance.now()
    await assert.rejects(connect({ mercury: mercury('deaf-runner'), timeoutMs: 100 }), error => error instanceof MercuryTimeoutError && error.method === 'initialize')
    assert(performance.now() - started < 3000, `the timeout error took ${Math.round(performance.now() - started)} ms`)
  })
  await check("connect and prewarm with no timeoutMs give up at the wire's own deadline for initialize and leave no runner process, and timeoutMs: null arms no deadline", async () => {
    const real = globalThis.setTimeout
    const deadline = METHODS.initialize.deadlineMs
    assert(deadline !== null, 'the wire table gives initialize no deadline')
    let expire: (() => void) | undefined
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (ms !== deadline) return real(callback, ms, ...args)
      expire = () => callback(...args)
      return real(() => {}, 0)
    }) as typeof setTimeout
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
    const boot = (open: typeof connect, options: { timeoutMs?: null; signal?: AbortSignal }) => {
      expire = undefined
      let up!: (pid: number) => void
      const runner = new Promise<number>(resolve => { up = resolve })
      const settled = open({ ...options, mercury: mercury('deaf-runner'), onStderr: chunk => { const said = /^pid (\d+)$/m.exec(chunk); if (said) up(Number(said[1])) } }).then(session => session.close().then(() => 'connected'), (reason: unknown) => reason)
      return { runner: within(10000, runner), settled: within(10000, settled) }
    }
    try {
      for (const [name, open] of [['connect', connect], ['prewarm', prewarm as typeof connect]] as const) {
        const { runner, settled } = boot(open, {})
        const pid = await runner
        assert(expire, `${name} armed no timer at the wire's deadline of ${deadline} ms`)
        expire()
        const reason = await settled
        assert(reason instanceof MercuryTimeoutError && reason.method === 'initialize' && reason.timeoutMs === deadline, `${name}: ${String(reason)}`)
        assert(!alive(pid), `${name} left its runner ${pid} running`)
      }
      const stop = new AbortController()
      const { runner, settled } = boot(connect, { timeoutMs: null, signal: stop.signal })
      const pid = await runner
      assert.equal(expire, undefined, 'connect armed a timer at the wire deadline although timeoutMs was null')
      stop.abort()
      const reason = await settled
      assert(reason instanceof MercuryError && reason.message === 'initialize: cancelled', String(reason))
      assert(!alive(pid), `the cancelled connect left its runner ${pid} running`)
    } finally { globalThis.setTimeout = real }
  })
  if (!windows) await check('a run whose child closes its output mid-row and stays alive is ended and rejects with its exit, not left waiting', async () => {
    const alive = run({ mercury: mercury('cut-alive-run'), prompt: 'x' })
    try {
      const error = await within(4000, alive.outcome.then(() => null, (reason: unknown) => reason))
      assert(error instanceof MercuryExitError && error.door === 'run' && error.exit?.signal === 'SIGTERM' && error.message.endsWith('the last stdout line was cut off'), String(error))
      assert.equal((await within(2000, alive.exit)).signal, 'SIGTERM')
    } finally { alive.kill() }
  })
  await check('a fragment after a whole outcome row is ignored: the run resolves with the outcome it read', async () => {
    assert.equal((await within(10000, run({ mercury: mercury('after-outcome-run'), prompt: 'x' }).outcome)).answer, 'ok')
  })
  const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-hardening-2.py'), fixture], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 120000 })
  process.stdout.write(py.stdout)
  process.stderr.write(py.stderr)
  if (py.status !== 0) failures.push(`python-hardening-2.py exited ${py.status ?? py.signal}${py.error ? `: ${py.error.message}` : ''}; its own FAIL lines are printed above, and the Python SDK it exercises is in sdk-py/src/mercury_cli_sdk`)
  if (/never retrieved|Task was destroyed|was never awaited/.test(py.stderr)) failures.push('python-hardening-2.py left an unretrieved exception or an unawaited task; await or consume every task the Python SDK in sdk-py/src/mercury_cli_sdk starts when a run or session ends')
} finally { clearTimeout(guard); rmSync(scratch, { recursive: true, force: true }) }
assert.deepEqual(failures, [], `these hardening checks failed: ${JSON.stringify(failures)}; each FAIL line above says what to change`)
