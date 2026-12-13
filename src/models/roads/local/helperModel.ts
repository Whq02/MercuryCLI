import { readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { getGlobalConfig, saveGlobalConfig } from '../../../platform/config/globalConfig.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { getEngineModel } from '../../catalogue/engineModel.js'
import { bankedHostRecipes, bankFolder } from '../../hosting/bank.js'
import { evaluateLocalFit, localMachineFrom, PROMPT_CACHE_MAX_MIB, unifiedGpuOf, type LocalMachine } from '../../local-fit/index.js'
import { gibWords, tokensWords } from '../../local-server/localServerMemory.js'
import { projectOfService, type ServiceSpec } from '../../../tools/engines/project-services/contracts.js'
import { registerOwnerDisposer, unregisterOwnerDisposer } from '../../../engine/run-owner/ownerLifecycle.js'
import { processMainOwner } from '../../../engine/run-owner/resolveOwner.js'
import type { EngineServeRequest, EngineServeRole, EngineServed, HelperModelSize, HelperModelState } from '../../local-engine/contracts.js'
import type { ServeIo } from '../../local-engine/serve.js'
import { LOCAL_MODEL_PREFIX, dedicatedHelperModelId, localModelIdOf, localRecordFor, localServerName } from './localCatalogue.js'
import { cachedLocalModels, getCachedLocalDiscovery, localModelName, refreshLocalDiscovery, type LocalModelRecord } from './localDiscovery.js'
import { ENGINE_WORDS, LLAMACPP_RELEASE, type GraphicsDrivers } from '../../local-engine/server/identity.js'
import { ENGINE_BACKEND_WORDS, ENGINE_CHECKPOINTS, QWEN_2B_GGUF, type EngineCheckpoint } from '../../local-engine/server/models.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { isOneOf } from '../../../platform/primitives/isOneOf.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { pidAlive } from '../../../platform/processes/pidAlive.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { withDeadline } from '../../../platform/async/deadline.js'

export type HelperModelSetting = 'off' | HelperModelSize

const HELPER_MODEL_SETTINGS: readonly HelperModelSetting[] = ['off', '2b', '4b', 'session']

const HELPER_2B_REPO = QWEN_2B_GGUF.repo
const HELPER_2B_NAME = QWEN_2B_GGUF.shortName
const HELPER_2B_WINDOW = 32768
const HELPER_4B_WINDOW = 32768
const HELPER_2B_PROMPT_CACHE_GIB = 1
const HELPER_4B_PATTERN = /qwen3[._-]?5[-_]4b/i
const HELPER_SERVICE_NAME = 'mercury-helper'
const HELPER_4B_CHECKPOINT: EngineCheckpoint = ENGINE_CHECKPOINTS.find(point => point.shortName === 'qwen3.5-4b') ?? QWEN_2B_GGUF

export const HELPER_JOB_WORDS = {
  titles: 'titles and summaries',
  judge: 'the judge',
  compaction: 'compaction',
  compactionReason: 'a small model can drop details',
}

const HELPER_NO_SESSION_LOCAL_REASON = 'the session is not on a local model'
const HELPER_2B_NOT_PULLED_REASON = 'pull the 2B in /model'

let pinnedTwoBOnDisk: boolean | undefined

type HelperEngineRead = { found: boolean; reason?: string }
const HELPER_2B_NEEDS_LLAMACPP_REASON = 'install llama.cpp in /model'
let pinnedEngine: HelperEngineRead | undefined
let helperEngine: HelperEngineRead | undefined
let helperEngineReading: Promise<void> | undefined
let helperEngineWorld = 0

function refreshHelperEngine(): Promise<void> {
  const world = helperEngineWorld
  helperEngineReading ??= (async () => {
    try {
      const { findLocalEngine } = await import('../../local-engine/engine.js')
      const { llamaCppInstallPlan } = await import('../../local-engine/install.js')
      const seam = { ...(serveIo?.env !== undefined ? { env: serveIo.env } : {}), ...(serveIo?.home !== undefined ? { home: serveIo.home } : {}) }
      const plan = await llamaCppInstallPlan(await findLocalEngine(seam), seam)
      if (world === helperEngineWorld) helperEngine = plan === null ? { found: true } : { found: false, reason: plan.kind === 'fetch' ? HELPER_2B_NEEDS_LLAMACPP_REASON : `needs ${plan.needs}` }
    } catch (error) {
      passedOver(error)
    } finally {
      if (world === helperEngineWorld) helperEngineReading = undefined
    }
  })()
  return helperEngineReading
}

function readHelper2bOnDisk(): boolean {
  try {
    const { ggufOnDisk, hfCacheRoot } = require('../../local-engine/hfCache.js') as typeof import('../../local-engine/hfCache.js')
    return ggufOnDisk(hfCacheRoot(), QWEN_2B_GGUF.gguf).complete
  } catch (error) {
    passedOver(error)
    return false
  }
}

export interface HelperModelChoice {
  size: HelperModelSetting
  label: string
  engine?: 'mercury' | 'llamacpp'
  memory?: string
  fit?: 'fits' | 'does not fit'
  available: boolean
  reason?: string
  modelId?: string
}

interface HelperConfigShape {
  helperModel?: { size?: string; compaction?: boolean }
}

export function readHelperModelSetting(config: HelperConfigShape = getGlobalConfig() as HelperConfigShape): { size: HelperModelSetting; compaction: boolean } {
  const raw = config.helperModel
  const size = typeof raw?.size === 'string' && isOneOf(HELPER_MODEL_SETTINGS, raw.size) ? raw.size : 'off'
  return { size, compaction: raw?.compaction === true }
}

export function writeHelperModelSetting(next: { size?: HelperModelSetting; compaction?: boolean }, write: (updater: (config: ReturnType<typeof getGlobalConfig>) => ReturnType<typeof getGlobalConfig>) => void = saveGlobalConfig): void {
  write(config => {
    const current = readHelperModelSetting(config as HelperConfigShape)
    const merged = { size: next.size ?? current.size, compaction: next.compaction ?? current.compaction }
    return { ...config, helperModel: merged } as ReturnType<typeof getGlobalConfig>
  })
}

export function nextHelperModelSetting(current: HelperModelSetting, direction: 1 | -1, choices: readonly HelperModelChoice[] = helperModelChoices()): HelperModelSetting {
  const order = choices.map(choice => choice.size)
  const at = Math.max(0, order.indexOf(current))
  for (let step = 1; step <= order.length; step++) {
    const candidate = choices[(at + direction * step + order.length * order.length) % order.length]!
    if (candidate.available) return candidate.size
  }
  return current
}

function helperMachineOf(usable?: number): LocalMachine {
  const base = localMachineFrom({})
  if (usable !== undefined) {
    return process.platform === 'darwin'
      ? localMachineFrom({ ramBytes: base.ramBytes, ramUsableBytes: usable, gpu: unifiedGpuOf(base.chip, usable, 'machine') })
      : localMachineFrom({ ramBytes: base.ramBytes, ramUsableBytes: usable, gpuState: 'none' })
  }
  if (process.platform === 'darwin') {
    return localMachineFrom({ ramBytes: base.ramBytes, gpu: unifiedGpuOf(base.chip, base.ramUsableBytes, 'machine') })
  }
  return base
}

function helperCheckpointFit(point: EngineCheckpoint, window: number, machine: LocalMachine, reservedBytes: number) {
  return evaluateLocalFit(machine, {
    name: point.label,
    weightsBytes: point.weightsBytes,
    kv: { bytesPerToken: point.kvBytesPerToken },
    window,
    cacheTypes: point.kvCache,
    gpu: {
      weightsBytes: point.onGpu.weightsBytes,
      contextBytes: point.onGpu.contextBytes,
      computeBytes: point.onGpu.computeBytes,
      computeBytesPerToken: point.onGpu.computeBytesPerToken,
    },
    promptCacheMaxMib: PROMPT_CACHE_MAX_MIB,
    ...(reservedBytes > 0 ? { reserved: { gpuBytes: reservedBytes, ramBytes: reservedBytes } } : {}),
  })
}

function sessionLocalRecord(): LocalModelRecord | undefined {
  try {
    return localRecordFor(getEngineModel())
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function banked4b(): { model: string; weightsGb: number } | undefined {
  try {
    const recipe = bankedHostRecipes(bankFolder()).find(row => HELPER_4B_PATTERN.test(row.model) && typeof row.weightFile === 'string')
    return recipe ? { model: recipe.model, weightsGb: recipe.weightsGb } : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function helperModelChoices(reads: { usable?: number; machine?: LocalMachine; session?: LocalModelRecord | null; banked4b?: boolean; twoBOnDisk?: boolean; engine?: HelperEngineRead } = {}): HelperModelChoice[] {
  const machine = reads.machine ?? helperMachineOf(reads.usable)
  const session = reads.session === undefined ? sessionLocalRecord() : reads.session ?? undefined
  const reserved = session?.servedBytes ?? 0
  const has4b = reads.banked4b ?? banked4b() !== undefined
  const twoBOnDisk = reads.twoBOnDisk ?? pinnedTwoBOnDisk ?? readHelper2bOnDisk()
  const engine = reads.engine ?? pinnedEngine ?? helperEngine
  if (engine?.found !== true) void refreshHelperEngine()
  const twoBResult = helperCheckpointFit(QWEN_2B_GGUF, HELPER_2B_WINDOW, machine, reserved)
  const fourBResult = helperCheckpointFit(HELPER_4B_CHECKPOINT, HELPER_4B_WINDOW, machine, reserved)
  const twoBFit: 'fits' | 'does not fit' = twoBResult.verdict === 'fits' || twoBResult.verdict === 'close-apps' ? 'fits' : 'does not fit'
  const fourBFit: 'fits' | 'does not fit' = fourBResult.verdict === 'fits' || fourBResult.verdict === 'close-apps' ? 'fits' : 'does not fit'
  const twoB: HelperModelChoice = {
    size: '2b',
    label: `2B (${ENGINE_WORDS})`,
    engine: 'mercury',
    memory: `~${gibWords(twoBResult.totalMemoryBytes)} · estimate`,
    fit: twoBFit,
    available: twoBOnDisk && engine?.found !== false && twoBFit === 'fits',
    ...(twoBFit !== 'fits' ? {} : !twoBOnDisk ? { reason: HELPER_2B_NOT_PULLED_REASON } : engine?.found === false && engine.reason !== undefined ? { reason: engine.reason } : {}),
    modelId: `${LOCAL_MODEL_PREFIX}${HELPER_2B_NAME}`,
  }
  const fourB: HelperModelChoice = {
    size: '4b',
    label: '4B (llama.cpp)',
    engine: 'llamacpp',
    memory: `~${gibWords(fourBResult.totalMemoryBytes)} · estimate`,
    fit: fourBFit,
    available: has4b && fourBFit === 'fits',
    ...(has4b || fourBFit !== 'fits' ? {} : { reason: 'pull it first · /localsetup' }),
  }
  const sessionChoice: HelperModelChoice = session === undefined
    ? { size: 'session', label: 'the session\'s local model', available: false, reason: HELPER_NO_SESSION_LOCAL_REASON }
    : { size: 'session', label: `${localModelName(session)} (${localServerName(session)})`, ...(session.server === 'mercury' || session.server === 'llamacpp' ? { engine: session.server } : {}), ...(session.servedBytes !== undefined && gibWords(session.servedBytes) !== gibWords(0) ? { memory: `${gibWords(session.servedBytes)} in use` } : {}), available: true, modelId: `${LOCAL_MODEL_PREFIX}${session.id}` }
  return [{ size: 'off', label: 'off', available: true }, twoB, fourB, sessionChoice]
}

export function helperChoiceWords(choice: HelperModelChoice): string {
  const parts = [choice.label]
  if (choice.memory !== undefined) parts.push(choice.memory)
  if (choice.fit !== undefined && choice.fit !== 'fits') parts.push(choice.fit)
  if (choice.reason !== undefined) parts.push(choice.reason)
  return parts.join(' · ')
}

export function helperJobsWords(compaction: boolean): string {
  return `${HELPER_JOB_WORDS.titles} ✓ · ${HELPER_JOB_WORDS.judge} ✓ · ${HELPER_JOB_WORDS.compaction} ${compaction ? '✓' : `✗ · ${HELPER_JOB_WORDS.compactionReason}`}`
}

let helperProcess: { size: HelperModelSize; port: number; modelId: string; pid?: number; stop?: () => Promise<void> } | undefined
let helperStarting: Promise<void> | undefined

function helperFailureFile(): string {
  const serve = require('../../local-engine/serve.js') as typeof import('../../local-engine/serve.js')
  return serve.helperFailureFile(serveIo)
}

function readHelperFailure(size: HelperModelSize): string | undefined {
  try {
    const record = JSON.parse(readFileSync(helperFailureFile(), 'utf8')) as { reason?: unknown; size?: unknown; pid?: unknown } | null
    return typeof record?.reason === 'string' && record.size === size && typeof record.pid === 'number' && pidAlive(record.pid) ? record.reason : undefined
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return undefined
  }
}

function writeHelperFailure(reason: string, size: HelperModelSize): void {
  try {
    publishAtomicSync(helperFailureFile(), JSON.stringify({ reason, size, pid: process.pid, at: new Date().toISOString() }) + '\n', { mode: 0o600 })
  } catch (error) {
    passedOver(error)
  }
}

function clearHelperFailure(): void {
  try {
    rmSync(helperFailureFile(), { force: true })
  } catch (error) {
    passedOver(error)
  }
}

function helperServing(size: HelperModelSize): LocalModelRecord | undefined {
  if (size === 'session') return sessionLocalRecord()
  const records = cachedLocalModels()
  const own = helperProcess?.size === size ? records.find(record => record.baseUrl === `http://127.0.0.1:${helperProcess!.port}/v1`) : undefined
  if (own !== undefined) return own
  const sessionBase = sessionLocalRecord()?.baseUrl
  return size === '2b'
    ? records.find(record => record.server === 'mercury' && record.id === HELPER_2B_NAME && record.baseUrl !== sessionBase)
    : records.find(record => record.server === 'llamacpp' && HELPER_4B_PATTERN.test(record.id) && record.baseUrl !== sessionBase)
}

export function readHelperModelState(): HelperModelState {
  const setting = readHelperModelSetting()
  if (setting.size === 'off') return { enabled: false }
  const serving = helperServing(setting.size)
  const choice = helperModelChoices().find(row => row.size === setting.size)
  const engine = choice?.engine ?? (setting.size === '4b' ? 'llamacpp' : 'mercury')
  const port = serving !== undefined ? Number(new URL(serving.baseUrl).port) : helperProcess?.port
  return {
    enabled: choice?.available === true,
    size: setting.size,
    engine,
    ...(setting.size === '2b' ? { repo: HELPER_2B_REPO } : setting.size === '4b' && banked4b() !== undefined ? { repo: banked4b()!.model } : {}),
    ...(port !== undefined && Number.isFinite(port) ? { port } : {}),
  }
}

export function helperModelId(opts: { start?: boolean } = {}): string | undefined {
  const setting = readHelperModelSetting()
  if (setting.size === 'off') return undefined
  const choice = helperModelChoices().find(row => row.size === setting.size)
  if (choice?.available !== true) return undefined
  const serving = helperServing(setting.size)
  if (serving === undefined) {
    if (opts.start !== false) void ensureHelperServing().catch(passedOverAs(undefined))
    return undefined
  }
  return setting.size === 'session' ? localModelIdOf(serving) : dedicatedHelperModelId(serving)
}

export function helperFoldModelId(): string | undefined {
  return readHelperModelSetting().compaction ? helperModelId({ start: false }) : undefined
}

export function helperHeadingWords(): string | undefined {
  const setting = readHelperModelSetting()
  if (setting.size === 'off') return undefined
  const choice = helperModelChoices().find(row => row.size === setting.size)
  if (choice?.available !== true) return undefined
  return `helper ${setting.size === 'session' ? choice.label.replace(/\s*\(.*\)$/, '') : setting.size.toUpperCase()}`
}

export const HELPER_HEALTH_LABEL = 'Helper model'

export async function readHelperHealth(): Promise<{ status: 'ok' | 'warn' | 'info'; evidence: string; fix?: string } | undefined> {
  const setting = readHelperModelSetting()
  if (setting.size === 'off') return undefined
  if (setting.size === '2b' && pinnedEngine === undefined) await refreshHelperEngine()
  const choice = helperModelChoices().find(row => row.size === setting.size)
  if (choice === undefined) return undefined
  if (!choice.available) return { status: 'warn', evidence: `${helperChoiceWords(choice)} · not running`, fix: '/config → Helper model' }
  const failure = readHelperFailure(setting.size)
  if (failure !== undefined) return { status: 'warn', evidence: `${choice.label} · ${failure}`, fix: '/config → Helper model' }
  const snapshot = getCachedLocalDiscovery() ?? (await refreshLocalDiscovery())
  const state = readHelperModelState()
  const address = state.port !== undefined ? `127.0.0.1:${state.port}` : undefined
  const serving = address !== undefined ? snapshot.servers.find(server => server.baseUrl === `http://${address}/v1`)?.models[0] : undefined
  return {
    status: state.enabled && (address !== undefined || setting.size === 'session') ? 'ok' : 'info',
    evidence: `${choice.label}${serving !== undefined ? ` · ${serving.id} on ${address}` : address !== undefined ? ` · on ${address}` : ' · starting when first needed'} · ${helperJobsWords(setting.compaction)}`,
  }
}

export const ENGINE_HEALTH_LABEL = ENGINE_WORDS
const ENGINE_HEALTH_WAIT_MS = 8_000

type EngineHealthIo = Pick<ServeIo, 'env' | 'home' | 'platform' | 'servedFile' | 'helperFile' | 'signal'> & { arch?: string; drivers?: () => Promise<GraphicsDrivers>; glibc?: () => Promise<string | undefined>; served?: readonly EngineServed[]; fetchImpl?: typeof fetch }

type RunningEngineHealth = { backend?: keyof typeof ENGINE_BACKEND_WORDS; device?: string; words?: string }

async function readRunningEngineHealth(port: number, io: Pick<EngineHealthIo, 'signal' | 'fetchImpl'>): Promise<RunningEngineHealth | null> {
  if (io.signal?.aborted) return null
  const timer = AbortSignal.timeout(1_500)
  const signal = io.signal !== undefined ? AbortSignal.any([io.signal, timer]) : timer
  try {
    const response = await (io.fetchImpl ?? fetch)(`http://127.0.0.1:${port}/health`, { signal })
    if (!response.ok) return null
    const body = (await response.json()) as { backend?: unknown; device?: unknown; engine?: { words?: unknown } }
    if (body === null || typeof body !== 'object') return null
    const backend = typeof body.backend === 'string' && body.backend in ENGINE_BACKEND_WORDS ? (body.backend as keyof typeof ENGINE_BACKEND_WORDS) : undefined
    const device = typeof body.device === 'string' && body.device.trim() !== '' ? body.device.trim() : undefined
    const words = typeof body.engine?.words === 'string' && body.engine.words.trim() !== '' ? body.engine.words.trim() : undefined
    return { ...(backend !== undefined ? { backend } : {}), ...(device !== undefined ? { device } : {}), ...(words !== undefined ? { words } : {}) }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export async function readEngineHealth(io: EngineHealthIo = serveIo ?? {}): Promise<{ status: 'ok' | 'warn' | 'info'; evidence: string; fix?: string }> {
  const { servedByEngine } = await import('../../local-engine/serve.js')
  const served = io.served ?? [...servedByEngine(io), ...servedByEngine({ ...io, role: HELPER_ROLE })]
  if (served.length > 0) {
    const live = await Promise.all(served.map(row => readRunningEngineHealth(row.port, io)))
    const wordsList = [...new Set(live.map(info => info?.words).filter((w): w is string => w !== undefined))]
    const words = wordsList.length > 0 ? wordsList.join(' and ') : 'llama.cpp'
    const runsOn = [...new Set(served.map((row, index) => {
      const info = live[index]
      const backend = ENGINE_BACKEND_WORDS[info?.backend ?? row.backend ?? 'cpu']
      return info?.device !== undefined ? `${backend} (${info.device})` : backend
    }))].join(' and ')
    return { status: 'ok', evidence: `${served.map(row => `${row.name} on 127.0.0.1:${row.port} · ${tokensWords(row.window)}`).join(' · ')} · ${words} · ${runsOn}` }
  }
  const { findLocalEngine } = await import('../../local-engine/engine.js')
  const waiting = new AbortController()
  let asked = 'llama.cpp'
  const engine = await withDeadline(
    findLocalEngine({ ...io, signal: io.signal !== undefined ? AbortSignal.any([io.signal, waiting.signal]) : waiting.signal, onAsk: words => { asked = words } }),
    ENGINE_HEALTH_WAIT_MS,
    () => {
      waiting.abort()
      return undefined
    },
    { unref: true },
  )
  if (engine === undefined) return { status: 'info', evidence: `no answer from ${asked} in ${ENGINE_HEALTH_WAIT_MS / 1000} s, which the system's own check of a program on its first run can cause · nothing served`, fix: '/model' }
  if (!engine.llamacpp.found) {
    const { ggufOnDisk, hfCacheRoot } = await import('../../local-engine/hfCache.js')
    const root = hfCacheRoot(io.env, io.home)
    const evidence = engine.llamacpp.refused ?? 'llama.cpp is not installed'
    if (!ENGINE_CHECKPOINTS.some(point => ggufOnDisk(root, point.gguf).complete)) return { status: 'info', evidence, fix: '/model' }
    const { llamaCppInstallPlan } = await import('../../local-engine/install.js')
    const plan = await llamaCppInstallPlan(engine, io)
    return { status: 'warn', evidence, ...(plan !== null ? { fix: plan.kind === 'fetch' ? `/model installs release ${LLAMACPP_RELEASE.build}` : `needs ${plan.needs}` } : {}) }
  }
  const runsOn = ENGINE_BACKEND_WORDS[engine.llamacpp.gpu?.backend ?? 'cpu']
  return { status: 'info', evidence: `${engine.llamacpp.words} · ${runsOn} · nothing served`, fix: '/model' }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('no free port'))))
    })
  })
}

type HelperServeSeam = {
  start: (request: EngineServeRequest) => Promise<EngineServed>
  stop: (name: string) => Promise<void>
  served: () => readonly EngineServed[]
}

const HELPER_ROLE: EngineServeRole = 'helper'

let serveIo: ServeIo | undefined

function defaultServeSeam(): HelperServeSeam {
  const serve = require('../../local-engine/serve.js') as typeof import('../../local-engine/serve.js')
  const roleIo = { ...serveIo, role: HELPER_ROLE, forgetPort: () => undefined }
  return {
    start: request => serve.startEngine(request, { ...serveIo, owner: processMainOwner(), rememberPort: () => undefined }),
    stop: async name => {
      await serve.stopEngine(name, roleIo)
    },
    served: () => serve.servedByEngine(roleIo),
  }
}

let serveSeam: (() => HelperServeSeam) | undefined

function helperSeam(): HelperServeSeam {
  return (serveSeam ?? defaultServeSeam)()
}

function helper2bRequest(port: number): EngineServeRequest {
  return { repo: HELPER_2B_REPO, window: HELPER_2B_WINDOW, name: HELPER_2B_NAME, port, promptCacheGib: HELPER_2B_PROMPT_CACHE_GIB, role: HELPER_ROLE }
}

async function start2b(): Promise<void> {
  const seam = helperSeam()
  const port = await freePort()
  const served = await seam.start(helper2bRequest(port))
  helperProcess = { size: '2b', port: served.port, modelId: `${LOCAL_MODEL_PREFIX}${served.name}` }
}

function helperServedRecord(): EngineServed | undefined {
  return helperSeam().served().find(record => record.name === HELPER_2B_NAME)
}

function adopt2b(): boolean {
  const record = helperServedRecord()
  if (record === undefined) {
    if (helperProcess?.size === '2b') helperProcess = undefined
    return false
  }
  if (helperProcess?.port === record.port) return true
  helperProcess = { size: '2b', port: record.port, modelId: `${LOCAL_MODEL_PREFIX}${record.name}` }
  unregisterOwnerDisposer(processMainOwner(), HELPER_SERVICE_NAME)
  return true
}

export function readHelperPort(): number | undefined {
  if (helperProcess?.size !== '2b' && readHelperModelSetting().size !== '2b') return undefined
  return helperServedRecord()?.port ?? (helperProcess?.size === '2b' ? helperProcess.port : undefined)
}

async function start4b(): Promise<void> {
  const folder = bankFolder()
  const recipe = folder === undefined ? undefined : bankedHostRecipes(folder).find(row => HELPER_4B_PATTERN.test(row.model) && typeof row.weightFile === 'string')
  if (folder === undefined || recipe === undefined) throw new Error('pull the 4B first · /localsetup')
  const { bankGgufModel, ggufModelName } = await import('../../local-setup/ggufModels.js')
  const { ggufServerPlan, startGgufServer } = await import('../../local-setup/ggufServer.js')
  const model = await bankGgufModel(recipe, folder, localMachineFrom({}).ramBytes, process.platform)
  const port = await freePort()
  const { spec: plan, gate } = await ggufServerPlan(model, folder, { port })
  const spec: ServiceSpec = { ...plan, name: HELPER_SERVICE_NAME, lifecycle: 'session' }
  const started = await startGgufServer(model, { spec, gate }, { port, owner: processMainOwner() })
  const pid = (await import('../../../tools/engines/project-services/serviceManager.js')).readRecord(projectOfService(spec), HELPER_SERVICE_NAME)?.pid
  helperProcess = { size: '4b', port, modelId: `${LOCAL_MODEL_PREFIX}${ggufModelName(model.recipe)}`, ...(typeof pid === 'number' ? { pid } : {}), stop: started.stop }
}

async function ensureHelperServing(): Promise<void> {
  const setting = readHelperModelSetting()
  if (setting.size === 'off' || setting.size === 'session') return
  const size = setting.size
  if (helperServing(size) !== undefined) return
  if (helperStarting !== undefined) return helperStarting
  helperStarting = (async () => {
    try {
      if (size === '2b' && pinnedEngine === undefined) {
        await refreshHelperEngine()
        if (helperEngine?.found === false) return
      }
      if (size === '4b' || !adopt2b()) {
        if (size === '2b') await start2b()
        else await start4b()
        registerOwnerDisposer(processMainOwner(), HELPER_SERVICE_NAME, stopHelperServing)
      }
      clearHelperFailure()
      await refreshLocalDiscovery({ force: true })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      writeHelperFailure(reason, size)
      logForDebugging(`helper model: ${reason}`)
    } finally {
      helperStarting = undefined
    }
  })()
  return helperStarting
}

async function stopHelperServing(): Promise<void> {
  const running = helperProcess
  if (running === undefined) return
  if (running.stop !== undefined) {
    const { liveServiceChildren } = await import('../../../tools/engines/project-services/serviceManager.js')
    if (liveServiceChildren().some(child => child.pid === running.pid)) await running.stop()
  } else if (helperServedRecord()?.port === running.port) await helperSeam().stop(HELPER_2B_NAME)
  if (helperProcess === running) helperProcess = undefined
  clearHelperFailure()
}
