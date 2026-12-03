#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DRAFT, MAC_48, deadPid, dispatch, endProcess, engineSide, fixtureRow, goneWithin, placeInBank, plantEngine, reporter, scriptedHost } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the host in src/tools/copyedit/engines/local/host.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const host = await import('../../src/tools/copyedit/engines/local/host.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')
const { readRecord } = await import('../../src/tools/engines/project-services/serviceManager.ts')
const { pidAlive } = await import('../../src/platform/processes/pidAlive.ts')
const { supportsGracefulSigterm } = await import('../../src/platform/host-os/processes.ts')
const { getSessionId, switchSession } = await import('../../src/boot/process-state/processState.ts')
const { asSessionId } = await import('../../src/sessions/transcripts/ids.ts')

const CLEAN = 'Mercury is a terminal coding harness. 187 suites ship with it. Start with the guide: https://example.test/docs/start.'
const HELD_CLEAN = engineSide(DRAFT, CLEAN)
const bank = join(proofHome, 'bank')
const row = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
placeInBank(bank, row)
await installCopyeditFile(row, { signal: new AbortController().signal, bank })
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const use = (name: string, replies: string[], extra: string[] = []): ReturnType<typeof scriptedHost> => {
  const scripted = scriptedHost(proofHome, name, replies, extra)
  session.__pinCopyeditForTest({ rows: [row], host: { ...scripted.io, bank, machine: MAC_48 }, idleMs: 600_000 })
  session.turnCopyeditOn(row.id)
  return scripted
}

section('a proxy is configured and loopback is not exempted: the draft and the readiness poll reach the engine and nothing else')
{
  const seen: string[] = []
  const proxy = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`)
    response.setHeader('content-type', 'application/json')
    response.end('{"status":"ok","content":"WRITTEN BY THE PROXY","model_path":"/the/proxy"}')
  })
  proxy.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url}`)
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
  })
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const address = proxy.address()
  const url = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`
  const NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy']
  const before = NAMES.map(name => process.env[name])
  for (const name of NAMES.slice(0, 6)) process.env[name] = url
  delete process.env.NO_PROXY
  delete process.env.no_proxy
  const scripted = use('proxied', [HELD_CLEAN])
  const result = await dispatch(CopyeditTool, { text: DRAFT })
  check('the rewrite arrives, and it is the engine\'s', !result.refused && result.told.includes(CLEAN), result.told)
  check('the engine was asked once', scripted.captured().filter(entry => entry.path === '/completion').length === 1, JSON.stringify(scripted.captured().map(entry => entry.path ?? 'start')))
  check('the proxy saw no request: not the draft, not the readiness poll', seen.length === 0, seen.join(' · '))
  await session.closeCopyeditEngine()
  NAMES.forEach((name, at) => {
    if (before[at] === undefined) delete process.env[name]
    else process.env[name] = before[at]
  })
  await new Promise<void>(resolve => proxy.close(() => resolve()))
}

section('the server that answers must be this engine\'s own: one that serves another file is not sent the draft')
{
  const scripted = use('impostor', [HELD_CLEAN], ['--other-model'])
  const result = await dispatch(CopyeditTool, { text: DRAFT })
  check('the tool refuses in one sentence that says to run it again', result.refused && /again/.test(result.told) && !result.told.includes(CLEAN), result.told)
  check('the draft was not sent', scripted.captured().every(entry => entry.path !== '/completion'), JSON.stringify(scripted.captured().map(entry => entry.path ?? 'start')))
  const pid = scripted.captured().find(entry => entry.pid !== undefined)?.pid
  check('and that server is stopped', pid !== undefined && (await goneWithin(pid, 6000)), String(pid))
  await endProcess(pid)
  await session.closeCopyeditEngine()
}

section('an engine that has died is never sent the next draft: a server that takes its port receives nothing, and a fresh engine answers')
{
  const scripted = use('died', [HELD_CLEAN])
  const first = await dispatch(CopyeditTool, { text: DRAFT })
  const engine = scripted.captured().find(entry => entry.started !== undefined)
  const port = Number(engine?.started?.[engine.started.indexOf('--port') + 1])
  const keeper = readRecord(proofHome, `copyedit-${String(getSessionId()).slice(0, 8).toLowerCase()}`)?.pid ?? null
  if (engine?.pid !== undefined) process.kill(engine.pid, 'SIGKILL')
  const ended = engine?.pid !== undefined && keeper !== null && (await goneWithin(engine.pid, 6000)) && (await goneWithin(keeper, 6000))
  const seen: string[] = []
  const listener = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => (body += String(chunk)))
    request.on('end', () => {
      seen.push(`${request.method} ${request.url} ${body.slice(0, 80)}`)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ tokens: [0, 1, 2], content: HELD_CLEAN, stop_type: 'eos', model_path: '/another/model.gguf' }))
    })
  })
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(port, '127.0.0.1', () => resolve())
  })
  const second = await dispatch(CopyeditTool, { text: DRAFT })
  const starts = scripted.captured().filter(entry => entry.started !== undefined).length
  check('the first call is answered by the engine', !first.refused && first.told.includes(CLEAN), first.told)
  check('the engine and its keeper have ended, and another server holds its port', ended && listener.listening, `engine ${engine?.pid} · keeper ${keeper} · port ${port}`)
  check('that server receives nothing: not the draft, not a probe', seen.length === 0, `${seen.join(' · ')} — before a draft goes to a kept engine its service record must be alive, or the engine is started afresh: start() in src/tools/copyedit/engines/local/host.ts`)
  check('the next call is answered by a fresh engine', !second.refused && second.told.includes(CLEAN) && starts === 2, `${second.told} · starts ${starts}`)
  await session.closeCopyeditEngine()
  listener.closeAllConnections()
  await new Promise<void>(resolve => listener.close(() => resolve()))
  for (const entry of scripted.captured()) if (entry.pid !== undefined) await endProcess(entry.pid)
}

section('a Mercury that is killed leaves no engine behind')
{
  const scratch = join(proofHome, 'killed')
  mkdirSync(scratch, { recursive: true })
  const child = spawn(process.execPath, [join(import.meta.dir, 'fixtures', 'owner.ts'), JSON.stringify({ scratch, name: 'killed' })], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MERCURY_CONFIG_DIR: join(proofHome, 'killed-home') } })
  let out = ''
  child.stdout.on('data', chunk => (out += String(chunk)))
  child.stderr.on('data', chunk => (out += String(chunk)))
  for (const until = Date.now() + 60_000; Date.now() < until && !out.includes('READY ') && child.exitCode === null; ) await pause(100)
  const captured = scriptedHost(scratch, 'killed', ['unused']).captured()
  const pid = captured.find(entry => entry.pid !== undefined)?.pid
  check('the owner started an engine and got its rewrite', out.includes('READY {"refused":false') && pid !== undefined && pidAlive(pid), out.slice(-600))
  child.kill('SIGKILL')
  check('with its owner killed outright, the engine exits by itself', pid !== undefined && (await goneWithin(pid, 8000)), String(pid))
  const stops = scriptedHost(scratch, 'killed', ['unused']).captured().filter(entry => entry.stopped === true).length
  check('it was told to stop once, so it ends cleanly', !supportsGracefulSigterm() || stops === 1, String(stops))
  await endProcess(pid)
}

section('an engine whose owner is gone is stopped at the next start, and one whose owner lives is left alone')
{
  const cwd = join(proofHome, 'project')
  const dead = await deadPid()
  const orphan = await plantEngine(cwd, 'copyedit-0rphan01', dead)
  const owned = await plantEngine(cwd, 'copyedit-0wned001', process.pid)
  const other = await plantEngine(cwd, 'preview-server', dead)
  await host.stopOrphanedCopyeditEngines(cwd)
  check('the engine whose owner is gone is stopped', await goneWithin(orphan, 100), String(orphan))
  check('its record says stopped', readRecord(cwd, 'copyedit-0rphan01')?.state === 'stopped', JSON.stringify(readRecord(cwd, 'copyedit-0rphan01')?.state))
  check('the engine of a live owner is left running', pidAlive(owned) && readRecord(cwd, 'copyedit-0wned001')?.state === 'ready')
  check('a service that is not Copyedit\'s is left running, whoever owned it', pidAlive(other) && readRecord(cwd, 'preview-server')?.state === 'ready')
  for (const pid of [orphan, owned, other]) await endProcess(pid)
}

section('a stop waits its turn behind a call: Copyedit off while the engine loads strands nothing')
{
  const scripted = scriptedHost(proofHome, 'off-while-loading', [HELD_CLEAN])
  session.__pinCopyeditForTest({ rows: [row], host: { ...scripted.io, bank, machine: MAC_48, availableMemory: async () => { await pause(600); return 64 * 1024 ** 3 } }, idleMs: 600_000 })
  session.turnCopyeditOn(row.id)
  const call = dispatch(CopyeditTool, { text: DRAFT })
  await pause(150)
  const off = session.turnCopyeditOff()
  const result = await call
  await off
  const pid = scripted.captured().find(entry => entry.pid !== undefined)?.pid
  check('the call that was loading finishes', !result.refused && result.told.includes(CLEAN), result.told)
  check('then the engine is stopped, not left running untracked', pid !== undefined && (await goneWithin(pid, 3000)), String(pid))
  await endProcess(pid)
}

section('an idle stop waits its turn: a call that comes while the engine is stopping gets a fresh engine')
{
  const scripted = scriptedHost(proofHome, 'idle-then-call', [HELD_CLEAN], ['--slow-stop', '900'])
  session.__pinCopyeditForTest({ rows: [row], host: { ...scripted.io, bank, machine: MAC_48 }, idleMs: 100 })
  session.turnCopyeditOn(row.id)
  const first = await dispatch(CopyeditTool, { text: DRAFT })
  await pause(300)
  const second = await dispatch(CopyeditTool, { text: DRAFT })
  const starts = scripted.captured().filter(entry => entry.started).length
  check('the first call answers', !first.refused && first.told.includes(CLEAN), first.told)
  check('the second call answers on a second engine', !second.refused && second.told.includes(CLEAN) && starts === 2, `${second.told} · starts ${starts}`)
  await session.closeCopyeditEngine()
  for (const entry of scripted.captured()) if (entry.pid !== undefined) await endProcess(entry.pid)
}

section('a session id in upper case still starts the engine')
{
  switchSession(asSessionId('5F2A9C1E-1B2C-4D3E-8F90-ABCDEF012345'))
  const scripted = use('upper', [HELD_CLEAN])
  const result = await dispatch(CopyeditTool, { text: DRAFT })
  check('the rewrite arrives', !result.refused && result.told.includes(CLEAN), result.told)
  check('the service is named in lower case', readRecord(proofHome, 'copyedit-5f2a9c1e') !== null, JSON.stringify(scripted.captured().map(entry => entry.path ?? 'start')))
  await session.closeCopyeditEngine()
}

done('prove-copyedit-host')
