import { createServer } from 'node:net'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { getSessionId } from '../../boot/process-state/processState.js'
import { getCwd } from '../../platform/files/cwd.js'
import { bankModelPath } from '../hosting/bank.js'
import { ENGINE_ADMISSION_SHARE } from '../local-engine/server/models.js'
import { parseDarwinVmStat, readLinuxMemAvailableBytes } from '../local-fit/availableMemory.js'
import { admitLocalEngineStart, startLocalEngineService, type LocalStartGatePass, type LocalStartGateVerdict } from '../local-fit/gate.js'
import { readStandInAvailableRamBytes } from '../local-fit/standIn.js'
import { PROMPT_CACHE_MAX_MIB } from '../local-fit/promptCache.js'
import { stopService, waitForReady } from '../../tools/engines/project-services/serviceManager.js'
import type { ServiceSpec } from '../../tools/engines/project-services/contracts.js'
import { probeLlamaCpp } from '../roads/local/localDiscovery.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { GGUF_DRAFT, GGUF_LAZY_TENSOR, type GgufLine } from './ggufFit.js'
import { ggufCarriesDraftHead, ggufDefaultChoice, ggufLargestFirst, ggufLazyOnCpu, ggufModelName, ggufPlanOf, type GgufChoice, type GgufModel } from './ggufModels.js'
import { forgetGgufServer, ggufServiceOf, rememberGgufServer } from './ggufServers.js'
import { llamaEngineCandidates, llamaServerPaths, type LlamaEngine } from './llamaEngine.js'
import { resolveSetupIo } from './setupIo.js'
import type { SetupIo } from './setupTypes.js'

export const GGUF_IDLE_SECONDS = 900
const GGUF_SAMPLING_FLAGS: ReadonlyArray<readonly [string, string]> = [['temp', '--temp'], ['top_p', '--top-p'], ['top_k', '--top-k'], ['min_p', '--min-p']]
const ggufDraftArgs = (depth: number = GGUF_DRAFT.depth): string[] => ['--spec-draft-n-max', String(depth), '--spec-draft-type-k', GGUF_DRAFT.cache, '--spec-draft-type-v', GGUF_DRAFT.cache, '--spec-draft-n-ubatch', String(GGUF_DRAFT.ubatch)]
export interface GgufServerIo extends SetupIo { cwd?: string; port?: number; owner?: OwnerKey; serverCommand?: string; serverArgs?: string[]; availableMemory?: () => Promise<number>; engine?: LlamaEngine; projectionWaitMs?: number }
export async function findLlamaServer(seam: GgufServerIo = {}): Promise<string | undefined> {
  if (seam.serverCommand) return seam.serverCommand
  return (await llamaServerPaths(seam))[0]?.path
}
async function engineOf(seam: GgufServerIo): Promise<{ command: string; flags: ReadonlySet<string>; discreteCard: boolean }> {
  const engine = seam.engine ?? (await llamaEngineCandidates(seam))[0]
  if (engine !== undefined) return { command: engine.path, flags: engine.flags, discreteCard: engine.card !== undefined }
  const found = await findLlamaServer(seam)
  if (found) return { command: found, flags: new Set(), discreteCard: false }
  throw new Error('No llama.cpp on this machine: open /localsetup and pick the model; its engine line fetches llama.cpp or takes one you name.')
}
export async function availableGgufMemory(seam: GgufServerIo): Promise<number> {
  if (seam.availableMemory) return seam.availableMemory()
  const standIn = readStandInAvailableRamBytes()
  if (standIn !== undefined) return standIn
  const io = resolveSetupIo(seam)
  if (io.platform === 'darwin') {
    const result = await io.exec('/usr/bin/vm_stat', [], { timeoutMs: 5000 })
    const bytes = result.rc === 0 ? parseDarwinVmStat(result.stdout) : undefined
    if (bytes === undefined) throw new Error('Cannot read available memory; try /localsetup again.')
    return bytes
  }
  if (io.platform === 'linux') {
    return readLinuxMemAvailableBytes() ?? freemem()
  }
  return freemem()
}
const flagNumber = (value: number): string => String(Number(value.toFixed(4)))
function ggufSamplingArgs(model: GgufModel, flags: ReadonlySet<string>): string[] {
  const kv = model.header?.kv ?? {}
  return GGUF_SAMPLING_FLAGS.flatMap(([key, flag]) => {
    const value = kv['general.sampling.' + key]
    return typeof value === 'number' && Number.isFinite(value) && flags.has(flag) ? [flag, flagNumber(value)] : []
  })
}
export function ggufServerArgs(model: GgufModel, directory: string, port: number, flags: ReadonlySet<string>, line: GgufLine | 'today', serverArgs: readonly string[] = [], cacheRamMib: number = PROMPT_CACHE_MAX_MIB): string[] {
  const today = line === 'today'
  const window = today ? model.fit!.window : line.window
  const cache = today ? model.fit!.cacheType : line.cache
  const asBefore = today && ggufLargestFirst(model)
  const drafted = !today && line.draft
  const draft = drafted || (today && ggufCarriesDraftHead(model))
  const lazy = !today && ggufLazyOnCpu(model.headers ?? [], flags)
  return [
    ...serverArgs,
    '--model', join(directory, model.recipe.weightFile!),
    ...(model.recipe.mmproj ? ['--mmproj', join(directory, model.recipe.mmproj), ...(!today && line.projector === 'cpu' ? ['--no-mmproj-offload'] : [])] : []),
    '--alias', ggufModelName(model.recipe), '--host', '127.0.0.1', '--port', String(port), '--jinja',
    ...(model.recipe.chatTemplateFile ? ['--chat-template-file', join(directory, model.recipe.chatTemplateFile)] : []),
    ...(draft ? ['--spec-type', 'draft-mtp'] : []),
    '--n-gpu-layers', 'all', '--ctx-size', String(window), '--parallel', '1', '--flash-attn', 'on',
    '--cache-type-k', cache, '--cache-type-v', cache,
    ...(flags.has('--cache-ram') ? ['--cache-ram', String(cacheRamMib)] : []),
    ...(!today && line.ubatch !== undefined ? ['--ubatch-size', String(line.ubatch)] : []),
    ...(drafted ? ggufDraftArgs(line.depth) : []),
    ...(lazy ? ['--override-tensor', GGUF_LAZY_TENSOR + '=CPU', ...(flags.has('--load-mode') ? ['--load-mode', 'mmap'] : []), ...(flags.has('--lazy-mode') ? ['--lazy-mode', 'on'] : [])] : []),
    ...(asBefore ? [] : ggufSamplingArgs(model, flags)),
    ...(!asBefore && flags.has('--sleep-idle-seconds') ? ['--sleep-idle-seconds', String(GGUF_IDLE_SECONDS)] : []),
  ]
}
export async function admitGgufServerStart(model: GgufModel, seam: GgufServerIo, choice: GgufChoice | undefined = ggufDefaultChoice(model)): Promise<LocalStartGateVerdict> {
  const plan = ggufPlanOf(model, choice)
  if (choice === undefined || plan === undefined || !plan.fits) throw new Error(model.error ?? 'This model does not fit. Choose another file or free memory.')
  const { discreteCard } = await engineOf(seam)
  const io = resolveSetupIo(seam)
  const limitBytes = discreteCard ? Math.round(io.totalMemoryBytes * ENGINE_ADMISSION_SHARE) : (model.derived?.limitBytes ?? model.fit?.usableBytes)
  return admitLocalEngineStart({
    needBytes: plan.takesBytes,
    onDiscreteCard: discreteCard,
    platform: io.platform,
    availableRamBytes: await availableGgufMemory(seam),
    promptCache: { maxMib: PROMPT_CACHE_MAX_MIB, ...(limitBytes !== undefined ? { hardwareRoomBytes: discreteCard ? limitBytes : limitBytes - plan.needBytes } : {}) },
  })
}
export async function ggufServerPlan(model: GgufModel, folder: string, seam: GgufServerIo, gate: LocalStartGatePass, choice: GgufChoice | undefined = ggufDefaultChoice(model)): Promise<ServiceSpec> {
  const plan = ggufPlanOf(model, choice)
  if (choice === undefined || plan === undefined || !plan.fits) throw new Error(model.error ?? 'This model does not fit. Choose another file or free memory.')
  const port = seam.port ?? 8080
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a port from 1024 to 65535.')
  const { command, flags } = await engineOf(seam)
  return {
    name: 'local-gguf',
    command,
    args: ggufServerArgs(model, model.folder ?? bankModelPath(folder, model.recipe), port, flags, choice.kind === 'today' ? 'today' : choice.option, seam.serverArgs, gate.promptCacheMib),
    cwd: seam.cwd ?? getCwd(),
    lifecycle: 'project',
    readiness: [{ kind: 'http', url: 'http://127.0.0.1:' + port + '/health' }],
    readinessMode: 'all',
    restart: 'never',
  }
}
async function requireFreePort(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = createServer()
    server.once('error', () => reject(new Error('Port ' + port + ' is in use. Stop its server before loading this model.')))
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()))
  })
}
export async function stopGgufServer(root: string): Promise<void> {
  const service = ggufServiceOf(root)
  if (service === undefined) throw new Error(`Mercury did not start the server at ${root}: stop it where it was started.`)
  const stopped = await stopService(service.cwd, service.name)
  if ('error' in stopped) throw new Error('Stop ' + service.name + ' with Service: ' + stopped.error)
  forgetGgufServer(root)
}
export async function startGgufServer(model: GgufModel, spec: ServiceSpec, seam: GgufServerIo, gate: LocalStartGatePass, choice: GgufChoice | undefined = ggufDefaultChoice(model)): Promise<{ root: string; stop: () => Promise<void> }> {
  const io = resolveSetupIo(seam)
  io.signal?.throwIfAborted()
  const plan = ggufPlanOf(model, choice)
  if (plan === undefined) throw new Error(model.error ?? 'This model does not fit. Choose another file or free memory.')
  const port = Number(spec.args[spec.args.indexOf('--port') + 1])
  await requireFreePort(port)
  io.signal?.throwIfAborted()
  const started = await startLocalEngineService(gate, { spec, sessionId: getSessionId(), ...(seam.owner !== undefined ? { owner: seam.owner } : {}) })
  if ('error' in started) throw new Error(started.error)
  const root = 'http://127.0.0.1:' + port
  const stop = async (): Promise<void> => {
    const stopped = await stopService(spec.cwd, spec.name)
    if ('error' in stopped || stopped.note) throw new Error('Stop ' + spec.name + ' with Service: ' + ('error' in stopped ? stopped.error : stopped.note))
    forgetGgufServer(root)
  }
  try {
    const deadline = io.now() + (seam.startWaitMs ?? 10 * 60_000)
    for (;;) {
      io.signal?.throwIfAborted()
      const ready = await waitForReady(spec.cwd, spec.name, 500)
      if (ready.ready) break
      if (!ready.record || ['failed', 'stopped'].includes(ready.record.state)) throw new Error('llama-server exited. Open Service logs for ' + spec.name + '.')
      if (io.now() >= deadline) throw new Error('llama-server has not loaded the model. Open Service logs for ' + spec.name + '.')
    }
    const server = await probeLlamaCpp(root, { fetchImpl: io.fetchImpl, signal: io.signal })
    const served = server?.models.find(row => row.id === ggufModelName(model.recipe))
    if (served?.contextWindow?.source !== 'served' || served.contextWindow.tokens !== plan.window) throw new Error('llama-server did not serve the selected model and context.')
    rememberGgufServer(root, { cwd: spec.cwd, name: spec.name, startNeed: { needBytes: gate.needBytes, onDiscreteCard: gate.onDiscreteCard } })
    return { root, stop }
  } catch (error) { await stop(); throw error }
}
