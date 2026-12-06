import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readEngineMachine, type EngineMachine, type MachineIo } from './fit.js'
import { ENGINE_BUNDLE, ENGINE_FLAG, llamaCppWords } from './server/identity.js'
import type { EngineLlamaFacts } from './server/main.js'

export type EngineIo = MachineIo & {
  env?: NodeJS.ProcessEnv
  home?: string
  entry?: string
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

export function engineMachineOf(io: MachineIo, llama: Pick<EngineLlamaFacts, 'gpu' | 'build'>): EngineMachine {
  const build = Number(llama.build)
  return readEngineMachine({ ...io, ...(llama.gpu !== undefined ? { gpu: llama.gpu } : {}), ...(Number.isInteger(build) ? { llamaBuild: build } : {}) })
}

export type LocalEngine = {
  entry: string
  llamacpp: EngineLlamaFacts & { words: string }
}

export async function findLocalEngine(io: EngineIo = {}): Promise<LocalEngine> {
  const { readLlamaFacts } = await import('./server/main.js')
  const llama = await readLlamaFacts({ ...(io.env !== undefined ? { env: io.env } : {}), ...(io.home !== undefined ? { home: io.home } : {}), ...(io.platform !== undefined ? { platform: io.platform } : {}) })
  return { entry: io.entry ?? engineEntry(), llamacpp: { ...llama, words: llamaCppWords(llama) } }
}
