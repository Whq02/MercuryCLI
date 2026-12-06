#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'prove-svc-ownership-home-'))
delete process.env.MERCURY_SERVICES

let failures = 0
const serviceStopWhere = 'fix decideServiceStrike, stopService (strike only a pid whose start token matches) or startService (records pid and startToken) in src/tools/engines/project-services/serviceManager.ts'
function check(label: string, cond: boolean, detail = '', where = serviceStopWhere): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail}; ` : ''}${where}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const manager = await import('../../src/tools/engines/project-services/serviceManager.ts')
const { readRecord, servicesDir, startService, stopService, restartService } = manager as unknown as {
  readRecord: (cwd: string, name: string) => Record<string, unknown> | null
  servicesDir: (cwd: string) => string
  startService: (a: { sessionId: string; spec: Record<string, unknown> }) => Promise<Record<string, unknown>>
  stopService: (cwd: string, name: string) => Promise<Record<string, unknown>>
  restartService: (cwd: string, name: string, sessionId: string) => Promise<Record<string, unknown>>
}
const { processStartProbeKind } = await import('../../src/platform/host-os/processes.ts')
function writeRecord(cwd: string, record: Record<string, unknown>): void {
  const name = (record.spec as { name: string }).name
  writeFileSync(join(servicesDir(cwd), `${name}.json`), JSON.stringify(record, null, 2))
}
const decideServiceStrike = (manager as Record<string, unknown>).decideServiceStrike as
  | ((facts: { pid: number | null; startToken: string | null; currentToken: string | null; ownedHandle?: boolean }) => string)
  | undefined

const workDir = mkdtempSync(join(tmpdir(), 'prove-svc-ownership-'))
const NODE = process.execPath
const SESSION = 'ownership-proof'
const guard = setTimeout(() => {
  console.log('\n TIMEOUT — the ownership proof exceeded 120s')
  process.exit(1)
}, 120_000)
guard.unref?.()

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM'
  }
}
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

console.log('============================================================')
console.log(' a service stop strikes only a pid it can prove is its own')
console.log('============================================================')

section('§1 decideServiceStrike — the table')
{
  check('the pure decision is exported', typeof decideServiceStrike === 'function')
  if (decideServiceStrike) {
    const d = decideServiceStrike
    check('no pid ⇒ nothing to strike', d({ pid: null, startToken: 'x', currentToken: 'x' }) === 'no-process')
    check("a pid the probe reports GONE ('') ⇒ nothing to strike", d({ pid: 4242, startToken: 'x', currentToken: '' }) === 'no-process')
    check('a matching token ⇒ STRIKE (the honest case)', d({ pid: 4242, startToken: 'x', currentToken: 'x' }) === 'strike')
    check('NO recorded token ⇒ refuse (an unverifiable pid is not ours)', d({ pid: 4242, startToken: null, currentToken: 'x' }) === 'refuse-unverified')
    check('a probe that could not answer (null) ⇒ refuse (never strike on a guess)', d({ pid: 4242, startToken: 'x', currentToken: null }) === 'refuse-unverified')
    check('a token that DISAGREES ⇒ refuse (the pid was reused)', d({ pid: 4242, startToken: 'x', currentToken: 'y' }) === 'refuse-reused')
    check('both unknown ⇒ refuse', d({ pid: 4242, startToken: null, currentToken: null }) === 'refuse-unverified')
  }
}

section('§2 a record pointing at a BYSTANDER with no identity token')
{
  const bystander = spawn(NODE, ['-e', "const {spawn}=require('node:child_process'); const kid=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'}); console.log(kid.pid); setTimeout(()=>{},60000)"], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    env: { ...process.env },
  })
  let childPid = 0
  bystander.stdout?.on('data', (b: Buffer) => {
    childPid = Number(String(b).trim()) || childPid
  })
  await sleep(700)
  check('the bystander is running', bystander.pid !== undefined && alive(bystander.pid))
  check('…with a child of its own', childPid > 0 && alive(childPid), String(childPid))

  await startService({
    sessionId: SESSION,
    spec: {
      name: 'unverifiable',
      command: NODE,
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      cwd: workDir,
      readiness: [],
      readinessMode: 'all',
      restart: 'never',
      lifecycle: 'session',
    },
  })
  const real = readRecord(workDir, 'unverifiable')
  const realPid = Number(real?.pid)
  check('the real service started', Number.isInteger(realPid) && realPid > 0)
  writeRecord(workDir, { ...(real as Record<string, unknown>), pid: bystander.pid, startToken: null, state: 'running' })

  const stopped = await stopService(workDir, 'unverifiable')
  const record = (stopped as { record?: Record<string, unknown> }).record
  check('the stop returns a record (never an error)', record !== undefined, JSON.stringify(stopped))
  check('the service reads stopped afterwards', record?.state === 'stopped', String(record?.state))
  check('THE BYSTANDER SURVIVES (the base force-killed it)', bystander.pid !== undefined && alive(bystander.pid), 'an unrelated program was terminated')
  check("…and so does the bystander's child (its whole tree survives)", childPid > 0 && alive(childPid), 'an unrelated tree was terminated')
  const note = String((stopped as { note?: string }).note ?? record?.stopNote ?? '')
  check('the outcome SAYS the pid could not be confirmed (never a silent claim of a clean stop)', /could not|unverified|not confirm/i.test(note), note || '(no note)')
  check('the record no longer carries the foreign pid', record?.pid === null)

  try {
    if (bystander.pid) process.kill(bystander.pid, 'SIGKILL')
    if (childPid) process.kill(childPid, 'SIGKILL')
  } catch {
  }
  try {
    if (realPid) process.kill(realPid, 'SIGKILL')
  } catch {
  }
}

section('§3 a record whose token DISAGREES with the live pid')
{
  const bystander = spawn(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true, env: { ...process.env } })
  await sleep(400)
  await startService({
    sessionId: SESSION,
    spec: {
      name: 'reused',
      command: NODE,
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      cwd: workDir,
      readiness: [],
      readinessMode: 'all',
      restart: 'never',
      lifecycle: 'session',
    },
  })
  const real = readRecord(workDir, 'reused')
  const realPid = Number(real?.pid)
  writeRecord(workDir, {
    ...(real as Record<string, unknown>),
    pid: bystander.pid,
    startToken: 'a start time this process never had',
    state: 'running',
  })
  const stopped = await stopService(workDir, 'reused')
  check('THE BYSTANDER SURVIVES a definitively reused pid', bystander.pid !== undefined && alive(bystander.pid))
  const note = String((stopped as { note?: string }).note ?? (stopped as { record?: Record<string, unknown> }).record?.stopNote ?? '')
  check('the outcome names the reuse', /reuse|different process|not confirm|could not/i.test(note), note || '(no note)')
  try {
    if (bystander.pid) process.kill(bystander.pid, 'SIGKILL')
    if (realPid) process.kill(realPid, 'SIGKILL')
  } catch {
  }
}

section('§4 a service Mercury can prove is its own is still stopped, tree and all')
{
  await startService({
    sessionId: SESSION,
    spec: {
      name: 'stubborn',
      command: NODE,
      args: [
        '-e',
        "process.on('SIGTERM',()=>{}); const {spawn}=require('node:child_process'); const kid=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'}); console.log('KID ' + kid.pid); setInterval(()=>{},1000)",
      ],
      cwd: workDir,
      readiness: [],
      readinessMode: 'all',
      restart: 'never',
      lifecycle: 'session',
    },
  })
  await sleep(900)
  const record = readRecord(workDir, 'stubborn')
  const pid = Number(record?.pid)
  check('the stubborn service is running with a recorded pid', Number.isInteger(pid) && alive(pid))
  check('its identity token was captured (no blocking probe needed)', typeof record?.startToken === 'string' && String(record?.startToken).length > 0, JSON.stringify(record?.startToken))
  let kidPid = 0
  for (let i = 0; i < 40 && kidPid === 0; i++) {
    try {
      const log = readFileSync(String(record?.logFile), 'utf8')
      kidPid = Number(/KID (\d+)/.exec(log)?.[1] ?? 0)
    } catch {
    }
    if (kidPid === 0) await sleep(100)
  }
  check('…and it has a child of its own', kidPid > 0 && alive(kidPid), String(kidPid))
  const stopped = await stopService(workDir, 'stubborn')
  check('the stop reports stopped', (stopped as { record?: Record<string, unknown> }).record?.state === 'stopped')
  check('the service process is gone', !alive(pid))
  if (kidPid > 0) {
    const deadline = Date.now() + 5000
    while (alive(kidPid) && Date.now() < deadline) await sleep(50)
    check('its CHILD is gone too (the strike is a tree kill)', !alive(kidPid))
    if (alive(kidPid)) process.kill(kidPid, 'SIGKILL')
  }
}


const restartWhere = 'fix: stop and restart behaviour is in src/tools/engines/project-services/serviceManager.ts: decideServiceStrike decides strike or refuse, stopService clears the record and sets stopNote, restartService returns the restart failed error, and the start-token backfill runs after startService'
const RESTART_SESSION = 'restart-truth'
const spec = (cwd: string, name: string, script = 'setTimeout(() => {}, 30000)'): Record<string, unknown> => ({
  name,
  command: process.execPath,
  args: ['-e', script],
  cwd,
  readiness: [],
  readinessMode: 'all',
  restart: 'never',
  lifecycle: 'session',
})
const kill = (pid: number | undefined | null): void => {
  try {
    if (pid) process.kill(pid, 'SIGKILL')
  } catch {
  }
}

section('§5 decideServiceStrike — a held child is a strike without a probe')
{
  check('the pure decision is exported', typeof decideServiceStrike === 'function', '', restartWhere)
  if (decideServiceStrike) {
    const d = decideServiceStrike
    check('a held child with NO token and NO probe ⇒ STRIKE (the handle is the identity)', d({ pid: 4242, startToken: null, currentToken: null, ownedHandle: true }) === 'strike', '', restartWhere)
    check('a held child beats a probe that could not answer', d({ pid: 4242, startToken: 'x', currentToken: null, ownedHandle: true }) === 'strike', '', restartWhere)
    check('no pid is still nothing to strike, handle or not', d({ pid: null, startToken: null, currentToken: null, ownedHandle: true }) === 'no-process', '', restartWhere)
    check('the old table stands: no token, no handle ⇒ refuse', d({ pid: 4242, startToken: null, currentToken: 'x' }) === 'refuse-unverified', '', restartWhere)
    check('…and a false handle claim changes nothing', d({ pid: 4242, startToken: null, currentToken: 'x', ownedHandle: false }) === 'refuse-unverified', '', restartWhere)
  }
}

section('§6 a restart whose stop cannot prove the pid FAILS and starts nothing')
{
  const bystander = spawn(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true, env: { ...process.env } })
  await sleep(400)
  check('the bystander is running', bystander.pid !== undefined && alive(bystander.pid), '', restartWhere)
  await startService({ sessionId: RESTART_SESSION, spec: spec(workDir, 'foreign') })
  const real = readRecord(workDir, 'foreign')
  const realPid = Number(real?.pid)
  check('the real service started', Number.isInteger(realPid) && realPid > 0, '', restartWhere)
  writeRecord(workDir, { ...(real as Record<string, unknown>), pid: bystander.pid, startToken: null, state: 'running', restartCount: 3 })

  const result = await restartService(workDir, 'foreign', RESTART_SESSION)
  const error = String((result as { error?: string }).error ?? '')
  check('THE RESTART FAILS (the base returned a record and printed "restarted")', 'error' in result, JSON.stringify(result), restartWhere)
  check('…as a restart failure the tool classifies as one', /^restart failed:/.test(error), error || '(no error)', restartWhere)
  check('…that carries the refusal (the pid could not be confirmed)', /could not be confirmed|not force-stopped/.test(error), error, restartWhere)
  const after = readRecord(workDir, 'foreign')
  check('NO SECOND COPY: the record is stopped with no pid', after?.state === 'stopped' && after?.pid === null, `${String(after?.state)} pid=${String(after?.pid)}`, restartWhere)
  check('the restart count did not bump', after?.restartCount === 3, String(after?.restartCount), restartWhere)
  check('the bystander survives', bystander.pid !== undefined && alive(bystander.pid), '', restartWhere)
  check('the refusal is on the record too', /could not be confirmed/.test(String(after?.stopNote ?? '')), String(after?.stopNote), restartWhere)
  kill(bystander.pid)
  kill(realPid)
}

section('§7 a service this session spawned with no token on its record is stopped and restarted honestly')
{
  await startService({ sessionId: RESTART_SESSION, spec: spec(workDir, 'mine') })
  await sleep(300)
  const first = readRecord(workDir, 'mine')
  const firstPid = Number(first?.pid)
  check('the service is running', Number.isInteger(firstPid) && firstPid > 0 && alive(firstPid), '', restartWhere)
  writeRecord(workDir, { ...(first as Record<string, unknown>), startToken: null })
  check('the record carries no token (the fixture)', readRecord(workDir, 'mine')?.startToken === null, restartWhere)

  const restarted = await restartService(workDir, 'mine', RESTART_SESSION)
  const record = (restarted as { record?: Record<string, unknown> }).record
  check('THE RESTART SUCCEEDS (the base refused the stop and started a second copy)', record !== undefined, JSON.stringify(restarted), restartWhere)
  const secondPid = Number(record?.pid)
  check('the service came back on a NEW pid', Number.isInteger(secondPid) && secondPid > 0 && secondPid !== firstPid, `${firstPid} → ${secondPid}`, restartWhere)
  {
    const deadline = Date.now() + 5000
    while (alive(firstPid) && Date.now() < deadline) await sleep(50)
  }
  check('THE OLD PROCESS IS GONE (the strike ran: the handle proved it ours)', !alive(firstPid), '', restartWhere)
  check('the restart count bumped once', record?.restartCount === 1, String(record?.restartCount), restartWhere)
  check('no refusal note rode the record', (readRecord(workDir, 'mine') as Record<string, unknown> | null)?.stopNote === undefined, '', restartWhere)

  writeRecord(workDir, { ...(readRecord(workDir, 'mine') as Record<string, unknown>), startToken: null })
  const stopped = await stopService(workDir, 'mine')
  {
    const deadline = Date.now() + 5000
    while (alive(secondPid) && Date.now() < deadline) await sleep(50)
  }
  check('a plain stop over the token-less record ends the process', !alive(secondPid), '', restartWhere)
  check('…with no refusal', (stopped as { note?: string }).note === undefined, String((stopped as { note?: string }).note), restartWhere)
  kill(firstPid)
  kill(secondPid)
}

section('§8 the token backfill retries a probe that could not answer')
{
  const emptyDir = join(workDir, 'empty-path')
  mkdirSync(emptyDir, { recursive: true })
  const savedPath = process.env.PATH
  const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const probeReadsProc = processStartProbeKind() === 'linux-proc' && savedPlatform !== undefined
  const probeAnswers = (): void => {
    process.env.PATH = savedPath
    if (probeReadsProc && savedPlatform) Object.defineProperty(process, 'platform', savedPlatform)
  }
  process.env.PATH = emptyDir
  if (probeReadsProc) Object.defineProperty(process, 'platform', { ...savedPlatform, value: 'darwin' })
  let started: Record<string, unknown>
  try {
    started = await startService({ sessionId: RESTART_SESSION, spec: spec(workDir, 'late') })
  } finally {
    setTimeout(probeAnswers, 300).unref?.()
  }
  const record = (started as { record?: Record<string, unknown> }).record
  const pid = Number(record?.pid)
  check('the service started with no identity token (the probe could not run)', record !== undefined && record?.startToken === null, JSON.stringify(record?.startToken), restartWhere)
  let token: unknown = null
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    token = readRecord(workDir, 'late')?.startToken ?? null
    if (typeof token === 'string' && token.length > 0) break
    await sleep(100)
  }
  probeAnswers()
  check('THE TOKEN LANDS ON THE RECORD once the probe can answer (the base gave the backfill one shot)', typeof token === 'string' && token.length > 0, 'still null after 8s', restartWhere)
  await stopService(workDir, 'late')
  kill(pid)
}


rmSync(workDir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} prove-service-stop-ownership${failures ? ` (${failures} failure(s))` : ''}`)
process.exit(failures === 0 ? 0 : 1)
