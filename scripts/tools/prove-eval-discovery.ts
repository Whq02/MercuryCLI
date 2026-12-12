#!/usr/bin/env bun
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { evalInterpreterDiscovery } from '../../src/tools/engines/eval-kernels/interpreters.ts'

let failed = 0
function check(label: string, held: boolean, calls: string[]): void {
  if (!held) failed++
  console.log(`[${held ? 'PASS' : 'FAIL'}] ${label}: ${calls.join(' → ') || 'none'}`)
}
const env = { MERCURY_EVAL: '1', MERCURY_EVAL_PY: '1', MERCURY_EVAL_JS: '0', PATH: 'fixture' }
const version = (text: string) => ({ ok: true as const, version: `Python ${text}` })
const unavailable = { ok: false as const, whyNot: 'not installed' }
const cwd = process.cwd()
await withFrozenEnv(env, async () => {
  for (const first of [unavailable, version('3.9.20'), version('3.12.0')]) {
    const calls: string[] = []
    const finished = Promise.withResolvers<typeof first>()
    const discovery = evalInterpreterDiscovery(async command => {
      calls.push(command)
      return command === 'python3' ? finished.promise : version('3.13.0')
    }, () => ['python3', 'python', 'py'])
    const opening = discovery.evalAvailability(cwd)[0]!
    discovery.evalAvailability(cwd)
    check('a pending first candidate has one owner and no speculative child', !!opening.probing && calls.join() === 'python3', calls)
    finished.resolve(first)
    await new Promise<void>(resolve => setImmediate(resolve))
    const found = first.ok && first.version.includes('3.12')
    const expected = found ? 'python3' : 'python'
    const path = found ? 'python3' : 'python3,python'
    check('completion itself advances past a missing or old interpreter without another tool-list read', calls.join() === path, calls)
    const [rows, settled] = await Promise.all([discovery.primeEvalAvailability(cwd), discovery.settledPython(cwd)])
    check('the tool description and kernel see the same usable interpreter without another launch', rows[0]?.interpreterPath === expected && settled.interpreterPath === expected && calls.join() === path, calls)
  }
  const calls: string[] = []
  const discovery = evalInterpreterDiscovery(async command => {
    calls.push(command)
    return command === 'active' ? version('3.12.1') : unavailable
  }, () => ['pin', 'active', 'local', 'python3'])
  const [one, two] = await Promise.all([discovery.settledPython(cwd), discovery.settledPython(cwd)])
  check('pin, active environment, local environment and system keep priority and share one flight', one.interpreterPath === 'active' && two.interpreterPath === 'active' && calls.join() === 'pin,active', calls)
  await withFrozenEnv({ ...env, PATH: 'changed' }, () => discovery.settledPython(cwd))
  check('a different PATH cannot reuse the preceding result', calls.join() === 'pin,active,pin,active', calls)
  const begun = Promise.withResolvers<typeof unavailable>()
  const second = Promise.withResolvers<ReturnType<typeof version>>()
  const waitingCalls: string[] = []
  const slow = evalInterpreterDiscovery(async command => {
    waitingCalls.push(command)
    return command === 'python3' ? begun.promise : second.promise
  }, () => ['python3', 'python'])
  slow.evalAvailability(cwd)
  const remaining = slow.settledPython(cwd)
  const leave = new AbortController()
  let returnedAt: number | undefined
  const mine = slow.primeEvalAvailability(cwd, leave.signal).then(rows => {
    returnedAt = performance.now()
    return rows
  })
  const abortAt = performance.now()
  leave.abort()
  await new Promise<void>(done => setImmediate(done))
  check(`a waiter can abort before either candidate answers (${returnedAt === undefined ? 'still waiting' : (returnedAt - abortAt).toFixed(2) + ' ms'})`, returnedAt !== undefined && waitingCalls.join() === 'python3', waitingCalls)
  begun.resolve(unavailable)
  second.resolve(version('3.12.2'))
  const [departed, stillHere] = await Promise.all([mine, remaining])
  const cached = await slow.settledPython(cwd)
  check('the remaining caller and the cache share the one completed search', !departed[0]?.available && stillHere.interpreterPath === 'python' && cached.interpreterPath === 'python' && waitingCalls.join() === 'python3,python', waitingCalls)
  const cancelled = new AbortController()
  const firstProbe = Promise.withResolvers<typeof unavailable>()
  const retries: string[] = []
  const shared = evalInterpreterDiscovery(async command => {
    retries.push(command)
    return retries.length === 1 ? firstProbe.promise : version('3.13.0')
  }, () => ['pin', 'fallback'])
  const cancelledCaller = shared.primeEvalAvailability(cwd, cancelled.signal)
  const waiting = shared.settledPython(cwd)
  cancelled.abort()
  firstProbe.resolve(unavailable)
  await cancelledCaller
  check('the original caller can also leave without cancelling another caller or restarting the same probe', (await waiting).interpreterPath === 'fallback' && retries.join() === 'pin,fallback', retries)
  const solo = new AbortController()
  let interrupted = false
  const alone = evalInterpreterDiscovery(async (_command, _args, signal) => new Promise<typeof unavailable>(done => {
    signal?.addEventListener('abort', () => { interrupted = true; done(unavailable) }, { once: true })
  }), () => ['pin'])
  const last = alone.primeEvalAvailability(cwd, solo.signal)
  solo.abort()
  await last
  check('the last cancelled caller releases the unshared probe', interrupted, [])
  const misses: string[] = []
  const missing = evalInterpreterDiscovery(async command => { misses.push(command); return unavailable }, () => ['same', 'same', 'last'])
  const absent = await missing.settledPython(cwd)
  check('a repeated name is probed once and the exhausted list retains the last reason', !absent.available && absent.whyNot === 'last: not installed' && misses.join() === 'same,last', misses)
  await withFrozenEnv({ ...env, MERCURY_EVAL: '0' }, async () => {
    const rows = await discovery.primeEvalAvailability(cwd)
    check('disabled Eval starts no new interpreter', rows.every(row => !row.available && row.whyNot === 'MERCURY_EVAL is off') && calls.length === 4, calls)
  })
})
process.exitCode = failed ? 1 : 0
