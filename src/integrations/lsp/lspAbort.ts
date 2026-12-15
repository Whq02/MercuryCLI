import { AsyncLocalStorage } from 'node:async_hooks'

type LspCallScope = { signal: AbortSignal | undefined }
const lspAbortStorage = new AsyncLocalStorage<LspCallScope>()

export function runWithLspAbortSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return lspAbortStorage.run({ signal }, fn)
}

export function currentLspCall(): object | undefined {
  return lspAbortStorage.getStore()
}

export function currentLspAbortSignal(): AbortSignal | undefined {
  return lspAbortStorage.getStore()?.signal
}

