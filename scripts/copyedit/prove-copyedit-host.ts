#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DRAFT, MAC_48, dispatch, fixtureRow, placeInBank, reporter, scriptedHost } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the host in src/tools/copyedit/engines/local/host.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { HUMANIZER_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')
const { pidAlive } = await import('../../src/platform/processes/pidAlive.ts')

const CLEAN = 'Mercury is a terminal coding harness. 187 suites ship with it. Start with the guide: https://example.test/docs/start.'
const bank = join(proofHome, 'bank')
const row = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
placeInBank(bank, row)
await installCopyeditFile(row, { signal: new AbortController().signal, bank })
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const gone = async (pid: number, withinMs: number): Promise<boolean> => {
  for (const until = Date.now() + withinMs; Date.now() < until; await pause(100)) if (!pidAlive(pid)) return true
  return !pidAlive(pid)
}
const end = (pid: number | undefined): void => {
  if (pid !== undefined && pidAlive(pid)) process.kill(pid)
}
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
  const scripted = use('proxied', [CLEAN])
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
  const scripted = use('impostor', [CLEAN], ['--other-model'])
  const result = await dispatch(CopyeditTool, { text: DRAFT })
  check('the tool refuses in one sentence that says to run it again', result.refused && /again/.test(result.told) && !result.told.includes(CLEAN), result.told)
  check('the draft was not sent', scripted.captured().every(entry => entry.path !== '/completion'), JSON.stringify(scripted.captured().map(entry => entry.path ?? 'start')))
  const pid = scripted.captured().find(entry => entry.pid !== undefined)?.pid
  check('and that server is stopped', pid !== undefined && (await gone(pid, 6000)), String(pid))
  end(pid)
  await session.closeCopyeditEngine()
}

done('prove-copyedit-host')
