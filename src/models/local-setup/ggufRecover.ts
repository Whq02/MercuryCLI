import { getSessionId } from '../../boot/process-state/processState.js'
import { readLogs, readRecord, startService, stopService, waitForReady } from '../../tools/engines/project-services/serviceManager.js'
import { localStartRefusal, localStartShort, readAvailableRamBytes, type LocalStartNeed } from '../local-fit/index.js'
import { engineServiceOf } from '../local-engine/serve.js'
import { ggufServiceOf } from './ggufServers.js'
import { GGUF_GPU_MEMORY_LOG } from './ggufFault.js'
import { resolveSetupIo } from './setupIo.js'
import type { SetupIo } from './setupTypes.js'

type GgufRestart = { ok: true; gpuMemory: boolean } | { ok: false; gpuMemory: boolean; words: string }

export function startedServiceOf(root: string): { cwd: string; name: string; startNeed?: LocalStartNeed } | undefined {
  return ggufServiceOf(root) ?? engineServiceOf(root)
}

export async function ggufGpuMemorySaid(root: string): Promise<boolean> {
  const service = startedServiceOf(root)
  if (service === undefined) return false
  const logs = await readLogs(service.cwd, service.name, { tail: true, limitLines: 400 })
  return !('error' in logs) && logs.lines.some(line => GGUF_GPU_MEMORY_LOG.test(line))
}

export async function restartGgufServer(root: string, seam: SetupIo = {}): Promise<GgufRestart> {
  const io = resolveSetupIo(seam)
  const service = startedServiceOf(root)
  const gpuMemory = await ggufGpuMemorySaid(root)
  const spec = service === undefined ? undefined : readRecord(service.cwd, service.name)?.spec
  const startNeed = service?.startNeed
  if (service === undefined || spec === undefined || startNeed === undefined) return { ok: false, gpuMemory, words: `Mercury no longer holds how it started the server at ${root}: start it again from /localsetup.` }
  if (io.signal?.aborted) return { ok: true, gpuMemory }
  const stopped = await stopService(service.cwd, service.name)
  if ('error' in stopped) return { ok: false, gpuMemory, words: 'Stop ' + service.name + ' with Service: ' + stopped.error }
  const afterStop = (words: string): GgufRestart => ({ ok: false, gpuMemory, words: `Mercury stopped the server it started at ${root} to start it again: ${words}` })
  const freeBytes = await readAvailableRamBytes()
  if (localStartShort(startNeed, freeBytes)) return afterStop(localStartRefusal(startNeed, freeBytes))
  const started = await startService({ spec, sessionId: getSessionId() })
  if ('error' in started) return afterStop(started.error)
  const deadline = Date.now() + 10 * 60_000
  while (Date.now() < deadline) {
    if (io.signal?.aborted) return { ok: true, gpuMemory }
    const state = await waitForReady(service.cwd, service.name, 500)
    if (state.ready) return { ok: true, gpuMemory }
    if (!state.record || ['failed', 'stopped'].includes(state.record.state)) return afterStop('llama-server exited after the restart. Open Service logs for ' + service.name + '.')
  }
  return afterStop('llama-server has not loaded the model after the restart. Open Service logs for ' + service.name + '.')
}
