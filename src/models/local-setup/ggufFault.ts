import type { LlamaProjection } from '../local-engine/server/projection.js'
import { gibWords } from '../local-server/localServerMemory.js'

export const GGUF_RECOVERY_PAUSES_MS: readonly number[] = [20_000, 40_000, 60_000]
const GGUF_COMPUTE_ERROR = /\bCompute error\b/i
export const GGUF_GPU_MEMORY_LOG = /kIOGPUCommandBufferCallbackErrorOutOfMemory|backend is in error state|Insufficient Memory/
const GGUF_GPU_MEMORY_WORDS = 'llama.cpp could not get its GPU memory'
export const GGUF_COMPUTE_ERROR_WORDS = 'llama.cpp answered "Compute error": its GPU backend failed'
const GGUF_FREE_MEMORY_WORDS = 'close apps that use the GPU'

export function isComputeError(text: string | undefined): boolean {
  return text !== undefined && GGUF_COMPUTE_ERROR.test(text)
}

const said = (gpuMemory: boolean): string => (gpuMemory ? GGUF_GPU_MEMORY_WORDS : GGUF_COMPUTE_ERROR_WORDS)
const seconds = (ms: number): number => Math.round(ms / 1000)

export function ggufRestartWords(attempt: number, of: number, waitMs: number, gpuMemory: boolean): string {
  return `${said(gpuMemory)} · starting it again in ${seconds(waitMs)} s (${attempt} of ${of}) · ${GGUF_FREE_MEMORY_WORDS}`
}

export function ggufRestartedWords(attempts: number, gpuMemory: boolean): string {
  return `started again ${attempts === 1 ? 'once' : attempts + ' times'} after ${gpuMemory ? 'it could not get its GPU memory' : 'a Compute error'}`
}

export function ggufGaveUpWords(picked: string, needBytes: number, starts: number, smaller?: string): string {
  return `${picked} needs ${gibWords(needBytes)}: free memory for it by closing apps that use the GPU, then try again${smaller !== undefined ? `, or choose ${smaller} in /localsetup` : ''} · llama.cpp could not get its GPU memory ${starts} times in a row`
}

export function ggufProjectedWords(picked: string, projection: LlamaProjection, smaller?: string): string {
  const against = projection.memory === 'own' ? `and the ${projection.device} holds ${gibWords(projection.totalBytes)}` : `and keeps ${gibWords(projection.targetBytes)} free, and the GPU has ${gibWords(projection.freeBytes)}`
  return `${picked} does not fit: llama.cpp projects ${gibWords(projection.projectedBytes)} for it ${against} · choose ${smaller ?? 'a smaller file'} in /localsetup`
}

export function ggufTurnRestartWords(root: string, waitMs: number, gpuMemory: boolean): string {
  return `${said(gpuMemory)} · Mercury starts the server it started at ${root} again in ${seconds(waitMs)} s and sends the turn once more · ${GGUF_FREE_MEMORY_WORDS}`
}

export function ggufStillFailingWords(root: string, windows: string): string {
  return ` Mercury started the server at ${root} again once and it still fails: ${GGUF_FREE_MEMORY_WORDS}, or choose a smaller window in ${windows}, then send again.`
}

export function ggufForeignComputeErrorWords(root: string): string {
  return ` It means llama.cpp's GPU backend failed, most likely for want of GPU memory, and every request fails until the server restarts. Mercury did not start the server at ${root}, so it restarts nothing: restart it yourself, or ${GGUF_FREE_MEMORY_WORDS}, then send again.`
}
