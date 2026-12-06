#!/usr/bin/env bun
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as listenTcp } from 'node:net'
import { join } from 'node:path'
import { pinScratchHome, releaseScratchHome } from '../lib/settingsPopupHarness.ts'
import { FAKE_BIN, GIB, MACHINE_48, fakeWorld } from '../local-engine/fixtures/world.ts'
import { fakeLlamaEnv } from '../local-engine/fixtures/fake-llama-server.ts'

const REPO = join(import.meta.dir, '..', '..')
process.chdir(REPO)
const HOME = pinScratchHome('mercury-helper-lifetime')
process.env.HOME = HOME
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
delete process.env.MERCURY_LOCAL_BASE_URL
delete process.env.MERCURY_LOCAL_API_KEY
delete process.env.MERCURY_MODEL

let failures = 0
const helperLifetimeFailHint = 'fix the helper life cycle: start, adopt and stop in src/models/roads/local/helperModel.ts, the start and the session-lifecycle spec in src/models/local-engine/serve.ts, owner-dispose stops in src/engine/run-owner/ownerLifecycle.ts, service records in src/tools/engines/project-services/serviceManager.ts, the port list in src/models/local-engine/remembered.ts, and probe targets in src/models/roads/local/localDiscovery.ts'
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}${ok ? '' : ` — to fix: ${helperLifetimeFailHint}`}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}
async function finish(): Promise<never> {
  await releaseScratchHome(HOME)
  console.log(`\nprove-helper-lifetime: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
  process.exit(failures === 0 ? 0 : 1)
}
const quiet = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const probe = listenTcp()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address()
    probe.close(() => resolve(typeof address === 'object' && address !== null ? address.port : 0))
  })
})
const alive = (pid: number | null | undefined): boolean => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

type Route = (req: IncomingMessage, res: ServerResponse) => boolean
function listen(route: Route): Promise<{ server: Server; root: string; port: number }> {
  return new Promise(resolve => {
    const server = createServer((req, res) => {
      req.on('data', () => {})
      req.on('end', () => {
        if (!route(req, res)) {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end('{}')
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, root: `http://127.0.0.1:${port}`, port })
    })
  })
}
const json = (res: ServerResponse, body: unknown): true => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
  return true
}
const mercuryEngine = (model: string, window: number): Route => (req, res) => {
  const url = req.url ?? ''
  if (url === '/health') return json(res, { status: 'ok', model, memory: { active: 3006477107 }, version: '1.1.4', backend: 'cpu', device: 'Apple M5 Pro', served_by: 'mercury-llamacpp' })
  if (/\/models$/.test(url)) return json(res, { object: 'list', data: [{ id: model, object: 'model', created: 1, owned_by: 'mercury', served_by: 'mercury-llamacpp', context_length: window, reasoning: { default_enabled: true } }] })
  return false
}
const helper2b = await listen(mercuryEngine('qwen3.5-2b', 32768))
const session4b = await listen(mercuryEngine('qwen3.5-4b', 131072))
process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=${session4b.root}`

section('§0 the modules import')
const mods = await (async () => {
  try {
    return {
      helper: await import('../../src/models/roads/local/helperModel.js'),
      remembered: await import('../../src/models/local-engine/remembered.js'),
      discovery: await import('../../src/models/roads/local/localDiscovery.js'),
      serve: await import('../../src/models/local-engine/serve.js'),
      engine: await import('../../src/models/local-engine/engine.js'),
      identity: await import('../../src/models/local-engine/server/identity.js'),
      llama: await import('../../src/models/local-engine/server/llama.js'),
      manager: await import('../../src/tools/engines/project-services/serviceManager.js'),
      lifecycle: await import('../../src/engine/run-owner/ownerLifecycle.js'),
      resolveOwner: await import('../../src/engine/run-owner/resolveOwner.js'),
      config: await import('../../src/platform/config/globalConfig.js'),
    }
  } catch (error) {
    check('the modules import', false, error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error))
    return undefined
  }
})()
const ready = mods ?? (await finish())
check('the modules import', true)
const { helper, remembered, discovery, serve, engine, identity, llama, manager, lifecycle, resolveOwner, config } = ready
config.enableConfigs()
await discovery.refreshLocalDiscovery({ force: true })
helper.__pinHelper2bOnDiskForTest(true)
helper.__pinHelperEngineForTest({ found: true })
const owner = resolveOwner.processMainOwner()
const point = { repo: helper.HELPER_2B_REPO, shortName: helper.HELPER_2B_NAME, promptCacheGib: 1 }
const helper2bAgain = await listen(mercuryEngine('qwen3.5-2b', 32768))
const ENTRY = engine.engineEntry()
const probeOnlySession = async (): Promise<void> => {
  process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
  await discovery.refreshLocalDiscovery({ force: true })
  process.env.MERCURY_LOCAL_PROBE_TARGETS = `mercury=${session4b.root}`
}

section('§1 the specs: the helper role is a session-lifecycle service, the session role stays a project service')
{
  const helperSpec = serve.engineServiceSpec(ENTRY, point, 32768, 50876, HOME, 'qwen3.5-2b', {}, 'helper')
  const mainSpec = serve.engineServiceSpec(ENTRY, point, 262144, 8080, HOME)
  check('the helper spec: mercury-engine-helper · lifecycle session · restart never', helperSpec.name === 'mercury-engine-helper' && helperSpec.lifecycle === 'session' && helperSpec.restart === 'never', JSON.stringify({ name: helperSpec.name, lifecycle: helperSpec.lifecycle }))
  check('the main slot spec: mercury-engine · lifecycle project', mainSpec.name === 'mercury-engine' && mainSpec.lifecycle === 'project' && mainSpec.restart === 'never', JSON.stringify({ name: mainSpec.name, lifecycle: mainSpec.lifecycle }))
}

section('§2 the seam: the helper a session starts ends when that session\'s owner is disposed; the seam\'s stop sees the helper\'s name once, helperProcess is cleared')
{
  helper.__resetHelperForTest()
  const started: Array<Record<string, unknown>> = []
  const stopped: string[] = []
  let record: { repo: string; name: string; port: number; window: number; pid: number; startedAt: string; promptCacheGib: number } | undefined
  helper.__pinHelperServeSeamForTest(() => ({
    start: async request => {
      started.push({ ...request })
      record = { repo: request.repo, name: request.name ?? 'x', port: helper2b.port, window: request.window, pid: 777, startedAt: '2026-11-07T00:00:01.000Z', promptCacheGib: 1 }
      return record
    },
    stop: async name => {
      stopped.push(name)
      record = undefined
    },
    served: () => (record === undefined ? [] : [record]),
  }))
  helper.writeHelperModelSetting({ size: '2b' })
  await helper.ensureHelperServing()
  check('the helper started once through the seam: role helper, the 2B by name', started.length === 1 && started[0]?.role === 'helper' && started[0].name === 'qwen3.5-2b', JSON.stringify(started))
  check('its own process is known by its port', helper.readHelperModelState().port === helper2b.port && helper.helperServedRecord()?.port === helper2b.port, JSON.stringify(helper.readHelperModelState()))
  await lifecycle.disposeOwner(owner)
  await quiet(100)
  check('disposing the owner stops the helper: the seam\'s stop called once with the helper\'s name', JSON.stringify(stopped) === JSON.stringify(['qwen3.5-2b']), JSON.stringify(stopped))
  await discovery.refreshLocalDiscovery({ force: true })
  check('helperProcess is cleared: no port in the state, no served record', helper.readHelperModelState().port === undefined && helper.helperServedRecord() === undefined, JSON.stringify(helper.readHelperModelState()))
  check('the session role saw no stop', !stopped.some(name => name === 'qwen3.5-4b'))
  await helper.ensureHelperServing()
  check('this session starts it again', started.length === 2 && helper.readHelperModelState().port === helper2b.port, JSON.stringify(started))
  record = { ...record!, port: helper2bAgain.port, pid: 778 }
  await lifecycle.disposeOwner(owner)
  await probeOnlySession()
  check('the starter\'s end leaves a helper another session restarted since: the record names another port, the seam saw no second stop, helperProcess is cleared', stopped.length === 1 && helper.readHelperModelState().port === undefined, JSON.stringify({ stopped, state: helper.readHelperModelState() }))
  record = undefined
  const stops: string[] = []
  const fourB = await manager.startService({ spec: { name: 'mercury-helper', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: HOME, readiness: [], readinessMode: 'all', restart: 'never', lifecycle: 'session' }, sessionId: 'proof' })
  const fourBPid = 'record' in fourB ? fourB.record.pid : null
  helper.__pinHelperProcessForTest({ size: '4b', port: 4242, modelId: 'local/qwen3.5-4b', pid: 4242, stop: async () => { stops.push('stale') } })
  await lifecycle.disposeOwner(owner)
  check('a 4B this process no longer holds (its pid is not our child) is left alone at the owner\'s dispose: its stop is not called, helperProcess cleared', stops.length === 0 && helper.readHelperModelState().port === undefined, JSON.stringify({ stops, state: helper.readHelperModelState() }))
  if (fourBPid !== null) helper.__pinHelperProcessForTest({ size: '4b', port: 4243, modelId: 'local/qwen3.5-4b', pid: fourBPid, stop: async () => { stops.push('own'); await manager.stopService(HOME, 'mercury-helper') } })
  await lifecycle.disposeOwner(owner)
  check('a 4B this process started and still holds ends at the owner\'s dispose through its own stop: the child gone, helperProcess cleared', JSON.stringify(stops) === JSON.stringify(['own']) && !alive(fourBPid) && helper.readHelperModelState().port === undefined, JSON.stringify({ stops, alive: alive(fourBPid), state: helper.readHelperModelState() }))
  await manager.stopService(HOME, 'mercury-helper')
  helper.__pinHelperServeSeamForTest(undefined)
  helper.writeHelperModelSetting({ size: 'off' })
}

section('§3 the service manager: a session-lifecycle helper owned by the session dies at the owner\'s dispose; a project-lifecycle main slot in the same project is untouched')
{
  const idle = { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], readiness: [] }
  const helperSpec = { ...serve.engineServiceSpec(ENTRY, point, 32768, 50876, HOME, 'qwen3.5-2b', {}, 'helper'), ...idle }
  const mainSpec = { ...serve.engineServiceSpec(ENTRY, point, 262144, 8080, HOME), ...idle }
  const helperStart = await manager.startService({ spec: helperSpec, sessionId: 'proof', owner })
  const mainStart = await manager.startService({ spec: mainSpec, sessionId: 'proof' })
  const helperPid = 'record' in helperStart ? helperStart.record.pid : null
  const mainPid = 'record' in mainStart ? mainStart.record.pid : null
  check('both services started: mercury-engine-helper (owned by the session) and mercury-engine (the main slot, no owner)', alive(helperPid) && alive(mainPid), JSON.stringify({ helperStart, mainStart }))
  check('the records: mercury-engine-helper lifecycle session, mercury-engine lifecycle project', manager.readRecord(HOME, 'mercury-engine-helper')?.spec.lifecycle === 'session' && manager.readRecord(HOME, 'mercury-engine')?.spec.lifecycle === 'project', JSON.stringify({ helper: manager.readRecord(HOME, 'mercury-engine-helper')?.spec.lifecycle, main: manager.readRecord(HOME, 'mercury-engine')?.spec.lifecycle }))
  await lifecycle.disposeOwner(owner)
  await quiet(200)
  check('the owner\'s dispose ends the helper: its process gone, its record stopped', !alive(helperPid) && manager.readRecord(HOME, 'mercury-engine-helper')?.state === 'stopped', JSON.stringify({ alive: alive(helperPid), state: manager.readRecord(HOME, 'mercury-engine-helper')?.state }))
  check('the main slot is untouched by the same dispose: its process alive, its record live', alive(mainPid) && manager.readRecord(HOME, 'mercury-engine')?.state !== 'stopped', JSON.stringify({ alive: alive(mainPid), state: manager.readRecord(HOME, 'mercury-engine')?.state }))
  await manager.stopService(HOME, 'mercury-engine-helper')
  await manager.stopService(HOME, 'mercury-engine')
  check('the main slot stops only when asked', !alive(mainPid) && manager.readRecord(HOME, 'mercury-engine')?.state === 'stopped')
}

section('§4 the remembered ports are never written for the helper: a start leaves local-engine/remembered.json byte-identical, discovery probes the helper\'s port from its own record, a second session finds it there, a stop removes nothing because nothing was added')
{
  helper.__resetHelperForTest()
  const started: Array<Record<string, unknown>> = []
  const stopped: string[] = []
  let record: { repo: string; name: string; port: number; window: number; pid: number; startedAt: string; promptCacheGib: number } | undefined
  let startFails = false
  helper.__pinHelperServeSeamForTest(() => ({
    start: async request => {
      started.push({ ...request })
      if (startFails) throw new Error('the fake start refused')
      record = { repo: request.repo, name: request.name ?? 'x', port: helper2b.port, window: request.window, pid: 777, startedAt: '2026-11-07T00:00:02.000Z', promptCacheGib: 1 }
      return record
    },
    stop: async name => {
      stopped.push(name)
      record = undefined
    },
    served: () => (record === undefined ? [] : [record]),
  }))
  remembered.forgetEnginePort(helper2b.port)
  remembered.rememberEnginePort(session4b.port)
  await discovery.refreshLocalDiscovery({ force: true })
  const hostsFile = join(HOME, 'local-engine', 'remembered.json')
  const before = readFileSync(hostsFile, 'utf8')
  check('the remembered ports hold the session server\'s port and nothing of the helper', JSON.stringify(remembered.enginePorts()) === JSON.stringify([session4b.port]) && !before.includes(String(helper2b.port)), before)
  helper.writeHelperModelSetting({ size: '2b' })
  await helper.ensureHelperServing()
  check('the helper started once through the seam', started.length === 1 && helper.readHelperModelState().port === helper2b.port, JSON.stringify(started))
  check('the remembered file is byte-identical after the start', readFileSync(hostsFile, 'utf8') === before, readFileSync(hostsFile, 'utf8'))
  check('discovery probes the helper\'s port from the helper\'s own record, beside the remembered ports', discovery.localProbeTargets().some(target => target.kind === 'mercury' && target.root === helper2b.root) && discovery.localProbeTargets().some(target => target.root === session4b.root), JSON.stringify(discovery.localProbeTargets()))
  check('the helper\'s model is in the catalogue on its own port', discovery.cachedLocalModels().some(model => model.id === 'qwen3.5-2b' && model.baseUrl === `${helper2b.root}/v1`), JSON.stringify(discovery.cachedLocalModels().map(model => [model.id, model.baseUrl])))
  await helper.stopHelperServing()
  check('the owning session\'s stop goes through the seam once', JSON.stringify(stopped) === JSON.stringify(['qwen3.5-2b']), JSON.stringify(stopped))
  check('a stop removes nothing from the remembered file because nothing was added', readFileSync(hostsFile, 'utf8') === before && JSON.stringify(remembered.enginePorts()) === JSON.stringify([session4b.port]), readFileSync(hostsFile, 'utf8'))
  await discovery.refreshLocalDiscovery({ force: true })
  check('with the record gone discovery no longer probes the helper\'s port', !discovery.localProbeTargets().some(target => target.root === helper2b.root) && helper.readHelperModelState().port === undefined, JSON.stringify(discovery.localProbeTargets()))
  await helper.ensureHelperServing()
  check('the next job\'s ensureHelperServing starts it again', started.length === 2 && helper.readHelperModelState().port === helper2b.port, JSON.stringify(started))
  helper.__resetHelperForTest()
  await discovery.refreshLocalDiscovery({ force: true })
  const readPort = helper.readHelperPort()
  check('a second session with the setting on finds the helper through the record, no process of its own in hand: readHelperPort reads its port, discovery lists it', readPort === helper2b.port && discovery.localProbeTargets().some(target => target.root === helper2b.root), JSON.stringify({ readPort }))
  await helper.ensureHelperServing()
  check('that session uses the serving helper: no third start, its port known, its model in the catalogue', started.length === 2 && helper.readHelperModelState().port === helper2b.port && discovery.cachedLocalModels().some(model => model.id === 'qwen3.5-2b' && model.baseUrl === `${helper2b.root}/v1`), JSON.stringify(started))
  check('the remembered file is still byte-identical', readFileSync(hostsFile, 'utf8') === before)
  helper.__resetHelperForTest()
  record = undefined
  await probeOnlySession()
  await helper.ensureHelperServing()
  check('a session that started the helper holds its port', started.length === 3 && helper.readHelperModelState().port === helper2b.port, JSON.stringify(started))
  record = { ...record!, port: helper2bAgain.port, pid: 779 }
  await probeOnlySession()
  check('another session restarted the helper elsewhere and this session\'s catalogue does not list it yet', helper.readHelperModelState().port === helper2b.port && !discovery.cachedLocalModels().some(model => model.id === 'qwen3.5-2b'), JSON.stringify(helper.readHelperModelState()))
  await helper.ensureHelperServing()
  check('the next job adopts the live helper from the record instead of starting over it: no start, helperProcess names the record\'s port, readHelperPort too', started.length === 3 && helper.readHelperModelState().port === helper2bAgain.port && helper.readHelperPort() === helper2bAgain.port, JSON.stringify({ started, state: helper.readHelperModelState() }))
  await discovery.refreshLocalDiscovery({ force: true })
  check('discovery probes the adopted port and the catalogue carries the live helper there', discovery.localProbeTargets().some(target => target.root === helper2bAgain.root) && discovery.cachedLocalModels().some(model => model.id === 'qwen3.5-2b' && model.baseUrl === `${helper2bAgain.root}/v1`), JSON.stringify(discovery.cachedLocalModels().map(model => [model.id, model.baseUrl])))
  await lifecycle.disposeOwner(owner)
  check('the adopter\'s end leaves the helper it did not start: the seam saw no stop, the record stands', stopped.length === 1 && helper.helperServedRecord()?.port === helper2bAgain.port, JSON.stringify(stopped))
  record = undefined
  await probeOnlySession()
  startFails = true
  await helper.ensureHelperServing()
  const failed = await helper.readHelperHealth()
  check('with no live record and a start that fails, the stale own port was forgotten before the start: no port in hand, the failure on the /health row', started.length === 4 && helper.readHelperModelState().port === undefined && failed?.status === 'warn' && failed.evidence === "2B (Mercury's engine) · the fake start refused" && failed.fix === '/config → Helper model', JSON.stringify({ started: started.length, state: helper.readHelperModelState(), failed }))
  startFails = false
  await helper.ensureHelperServing()
  const held = await helper.readHelperHealth()
  check('the next job\'s start happens and is held, and the /health row says where it serves', started.length === 5 && helper.readHelperModelState().port === helper2b.port && held?.status === 'ok' && held.evidence === `2B (Mercury's engine) · qwen3.5-2b on 127.0.0.1:${helper2b.port} · titles and summaries ✓ · the judge ✓ · compaction ✗ · a small model can drop details`, JSON.stringify({ started, held }))
  helper.__pinHelperServeSeamForTest(undefined)
  helper.__resetHelperForTest()
  helper.writeHelperModelSetting({ size: 'off' })
}

section('§5 the real road: the helper\'s own seam drives serve.startEngine against the engine entry and a fake llama-server; a real start and stop leave the remembered file byte-identical; a second session adopts the real record; only the starter\'s end stops the real process')
{
  helper.__resetHelperForTest()
  helper.__pinHelperServeSeamForTest(undefined)
  const hostsFile = join(HOME, 'local-engine', 'remembered.json')
  const before = readFileSync(hostsFile, 'utf8')
  const { QWEN_2B_GGUF } = await import('../../src/models/local-engine/server/models.js')
  const world = fakeWorld('helper-lifetime', { ggufSeeds: [QWEN_2B_GGUF.gguf], env: fakeLlamaEnv(identity.LLAMACPP_RELEASE) })
  const runtimeBin = llama.llamaRuntimeBin(world.home)
  mkdirSync(runtimeBin, { recursive: true })
  copyFileSync(join(FAKE_BIN, 'llama-server'), join(runtimeBin, 'llama-server'))
  const realPath = process.env.PATH
  process.env.PATH = world.env.PATH
  const serveIo = { entry: ENTRY, cwd: world.cwd, sessionId: 'proof', env: { ...world.env, HOME: world.home }, home: world.home, serviceEnv: { ...world.serviceEnv, HOME: world.home }, servedFile: join(world.home, 'served.json'), machine: MACHINE_48, freeMemoryBytes: async () => 40 * GIB, startWaitMs: 30_000 }
  helper.__pinHelperServeIoForTest(serveIo)
  helper.writeHelperModelSetting({ size: '2b' })
  await probeOnlySession()
  await helper.ensureHelperServing()
  const record = helper.helperServedRecord()
  const service = manager.readRecord(world.cwd, 'mercury-engine-helper')
  check('a real mercury-engine-helper service started through serve.startEngine: a live record with a pid, lifecycle session, the engine entry under process.execPath', record !== undefined && service !== null && alive(service.pid) && service.spec.lifecycle === 'session' && service.spec.command === process.execPath && service.spec.args.slice(0, 4).join(' ') === `${ENTRY} --local-engine serve unsloth/Qwen3.5-2B-GGUF`, JSON.stringify({ record, state: service?.state, lifecycle: service?.spec.lifecycle, args: service?.spec.args, health: await helper.readHelperHealth() }))
  check('the remembered file is byte-identical after the real start (red with the no-op rememberPort hook removed from the seam)', readFileSync(hostsFile, 'utf8') === before, readFileSync(hostsFile, 'utf8'))
  check('readHelperPort reads the real record; discovery lists the port; the catalogue carries the 2B the engine serves there', record !== undefined && helper.readHelperPort() === record.port && discovery.localProbeTargets().some(target => target.root === `http://127.0.0.1:${record.port}`) && discovery.cachedLocalModels().some(model => model.id === 'qwen3.5-2b' && model.server === 'mercury' && model.baseUrl === `http://127.0.0.1:${record.port}/v1`), JSON.stringify(discovery.cachedLocalModels().map(model => [model.id, model.baseUrl])))
  helper.__resetHelperForTest()
  await probeOnlySession()
  const disposers = lifecycle.ownerLifecycleCounts().adhoc
  await helper.ensureHelperServing()
  check('a second session adopts the real record: the same pid serves, no second service, helperProcess names the record\'s port', manager.readRecord(world.cwd, 'mercury-engine-helper')?.pid === service?.pid && record !== undefined && helper.readHelperModelState().port === record.port, JSON.stringify({ pid: manager.readRecord(world.cwd, 'mercury-engine-helper')?.pid, state: helper.readHelperModelState() }))
  check('adoption registers no end-of-session stop: the owner\'s disposers are as before, the process still serves', lifecycle.ownerLifecycleCounts().adhoc === disposers && service !== null && alive(service.pid), JSON.stringify({ before: disposers, after: lifecycle.ownerLifecycleCounts().adhoc }))
  const otherCwd = join(world.root, 'other-project')
  mkdirSync(otherCwd, { recursive: true })
  const overlapping = await serve.startEngine(helper.helper2bRequest(await freePort()), { ...serveIo, cwd: otherCwd, owner, rememberPort: () => undefined }).then(served => served, error => ({ error: String(error) }))
  check('a second session\'s start arriving while a live helper record exists adopts it in serve.startEngine itself: the live record\'s facts come back, the first process still serves, no second service was spawned, no stop was issued', 'port' in overlapping && record !== undefined && service !== null && overlapping.port === record.port && overlapping.pid === service.pid && alive(service.pid) && manager.readRecord(world.cwd, 'mercury-engine-helper')?.pid === service.pid && manager.readRecord(otherCwd, 'mercury-engine-helper') === null, JSON.stringify(overlapping))
  await manager.stopService(otherCwd, 'mercury-engine-helper')
  const helperFile = join(world.home, 'helper.json')
  const liveRecordText = readFileSync(helperFile, 'utf8')
  writeFileSync(helperFile, 'null\n')
  let restored = false
  const failing = await serve.startEngine(helper.helper2bRequest(await freePort()), { ...serveIo, cwd: otherCwd, owner, rememberPort: () => undefined, serviceEnv: { ...serveIo.serviceEnv, FAKE_LLAMA_DIE: '1', FAKE_LLAMA_DIE_AFTER_MS: '1500' }, onLoading: () => { if (!restored) { writeFileSync(helperFile, liveRecordText); restored = true } } }).then(() => 'started', error => String(error))
  check('a helper start that fails while another session\'s live record was written meanwhile never blanks that record: the first helper is still the record', failing !== 'started' && restored && readFileSync(helperFile, 'utf8') === liveRecordText && record !== undefined && helper.helperServedRecord()?.port === record.port, JSON.stringify({ failing, restored, file: readFileSync(helperFile, 'utf8') }))
  await manager.stopService(otherCwd, 'mercury-engine-helper')
  if (record !== undefined) helper.__pinHelperProcessForTest({ size: '2b', port: record.port, modelId: 'local/qwen3.5-2b' })
  check('the starter holds one end-of-session stop', lifecycle.ownerLifecycleCounts().adhoc === disposers + 1)
  if (record !== undefined) remembered.rememberEnginePort(record.port)
  const seeded = readFileSync(hostsFile, 'utf8')
  check('for the stop, the owner remembers a server on the helper\'s own number', record !== undefined && seeded !== before && remembered.enginePorts().includes(record.port))
  await lifecycle.disposeOwner(owner)
  await quiet(200)
  check('the starter\'s end stops the real helper through stopHelperServing: process gone, service record stopped, helper.json written null (only the seam\'s stop writes that)', service !== null && !alive(service.pid) && manager.readRecord(world.cwd, 'mercury-engine-helper')?.state === 'stopped' && readFileSync(helperFile, 'utf8').trim() === 'null' && helper.helperServedRecord() === undefined, JSON.stringify({ alive: alive(service?.pid), state: manager.readRecord(world.cwd, 'mercury-engine-helper')?.state, file: readFileSync(helperFile, 'utf8') }))
  check('the real stop leaves the owner\'s remembered port on the helper\'s number alone (red with the no-op forgetPort hook removed from the seam)', readFileSync(hostsFile, 'utf8') === seeded, readFileSync(hostsFile, 'utf8'))
  if (record !== undefined) remembered.forgetEnginePort(record.port)
  check('the remembered file is back to its bytes before the real road', readFileSync(hostsFile, 'utf8') === before)
  await discovery.refreshLocalDiscovery({ force: true })
  check('nothing of the helper is listed or held once it is gone: helperProcess cleared, no port in the state', !discovery.cachedLocalModels().some(model => model.id === 'qwen3.5-2b') && helper.readHelperModelState().port === undefined, JSON.stringify(helper.readHelperModelState()))
  helper.__pinHelperServeIoForTest(undefined)
  process.env.PATH = realPath
  rmSync(world.root, { recursive: true, force: true })
  helper.__resetHelperForTest()
  helper.writeHelperModelSetting({ size: 'off' })
}

for (const s of [helper2b.server, helper2bAgain.server, session4b.server]) s.close()
await finish()
