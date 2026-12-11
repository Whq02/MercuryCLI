import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { readLocalMachineHardware } from '../local-fit/index.js'
import { readEngineMachine, type EngineMachine, type EngineVerdicts, type MachineIo } from './fit.js'
import { hfCacheRoot } from './hfCache.js'
import { ENGINE_BUNDLE, ENGINE_FLAG, llamaCppWords } from './server/identity.js'
import type { EngineLlamaFacts } from './server/main.js'
import type { EngineGpu } from './server/models.js'
import { engineVerdicts } from './server/serve.js'

export type EngineIo = MachineIo & {
  env?: NodeJS.ProcessEnv
  home?: string
  entry?: string
  signal?: AbortSignal
  onAsk?: (asked: string) => void
}

export function engineEntry(self: string = fileURLToPath(import.meta.url)): string {
  if (!self.endsWith('.mjs')) return fileURLToPath(new URL('../../boot/entrypoints/localEngine.ts', import.meta.url))
  const beside = join(dirname(self), ENGINE_BUNDLE)
  return existsSync(beside) ? beside : self
}

export function engineCommand(entry: string): { command: string; args: string[] } {
  return { command: process.execPath, args: [entry, ENGINE_FLAG] }
}

export const ENGINE_COMMAND_WORDS = `mercury ${ENGINE_FLAG}`

function keptEngineVerdicts(io: Pick<EngineIo, 'env' | 'home'>, llama: Pick<EngineLlamaFacts, 'gpu' | 'build' | 'binary' | 'commit'>): EngineVerdicts | undefined {
  if (llama.binary === undefined || llama.gpu === undefined) return undefined
  const kept = engineVerdicts({ root: hfCacheRoot(io.env ?? hostEnv(), io.home), configHome: getMercuryHome(), llama: { binary: llama.binary, ...(llama.build !== undefined ? { build: llama.build } : {}), ...(llama.commit !== undefined ? { commit: llama.commit } : {}) }, deviceBytes: llama.gpu.usableBytes })
  return (point, window, name = point.shortName) => seat => kept.said(point, { name, window, promptCacheGib: point.promptCacheGib }, seat)
}

export function engineMachineOf(io: MachineIo & Pick<EngineIo, 'env' | 'home'>, llama: Pick<EngineLlamaFacts, 'gpu' | 'build' | 'binary' | 'commit'>): EngineMachine {
  const build = Number(llama.build)
  const verdicts = keptEngineVerdicts(io, llama)
  return { ...readEngineMachine({ ...io, ...(llama.gpu !== undefined ? { gpu: llama.gpu } : {}), ...(Number.isInteger(build) ? { llamaBuild: build } : {}) }), ...(verdicts !== undefined ? { verdicts } : {}) }
}

export type LocalEngine = {
  entry: string
  llamacpp: EngineLlamaFacts & { words: string }
}

async function systemEngineGpu(io: Pick<EngineIo, 'platform' | 'ramBytes'>): Promise<EngineGpu | undefined> {
  const machine = await readLocalMachineHardware({
    ...(io.platform !== undefined ? { platform: io.platform } : {}),
    ...(io.ramBytes !== undefined ? { ramBytes: io.ramBytes } : {}),
  })
  if (machine.gpu === undefined) return undefined
  return {
    backend: machine.gpu.backend,
    name: machine.gpu.name,
    totalBytes: machine.gpu.totalBytes,
    usableBytes: machine.gpu.usableBytes,
    freeBytes: machine.gpu.freeBytes,
    ...(machine.gpu.estimated === true ? { estimated: true, ...(machine.gpu.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: machine.gpu.contextAllowanceBytes } : {}) } : {}),
  }
}

export async function findLocalEngine(io: EngineIo = {}): Promise<LocalEngine> {
  const { readLlamaFacts } = await import('./server/main.js')
  const llama = await readLlamaFacts({ ...(io.env !== undefined ? { env: io.env } : {}), ...(io.home !== undefined ? { home: io.home } : {}), ...(io.platform !== undefined ? { platform: io.platform } : {}), ...(io.signal !== undefined ? { signal: io.signal } : {}), ...(io.onAsk !== undefined ? { onAsk: io.onAsk } : {}) })
  const readsSystem = llama.gpu === undefined && !llama.found && !io.signal?.aborted
  if (readsSystem) io.onAsk?.("the system's own list of this machine's graphics")
  const gpu = llama.gpu ?? (readsSystem ? await systemEngineGpu(io) : undefined)
  return { entry: io.entry ?? engineEntry(), llamacpp: { ...llama, ...(gpu !== undefined ? { gpu } : {}), words: llamaCppWords(llama) } }
}
