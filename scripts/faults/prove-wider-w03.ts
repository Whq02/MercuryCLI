#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { FAKE_BIN, GIB, MACHINE_48, fakeWorld } from '../local-engine/fixtures/world.ts'
import { fakeLlamaEnv } from '../local-engine/fixtures/fake-llama-server.ts'

;(globalThis as Record<string, unknown>).MACRO ??= { VERSION: '1.0.0' }
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_LOCAL_BASE_URL
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const serve = await import('../../src/models/local-engine/serve.ts')
const engine = await import('../../src/models/local-engine/engine.ts')
const identity = await import('../../src/models/local-engine/server/identity.ts')
const models = await import('../../src/models/local-engine/server/models.ts')
const llama = await import('../../src/models/local-engine/server/llama.ts')
const road = await import('../../src/commands/model/engine/road.ts')
const facts = await import('../../src/commands/model/engine/facts.ts')
const receipts = await import('../../src/models/facts/seatReceipts.ts')
const POSIX_MODES = process.platform !== 'win32' && (typeof process.getuid !== 'function' || process.getuid() !== 0)
const QWEN_2B = models.QWEN_2B_GGUF

const W03_FIX_HINTS: Array<[string, string]> = [
  ['clean start', 'fix startEngine in src/models/local-engine/serve.ts so a start with no side-step failure returns an empty warnings list'],
  ['clean stop', 'fix stopEngine in src/models/local-engine/serve.ts so a stop with no side-step failure returns an empty warnings list'],
  ['start side-step failures', 'fix onEngineAct in src/commands/model/engine/road.ts and startEngine in src/models/local-engine/serve.ts so a failing rememberPort or rememberWindow is put in the road notice as a plain sentence while the start succeeds'],
  ['stop side-step failures', 'fix onEngineAct in src/commands/model/engine/road.ts and stopEngine in src/models/local-engine/serve.ts so a failing forgetPort reaches the notice while the stop succeeds'],
  ['stopEngine on', 'fix stopEngine in src/models/local-engine/serve.ts so an unreadable or damaged served file resolves with readError and is left as it is, and an absent file has no readError'],
  ['onEngineAct stop', 'fix onEngineAct in src/commands/model/engine/road.ts so a served record that cannot be read puts the read-error sentence in the notice and mints no stopped receipt'],
]

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const fix = cond ? undefined : W03_FIX_HINTS.find(([prefix]) => label.startsWith(prefix))?.[1]
  const shown = !cond && (detail || fix) ? ` — ${[detail.slice(0, 600), fix].filter(Boolean).join(' | ')}` : ''
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown}`)
}
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => resolve(typeof address === 'object' && address !== null ? address.port : 0))
    })
  })
}

function engineWorld(prefix: string): ReturnType<typeof fakeWorld> {
  const world = fakeWorld(prefix, { ggufSeeds: [QWEN_2B.gguf], env: fakeLlamaEnv(identity.LLAMACPP_RELEASE) })
  const runtimeBin = llama.llamaRuntimeBin(world.home)
  mkdirSync(runtimeBin, { recursive: true })
  copyFileSync(join(FAKE_BIN, 'llama-server'), join(runtimeBin, 'llama-server'))
  return world
}

console.log('w03-1: startEngine and stopEngine surface side-step failures in result and notice')
{
  const world = engineWorld('wider-w03-1')
  const servedFile = join(world.home, 'served.json')
  const port = await freePort()
  process.env.PATH = world.env.PATH!
  const baseServeIo = {
    entry: engine.engineEntry(),
    cwd: world.cwd,
    sessionId: 'proof',
    env: { ...world.env, HOME: world.home },
    home: world.home,
    serviceEnv: { ...world.serviceEnv, HOME: world.home },
    servedFile,
    machine: MACHINE_48,
    freeMemoryBytes: async () => 40 * GIB,
    rememberPort: () => undefined,
    rememberWindow: () => undefined,
    forgetPort: () => undefined,
  }
  const readFacts = (serveIo: object = baseServeIo) => (): ReturnType<typeof facts.readEngineFacts> => facts.readEngineFacts({ cacheRoot: world.cache, machine: MACHINE_48, env: world.env, home: world.home, servedFile, localModels: () => [], ...serveIo }, road.engineRoadActs())
  const prove = { env: { ...world.env, MERCURY_LOCAL_PROBE_TARGETS: 'none' }, persist: () => ({ sentence: ' · saved' }), setAppState: () => undefined, focusedConnector: () => ({ carrier: 'in-process' }) as never }

  const clean = await serve.startEngine({ repo: QWEN_2B.repo, window: 32_768, port }, baseServeIo)
  check('clean start returns empty warnings list', Array.isArray(clean.warnings) && clean.warnings.length === 0, JSON.stringify(clean.warnings))
  const cleanStopped = await serve.stopEngine('qwen3.5-2b', { servedFile, forgetPort: () => undefined })
  check('clean stop returns empty warnings list', Array.isArray(cleanStopped.warnings) && cleanStopped.warnings.length === 0 && cleanStopped.readError === undefined, JSON.stringify(cleanStopped))

  road.__resetEngineRoadForTest()
  const before = await readFacts()()
  const row = before.rows.find(candidate => candidate.repo === QWEN_2B.repo)!
  const dbg = await import('../../src/platform/logs/debugLog.ts')
  const prevNodeEnv = process.env.NODE_ENV
  delete process.env.NODE_ENV
  dbg.enableDebugLogging()
  const dbgPath = dbg.getDebugLogPath()
  const failing = { ...baseServeIo, rememberPort: () => { throw new Error('port-store-ro') }, rememberWindow: () => { throw new Error('window-store-ro') } }
  await road.onEngineAct({ kind: 'serve', row, window: 32_768 }, readFacts(), { serve: failing, prove })
  await dbg.flushDebugLogs()
  if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv
  const dbgText = (() => { try { return readFileSync(dbgPath, 'utf8') } catch { return '' } })()
  const startNotice = road.engineRoadNotice() ?? ''
  const servedPort = serve.servedByEngine({ servedFile })[0]?.port
  const wantPort = `port ${servedPort} could not be saved — the next start may pick another`
  const wantWindow = 'the window for qwen3.5-2b could not be saved — the next start may offer the earlier window'
  check(
    'start side-step failures (rememberPort, rememberWindow) put plain sentences in the notice and log raw errors to debug log while the model serves',
    servedPort !== undefined &&
      startNotice.includes(wantPort) &&
      startNotice.includes(wantWindow) &&
      !startNotice.includes('port-store-ro') &&
      !startNotice.includes('window-store-ro') &&
      dbgText.includes('port-store-ro') &&
      dbgText.includes('window-store-ro'),
    JSON.stringify({ startNotice, served: serve.servedByEngine({ servedFile }), dbg: dbgText.slice(-300) }),
  )

  road.__resetEngineRoadForTest()
  const live = await readFacts()()
  const liveRow = live.rows.find(candidate => candidate.repo === QWEN_2B.repo)!
  await road.onEngineAct({ kind: 'stop', row: liveRow }, readFacts(), { serve: { servedFile, forgetPort: () => { throw new Error('forget-port-ro') } } })
  const stopNotice = road.engineRoadNotice() ?? ''
  check(
    'stop side-step failures (forgetPort) surface in the notice while stop succeeds',
    liveRow.state === 'serving' && serve.servedByEngine({ servedFile }).length === 0 && stopNotice === `stopped qwen3.5-2b · port ${servedPort} was not removed (forget-port-ro), so discovery may still probe it`,
    JSON.stringify({ stopNotice, remaining: serve.servedByEngine({ servedFile }).length }),
  )
}

console.log('w03-2: stopEngine reports an unreadable or damaged served record instead of claiming stopped')
{
  const world = engineWorld('wider-w03-2')
  const corruptFile = join(world.home, 'corrupt-served.json')
  writeFileSync(corruptFile, '{"repo": "broken', 'utf8')
  const stopResult = await serve.stopEngine('qwen3.5-2b', { servedFile: corruptFile })
  check(
    'stopEngine on damaged served.json resolves with readError and leaves file intact',
    typeof stopResult.readError === 'string' && stopResult.readError.length > 0 && readFileSync(corruptFile, 'utf8') === '{"repo": "broken',
    JSON.stringify(stopResult),
  )
  const seenReceipts: string[] = []
  const unsub = receipts.subscribeSeatReceipts(r => seenReceipts.push(r.text))
  const receiptsBefore = seenReceipts.length
  const fakeServed = [{ repo: QWEN_2B.repo, name: 'qwen3.5-2b', port: 18080, window: 32_768, pid: 99999, startedAt: new Date().toISOString(), promptCacheGib: 1 }]
  road.__resetEngineRoadForTest()
  const read = (): ReturnType<typeof facts.readEngineFacts> => facts.readEngineFacts({ cacheRoot: world.cache, machine: MACHINE_48, env: world.env, home: world.home, servedFile: corruptFile, served: fakeServed, localModels: () => [] }, road.engineRoadActs())
  const row = (await read()).rows.find(candidate => candidate.repo === QWEN_2B.repo)!
  await road.onEngineAct({ kind: 'stop', row }, read, { serve: { servedFile: corruptFile } })
  const notice = road.engineRoadNotice() ?? ''
  check(
    'onEngineAct stop puts the read-error sentence in the notice instead of "stopped <name>" and mints no stopped receipt',
    notice.startsWith('the record of what is already serving could not be read (') && notice.endsWith(') · nothing was stopped') && !notice.includes('stopped qwen3.5-2b') && seenReceipts.slice(receiptsBefore).every(text => !text.includes('stopped qwen3.5-2b')),
    JSON.stringify({ notice, minted: seenReceipts.slice(receiptsBefore) }),
  )
  unsub()
  if (POSIX_MODES) {
    const lockedFile = join(world.home, 'locked-served.json')
    writeFileSync(lockedFile, '{"repo":"org/m","name":"m","port":8080,"window":32768,"pid":1,"startedAt":"2026-01-01T00:00:00Z","promptCacheGib":1,"project":"/tmp"}\n', 'utf8')
    chmodSync(lockedFile, 0o000)
    const lockedResult = await serve.stopEngine('m', { servedFile: lockedFile })
    chmodSync(lockedFile, 0o600)
    check('stopEngine on EACCES served.json resolves with readError', typeof lockedResult.readError === 'string' && lockedResult.readError.length > 0, JSON.stringify(lockedResult))
  }
  const absentResult = await serve.stopEngine('m', { servedFile: join(world.home, 'absent.json') })
  check('stopEngine on absent served.json has no readError', absentResult.readError === undefined, JSON.stringify(absentResult))
}

console.log(`\n${failures === 0 ? 'GREEN' : `RED (${failures})`}: prove-wider-w03`)
process.exit(failures === 0 ? 0 : 1)
