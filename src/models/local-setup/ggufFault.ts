const GGUF_COMPUTE_ERROR = /\bCompute error\b/i
export const GGUF_GPU_MEMORY_LOG = /kIOGPUCommandBufferCallbackErrorOutOfMemory|backend is in error state|Insufficient Memory/
const GGUF_GPU_MEMORY_WORDS = 'llama.cpp could not get its GPU memory'
export const GGUF_COMPUTE_ERROR_WORDS = 'llama.cpp answered "Compute error": its GPU backend failed'
const GGUF_FREE_MEMORY_WORDS = 'close apps that use the GPU'

export function isComputeError(text: string | undefined): boolean {
  return text !== undefined && GGUF_COMPUTE_ERROR.test(text)
}

const said = (gpuMemory: boolean): string => (gpuMemory ? GGUF_GPU_MEMORY_WORDS : GGUF_COMPUTE_ERROR_WORDS)
export function ggufTurnRestartWords(root: string, gpuMemory: boolean): string {
  return `${said(gpuMemory)} · Mercury starts the server it started at ${root} again and sends the turn once more · ${GGUF_FREE_MEMORY_WORDS}`
}

export function ggufStillFailingWords(root: string, windows: string): string {
  return ` Mercury started the server at ${root} again once and it still fails: ${GGUF_FREE_MEMORY_WORDS}, or choose a smaller window in ${windows}, then send again.`
}

export function ggufForeignComputeErrorWords(root: string): string {
  return ` It means llama.cpp's GPU backend failed, most likely for want of GPU memory, and every request fails until the server restarts. Mercury did not start the server at ${root}, so it restarts nothing: restart it yourself, or ${GGUF_FREE_MEMORY_WORDS}, then send again.`
}
