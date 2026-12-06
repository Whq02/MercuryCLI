import { readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { totalmem } from 'node:os'
import { getGlobalConfig, saveGlobalConfig } from '../../../platform/config/globalConfig.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { getEngineModel } from '../../catalogue/engineModel.js'
import { bankedHostRecipes, bankFolder } from '../../hosting/bank.js'
import { gibWords, tokensWords } from '../../local-server/localServerMemory.js'
import { defaultMachineTruth } from '../../local-server/localServerTruth.js'
import type { ServiceSpec } from '../../../tools/engines/project-services/contracts.js'
import { registerOwnerDisposer, unregisterOwnerDisposer } from '../../../engine/run-owner/ownerLifecycle.js'
import { processMainOwner } from '../../../engine/run-owner/resolveOwner.js'
import type { EngineServeRequest, EngineServeRole, EngineServed, HelperModelSize, HelperModelState } from '../../local-engine/contracts.js'
import type { ServeIo } from '../../local-engine/serve.js'
import { LOCAL_MODEL_PREFIX, localRecordFor, localServerName } from './localCatalogue.js'
import { cachedLocalModels, getCachedLocalDiscovery, refreshLocalDiscovery, type LocalModelRecord } from './localDiscovery.js'
import { ENGINE_WORDS, LLAMACPP_RELEASE, type GraphicsDrivers } from '../../local-engine/server/identity.js'
import { ENGINE_BACKEND_WORDS, ENGINE_CHECKPOINTS, QWEN_2B_GGUF } from '../../local-engine/server/models.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { isOneOf } from '../../../platform/primitives/isOneOf.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { pidAlive } from '../../../platform/processes/pidAlive.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'

export type HelperModelSetting = 'off' | HelperModelSize

export const HELPER_MODEL_SETTINGS: readonly HelperModelSetting[] = ['off', '2b', '4b', 'session']

export const HELPER_2B_REPO = QWEN_2B_GGUF.repo
export const HELPER_2B_NAME = QWEN_2B_GGUF.shortName
export const HELPER_2B_WINDOW = 32768
export const HELPER_2B_PROMPT_CACHE_GIB = 1
export const HELPER_4B_PATTERN = /qwen3[._-]?5[-_]4b/i
export const HELPER_SERVICE_NAME = 'mercury-helper'

const GIB = 1024 ** 3
const HELPER_2B_PROJECTED_BYTES = Math.round((1.6 + 0.4 + HELPER_2B_PROMPT_CACHE_GIB + 2) * GIB)
const HELPER_4B_PROJECTED_BYTES = Math.round((2.5 + 4.5 + 1) * GIB)

export const HELPER_JOB_WORDS = {
  titles: 'titles and summaries',
  judge: 'the judge',
  compaction: 'compaction',
  compactionReason: 'a small model can drop details',
}

export const HELPER_NO_SESSION_LOCAL_REASON = 'the session is not on a local model'
export const HELPER_2B_NOT_PULLED_REASON = 'pull the 2B in /model'

let pinnedTwoBOnDisk: boolean | undefined

export function __pinHelper2bOnDiskForTest(onDisk: boolean | undefined): void {
  pinnedTwoBOnDisk = onDisk
}

type HelperEngineRead = { found: boolean; reason?: string }
export const HELPER_2B_NEEDS_LLAMACPP_REASON = 'install llama.cpp in /model'
let pinnedEngine: HelperEngineRead | undefined
let helperEngine: HelperEngineRead | undefined
let helperEngineReading: Promise<void> | undefined
let helperEngineWorld = 0

function forgetHelperEngineRead(): void {
  helperEngineWorld += 1
  helperEngine = undefined
  helperEngineReading = undefined
}

export function __pinHelperEngineForTest(read: HelperEngineRead | undefined): void {
  pinnedEngine = read
  forgetHelperEngineRead()
}

function refreshHelperEngine(): Promise<void> {
  const world = helperEngineWorld
  helperEngineReading ??= (async () => {
    try {
      const { findLocalEngine } = await import('../../local-engine/engine.js')
      const { llamaCppInstallPlan } = await import('../../local-engine/install.js')
      const home = serveIo?.home !== undefined ? { home: serveIo.home } : {}
      const plan = await llamaCppInstallPlan(await findLocalEngine({ ...(serveIo?.env !== undefined ? { env: serveIo.env } : {}), ...home }), home)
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

function usableBytes(): number {
  return defaultMachineTruth(process.platform, totalmem()).usableMemoryBytes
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

export function helperModelChoices(reads: { usable?: number; session?: LocalModelRecord | null; banked4b?: boolean; twoBOnDisk?: boolean; engine?: HelperEngineRead } = {}): HelperModelChoice[] {
  const usable = reads.usable ?? usableBytes()
  const session = reads.session === undefined ? sessionLocalRecord() : reads.session ?? undefined
  const has4b = reads.banked4b ?? banked4b() !== undefined
  const twoBOnDisk = reads.twoBOnDisk ?? pinnedTwoBOnDisk ?? readHelper2bOnDisk()
  const engine = reads.engine ?? pinnedEngine ?? helperEngine
  if (engine?.found !== true) void refreshHelperEngine()
  const fit = (bytes: number): 'fits' | 'does not fit' => (bytes <= usable ? 'fits' : 'does not fit')
  const twoBFit = fit(HELPER_2B_PROJECTED_BYTES)
  const fourBFit = fit(HELPER_4B_PROJECTED_BYTES)
  const twoB: HelperModelChoice = {
    size: '2b',
    label: `2B (${ENGINE_WORDS})`,
    engine: 'mercury',
    memory: `~${gibWords(HELPER_2B_PROJECTED_BYTES)} · an estimate`,
    fit: twoBFit,
    available: twoBOnDisk && engine?.found !== false && twoBFit === 'fits',
    ...(twoBFit !== 'fits' ? {} : !twoBOnDisk ? { reason: HELPER_2B_NOT_PULLED_REASON } : engine?.found === false && engine.reason !== undefined ? { reason: engine.reason } : {}),
    modelId: `${LOCAL_MODEL_PREFIX}${HELPER_2B_NAME}`,
  }
  const fourB: HelperModelChoice = {
    size: '4b',
    label: '4B (llama.cpp)',
    engine: 'llamacpp',
    memory: `~${gibWords(HELPER_4B_PROJECTED_BYTES)} · an estimate`,
    fit: fourBFit,
    available: has4b && fourBFit === 'fits',
    ...(has4b || fourBFit !== 'fits' ? {} : { reason: 'pull it first · /localsetup' }),
  }
  const sessionChoice: HelperModelChoice = session === undefined
    ? { size: 'session', label: 'the session\'s local model', available: false, reason: HELPER_NO_SESSION_LOCAL_REASON }
    : { size: 'session', label: `${session.id} (${localServerName(session)})`, ...(session.server === 'mercury' || session.server === 'llamacpp' ? { engine: session.server } : {}), ...(session.servedBytes !== undefined && gibWords(session.servedBytes) !== gibWords(0) ? { memory: `${gibWords(session.servedBytes)} in use` } : {}), available: true, modelId: `${LOCAL_MODEL_PREFIX}${session.id}` }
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
  const twins = cachedLocalModels().filter(record => record.id.toLowerCase() === serving.id.toLowerCase()).length
  return twins > 1 ? `${LOCAL_MODEL_PREFIX}${serving.server}/${serving.id}` : `${LOCAL_MODEL_PREFIX}${serving.id}`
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

type EngineHealthIo = Pick<ServeIo, 'env' | 'home' | 'platform' | 'servedFile' | 'helperFile'> & { arch?: string; drivers?: () => Promise<GraphicsDrivers>; glibc?: () => Promise<string | undefined>; served?: readonly EngineServed[] }

export async function readEngineHealth(io: EngineHealthIo = serveIo ?? {}): Promise<{ status: 'ok' | 'warn' | 'info'; evidence: string; fix?: string }> {
  const { findLocalEngine } = await import('../../local-engine/engine.js')
  const engine = await findLocalEngine(io)
  if (!engine.llamacpp.found) {
    const { llamaCppInstallPlan } = await import('../../local-engine/install.js')
    const { ggufOnDisk, hfCacheRoot } = await import('../../local-engine/hfCache.js')
    const plan = await llamaCppInstallPlan(engine, io)
    const root = hfCacheRoot(io.env, io.home)
    const pulled = ENGINE_CHECKPOINTS.some(point => ggufOnDisk(root, point.gguf).complete)
    return { status: pulled ? 'warn' : 'info', evidence: engine.llamacpp.refused ?? 'llama.cpp is not installed', ...(plan !== null ? { fix: plan.kind === 'fetch' ? `/model installs release ${LLAMACPP_RELEASE.build}` : `needs ${plan.needs}` } : {}) }
  }
  const { servedByEngine } = await import('../../local-engine/serve.js')
  const served = io.served ?? [...servedByEngine(io), ...servedByEngine({ ...io, role: HELPER_ROLE })]
  const runsOn = [...new Set((served.length > 0 ? served : [{ backend: undefined }]).map(row => ENGINE_BACKEND_WORDS[row.backend ?? engine.llamacpp.gpu?.backend ?? 'cpu']))].join(' and ')
  if (served.length === 0) return { status: 'info', evidence: `${engine.llamacpp.words} · ${runsOn} · nothing served`, fix: '/model' }
  return { status: 'ok', evidence: `${served.map(row => `${row.name} on 127.0.0.1:${row.port} · ${tokensWords(row.window)}`).join(' · ')} · ${engine.llamacpp.words} · ${runsOn}` }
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

export type HelperServeSeam = {
  start: (request: EngineServeRequest) => Promise<EngineServed>
  stop: (name: string) => Promise<void>
  served: () => readonly EngineServed[]
}

export const HELPER_ROLE: EngineServeRole = 'helper'

let serveIo: ServeIo | undefined

export function __pinHelperServeIoForTest(io: ServeIo | undefined): void {
  serveIo = io
  forgetHelperEngineRead()
}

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

export function __pinHelperServeSeamForTest(seam: (() => HelperServeSeam) | undefined): void {
  serveSeam = seam
}

function helperSeam(): HelperServeSeam {
  return (serveSeam ?? defaultServeSeam)()
}

export function helper2bRequest(port: number): EngineServeRequest {
  return { repo: HELPER_2B_REPO, window: HELPER_2B_WINDOW, name: HELPER_2B_NAME, port, promptCacheGib: HELPER_2B_PROMPT_CACHE_GIB, role: HELPER_ROLE }
}

async function start2b(): Promise<void> {
  const seam = helperSeam()
  const port = await freePort()
  const served = await seam.start(helper2bRequest(port))
  helperProcess = { size: '2b', port: served.port, modelId: `${LOCAL_MODEL_PREFIX}${served.name}` }
}

export function helperServedRecord(): EngineServed | undefined {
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
  const model = await bankGgufModel(recipe, folder, totalmem(), process.platform)
  const port = await freePort()
  const spec: ServiceSpec = { ...(await ggufServerPlan(model, folder, { port })), name: HELPER_SERVICE_NAME, lifecycle: 'session' }
  const started = await startGgufServer(model, spec, { port, owner: processMainOwner() })
  const pid = (await import('../../../tools/engines/project-services/serviceManager.js')).readRecord(spec.cwd, HELPER_SERVICE_NAME)?.pid
  helperProcess = { size: '4b', port, modelId: `${LOCAL_MODEL_PREFIX}${ggufModelName(model.recipe)}`, ...(typeof pid === 'number' ? { pid } : {}), stop: started.stop }
}

export async function ensureHelperServing(): Promise<void> {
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

export async function stopHelperServing(): Promise<void> {
  const running = helperProcess
  if (running === undefined) return
  if (running.stop !== undefined) {
    const { liveServiceChildren } = await import('../../../tools/engines/project-services/serviceManager.js')
    if (liveServiceChildren().some(child => child.pid === running.pid)) await running.stop()
  } else if (helperServedRecord()?.port === running.port) await helperSeam().stop(HELPER_2B_NAME)
  if (helperProcess === running) helperProcess = undefined
  clearHelperFailure()
}

export function __pinHelperProcessForTest(started: typeof helperProcess): void {
  helperProcess = started
  if (started !== undefined) registerOwnerDisposer(processMainOwner(), HELPER_SERVICE_NAME, stopHelperServing)
}

export function __resetHelperForTest(): void {
  helperProcess = undefined
  helperStarting = undefined
  clearHelperFailure()
  unregisterOwnerDisposer(processMainOwner(), HELPER_SERVICE_NAME)
}
